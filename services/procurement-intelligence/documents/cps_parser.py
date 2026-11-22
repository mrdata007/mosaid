"""Read BPDE line items and the CPS clauses relevant to costing a tender."""

import re
from typing import Literal

from pydantic import Field

from documents.reader import (
    CASH_PATTERN,
    CURRENCY,
    NUMERIC,
    Document,
    Page,
    clean,
    fold,
    french_decimal,
    mad,
)
from erp_core.types import Amount, Model, Number, Price, Quantity, TvaPercent


class BPDELine(Model):
    code: str = Field(min_length=1)
    designation: str = Field(min_length=1)
    unit: str = Field(min_length=1)
    quantity: Quantity
    reference_unit_price: Price | None = None
    tva_rate: TvaPercent | None = None
    page: int


class DelayPenalty(Model):
    value: Number
    unit: Literal["PERCENT", "PER_MILLE", "MAD"]
    period: Literal["DAY", "UNSPECIFIED"]
    cap_percent: Number | None = None
    page: int
    clause: str


class Classification(Model):
    sector: str | None = None
    qualification: str | None = None
    classe: str | None = None
    evidence: str


class CPS(Model):
    caution_provisoire: Amount | None
    delay_penalties: tuple[DelayPenalty, ...]
    required_classifications: tuple[Classification, ...]
    lines: tuple[BPDELine, ...]
    cps_sha256: str
    bpde_sha256: str


def _headers(cells):
    fields = {}
    for i, cell in enumerate(cells):
        s = clean(fold(cell)).replace(".", "")
        if re.search(r"designation|libelle|description|nature des (?:prix|prestations)", s):
            fields["designation"] = i
        elif re.search(r"quantit|^qt[eé]?\b", s):
            fields["quantity"] = i
        elif re.search(r"^unit[eé]?\b|^u(?:dm)?$|^un\b", s):
            fields["unit"] = i
        elif re.search(r"^(?:n[°ºo]?|code|article|poste|numero|ref)(?:\W|$)", s):
            fields["code"] = i
        elif "tva" in s and not re.search(r"montant|total", s):
            fields["tva_rate"] = i
        elif (
            re.search(r"\bpu\b|prix unitaire|prix de reference", s) and "ttc" not in s and "lettres" not in s
        ):
            fields["reference_unit_price"] = i
    return fields if {"code", "designation", "quantity", "unit"} <= fields.keys() else {}


def _layout_tables(page: Page):
    rows = [tuple(clean(c) for c in re.split(r"\s{2,}|\s*\|\s*", line.strip())) for line in page.lines]
    return (rows,)


def _optional_number(cell):
    return "" if re.fullmatch(r"[\s._–—-]*", cell) else cell


def _skip_row(cells):
    return any(
        re.match(
            r"^(?:a reporter|reports?\b|total\b|totaux\b|sous[- ]total|montant (?:ht|ttc|de la tva)|"
            r"bordereau des prix|page \d+\b|arrete le present|recapitulati)",
            fold(cell),
        )
        for cell in cells
    )


def extract_bpde(doc: Document) -> tuple[BPDELine, ...]:
    items, seen, columns = [], set(), {}
    for page_number, page in enumerate(doc.pages, 1):
        for table in page.tables or _layout_tables(page):
            if not table:
                continue
            # An unrelated ruled table starts a new layout. A later page may
            # continue the BPDE without repeating its header.
            first = table[0]
            if page.tables and not _headers(first) and not any(_headers(r) for r in table[:4]):
                if (
                    not columns
                    or len(first) <= max(columns.values())
                    or not (
                        re.match(r"^[A-Za-z]*[.\s-]*\d", first[columns["code"]])
                        or not first[columns["code"]]
                        or _skip_row(first)
                    )
                ):
                    continue
            for row in table:
                if header := _headers(row):
                    columns = header
                    continue
                if not columns or not any(row) or _skip_row(row):
                    continue
                cells = {key: clean(row[i]) if i < len(row) else "" for key, i in columns.items()}
                code, name, qty, unit = (cells[key] for key in ("code", "designation", "quantity", "unit"))
                if not code and name and not qty and items:
                    items[-1] = items[-1].model_copy(
                        update={"designation": clean(items[-1].designation + " " + name)}
                    )
                    continue
                if not (code and name and (qty or unit)):
                    continue
                if code in seen:
                    raise ValueError(f"Duplicate BPDE code {code!r} on page {page_number}")
                price = _optional_number(cells.get("reference_unit_price", ""))
                rate = _optional_number(cells.get("tva_rate", "")).rstrip("%").strip()
                try:
                    item = BPDELine(
                        code=code,
                        designation=name,
                        unit=unit,
                        quantity=french_decimal(qty),
                        reference_unit_price=mad(price) if price else None,
                        tva_rate=(0 if fold(rate).startswith("exonere") else french_decimal(rate))
                        if rate
                        else None,
                        page=page_number,
                    )
                except ValueError as exc:
                    raise ValueError(f"Invalid BPDE line {code!r} on page {page_number}: {exc}") from exc
                items.append(item)
                seen.add(code)
    if not items:
        raise ValueError("No BPDE items found with code, designation, unit and quantity")
    return tuple(items)


