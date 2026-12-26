"""For each new company: read its website, find an email, then let the AI classify it and write the messages.

  python -m pipeline.enrich_and_draft --city Casablanca --segment btp --limit 50
"""
import argparse
import json
import logging
from concurrent.futures import ThreadPoolExecutor

from common import copy_rules, db, llm
from common.config import SECTORS, ConfigError, setup_logging
from common.normalize import clean_city, is_mobile
from pipeline import emails
from pipeline.website import read_site

log = logging.getLogger(__name__)
USABLE = ("verified", "catchall", "unverified")


def choose_mode(company: dict, contacts: list[dict]) -> str:
    """email if a usable address exists, else WhatsApp only for a mobile number, else none."""
    if any(c.get("email") and c["email_status"] in USABLE for c in contacts):
        return "email"
    if company["whatsapp_valid"] or any(is_mobile(c.get("phone")) for c in contacts):
        return "whatsapp_only"
    return "none"


def draft_one(lead: dict) -> dict:
    """Runs the AI for one lead and builds the record to save."""
    company = lead["company"]
    contacts = lead["known"] + lead["found"]
    result = {"company_id": company["id"], "scraped_text": lead["site"].text, "contacts": lead["found"],
              "outreach_mode": choose_mode(company, contacts), "pipeline_status": "unreachable", "error": None}
    if result["outreach_mode"] == "none":
        result["error"] = "no email and no mobile number found"
        return result
    try:
        draft, model, broken = llm.write_draft({**company, "scraped_text": lead["site"].text})
    except llm.LlmError as e:
        return {**result, "pipeline_status": "failed", "error": str(e)[:500]}
    return {**result, "draft": draft, "model_used": model, "rule_violations": broken,
            "pipeline_status": "needs_review" if broken else "drafted"}


def process_batch(conn, companies: list[dict], workers: int) -> dict[str, int]:
    ids = [c["id"] for c in companies]
    known: dict[int, list[dict]] = {}
    for row in conn.execute("select * from contacts where company_id = any(%s) and not opted_out", (ids,)):
        known.setdefault(row["company_id"], []).append(row)
    conn.commit()  # do not keep the database busy during the slow web calls

    leads = [{"company": c, "known": known.get(c["id"], []), "found": []} for c in companies]
    with ThreadPoolExecutor(workers * 2) as pool:
        for lead, site in zip(leads, pool.map(lambda x: read_site(x["company"]["website"]), leads)):
            lead["site"] = site
        # Addresses from a CSV that nobody checked are tested like those from the website.
        def test(lead):
            unchecked = [c["email"] for c in lead["known"] if c["email"] and c["email_status"] == "unverified"]
            have = {c["email"] for c in lead["known"]}
            return emails.website_contacts(unchecked + [e for e in lead["site"].emails if e not in have])
        for lead, contacts in zip(leads, pool.map(test, leads)):
            lead["found"] = contacts
            checked = {c["email"] for c in contacts}
            lead["known"] = [c for c in lead["known"] if c["email"] not in checked]

    waiting = [x for x in leads if emails.needs_enrichment(x["known"] + x["found"])]
    if waiting:
        extra = emails.enrich(waiting)
        for lead in waiting:
            lead["found"] += extra.get(lead["company"]["id"], [])

    counts: dict[str, int] = {}
    with ThreadPoolExecutor(workers) as pool:
        for result in pool.map(draft_one, leads):
            status = conn.execute("select save_lead_result(%s::jsonb) as s",
                                  (json.dumps(result, default=str),)).fetchone()["s"]
            conn.commit()
            counts[status] = counts.get(status, 0) + 1
            if status == "failed":
                log.warning("Company %s failed: %s", result["company_id"], result["error"])
    return counts


def main() -> None:
    parser = argparse.ArgumentParser(description="Enrich companies and write their messages.")
    parser.add_argument("--limit", type=int, default=50)
    parser.add_argument("--city")
    parser.add_argument("--segment", choices=SECTORS)
    parser.add_argument("--source", choices=["apify_gmaps", "apollo", "marchespublics", "directory"])
    parser.add_argument("--workers", type=int, default=4, help="AI calls at the same time")
    args = parser.parse_args()
    setup_logging()
    copy_rules.sender()  # stops now if SENDER_NAME is missing

    totals: dict[str, int] = {}
    left = args.limit
    with db.connect() as conn:
        while left > 0:
            companies = conn.execute("select * from claim_companies(%s, %s, %s, %s)", (
                min(left, 25), clean_city(args.city)[1], args.segment, args.source)).fetchall()
            conn.commit()
            if not companies:
                break
            left -= len(companies)
            try:
                counts = process_batch(conn, companies, args.workers)
            except BaseException:
                # Give back the leads that were not finished, so the next run takes them.
                conn.rollback()
                conn.execute("""update companies set pipeline_status = 'new', claimed_at = null,
                                attempts = greatest(attempts - 1, 0)
                                where id = any(%s) and pipeline_status = 'processing'""",
                             ([c["id"] for c in companies],))
                conn.commit()
                raise
            for status, count in counts.items():
                totals[status] = totals.get(status, 0) + count
            log.info("Progress: %s", totals)
            if counts.get("failed", 0) == len(companies) and len(companies) > 3:
                raise ConfigError("Every lead of this batch failed. Read the errors above before going on.")
    print("Done:", ", ".join(f"{v} {k}" for k, v in sorted(totals.items())) or "no new company to process")


if __name__ == "__main__":
    main()
