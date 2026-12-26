"""Records who agreed to be contacted, and who refused.

  python -m scripts.consent --email a@societe.ma --source "salon SIB"                # agreed to emails
  python -m scripts.consent --phone 0661234567 --whatsapp --source "appel 5 janvier" # agreed to WhatsApp
  python -m scripts.consent --phone 0661234567 --opt-out                              # never contact again
  python -m scripts.consent --resync-opt-outs                                         # repeat all stops to Smartlead
"""
import argparse

from common import db
from common.config import setup_logging
from common.normalize import clean_email, moroccan_phones
from outreach import smartlead


def main() -> None:
    parser = argparse.ArgumentParser(description="Record consent or opt-out.")
    parser.add_argument("--email")
    parser.add_argument("--phone")
    parser.add_argument("--source", help="where the agreement comes from (kept as proof)")
    parser.add_argument("--whatsapp", action="store_true", help="the agreement covers WhatsApp messages")
    parser.add_argument("--opt-out", action="store_true")
    parser.add_argument("--resync-opt-outs", action="store_true")
    args = parser.parse_args()
    setup_logging()

    with db.connect() as conn:
        if args.resync_opt_outs:
            emails = [r["value"] for r in conn.execute("select value from suppressions where kind = 'email'")]
            conn.commit()
            done = smartlead.stop_everywhere(emails)
            raise SystemExit(0 if done else "Not everything reached Smartlead. Read the errors above.")

        email = clean_email(args.email)
        phone = next(iter(moroccan_phones(args.phone)), None)
        if (args.email and not email) or (args.phone and not phone) or not (email or phone):
            parser.error("give a valid --email or a Moroccan --phone")
        if args.opt_out:
            conn.execute("select opt_out(%s, %s, 'entered by hand')", (email, phone))
            conn.commit()
            rows = conn.execute("""select distinct ct.email from contacts ct join suppressions s
                                   on s.kind = 'email' and s.value = ct.email""").fetchall() if phone else []
            stopped = smartlead.stop_everywhere(sorted({r["email"] for r in rows} | ({email} if email else set())))
            print("Saved. This person will not be contacted again." +
                  ("" if stopped else " Smartlead was NOT updated: remove them there by hand too."))
            return
        if not args.source:
            parser.error("--source is required: note where the agreement comes from")
        if args.whatsapp and not phone:
            parser.error("--whatsapp needs --phone")
        # A company found on Google Maps has a phone but maybe no person yet: create one to hold the agreement.
        if phone:
            conn.execute("""insert into contacts (company_id, phone) select id, %s from companies c where phone = %s
                            and not exists (select 1 from contacts where phone = %s)""", (phone, phone, phone))
        count = conn.execute(
            """update contacts set consent_at = coalesce(consent_at, now()), consent_source = %s,
                      whatsapp_opt_in_at = case when %s then coalesce(whatsapp_opt_in_at, now()) else whatsapp_opt_in_at end
               where (email = %s or phone = %s) and not opted_out""",
            (args.source, args.whatsapp, email, phone)).rowcount
        conn.commit()
    if not count:
        raise SystemExit("Nobody matches, or this person opted out. Nothing was changed.")
    print(f"Saved for {count} contact(s).")


if __name__ == "__main__":
    main()
