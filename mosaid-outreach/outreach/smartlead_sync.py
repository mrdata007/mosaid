"""Sends approved leads to the Smartlead campaign of their sector.

  python -m outreach.smartlead_sync --limit 50            # shows who would go, sends nothing
  python -m outreach.smartlead_sync --limit 50 --send     # really adds them to the campaigns
"""
import argparse
import html
import logging

from common import db
from common.config import AUDIENCES, SECTORS, ConfigError, get, setup_logging
from common.http import ApiError
from outreach import smartlead

log = logging.getLogger(__name__)

# One address per company: a verified one, a manager before a shared mailbox.
SELECT = """
select * from (
  select distinct on (co.id) co.id as company_id, ct.id as contact_id, ct.email, ct.full_name, co.name, co.website,
         co.phone, co.city, a.sector, a.language, a.personalized_email_subject as subject,
         a.personalized_email_body as body
  from companies co
  join contacts ct on ct.company_id = co.id
  join ai_classifications a on a.company_id = co.id
  where ct.email is not null and not ct.opted_out
    and (ct.email_status = 'verified' or (%(catchall)s and ct.email_status = 'catchall'))
    and a.review_status = 'approved' and a.sector = %(sector)s
    and (%(audience)s = 'all' or ct.consent_at is not null
         or (%(audience)s = 'company_addresses' and ct.is_company_address))
    and not exists (select 1 from suppressions s where s.kind = 'email' and s.value = ct.email)
    and not exists (select 1 from outreach_logs l join contacts c2 on c2.id = l.contact_id
                    where c2.company_id = co.id and l.channel = 'email')
  order by co.id, (ct.consent_at is null), (ct.role = 'unknown'), (ct.email_status <> 'verified'), ct.id
) t order by company_id limit %(limit)s"""


def to_smartlead(row: dict, body_format: str) -> dict:
    first, _, last = (row["full_name"] or "").partition(" ")
    body = row["body"] if body_format == "text" else html.escape(row["body"], quote=False).replace("\n", "<br>")
    return {"email": row["email"], "first_name": first, "last_name": last, "company_name": row["name"],
            "website": row["website"] or "", "phone_number": row["phone"] or "", "location": row["city"] or "",
            "custom_fields": {"subject": row["subject"], "body": body, "sector": row["sector"],
                              "language": row["language"]}}


def sync_sector(conn, sector: str, campaign: str, audience: str, limit: int, catchall: bool, send: bool) -> int:
    rows = conn.execute(SELECT, {"sector": sector, "audience": audience, "limit": limit,
                                 "catchall": catchall}).fetchall()
    conn.commit()
    print(f"\n{sector}: {len(rows)} ready (campaign {campaign or 'not set'})")
    for r in rows:
        print(f"  {r['email']:40} {r['name'][:35]:35} {r['subject']}")
    if not send or not rows:
        return len(rows)
    if not campaign:
        raise ConfigError(f"Missing setting: SMARTLEAD_CAMPAIGN_{sector.upper()}")
    body_format = get("SMARTLEAD_BODY_FORMAT", "html")
    for start in range(0, len(rows), 200):
        part = rows[start:start + 200]
        answer = smartlead.add_leads(campaign, [to_smartlead(r, body_format) for r in part])
        if not answer.get("ok", True):
            raise ApiError(f"Smartlead refused the list: {str(answer)[:300]}")
        refused = {e.lower() for e in (answer.get("invalid_emails") or []) + (answer.get("blocked_emails") or [])
                   if isinstance(e, str)}
        with conn.cursor() as cur:
            cur.executemany(
                """insert into outreach_logs (contact_id, channel, campaign_id, status, error)
                   values (%s, 'email', %s, %s, %s) on conflict do nothing""",
                [(r["contact_id"], campaign, "failed" if r["email"] in refused else "queued",
                  "refused by Smartlead" if r["email"] in refused else None) for r in part])
        conn.commit()
        print(f"  Smartlead: {answer.get('upload_count', '?')} added, {answer.get('duplicate_count', 0)} duplicates, "
              f"{answer.get('invalid_email_count', 0)} invalid, {answer.get('block_count', 0)} blocked, "
              f"{answer.get('unsubscribed_leads', 0)} unsubscribed")
        if answer.get("is_lead_limit_exhausted"):
            raise ApiError("Your Smartlead plan has no room for more leads. Check the campaign before going on.")
    return len(rows)


def main() -> None:
    parser = argparse.ArgumentParser(description="Send approved leads to Smartlead.")
    parser.add_argument("--sector", choices=SECTORS, action="append")
    parser.add_argument("--limit", type=int, default=50, help="companies per sector")
    parser.add_argument("--include-catchall", action="store_true", help="also use addresses that may bounce")
    parser.add_argument("--send", action="store_true", help="really send. Without it, nothing leaves")
    args = parser.parse_args()
    setup_logging()
    audience = get("EMAIL_AUDIENCE", "company_addresses")
    if audience not in AUDIENCES:
        raise ConfigError(f"EMAIL_AUDIENCE must be one of: {', '.join(AUDIENCES)}")
    print(f"Who may receive email: {audience}")
    total = 0
    with db.connect() as conn:
        for sector in args.sector or SECTORS:
            try:
                total += sync_sector(conn, sector, get(f"SMARTLEAD_CAMPAIGN_{sector.upper()}"), audience, args.limit,
                                     args.include_catchall, args.send)
            except ApiError as e:
                raise SystemExit(f"{sector}: {e}") from None
    print(f"\n{total} leads {'sent to Smartlead' if args.send else 'would be sent. Add --send to do it.'}")


if __name__ == "__main__":
    main()
