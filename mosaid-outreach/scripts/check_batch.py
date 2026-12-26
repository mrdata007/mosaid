"""Shows the result of a batch, exports it, and approves the messages you have read.

  python -m scripts.check_batch --city Casablanca --segment btp                 # totals + every message
  python -m scripts.check_batch --city Casablanca --segment btp --csv exports/casa.csv
  python -m scripts.check_batch --approve 12 15 18       # approve these companies
  python -m scripts.check_batch --reject 14
  python -m scripts.check_batch --city Casablanca --segment btp --approve-clean  # all that broke no rule
"""
import argparse
import csv
from pathlib import Path

from common import copy_rules, db
from common.config import SECTORS, get
from common.normalize import clean_city

ROWS = """
select co.id, co.name, co.city, co.phone, co.whatsapp_valid, co.website, co.pipeline_status, co.outreach_mode,
       co.last_error, length(co.scraped_text) as site_chars, a.sector, a.language, a.pain_point_angle,
       a.personalized_email_subject as subject, a.personalized_email_body as body,
       a.personalized_whatsapp_msg as whatsapp, a.rule_violations, a.review_status, a.model_used,
       (select string_agg(email || ' (' || email_status || ')', ', ' order by id) from contacts
        where company_id = co.id and email is not null) as emails,
       exists (select 1 from contacts ct where ct.company_id = co.id and ct.email_status = 'verified' and not ct.opted_out
               and (%(audience)s = 'all' or ct.consent_at is not null
                    or (%(audience)s = 'company_addresses' and ct.is_company_address))) as can_email
from companies co left join ai_classifications a on a.company_id = co.id
where (%(city)s = '' or co.city_key = %(city)s) and (%(segment)s::text is null or co.segment_hint = %(segment)s)
order by co.id desc limit %(limit)s"""


def show(rows: list[dict]) -> None:
    name, company = copy_rules.sender()
    for r in rows:
        print(f"\n{'=' * 90}\n#{r['id']}  {r['name']}  |  {r['city'] or '?'}  |  {r['pipeline_status']}")
        print(f"site: {r['website'] or 'none'} ({r['site_chars'] or 0} characters)  phone: {r['phone'] or 'none'}"
              f"  emails: {r['emails'] or 'none'}")
        if r["last_error"]:
            print(f"note: {r['last_error']}")
        if not r["body"]:
            continue
        whatsapp = copy_rules.render_whatsapp(r["whatsapp"], r["language"], r["name"], name, company)
        print(f"sector: {r['sector']}  language: {r['language']}  angle: {r['pain_point_angle']}")
        print(f"review: {r['review_status']}  broken rules: {', '.join(r['rule_violations']) or 'none'}")
        print(f"\nSubject: {r['subject']}\n{r['body']}\n[{copy_rules.word_count(r['body'])} words]")
        print(f"\nWhatsApp: {whatsapp}\n[{copy_rules.word_count(whatsapp)} words]")

    def count(test) -> int:
        return sum(1 for r in rows if test(r))

    print(f"\n{'=' * 90}\nTOTALS")
    print(f"companies                 {len(rows)}")
    print(f"website read              {count(lambda r: r['site_chars'])}")
    print(f"email found               {count(lambda r: r['emails'])}")
    print(f"email can be sent now     {count(lambda r: r['can_email'])}   "
          f"(verified, and allowed by EMAIL_AUDIENCE={get('EMAIL_AUDIENCE', 'company_addresses')})")
    print(f"WhatsApp only             {count(lambda r: r['outreach_mode'] == 'whatsapp_only')}   (needs their agreement first)")
    print(f"messages written          {count(lambda r: r['body'])}")
    print(f"messages breaking a rule  {count(lambda r: r['rule_violations'])}")
    print(f"approved                  {count(lambda r: r['review_status'] == 'approved')}")
    print(f"no way to reach them      {count(lambda r: r['pipeline_status'] == 'unreachable')}")
    print(f"failed or not finished    {count(lambda r: r['pipeline_status'] in ('new', 'processing', 'failed'))}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Check and approve a batch.")
    parser.add_argument("--city")
    parser.add_argument("--segment", choices=SECTORS)
    parser.add_argument("--limit", type=int, default=50)
    parser.add_argument("--csv", type=Path)
    parser.add_argument("--approve", type=int, nargs="+", metavar="ID")
    parser.add_argument("--reject", type=int, nargs="+", metavar="ID")
    parser.add_argument("--approve-clean", action="store_true")
    args = parser.parse_args()
    filters = {"city": clean_city(args.city)[1], "segment": args.segment, "limit": args.limit,
               "audience": get("EMAIL_AUDIENCE", "company_addresses")}

    with db.connect() as conn:
        update = "update ai_classifications set review_status = %s, reviewed_at = now() where company_id = any(%s)"
        if args.approve or args.reject:
            for ids, status in ((args.approve, "approved"), (args.reject, "rejected")):
                if ids:
                    print(f"{conn.execute(update, (status, ids)).rowcount} {status}")
            return
        rows = conn.execute(ROWS, filters).fetchall()
        if args.approve_clean:
            ids = [r["id"] for r in rows if r["body"] and not r["rule_violations"] and r["review_status"] == "pending"]
            print(f"{conn.execute(update, ('approved', ids)).rowcount} approved")
            return
    show(rows)
    if args.csv and rows:
        args.csv.parent.mkdir(parents=True, exist_ok=True)
        with args.csv.open("w", newline="", encoding="utf-8-sig") as f:
            writer = csv.DictWriter(f, fieldnames=list(rows[0]))
            writer.writeheader()
            for r in rows:
                # A cell starting with = + - @ would run as a formula in Excel.
                writer.writerow({k: "'" + v if isinstance(v, str) and v[:1] in "=+-@" else v for k, v in r.items()})
        print(f"\nSaved to {args.csv}")


if __name__ == "__main__":
    main()
