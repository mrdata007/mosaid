"""Sends the approved WhatsApp template to people who agreed to receive it.

  python -m outreach.whatsapp_sender --show-templates     # the texts to submit to Meta
  python -m outreach.whatsapp_sender                      # shows who would receive it, sends nothing
  python -m outreach.whatsapp_sender --send

Meta requires an opt-in before the first message, so a lead without a recorded one is never selected.
Record it with:  python -m scripts.consent --phone 0661234567 --whatsapp --source "appel du 5 janvier"
"""
import argparse
import logging
import re
import time

from common import copy_rules, db
from common.config import get, setup_logging
from common.http import ApiError
from outreach import whatsapp

log = logging.getLogger(__name__)
CAMPAIGN = "whatsapp_intro"
MOBILE = r"^\+212[67][0-9]{8}$"

SELECT = """
select * from (
  select distinct on (phone) * from (
    select ct.id as contact_id, co.name,
           case when ct.phone ~ %(mobile)s then ct.phone else co.phone end as phone,
           a.language, a.personalized_whatsapp_msg as message
    from contacts ct
    join companies co on co.id = ct.company_id
    join ai_classifications a on a.company_id = co.id
    where ct.whatsapp_opt_in_at is not null and not ct.opted_out and a.review_status = 'approved'
      and not exists (select 1 from outreach_logs l join contacts c2 on c2.id = l.contact_id
                      where c2.company_id = co.id and l.channel = 'whatsapp')
  ) x
  where phone ~ %(mobile)s
    and not exists (select 1 from suppressions s where s.kind = 'phone' and s.value = x.phone)
  order by phone, contact_id
) t order by contact_id limit %(limit)s"""
# Problems with our account or template, not with one person: stop at once.
ACCOUNT_PROBLEMS = {"190", "10", "200", "368", "131031", "131042", "132000", "132001", "132015", "132016", "133010"}


def show_templates() -> None:
    name, company = copy_rules.sender()
    print("Create these two templates in Meta > WhatsApp Manager > Message templates, category Marketing:\n")
    for language, text in copy_rules.WHATSAPP_TEMPLATE.items():
        print(f"Name: {get(f'WHATSAPP_TEMPLATE_{language.upper()}', f'mosaid_intro_{language}')}   Language: {language}")
        print(f"{text % copy_rules.signed(copy_rules.INTRO, language, name, company)}\n")


def main() -> None:
    parser = argparse.ArgumentParser(description="Send WhatsApp templates to leads who opted in.")
    parser.add_argument("--limit", type=int, default=50)
    parser.add_argument("--send", action="store_true", help="really send. Without it, nothing leaves")
    parser.add_argument("--show-templates", action="store_true")
    args = parser.parse_args()
    setup_logging()
    if args.show_templates:
        show_templates()
        return
    name, company = copy_rules.sender()

    with db.connect() as conn:
        # Only one sender at a time, otherwise two could pick the same person.
        if not conn.execute("select pg_try_advisory_lock(727002) as ok").fetchone()["ok"]:
            raise SystemExit("Another WhatsApp sender is already running.")
        today = conn.execute("""select count(*) as n from outreach_logs where channel = 'whatsapp'
                                and created_at > now() - interval '24 hours'""").fetchone()["n"]
        room = max(0, int(get("WHATSAPP_DAILY_CAP", "50")) - today)
        rows = conn.execute(SELECT, {"mobile": MOBILE, "limit": min(args.limit, room)}).fetchall()
        conn.commit()
        print(f"{len(rows)} to send ({today} already sent in the last 24 hours)")
        for r in rows:
            print(f"\n{r['phone']}  {r['name']}\n  "
                  f"{copy_rules.render_whatsapp(r['message'], r['language'], r['name'], name, company)}")
        if not args.send:
            print("\nNothing was sent. Add --send to do it.")
            return

        sent = 0
        for r in rows:
            # Written before the call: if the script dies in the middle, this person is not messaged twice.
            log_id = conn.execute(
                """insert into outreach_logs (contact_id, channel, campaign_id, status) values (%s, 'whatsapp', %s, 'queued')
                   on conflict do nothing returning id""", (r["contact_id"], CAMPAIGN)).fetchone()
            conn.commit()
            if not log_id:
                continue
            try:
                message_id = whatsapp.send_template(r["phone"], r["language"], r["name"], r["message"])
            except ApiError as e:
                conn.execute("update outreach_logs set status = 'failed', error = %s, updated_at = now() where id = %s",
                             (str(e)[:500], log_id["id"]))
                code = re.search(r'"code"\s*:\s*(\d+)', e.body)
                problem = bool(code and code.group(1) in ACCOUNT_PROBLEMS)
                if problem:  # this person did not receive anything: keep them for the next run
                    conn.execute("delete from outreach_logs where id = %s", (log_id["id"],))
                conn.commit()
                log.error("%s: %s", r["phone"], e)
                if problem:
                    raise SystemExit("Stopped: the problem is with the WhatsApp account or template.") from None
                continue
            conn.execute("""update outreach_logs set status = 'sent', sent_at = now(), updated_at = now(),
                            provider_message_id = %s where id = %s""", (message_id, log_id["id"]))
            conn.commit()
            sent += 1
            time.sleep(1)
        print(f"\n{sent} sent")


if __name__ == "__main__":
    main()
