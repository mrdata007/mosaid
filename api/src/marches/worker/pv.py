"""Decode a PV independently of the portal session and the database."""

from __future__ import annotations

import re
from datetime import date, datetime
from decimal import Decimal

from bs4 import BeautifulSoup

from .award import award_method
from .layout import DoclingLayout, LayoutBackend, vector_pages
from .values import fold, ht_centimes, tax_basis

FIELDS = {
    "name": r"concurrent|soumissionnaire|entreprise|raison sociale|المتنافس",
    "before": r"avant|initial|acte d'engagement|قبل التصحيح",
    "after": r"apres|corrig|rectifi|بعد التصحيح",
    "status": r"statut|decision|motif|admissibilite|الحالة",
    "local": r"installe|etabli|etablissement|domicil|pays|المغرب",
    "winner": r"attributaire|adjudicataire|gagnant|الفايز",
    "lot": r"\blot\b|الحصة",
}


def status_of(text):
    s = fold(text).replace("_", " ")
    if "anormalement bas" in s or "منخفض" in s:
        return "ECARTEE_ANORMALEMENT_BASSE"
    if "excessi" in s or "مفرط" in s:
        return "ECARTEE_EXCESSIVE"
    if ("technique" in s or "تقنيا" in s) and re.search(r"ecart|elim|rejet|مقص", s):
        return "ECARTEE_TECHNIQUE"
    if re.search(
        r"\b(retenu[e]?s?|admis(?:e|es)?|admissible|attributaire)\b|مقبول", s
    ) and not re.search(r"\bnon\b|ecart", s):
        return "RETENUE"
    return None


def flag(value, *, location=False):
    s = fold(value).strip(" .")
    if s in ("", "-", "—", "non precise", "غير محدد"):
        return None
    if s in ("non", "no", "false", "0", "لا", "etranger", "non installe au maroc"):
        return False
    if s in (
        "oui",
        "yes",
        "true",
        "1",
        "x",
        "نعم",
        "attributaire",
        "maroc",
        "ma",
        "المغرب",
        "installe au maroc",
    ):
        return True
    if location:
        return None
    raise ValueError("unknown_winner_indicator")


def html_tables(raw, encoding=None):
    if encoding not in (None, "utf-8", "windows-1252"):
        raise ValueError("unsupported_html_encoding")
    if not encoding:
        declared = re.search(
            rb"""<meta\b[^>]*?charset\s*=\s*["']?\s*([\w.-]+)""", raw[:4096], re.I
        )
        if declared and declared[1].lower() in (
            b"iso-8859-1",
            b"windows-1252",
            b"latin1",
        ):
            encoding = "windows-1252"
    try:
        html = raw.decode(encoding or "utf-8-sig")
    except UnicodeDecodeError:
        html = raw.decode("windows-1252")
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style"]):
        tag.decompose()
    tables = []
    for table in soup.find_all("table"):
        heading = table.find("caption") or table.find_previous(
            ["h1", "h2", "h3", "h4", "legend", "strong"]
        )
        rows = []
        for tr in table.find_all("tr"):
            if tr.find_parent("table") is table:
                rows.append(
                    tuple(
                        c.get_text(" ", strip=True)
                        for c in tr.find_all(["th", "td"], recursive=False)
                    )
                )
        tables.append((heading.get_text(" ", strip=True) if heading else "", rows))
    return soup.get_text("\n", strip=True), tables


def pdf_tables(raw, backend):
    pages = vector_pages(raw)
    missing = [
        p.number
        for p in pages
        if p.scanned
        or not p.tables
        and re.search(r"concurrent|soumissionnaire|rectification", p.text, re.I)
    ]
    if missing:
        recovered = {
            p.number: p for p in (backend or DoclingLayout()).extract(raw, missing)
        }
        for n in missing:
            if n not in recovered or (
                not recovered[n].tables
                and (
                    not recovered[n].text.strip()
                    or re.search(
                        r"concurrent|soumissionnaire|rectification|المتنافس",
                        recovered[n].text,
                        re.I,
                    )
                )
            ):
                raise ValueError("unreadable_pv_page")
            pages[n - 1] = recovered[n]
    tables = []
    for page in pages:
        for table in page.tables:
            header = table[0].cells if table else ()
            line = next(
                (
                    i
                    for i, t in enumerate(page.text.splitlines())
                    if header and fold(header[0]) in fold(t)
                ),
                0,
            )
            heading = " ".join(page.text.splitlines()[max(0, line - 2) : line])
            tables.append((heading, [r.cells for r in table]))
    return "\n".join(p.text for p in pages), tables


