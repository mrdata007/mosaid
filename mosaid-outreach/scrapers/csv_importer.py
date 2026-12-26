"""Imports company lists from CSV files (Apollo, Charika, Kerix, marchespublics.gov.ma winners).

  python -m scrapers.csv_importer imports/apollo.csv --source apollo --dry-run      # look first
  python -m scrapers.csv_importer imports/apollo.csv --source apollo
  python -m scrapers.csv_importer imports/liste.csv --source kerix --segment trading --map "name=Raison soc."
"""
import argparse
import csv
import io
import logging
import re
from datetime import datetime, timezone
from pathlib import Path

from common import db
from common.config import SECTORS, setup_logging
from common.normalize import role_from_title, strip_accents

log = logging.getLogger(__name__)
SOURCES = {"apollo": "apollo", "charika": "directory", "kerix": "directory", "directory": "directory",
           "marchespublics": "marchespublics"}

# Our field -> column titles seen in the wild, best first. Accents, capitals and punctuation do not matter.
COLUMNS = {
    "name": ["company name", "company", "company name for emails", "raison sociale", "denomination",
             "denomination sociale", "nom de l entreprise", "nom entreprise", "entreprise", "societe", "attributaire",
             "titulaire", "concurrent retenu", "adjudicataire", "nom", "name", "اسم الشركة", "صاحب الصفقة"],
    "city": ["company city", "ville", "city", "localite", "lieu d execution", "المدينة"],
    "website": ["website", "company website", "site web", "site internet", "site", "web", "url"],
    "phone": ["company phone", "corporate phone", "telephone", "tel", "phone", "tel fixe", "fixe", "gsm", "mobile",
              "portable", "الهاتف"],
    "rc_number": ["rc", "n rc", "numero rc", "registre de commerce", "registre du commerce"],
    "ice_number": ["ice", "n ice", "numero ice", "identifiant commun de l entreprise"],
    "raw_category": ["industry", "activite", "secteur", "secteur d activite", "categorie", "domaine d activite",
                     "nature de prestation"],
    "employee_count": ["employees", "number of employees", "effectif", "nombre d employes", "nombre de salaries"],
    "source_notes": ["objet", "objet du marche", "objet de l appel d offres", "keywords", "description"],
    "full_name": ["full name", "contact", "nom du contact", "dirigeant", "gerant", "nom du gerant", "representant"],
    "first_name": ["first name", "prenom"],
    "last_name": ["last name", "nom de famille"],
    "title": ["title", "fonction", "poste", "job title", "qualite"],
    "email": ["email", "e mail", "mail", "adresse email", "courriel", "البريد الالكتروني"],
    "email_status": ["email status", "statut email"],
    "linkedin_url": ["person linkedin url", "linkedin", "linkedin url", "contact linkedin url"],
    "contact_phone": ["mobile phone", "work direct phone", "direct phone", "gsm contact"],
    "consent_at": ["consent date", "date de consentement"],
    "consent_source": ["consent source", "source du consentement"],
    "whatsapp_opt_in_at": ["whatsapp opt in date", "date accord whatsapp"],
}
APOLLO_EMAIL_STATUS = {"verified": "verified", "invalid": "invalid", "bounced": "invalid", "catch all": "catchall",
                       "catchall": "catchall", "catch all verified": "catchall"}


def key(title: str) -> str:
    return " ".join(re.findall(r"\w+", strip_accents((title or "").lower())))


def read_csv(path: Path) -> tuple[list[str], list[dict]]:
    raw = path.read_bytes()
    if raw[:4] == b"PK\x03\x04":
        raise SystemExit("This is an Excel file. Open it and save it as CSV first.")
    for encoding in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            text = raw.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    first_line = text.split("\n", 1)[0]
    delimiter = max(",;\t|", key=first_line.count)
    reader = csv.DictReader(io.StringIO(text, newline=""), delimiter=delimiter)
    rows = [r for r in reader if any((v or "").strip() for k, v in r.items() if k is not None)]
    return [h for h in (reader.fieldnames or []) if h], rows


def match_columns(headers: list[str], overrides: list[str]) -> dict[str, str]:
    by_key = {key(h): h for h in headers}
    mapping = {}
    for field, names in COLUMNS.items():
        for name in names:
            if key(name) in by_key:
                mapping[field] = by_key[key(name)]
                break
    for item in overrides:
        field, _, header = item.partition("=")
        if field not in COLUMNS or key(header) not in by_key:
            raise SystemExit(f"--map {item!r}: use one of {', '.join(COLUMNS)} = an existing column title")
        mapping[field] = by_key[key(header)]
    return mapping