def _classifications(page):
    found = []
    for table in page.tables:
        columns = {}
        for row in table:
            names = {
                key: i
                for i, cell in enumerate(row)
                for key, token in (
                    ("sector", "secteur"),
                    ("qualification", "qualification"),
                    ("classe", "classe"),
                )
                if fold(cell).strip().startswith(token)
            }
            if len(names) >= 2:
                columns = names
            elif columns and max(columns.values()) < len(row) and not _skip_row(row):
                found.append(
                    Classification(
                        **{key: row[i] or None for key, i in columns.items()}, evidence=" | ".join(row)
                    )
                )
    for line in page.lines:
        text = clean(line)
        normalized = fold(text)
        if not re.search(r"secteur|qualification|class(?:e|ification)", normalized):
            continue
        fields = {}
        for key, term, code in (
            ("sector", "secteur", r"[a-z]\d*|\d+"),
            ("qualification", "qualification", r"[a-z]\s*[.-]\s*\d+(?:[.-]\d+)*|[a-z]\d+|\d+(?:\.\d+)*"),
            ("classe", "classe", r"\d+|[ivx]+"),
        ):
            match = re.search(
                rf"\b{term}(?:\s+(?:exigee?|minimale?|requise?))?\s*[:|=]?\s*({code})\b", normalized
            )
            if match:
                fields[key] = match[1].replace(" ", "").upper()
        if fields:
            found.append(Classification(**fields, evidence=text))
        elif re.match(r"classifications? (?:requises?|exigees?)\s*[:|]\s*\S", normalized):
            found.append(Classification(evidence=text))
    return found


def _clause(lines, index):
    parts = [clean(lines[index])]
    for line in lines[index + 1 : index + 6]:
        if re.match(
            r"^(?:article\b|[-–]?\s*(?:caution|penalite|classificati|bordereau|secteur)|n[°º]\s*(?:\||designation)|objet\s*:)",
            fold(clean(line)),
        ):
            break
        parts.append(clean(line))
    return " ".join(parts)


def parse_cps(cps: Document, bpde: Document | None = None) -> CPS:
    guarantee, penalties, classes = None, [], []
    all_lines, offset = cps.lines, 0
    for number, page in enumerate(cps.pages, 1):
        classes.extend(_classifications(page))
        for i, raw in enumerate(page.lines):
            s = fold(clean(raw))
            if re.search(r"caution(?:nement)? provisoire", s):
                clause = _clause(all_lines, offset + i)
                amount = CASH_PATTERN.search(clause) or re.search(rf"[:|]\s*({NUMERIC})(?:\s|$)", clause)
                if amount:
                    value = mad(amount[1])
                    if guarantee is not None and value != guarantee:
                        raise ValueError(
                            "Multiple provisional securities in CPS; supply the selected lot's document"
                        )
                    guarantee = value
                elif re.search(r"neant|non exige|dispense", fold(clause)):
                    guarantee = mad("0")
            if not re.search(r"penalite.{0,32}retard|retard.{0,25}penalite", s):
                continue
            clause = _clause(all_lines, offset + i)
            normalized = fold(clause)
            cap = re.search(
                r"(?:plafond|plafonne|limite|depasser|exceder)[^%]{0,65}?(\d+(?:[.,]\d+)?)\s*%", normalized
            )
            # A cap alone is not the periodic penalty.
            formula = normalized[: cap.start()] if cap else normalized
            rate = re.search(rf"({NUMERIC})\s*(‰|%|pour mille|/\s*1[ .]?000\b|{CURRENCY}\b)", formula, re.I)
            if rate:
                unit = (
                    "PERCENT"
                    if rate[2] == "%"
                    else "MAD"
                    if re.fullmatch(CURRENCY, rate[2], re.I)
                    else "PER_MILLE"
                )
                penalty = DelayPenalty(
                    value=french_decimal(rate[1]),
                    unit=unit,
                    period="DAY" if "jour" in normalized else "UNSPECIFIED",
                    cap_percent=french_decimal(cap[1]) if cap else None,
                    page=number,
                    clause=clause,
                )
                if penalty not in penalties:
                    penalties.append(penalty)
        offset += len(page.lines)
    bpde = bpde or cps
    return CPS(
        caution_provisoire=guarantee,
        delay_penalties=tuple(penalties),
        required_classifications=tuple(dict.fromkeys(classes)),
        lines=extract_bpde(bpde),
        cps_sha256=cps.digest,
        bpde_sha256=bpde.digest,
    )