def parse_pv(raw: bytes, supplied: dict, backend: LayoutBackend | None = None):
    is_pdf = raw.startswith(b"%PDF-")
    text, tables = (
        pdf_tables(raw, backend)
        if is_pdf
        else html_tables(raw, supplied.get("encoding"))
    )
    context = dict(supplied)
    method = award_method(text, context.get("awardMethod"))
    labels = {
        "buyer": r"(?:ma[iî]tre d['’ ]ouvrage|صاحب المشروع)",
        "region": r"(?:code r[ée]gion|r[ée]gion|الجهة)",
        "category": r"(?:cat[ée]gorie|nature(?: des prestations)?|الصنف)",
        "openingDate": r"(?:date d['’ ]ouverture(?: des plis)?|تاريخ فتح الأظرفة)",
    }
    for key, label in labels.items():
        if not context.get(key):
            match = re.search(label + r"\s*[:：]\s*([^\n;]{1,300})", text, re.I)
            if match:
                context[key] = match[1].strip()
    if context.get("category"):
        category = fold(context["category"])
        context["category"] = {
            "اشغال": "travaux",
            "الاشغال": "travaux",
            "توريدات": "fournitures",
            "التوريدات": "fournitures",
            "خدمات": "services",
            "الخدمات": "services",
        }.get(category, category)
    if context.get("openingDate"):
        day = context["openingDate"]
        context["openingDate"] = (
            datetime.strptime(day, "%d/%m/%Y").date()
            if "/" in day
            else date.fromisoformat(day)
        ).isoformat()
    rate = (
        Decimal(context["vatRateBp"]) / 10000
        if context.get("vatRateBp") is not None
        else None
    )

    estimates = {}
    for m in re.finditer(
        r"(?:estimation|estime|التكلفة التقديرية|المبلغ التقديري)[^:;\n]{0,65}:\s*"
        r"([0-9٠-٩۰-۹][\d .,\u00a0\u202f\u066b\u066c]*(?:\s*(?:MAD|DHS?|TTC|HT|درهم|دون احتساب الرسوم|مع احتساب الرسوم))*)",
        text,
        re.I,
    ):
        lot_match = re.search(r"\blot\s*(?:n[°o]\s*)?(\d+)", m[0], re.I)
        basis = tax_basis(m[0].split(":")[0])
        estimates[int(lot_match[1]) if lot_match else 0] = ht_centimes(
            m[1], basis, rate, context.get("amountBasis")
        )
    if context.get("estimateHt"):
        supplied_estimate = ht_centimes(context["estimateHt"], "HT")
        if 0 in estimates and estimates[0] != supplied_estimate:
            raise ValueError("conflicting_estimate")
        estimates[0] = supplied_estimate
    lots: dict[int, dict] = {}
    current_cols, current_header, current_no = {}, (), 1
    for heading, rows in tables:
        section_match = re.search(r"\blot\s*(?:n[°o]\s*)?(\d+)", fold(heading))
        if section_match:
            current_no = int(section_match[1])
        columns, header = {}, ()
        for idx, cells in enumerate(rows):
            if not cells or not any(cells):
                continue
            normalized = [fold(c) for c in cells]
            detected = {}
            for key, pattern in FIELDS.items():
                for i, c in enumerate(normalized):
                    if re.search(pattern, c) and not (
                        key == "after" and re.search(FIELDS["before"], c)
                    ):
                        detected[key] = i
                        break
            if "name" in detected and (
                {"before", "after", "status", "winner"} & detected.keys()
                or status_of(heading)
            ):
                if not ({"before", "after"} & detected.keys()):
                    for i, c in enumerate(normalized):
                        if "montant" in c or "offre financiere" in c:
                            detected["before"] = i
                columns, header = detected, cells
                current_cols, current_header = columns, header
                continue
            if (
                not columns
                and is_pdf
                and idx == 0
                and len(cells) == len(current_header)
                and not detected
            ):
                columns, header = current_cols, current_header
            if not columns:
                continue
            if len(cells) != len(header):
                raise ValueError("incomplete_pv_row")

            def get(key):
                return cells[columns[key]].strip() if key in columns else ""

            name = get("name")
            if fold(name) in ("total", "neant", "aucun", "-"):
                continue
            if not name:
                raise ValueError("missing_competitor_name")
            selected = status_of(get("status") or heading)
            explicit_winner = flag(get("winner"))
            if not selected and explicit_winner is True:
                selected = "RETENUE"
            if not selected:
                raise ValueError("unknown_bid_status")
            lot_text = get("lot")
            num = (
                int(re.fullmatch(r"(?:lot\s*)?(\d{1,3})", lot_text, re.I)[1])
                if re.fullmatch(r"(?:lot\s*)?(\d{1,3})", lot_text, re.I)
                else current_no
            )
            if lot_text and not re.fullmatch(r"(?:lot\s*)?\d{1,3}", lot_text, re.I):
                raise ValueError("invalid_pv_lot")

            def amount(key):
                v = get(key)
                if fold(v) in (
                    "",
                    "-",
                    "—",
                    "neant",
                    "sans correction",
                    "sans rectification",
                ):
                    return None
                return ht_centimes(
                    v, tax_basis(header[columns[key]]), rate, context.get("amountBasis")
                )

            values = {
                "competitorName": name,
                "status": selected,
                "establishedInMorocco": flag(get("local"), location=True),
                "beforeHtCentimes": amount("before"),
                "afterHtCentimes": amount("after"),
                "officialWinner": explicit_winner is True
                or "attributaire" in fold(get("status") or heading),
            }
            lot = lots.setdefault(num, {})
            ident = fold(name)
            if ident in lot:
                old = lot[ident]
                for k, v in values.items():
                    if k == "officialWinner":
                        old[k] |= v
                    elif k != "competitorName" and v is not None:
                        if old[k] is not None and old[k] != v:
                            raise ValueError("conflicting_pv_rows")
                        old[k] = v
            else:
                lot[ident] = values
    if not lots:
        raise ValueError("no_pv_bid_table")
    if any(not context.get(k) for k in (*labels, "ref", "org")) or context[
        "category"
    ] not in (
        "travaux",
        "fournitures",
        "services",
    ):
        raise ValueError("missing_pv_metadata")
    results = []
    for num, competitors in sorted(lots.items()):
        estimate = estimates.get(num) or (estimates.get(0) if len(lots) == 1 else None)
        if not estimate or int(estimate) <= 0:
            raise ValueError("missing_lot_estimate_ht")
        if len(lots) == 1:
            for match in re.finditer(
                r"(?:attributaire|concurrent retenu pour l.attribution)\s*:\s*([^\n;]+)",
                text,
                re.I,
            ):
                name = fold(match[1])
                if name not in competitors:
                    raise ValueError("unidentified_official_winner")
                competitors[name]["officialWinner"] = True
        for b in competitors.values():
            if (
                b["status"] == "RETENUE"
                and int(b["afterHtCentimes"] or b["beforeHtCentimes"] or 0) <= 0
            ):
                raise ValueError("retained_bid_missing_amount")
        results.append(
            {
                "lotNo": num,
                "estimateHtCentimes": estimate,
                "awardMethod": method,
                "bids": list(competitors.values()),
            }
        )
    context["mediaType"] = "application/pdf" if is_pdf else "text/html"
    return {"meta": context, "lots": results}