def parse_date(value: str) -> datetime | None:
    for pattern in ("%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y"):
        try:
            return datetime.strptime(value[:10], pattern).replace(tzinfo=timezone.utc)
        except ValueError:
            continue
    return None


def employees(value: str) -> int | None:
    """'25', '1 200' or '11-50' (the low end is kept)."""
    first = re.match(r"\d+(?:[\s\u00a0\u202f,.]\d{3})*", value)
    return min(int(re.sub(r"\D", "", first.group())), 10_000_000) if first else None


def row_to_lead(row: dict, mapping: dict[str, str], source: str, segment: str | None) -> db.Lead:
    v = {field: (row.get(header) or "").strip() for field, header in mapping.items()}
    first, last = v.get("first_name", ""), v.get("last_name", "")
    person = v.get("full_name") or (f"{first} {last}".strip() if (first and last) else "")
    title = v.get("title", "")
    role = role_from_title(title)
    if role == "unknown" and person and "gerant" in key(mapping.get("full_name", "")):
        role = "gerant"
    contact = {
        "full_name": person, "role": role, "email": v.get("email"),
        # Only Apollo's own check is trusted. Other lists are checked later by the pipeline.
        "email_status": APOLLO_EMAIL_STATUS.get(key(v.get("email_status", "")), "unverified")
        if source == "apollo" else "unverified",
        "linkedin_url": v.get("linkedin_url"), "phone": v.get("contact_phone"),
        "consent_at": parse_date(v.get("consent_at", "")), "consent_source": v.get("consent_source"),
        "whatsapp_opt_in_at": parse_date(v.get("whatsapp_opt_in_at", "")),
    }
    return db.Lead(
        name=v.get("name", ""), source=SOURCES[source], city=v.get("city"), website=v.get("website"),
        phone=v.get("phone") or v.get("contact_phone"), rc_number=v.get("rc_number"),
        ice_number=v.get("ice_number"), raw_category=v.get("raw_category") or None, segment_hint=segment,
        employee_count=employees(v.get("employee_count", "")), source_notes=v.get("source_notes"),
        contacts=[contact])


def main() -> None:
    parser = argparse.ArgumentParser(description="Import a CSV list of companies.")
    parser.add_argument("file", type=Path)
    parser.add_argument("--source", required=True, choices=SOURCES)
    parser.add_argument("--segment", choices=SECTORS, help="tag all rows with a segment (marchespublics: btp)")
    parser.add_argument("--map", action="append", default=[], help='force a column, e.g. --map "name=Raison soc."')
    parser.add_argument("--dry-run", action="store_true", help="show how columns are understood, save nothing")
    args = parser.parse_args()
    setup_logging()
    if not args.file.is_file():
        parser.error(f"file not found: {args.file}")

    headers, rows = read_csv(args.file)
    mapping = match_columns(headers, args.map)
    print("Columns understood:")
    for field, header in mapping.items():
        print(f"  {field:20} <- {header}")
    ignored = [h for h in headers if h not in mapping.values()]
    print(f"Columns ignored: {', '.join(ignored) or 'none'}")
    if "name" not in mapping:
        raise SystemExit('No company name column found. Tell me which one: --map "name=Column title"')
    segment = args.segment or ("btp" if args.source == "marchespublics" else None)
    if args.dry_run:
        for row in rows[:3]:
            print(row_to_lead(row, mapping, args.source, segment))
        print(f"{len(rows)} rows. Nothing was saved (--dry-run).")
        return

    counts = {"new": 0, "updated": 0, "skipped": 0}
    with db.connect() as conn:
        for number, row in enumerate(rows, start=2):
            _, outcome = db.upsert_company(conn, row_to_lead(row, mapping, args.source, segment))
            counts[outcome] += 1
            if outcome == "skipped":
                log.warning("Row %d skipped (no usable company name, or it clashes with another company)", number)
            if number % 200 == 0:
                conn.commit()
    print(f"{counts['new']} new, {counts['updated']} merged into known companies, {counts['skipped']} skipped")


if __name__ == "__main__":
    main()
