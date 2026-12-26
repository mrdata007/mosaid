"""Database access: connection, and "add this company or complete the one we already have"."""
from dataclasses import dataclass, field

import psycopg
from psycopg.rows import dict_row

from common import normalize as n
from common.config import require


@dataclass
class Lead:
    name: str
    source: str
    city: str | None = None
    website: str | None = None
    phone: str | None = None
    rc_number: str | None = None
    ice_number: str | None = None
    raw_category: str | None = None
    segment_hint: str | None = None
    employee_count: int | None = None
    source_notes: str | None = None
    contacts: list[dict] = field(default_factory=list)


def connect() -> psycopg.Connection:
    # prepare_threshold=None: works through Supabase's connection pooler too.
    return psycopg.connect(require("DATABASE_URL"), row_factory=dict_row, prepare_threshold=None)


FILLABLE = ("rc_number", "ice_number", "website", "domain", "phone", "raw_category", "segment_hint",
            "employee_count", "source_notes")


def upsert_company(conn: psycopg.Connection, lead: Lead) -> tuple[int | None, str]:
    """Returns (company id, 'new' | 'updated' | 'skipped').

    A company is the same one when its ICE, web domain, phone, or name + city match.
    Known values are kept. Only empty ones are filled.
    """
    name = " ".join((lead.name or "").split())
    if not name or not n.name_key(name):
        return None, "skipped"
    city, city_key = n.clean_city(lead.city)
    website, domain = n.clean_website(lead.website)
    phone = next(iter(n.moroccan_phones(lead.phone)), None)
    row = {
        "name": name, "name_key": n.name_key(name), "city": city, "city_key": city_key, "source": lead.source,
        "rc_number": (lead.rc_number or "").strip() or None, "ice_number": n.clean_ice(lead.ice_number),
        "website": website, "domain": domain, "phone": phone, "raw_category": lead.raw_category,
        "segment_hint": lead.segment_hint, "employee_count": lead.employee_count,
        "source_notes": (lead.source_notes or "")[:1000] or None,
    }
    with conn.transaction(), conn.cursor() as cur:
        # One writer at a time, so two imports cannot both decide that a company is new.
        cur.execute("select pg_advisory_xact_lock(727001)")
        cur.execute(
            """select * from companies
               where ice_number = %(ice_number)s or domain = %(domain)s or phone = %(phone)s
                  or (name_key = %(name_key)s and city_key = %(city_key)s)""", row)
        candidates = cur.fetchall()

        def same(c: dict) -> int:
            if row["ice_number"] and c["ice_number"]:
                return 4 if row["ice_number"] == c["ice_number"] else 0  # two ICE numbers = two companies
            if domain and c["domain"] == domain:
                return 3
            if phone and c["phone"] == phone:
                return 2
            return 1

        match = max(candidates, key=same, default=None)
        if match and same(match):
            others = [c for c in candidates if c["id"] != match["id"]]
            fill = {k: row[k] for k in FILLABLE
                    if row[k] is not None and match[k] is None
                    and not (k in ("ice_number", "domain", "phone") and any(c[k] == row[k] for c in others))}
            if "domain" in fill and match["website"]:
                fill.pop("domain")
            if fill.get("website") and "domain" not in fill:
                fill.pop("website")
            if fill:
                sets = ", ".join(f"{k} = %({k})s" for k in fill)
                cur.execute(
                    f"""update companies set {sets}, updated_at = now(),
                          -- a lead that could not be reached gets another chance when new details arrive
                          pipeline_status = case when pipeline_status = 'unreachable' and %(reachable)s
                                                 then 'new' else pipeline_status end
                        where id = %(id)s""",
                    {**fill, "id": match["id"], "reachable": bool({"domain", "phone"} & fill.keys())})
                if "phone" in fill:
                    cur.execute("update companies set whatsapp_valid = %s where id = %s",
                                (n.is_mobile(phone), match["id"]))
            company_id, outcome = match["id"], "updated"
        else:
            for key in ("domain", "phone"):
                if any(c[key] == row[key] for c in candidates):
                    row[key] = None
            row["whatsapp_valid"] = n.is_mobile(row["phone"])
            columns = list(row)
            cur.execute(
                f"""insert into companies ({', '.join(columns)}) values ({', '.join(f'%({c})s' for c in columns)})
                    on conflict do nothing returning id""", row)
            inserted = cur.fetchone()
            if not inserted:
                return None, "skipped"
            company_id, outcome = inserted["id"], "new"

        for contact in lead.contacts:
            save_contact(cur, company_id, contact)
    return company_id, outcome


def save_contact(cur: psycopg.Cursor, company_id: int, c: dict) -> None:
    email = n.clean_email(c.get("email"))
    row = {
        "company_id": company_id, "full_name": c.get("full_name") or None, "role": c.get("role") or "unknown",
        "email": email, "email_status": c.get("email_status") or "unverified", "email_source": "csv" if email else None,
        "is_company_address": bool(email and n.is_company_address(email)),
        "phone": next(iter(n.moroccan_phones(c.get("phone"))), None), "linkedin_url": c.get("linkedin_url") or None,
        "consent_at": c.get("consent_at"), "consent_source": c.get("consent_source"),
        "whatsapp_opt_in_at": c.get("whatsapp_opt_in_at"),
    }
    if not (email or row["full_name"] or row["linkedin_url"] or row["whatsapp_opt_in_at"]):
        return
    if not email:
        cur.execute(
            """select 1 from contacts where company_id = %(company_id)s
               and full_name is not distinct from %(full_name)s
               and linkedin_url is not distinct from %(linkedin_url)s""", row)
        if cur.fetchone():
            return
    columns = list(row)
    cur.execute(
        f"""insert into contacts ({', '.join(columns)}) values ({', '.join(f'%({k})s' for k in columns)})
            on conflict (email) where email is not null do update set
              full_name = coalesce(contacts.full_name, excluded.full_name),
              role = case when contacts.role = 'unknown' then excluded.role else contacts.role end,
              phone = coalesce(contacts.phone, excluded.phone),
              linkedin_url = coalesce(contacts.linkedin_url, excluded.linkedin_url),
              consent_at = coalesce(contacts.consent_at, excluded.consent_at),
              consent_source = coalesce(contacts.consent_source, excluded.consent_source),
              whatsapp_opt_in_at = coalesce(contacts.whatsapp_opt_in_at, excluded.whatsapp_opt_in_at)""", row)
