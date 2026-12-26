"""Finds a working email, cheapest step first:

1. addresses shown on the company website, tested with MillionVerifier
2. people already known from a CSV (name or LinkedIn), completed by FullEnrich
3. FullEnrich's search for a manager of that company, then their email
"""
import logging
import time

from common.config import flag, get
from common.http import ApiError, request_json
from common.normalize import is_company_address, role_from_title

log = logging.getLogger(__name__)
FULLENRICH = "https://app.fullenrich.com/api/v2"
MANAGER_TITLES = ["gérant", "directeur général", "PDG", "CEO", "fondateur", "directeur financier", "DAF", "comptable"]
# "Probable" is not "verified": it is treated like a catch-all address and is not sent by default.
STATUS = {"DELIVERABLE": "verified", "HIGH_PROBABILITY": "catchall", "CATCH_ALL": "catchall",
          "INVALID": "invalid", "INVALID_DOMAIN": "invalid", "UNVERIFIED": "unverified"}
VERIFIER_STATUS = {"ok": "verified", "catch_all": "catchall", "invalid": "invalid", "disposable": "invalid"}
ENRICH_TIMEOUT = 15 * 60


def verify(email: str) -> str:
    key = get("MILLIONVERIFIER_API_KEY")
    if not key:
        return "unverified"
    try:
        answer = request_json("GET", "https://api.millionverifier.com/api/v3/",
                              params={"api": key, "email": email, "timeout": 20})
    except ApiError as e:
        log.warning("Email check failed: %s", e)
        return "unverified"
    if answer.get("error"):
        log.warning("Email check failed: %s", answer["error"])
    return VERIFIER_STATUS.get(answer.get("result"), "unverified")


def website_contacts(emails: list[str]) -> list[dict]:
    return [{"email": e, "email_status": verify(e), "email_source": "website",
             "is_company_address": is_company_address(e), "role": "unknown"} for e in emails]


def needs_enrichment(contacts: list[dict]) -> bool:
    good = [c for c in contacts if c.get("email") and c["email_status"] == "verified"]
    return not good or (flag("ENRICH_EVEN_IF_COMPANY_EMAIL") and all(c["is_company_address"] for c in good))


def _headers() -> dict:
    return {"Authorization": f"Bearer {get('FULLENRICH_API_KEY')}"}


def find_people(company: dict, known: list[dict]) -> list[dict]:
    """People to complete for one company, at most 2: known ones first, else a search by web domain."""
    people = []
    for c in known:
        first, _, last = (c.get("full_name") or "").partition(" ")
        if not c.get("email") and (c.get("linkedin_url") or (first and last)):
            people.append({"first_name": first, "last_name": last, "linkedin_url": c.get("linkedin_url") or "",
                           "role": c["role"]})
    if not people and company["domain"]:
        found = request_json("POST", f"{FULLENRICH}/people/search", headers=_headers(), safe_to_repeat=False, json={
            "current_company_domains": [{"value": company["domain"], "exact_match": True, "exclude": False}],
            "current_position_titles": [{"value": t, "exact_match": False, "exclude": False} for t in MANAGER_TITLES],
            "limit": 2})
        for p in found.get("people") or []:
            current = (p.get("employment") or {}).get("current") or {}
            profile = (p.get("social_profiles") or {}).get("professional_network") or {}
            if p.get("first_name") and p.get("last_name"):
                people.append({"first_name": p["first_name"], "last_name": p["last_name"],
                               "linkedin_url": profile.get("url") or "", "role": role_from_title(current.get("title"))})
    return people[:2]


def enrich(leads: list[dict]) -> dict[int, list[dict]]:
    """leads = [{company, known contacts}]. Returns {company id: contacts found}. Pays FullEnrich credits."""
    if not get("FULLENRICH_API_KEY"):
        log.warning("FULLENRICH_API_KEY is empty: only emails shown on websites are used")
        return {}
    data, people_by_ref = [], {}
    for lead in leads:
        company = lead["company"]
        try:
            people = find_people(company, lead["known"])
        except ApiError as e:
            if e.status in (401, 402, 403):
                log.error("FullEnrich refused (key or credits): %s", e)
                break
            log.warning("%s: people search failed: %s", company["name"], e)
            continue
        for i, person in enumerate(people):
            ref = f"{company['id']}-{i}"
            people_by_ref[ref] = (company["id"], person)
            row = {"first_name": person["first_name"], "last_name": person["last_name"],
                   "company_name": company["name"], "domain": company["domain"], "linkedin_url": person["linkedin_url"],
                   "enrich_fields": ["contact.work_emails"], "custom": {"ref": ref}}
            data.append({k: v for k, v in row.items() if v})

    found: dict[int, list[dict]] = {}
    for start in range(0, len(data), 100):
        try:
            for item in _run_bulk(data[start:start + 100]):
                company_id, person = people_by_ref.get((item.get("custom") or {}).get("ref"), (None, None))
                best = (item.get("contact_info") or {}).get("most_probable_work_email") or {}
                if company_id and best.get("email"):
                    found.setdefault(company_id, []).append({
                        "full_name": f"{person['first_name']} {person['last_name']}".strip(), "role": person["role"],
                        "email": best["email"].lower(), "email_status": STATUS.get(best.get("status"), "unverified"),
                        "email_source": "fullenrich", "is_company_address": is_company_address(best["email"].lower()),
                        "linkedin_url": person["linkedin_url"]})
        except ApiError as e:
            log.error("FullEnrich failed, going on without it: %s", e)
    return found


def _run_bulk(data: list[dict]) -> list[dict]:
    job = request_json("POST", f"{FULLENRICH}/contact/enrich/bulk", headers=_headers(), safe_to_repeat=False,
                       params={"silentFail": "true"}, json={"name": "Mosaid outreach", "data": data})
    url = f"{FULLENRICH}/contact/enrich/bulk/{job['enrichment_id']}"
    log.info("FullEnrich is searching %d people (job %s)", len(data), job["enrichment_id"])
    deadline = time.monotonic() + ENRICH_TIMEOUT
    while time.monotonic() < deadline:
        time.sleep(30)
        try:
            result = request_json("GET", url, headers=_headers())
        except ApiError as e:
            if e.status == 400 and "in_progress" in e.body:
                continue
            raise
        if result.get("status") in ("FINISHED", "CANCELED", "CREDITS_INSUFFICIENT"):
            if result["status"] != "FINISHED":
                log.warning("FullEnrich stopped: %s", result["status"])
            return result.get("data") or []
    log.warning("FullEnrich is slow. Using what is ready.")
    return request_json("GET", url, headers=_headers(), params={"forceResults": "true"}).get("data") or []
