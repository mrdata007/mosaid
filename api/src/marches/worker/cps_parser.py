from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from decimal import Decimal

from .award import award_method

from .layout import DoclingLayout, LayoutBackend, Page, vector_pages
from .lots import financial_clauses, lot_estimate, split_lots
from .values import VALUE, fold, ht_centimes, money, number, tax_basis

COLUMNS = {
    "code": r"^(?:n(?:[°ºo.]|\s|umero)*\s*(?:de\s+|du\s+|des\s+)?prix|n[°º]|رقم(?: الثمن| السعر)?)$",
    "description": r"designation|libelle|description|تعيين|بيان الاشغال|بيان الخدمات",
    "unit": r"^(?:unite(?: de mesure)?|u\.?|الوحدة)$",
    "quantity": r"quantite|^qte$|الكمية",
    "price": r"prix\s+unitaire|^p\.?\s*u\.?\b|ثمن الوحدة|السعر الوحدوي",
    "total": r"prix\s+total|montant|^p\.?\s*t\.?\b|الثمن الاجمالي|المبلغ",
}
REQUIRED = {"code", "description", "unit", "quantity"}
SUBTOTAL = re.compile(
    r"^(?:a reporter|report(?:er)?(?:\s|$)|(?:sous[- ]?)?total(?:\s|$)|المجموع|ينقل|المنقول)"
)
ROW_LIKE = re.compile(r"\b(?:ml|m[²³23]|kg|ens|u|forfait)\s+\d", re.I)


def columns(cells):
    result = {}
    for i, cell in enumerate(cells):
        for key, pattern in COLUMNS.items():
            if re.search(pattern, fold(cell)):
                result[key] = i
                break
    return result


def looks_like_bpde(page: Page) -> bool:
    text = fold(page.text)
    return ("designation" in text and ("quantite" in text or "qte" in text)) or (
        "الكمية" in text and "الوحدة" in text
    )


@dataclass
class CPSComplianceSummary:
    cautionProvisoireCentimes: str | None = None
    delaiExecutionDays: int | None = None
    penaliteRetardRatePerDay: str | None = None
    penaliteRetardCap: str | None = None
    qualifications: list[str] = field(default_factory=list)
    certificatesAndSamples: list[str] = field(default_factory=list)
    prixUnitairesPrincipaux: list[str] = field(default_factory=list)
    evidence: list[dict] = field(default_factory=list)


def compliance(pages: list[Page], issues: list[dict]) -> CPSComplianceSummary:
    summary = CPSComplianceSummary()
    scalars: dict[str, set] = {}
    for p in pages:
        text = fold(p.text)

        def capture(key, match, value):
            if match:
                scalars.setdefault(key, set()).add(value)
                summary.evidence.append(
                    {"field": key, "page": p.number, "text": match[0]}
                )

        for m in re.finditer(
            r"(?:caution(?:nement)? provisoire|الضمان الموقت)[^.:;\d]{0,60}[: ]*\s*("
            + VALUE.pattern
            + r")\s*(?:mad|dhs?|dirhams?|درهم)\b",
            text,
        ):
            capture(
                "cautionProvisoireCentimes", m, str(int(money(m[1], as_ht=False) * 100))
            )
        for m in re.finditer(
            r"(?:delai d[' ]execution|مدة التنفيذ)[^.;\d]{0,60}?\(?(\d+)\)?\s*(jours?|semaines?|يوما|يوم|ايام|mois)\b",
            text,
        ):
            if m[2] == "mois":
                issues.append(
                    {
                        "page": p.number,
                        "reason": "calendar_month_deadline",
                        "text": m[0],
                    }
                )
            else:
                capture(
                    "delaiExecutionDays",
                    m,
                    int(m[1]) * (7 if m[2].startswith("semaine") else 1),
                )
        for clause in re.finditer(
            r"(?:penalite.{0,20}retard|غرامة التاخير).{0,220}", text
        ):
            m = re.search(
                r"(\d+(?:[.,]\d+)?)\s*(?:/\s*(\d+)|([‰%])|pour mille)", clause[0]
            )
            if m and m[2] != "0":
                divisor = int(m[2]) if m[2] else 100 if m[3] == "%" else 1000
                if not re.search(r"plafond|plafonne|limite a", clause[0][: m.start()]):
                    capture("penaliteRetardRatePerDay", m, str(number(m[1]) / divisor))
            cap = re.search(
                r"(?:plafon\w*|limite\w*|maximum|exc[eé]der|سقف)[^%\d]{0,65}(\d+(?:[,.]\d+)?)\s*%",
                clause[0],
            )
            if cap:
                capture("penaliteRetardCap", cap, str(number(cap[1]) / 100))
        for line in p.text.splitlines():
            plain = fold(line)
            if (
                re.search(r"secteur|class(?:ification|e)\b|قطاع|صنف", plain)
                and line not in summary.qualifications
            ):
                summary.qualifications.append(line.strip())
            if re.search(
                r"certificat|attestation|echantillon|شهادة|عينات", plain
            ) and not re.search(r"non exige|aucun|sans objet|غير مطلوب", plain):
                if line not in summary.certificatesAndSamples:
                    summary.certificatesAndSamples.append(line.strip())
            principal = re.search(
                r"prix unitaires? princip(?:aux|al).*?(?:[:=]|n[°º])\s*(.+)", plain
            )
            if principal:
                for code in re.findall(
                    r"(?<!\w)(?:[a-z]{1,4}[-.])?\d+(?:[.-]\d+)*(?!\w)",
                    principal[1],
                    re.I,
                ):
                    if code.upper() not in summary.prixUnitairesPrincipaux:
                        summary.prixUnitairesPrincipaux.append(code.upper())
    for key, values in scalars.items():
        if len(values) == 1:
            setattr(summary, key, next(iter(values)))
        else:
            issues.append({"reason": "conflicting_compliance_values", "field": key})
    return summary


def parse_cps(
    raw: bytes,
    backend: LayoutBackend | None = None,
    vat_rate: Decimal | None = None,
    declared_method=None,
):
    pages = vector_pages(raw)
    fallback, expected_tables = [], set()
    previous_width, previous_page = 0, 0
    for page in pages:
        header = next(
            (
                row
                for table in page.tables
                for row in table[:3]
                if REQUIRED <= columns(row.cells).keys()
            ),
            None,
        )
        continuation = previous_page == page.number - 1 and bool(
            previous_width and ROW_LIKE.search(page.text)
        )
        if header or looks_like_bpde(page) or continuation:
            expected_tables.add(page.number)
        grid = any(
            table and len(table[0].cells) == previous_width for table in page.tables
        )
        if (
            page.scanned
            or page.number in expected_tables
            and not (header or continuation and grid)
        ):
            fallback.append(page.number)
        if header:
            previous_width = len(header.cells)
        if page.number in expected_tables:
            previous_page = page.number
    issues: list[dict] = []
    geometry = [
        {"page": p.number, "widthPt": p.width, "heightPt": p.height} for p in pages
    ]
    if fallback:
        rebuilt = {
            p.number: p for p in (backend or DoclingLayout()).extract(raw, fallback)
        }
        for i in fallback:
            if i not in rebuilt or not (rebuilt[i].text.strip() or rebuilt[i].tables):
                issues.append({"page": i, "reason": "unreadable_layout"})
            elif (
                i in expected_tables
                or looks_like_bpde(rebuilt[i])
                or ROW_LIKE.search(rebuilt[i].text)
            ) and not rebuilt[i].tables:
                issues.append({"page": i, "reason": "unreadable_table"})
            if i in rebuilt:
                pages[i - 1] = rebuilt[i]
    groups, common, split_issues = split_lots(pages)
    issues.extend(split_issues)
    if common and any(
        looks_like_bpde(p)
        or p.tables
        and any(
            REQUIRED <= columns(r.cells).keys() for table in p.tables for r in table
        )
        for p in common
    ):
        issues.append({"reason": "price_lines_without_lot"})
    lots = []
    for lot_no, sections in groups.items():
        local_issues = []
        local_expected = {
            p.number
            for p in sections
            if p.number in expected_tables
            and (len(groups) == 1 or looks_like_bpde(p) or p.tables)
        }
        lines = price_lines(sections, local_expected, vat_rate, local_issues)
        clauses, values = financial_clauses(common, groups, lot_no, local_issues)
        summary = compliance(clauses, local_issues)
        estimate = lot_estimate(values, vat_rate, local_issues)
        method = award_method(
            "\n".join(p.text for p in [*common, *sections]), declared_method
        )
        if method != "reference_price":
            local_issues.append(
                {"reason": "award_method_requires_review", "method": method}
            )
        for line in lines:
            line["lotNo"] = lot_no
            line["principalUnitPrice"] = (
                line["priceNo"].upper() in summary.prixUnitairesPrincipaux
            )
        lots.append(
            {
                "lotNo": lot_no,
                "estimateHtCentimes": estimate,
                "lines": lines,
                "compliance": vars(summary),
                "awardMethod": method,
                "issues": local_issues,
            }
        )
    result = {
        "sha256": hashlib.sha256(raw).hexdigest(),
        "pages": geometry,
        "lots": lots,
        "coordinates": {
            "pageBase": 1,
            "origin": "top-left",
            "unit": "pt",
            "box": "xyxy",
            "view": "rotated-cropbox",
        },
        "documentIssues": issues,
    }
    if len(lots) == 1:
        return {**result, **lots[0], "issues": [*issues, *lots[0]["issues"]]}
    return {
        **result,
        "lines": [],
        "compliance": None,
        "awardMethod": None,
        "issues": [
            *issues,
            *[dict(i, lotNo=l["lotNo"]) for l in lots for i in l["issues"]],
        ],
    }


def price_lines(pages, expected_tables, vat_rate, issues):
    lines, seen = [], set()
    header, labels, width, previous_page = {}, (), 0, 0
    for page in pages:
        page_read = False
        for table in page.tables:
            if not table:
                continue
            first = columns(table[0].cells)
            if not REQUIRED <= first.keys() and (
                len(table[0].cells) != width or page.number != previous_page + 1
            ):
                header = {}
            for row in table:
                cells = row.cells
                candidate = columns(cells)
                if REQUIRED <= candidate.keys():
                    header, labels, width = candidate, cells, len(cells)
                    previous_page = page.number
                    continue
                if not header or len(cells) != width or not any(cells):
                    continue
                val = {k: cells[i].strip() for k, i in header.items()}
                if SUBTOTAL.match(fold(val["description"])) or SUBTOTAL.match(
                    fold(val["code"])
                ):
                    page_read = True
                    continue
                source = {
                    "page": page.number,
                    "bbox": list(row.box) if row.box else None,
                }
                if not row.box or row.box[0] >= row.box[2] or row.box[1] >= row.box[3]:
                    issues.append({**source, "reason": "missing_row_bounds"})
                    continue
                if (
                    not any(val[k] for k in ("code", "unit", "quantity"))
                    and val["description"]
                    and lines
                ):
                    lines[-1]["designation"] += " " + val["description"]
                    lines[-1]["sources"].append(source)
                    page_read, previous_page = True, page.number
                    continue
                if (
                    not val["description"]
                    or not val["code"]
                    or not val["unit"]
                    or not val["quantity"]
                ):
                    issues.append({**source, "reason": "incomplete_price_line"})
                    continue
                try:
                    qty = number(val["quantity"])
                    if not 0 < qty <= 99_999_999_999 or qty != qty.quantize(
                        Decimal(".001")
                    ):
                        raise ValueError("invalid_quantity")

                    def price(key):
                        if key not in val or val[key] in ("", "-", "—"):
                            return None
                        return ht_centimes(
                            val[key], tax_basis(labels[header[key]]), vat_rate
                        )

                    unit_price, total = price("price"), price("total")
                except (ValueError, ArithmeticError) as exc:
                    issues.append({**source, "reason": str(exc)})
                    continue
                if val["code"] in seen:
                    issues.append(
                        {
                            **source,
                            "reason": "duplicate_price_code",
                            "code": val["code"],
                        }
                    )
                seen.add(val["code"])
                lines.append(
                    {
                        "priceNo": val["code"],
                        "designation": val["description"],
                        "unit": val["unit"],
                        "quantity": format(qty, "f"),
                        "printedUnitHtCentimes": unit_price,
                        "printedTotalHtCentimes": total,
                        "sources": [source],
                    }
                )
                page_read, previous_page = True, page.number
        if (page.number in expected_tables or looks_like_bpde(page)) and not page_read:
            issues.append({"page": page.number, "reason": "missing_bpde_table"})
    if not lines:
        issues.append({"reason": "no_price_lines"})
    return lines
