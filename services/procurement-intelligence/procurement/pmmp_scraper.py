"""PMMP consultation identities, public document ingestion and PV award reconciliation."""

import re
from datetime import date
from typing import Literal
from urllib.parse import parse_qs, urlencode, urljoin, urlsplit

import httpx
from pydantic import AliasChoices, Field, field_validator

from documents.reader import (
    CASH_PATTERN,
    CURRENCY,
    MAX_BYTES,
    NUMERIC,
    Document,
    clean,
    fold,
    mad,
    read_document,
)
from erp_core.profiles import CURRENT, Category, ProcurementRegimeConfig
from erp_core.types import Audit, Model, Price, audit, exact, exact_arithmetic
from procurement.bid_optimizer import ART_44, ART_44C, rank_retained_bids

PORTAL = "https://www.marchespublics.gov.ma/index.php"
DETAIL = "entreprise.EntrepriseDetailsConsultation"
LOT = re.compile(r"(?:\blot|الحصة)\s*(?:(?:n\s*[°ºo.]?|رقم)\s*)?(\d+)\b", re.I)
OFFER_ROW = re.compile(
    rf"^(.+?)\s+(?:\|\s*)?({NUMERIC})(?:\s*{CURRENCY})?\s*(?:T\.?T\.?C\.?|H\.?T\.?|TVA COMPRISE|toutes taxes comprises)?$",
    re.I,
)
REF = re.compile(r"(?:n[°º]\s*|r[ée]f[ée]rence\s*[:|]\s*)([\w.-]+(?:/[\w.-]+)+)", re.I)
MONTHS = "janvier fevrier mars avril mai juin juillet aout septembre octobre novembre decembre".split()


def _portal_url(url):
    parts = urlsplit(url)
    if (
        parts.scheme != "https"
        or parts.hostname not in {"marchespublics.gov.ma", "www.marchespublics.gov.ma"}
        or parts.username
        or parts.password
        or parts.port not in (None, 443)
    ):
        raise ValueError("Expected a public HTTPS marchespublics.gov.ma URL")
    return parts


class ConsultationKey(Model):
    ref_consultation: str = Field(
        pattern=r"^[0-9]{1,20}$", validation_alias=AliasChoices("ref_consultation", "refConsultation")
    )
    org_acronyme: str = Field(
        pattern=r"^[a-z0-9_-]{1,64}$", validation_alias=AliasChoices("org_acronyme", "orgAcronyme")
    )

    @field_validator("org_acronyme", mode="before")
    @classmethod
    def normalize_org(cls, value):
        return value.strip().lower() if isinstance(value, str) else value

    @property
    def canonical_url(self) -> str:
        return (
            PORTAL
            + "?"
            + urlencode(
                dict(page=DETAIL, refConsultation=self.ref_consultation, orgAcronyme=self.org_acronyme)
            )
        )

    @classmethod
    def from_url(cls, url: str):
        parts = _portal_url(url)
        query = parse_qs(parts.query, keep_blank_values=True)
        if parts.path.rstrip("/") not in ("", "/index.php") or query.get("page") != [DETAIL]:
            raise ValueError("Expected a PMMP consultation details URL")
        if any(len(query.get(key, [])) != 1 for key in ("refConsultation", "orgAcronyme")):
            raise ValueError("Consultation URL requires one refConsultation and one orgAcronyme")
        return cls(ref_consultation=query["refConsultation"][0], org_acronyme=query["orgAcronyme"][0])


class PortalUnavailable(ValueError):
    pass


def fetch_document(url: str, client: httpx.Client) -> Document:
    """Follow only same-portal redirects and bound decoded response bytes."""
    for _ in range(4):
        _portal_url(url)
        try:
            with client.stream("GET", url, follow_redirects=False) as response:
                if response.is_redirect and response.headers.get("location"):
                    url = urljoin(url, response.headers["location"])
                    continue
                response.raise_for_status()
                buf = bytearray()
                for chunk in response.iter_bytes(65536):
                    if len(buf) + len(chunk) > MAX_BYTES:
                        raise ValueError("Portal document exceeds 12 MiB")
                    buf.extend(chunk)
            return read_document(bytes(buf))
        except httpx.HTTPError as exc:
            raise PortalUnavailable(
                "PMMP download failed; provide the archived notice and PV documents"
            ) from exc
    raise PortalUnavailable("PMMP returned too many redirects")


def pv_link(notice: Document, base_url: str) -> str:
    key = ConsultationKey.from_url(base_url)
    attachments, labeled = set(), set()
    for label, href in notice.links:
        url = urljoin(base_url, href)
        try:
            query = parse_qs(_portal_url(url).query, keep_blank_values=True)
        except ValueError:
            continue
        if query.get("page") == ["entreprise.EntrepriseDownloadAvisJAL"]:
            ids = query.get("idAvis", [])
            if not (
                len(ids) == 1
                and re.fullmatch(r"[1-9]\d*", ids[0])
                and query.get("refConsultation") == [key.ref_consultation]
                and query.get("orgAcronyme") == [key.org_acronyme]
            ):
                continue
            if "avis complementaire" in fold(label) or re.search(r"\bpv\b|proces.verbal", fold(label)):
                attachments.add(url)
        elif re.search(r"\b(pv|proces.verbal)\b", fold(label + " " + href)):
            if "search" not in query.get("page", [""])[0].lower():
                labeled.add(url)
    links = attachments or labeled
    if len(links) != 1:
        raise ValueError("Provide pv_url or an archived PV when the notice has no unique PV link")
    return links.pop()


class Notice(Model):
    reference: str | None = None
    category: Category | None = None
    region: str | None = None
    estimate: Price | None = None
    basis: Literal["HT", "TTC"] | None = None


def _label(lines, pattern):
    for i, line in enumerate(lines):
        match = re.match(pattern + r"\s*(?:[:|]+\s*|$)", fold(line))
        if match:
            # Split on a separator in the original so accents/case are preserved.
            parts = re.split(r"\s*[:|]+\s*", line, maxsplit=1)
            return (
                clean(parts[1])
                if len(parts) > 1 and clean(parts[1])
                else (clean(lines[i + 1]) if i + 1 < len(lines) else None)
            )
    return None


def _basis(label):
    label = fold(label).replace(".", "")
    if re.search(r"\bttc\b|toutes taxes comprises|tva comprise|مع احتساب الرسوم", label):
        return "TTC"
    if re.search(r"\bht\b|hors taxes|دون احتساب الرسوم", label):
        return "HT"
    return None


def _tabular_estimate(doc, lot):
    for page in doc.pages:
        for table in page.tables:
            for i, row in enumerate(table):
                headers = [fold(cell) for cell in row]
                lot_col = next((j for j, h in enumerate(headers) if re.search(r"\blot\b", h)), None)
                amount_col = next((j for j, h in enumerate(headers) if "estimati" in h), None)
                if lot_col is None or amount_col is None:
                    continue
                for data in table[i + 1 :]:
                    if max(lot_col, amount_col) >= len(data):
                        continue
                    number = re.search(r"\d+", data[lot_col])
                    if number and str(int(number[0])) == lot:
                        raw = data[amount_col]
                        return mad(re.sub(r"\s*(?:T\.?T\.?C\.?|H\.?T\.?)$", "", raw, flags=re.I)), _basis(
                            row[amount_col] + " " + raw
                        )
                return None, None
    return None


def parse_notice(doc: Document, lot: str = "1") -> Notice:
    lines = [clean(line) for line in doc.lines]
    entire = " ".join(lines)
    ref = REF.search(entire)
    category = _label(lines, r"(?:categorie(?: principale)?|nature des prestations)")
    # Commission close-out boilerplate mentions "travaux" even in a supply PV.
    catalog = fold(category or " ".join(lines[:22])).replace("travaux de la commission", "")
    kind = next(
        (
            name
            for name, term in (
                ("TRAVAUX", r"\btravaux\b"),
                ("FOURNITURES", r"\b(fournitures|acquisition)\b"),
                ("SERVICES", r"\bservices?\b"),
            )
            if re.search(term, catalog)
        ),
        None,
    )
    tabular = _tabular_estimate(doc, lot)
    estimate, basis = tabular or (None, None)
    for i, line in enumerate(lines if tabular is None else ()):
        if not re.search(r"\bestimation\b|montant estimatif", fold(line)):
            continue
        selected, active_lot = [], None
        for j, following in enumerate(lines[i : i + 24]):
            normalized = fold(following)
            if j and re.search(
                r"caution|garantie|date limite|contenu,|classification|penalite|^objet\s*:", normalized
            ):
                break
            if match := LOT.search(normalized):
                active_lot = str(int(match[1]))
            if active_lot is None or active_lot == lot:
                selected.append(following)
        section = " ".join(selected)
        # A notice can put Dhs/TTC before the value in its label.
        cash = CASH_PATTERN.search(section)
        label_value = re.search(rf"[:|]\s*({NUMERIC})(?=\s|$)", section)
        match = cash or label_value
        if match:
            estimate = mad(match[1])
            basis = _basis(section)
            break
    return Notice(
        reference=ref[1] if ref else _label(lines, r"reference"),
        category=kind,
        region=_label(lines, r"(?:region(?: d'execution)?|lieu(?:x)? d'execution)"),
        estimate=estimate,
        basis=basis,
    )


class PVOffer(Model):
    bidder: str
    amount: Price
    disposition: Literal["ADMITTED", "EXCLUDED", "UNIT_PRICE_REJECTION"] = "ADMITTED"


class PVFlag(Model):
    rule: Literal["ART_147_NATIONAL_PREFERENCE", "ART_44C_UNIT_PRICE_REJECTION"]
    evidence: str


class Minutes(Model):
    reference: str | None
    lot: str
    award_date: date | None
    offers: tuple[PVOffer, ...]
    winner: str | None
    awarded_amount: Price | None
    published_reference: Price | None
    unsuccessful: bool
    flags: tuple[PVFlag, ...]
    basis: Literal["HT", "TTC"] | None = None


def _decision_flags(line: str):
    s = fold(line)
    hypothetical = re.search(
        r"(?:aucune|sans|non[- ]application de la) preference|preference nationale (?:non appliquee|inapplicable)|"
        r"si .*preference|le cas echeant|peut etre (?:accordee|appliquee)",
        s,
    )
    # Require evidence in the PV, not a guess based on a different winner.
    if (
        not hypothetical
        and re.search(r"preference nationale|art(?:icle)?\.?\s*147\b", s)
        and re.search(r"15\s*%|quinze pour cent|applicat|appliqu|majoration|minoration|benefici", s)
    ):
        yield PVFlag(rule="ART_147_NATIONAL_PREFERENCE", evidence=clean(line))
    if (
        re.search(r"prix unitaires?|(?:art(?:icle)?\.?\s*)44\s*[-–.]?\s*c\b", s)
        and re.search(r"rejet|ecart|exclu", s)
        and not re.search(
            r"aucun(?:e)? (?:offre )?(?:rejet|ecart|exclu)|pas (?:ete )?(?:rejet|ecart|exclu)", s
        )
    ):
        yield PVFlag(rule="ART_44C_UNIT_PRICE_REJECTION", evidence=clean(line))


def _pv_date(lines):
    for line in lines:
        s = fold(line)
        if not re.search(r"achevement|date (?:d'attribution|du pv|de la commission)|fait a", s):
            continue
        if found := re.search(r"(\d{4}-\d{2}-\d{2})\b", s):
            return date.fromisoformat(found[1])
        if found := re.search(r"(\d{1,2})[/-](\d{1,2})[/-](\d{4})", s):
            return date(int(found[3]), int(found[2]), int(found[1]))
        if found := re.search(r"(\d{1,2})(?:er)?\s+([a-z]+)\s+(\d{4})", s):
            if found[2] in MONTHS:
                return date(int(found[3]), MONTHS.index(found[2]) + 1, int(found[1]))
    return None


def _identity(name):
    return clean(re.sub(r"[^\w]+", " ", fold(name)))


def _cells(raw):
    separator = r"\s*\|\s*" if "|" in raw else r"\s{2,}"
    return [clean(cell) for cell in re.split(separator, raw.strip())]


# Strip OCR border marks and bidirectional controls before detecting section headers.
_BORDER = re.compile(r"^\s*(?:(?:\d{1,2}\s*[-)–:]|[➢❖✓✔“”\"«»>+*•_–|\-]+)\s*)+")
_CONTROLS = dict.fromkeys(range(0x202A, 0x202F)) | {0x200E: None, 0x200F: None, 0x061C: None}
_ARABIC_NUMBERS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹٫٬", "01234567890123456789, ")
_NO_AWARD = re.compile(
    r"^(?:neant|sans objet|infructueu[xs]\w*|aucun(?: concurrent)?|لا احد|لا شيء|بدون موضوع)\b"
)


def _source_line(raw):
    return _BORDER.sub("", raw.translate(_CONTROLS).translate(_ARABIC_NUMBERS)).strip()


def _bidder_name(value):
    value = re.sub(r"^\d{1,3}[.)]\s*", "", value.strip(" |_:;-"))
    value = re.sub(r"^[A-Z][_|\s]+(?=st[ée]\b|soci[ée]t[ée]\b)", "", value, flags=re.I)
    label = fold(value)
    if (
        not any(c.isalpha() for c in value)
        or _NO_AWARD.match(label)
        or re.match(
            r"^(?:lot\b|lout\s|montant|concurrents?\b|soumissionnaires?\b|entreprises?\s*[:|]|"
            r"date |verification|justification|extrait |page |signature|fait [aà]|motif|"
            r"le president|liste |raison sociale|d[' ]engagement|nom du|المبلغ|المتنافس(?:ون|ين)?$)",
            label,
        )
    ):
        return None
    return value


def _offer_columns(cells):
    labels = [fold(cell) for cell in cells]
    bidder = next(
        (
            i
            for i, label in enumerate(labels)
            if re.fullmatch(
                r"(?:nom (?:du |de l')?)?(?:concurrents?|entreprises?|soumissionnaires?)(?: (?:attributaires?|retenu[e]?s?))?|raison sociale|bidder|(?:اسم )?المتنافس(?:ون|ين)?",
                label,
            )
        ),
        None,
    )
    amounts = [
        i for i, label in enumerate(labels) if re.search(r"montant|offre|prix|مبلغ|المبلغ|الثمن", label)
    ]
    if bidder is None or not amounts:
        return None
    corrected = [i for i in amounts if re.search(r"corrig|verifi|rectifi|بعد التصحيح", labels[i])]
    amount = (corrected or amounts)[-1]
    cols = {"bidder": bidder, "amount": amount}
    for i, label in enumerate(labels):
        if re.fullmatch(r"(?:n[°ºo]?\s*)?(?:de |du )?lot", label):
            cols["lot"] = i
    return cols, bool(corrected), _basis(labels[amount])


def lot_numbers(doc):
    numbers = set()
    for page in doc.pages:
        for row in page.lines:
            line = fold(_source_line(row))
            if match := LOT.match(line):
                numbers.add(str(int(match[1])))
        for table in page.tables:
            column = None
            for cells in table:
                heading = _offer_columns(cells)
                if heading:
                    column = heading[0].get("lot")
                elif column is not None and column < len(cells):
                    if number := re.fullmatch(r"(?:lot\s*(?:n[°ºo]?\s*)?)?(\d+)", fold(cells[column])):
                        numbers.add(str(int(number[1])))
    return sorted(numbers or {"1"}, key=int)


def parse_minutes(doc: Document, lot: str = "1") -> Minutes:
    if not re.fullmatch(r"[1-9]\d*", lot):
        raise ValueError("Lot must be a positive numeric identifier")
    original, corrected, ranked, excluded = {}, {}, {}, {}
    flags, section, current_lot = [], "", None
    bases = set()
    winner = awarded = published_reference = None
    unsuccessful, seen_lots, columns = False, set(), {}
    numbered_bidders = False
    lines = doc.lines
    for raw in lines:
        raw = _source_line(raw)
        line = clean(raw)
        s = fold(line)
        # Each section restarts its own lot numbering, including across page breaks.
        if re.match(r"(?:le )?classement\b|ترتيب (?:المتنافسين|العروض)", s) and not (
            section == "winner" and _offer_columns(_cells(raw))
        ):
            section, columns, numbered_bidders = "ranked", {}, True
            continue
        if re.match(
            r"verification des montants|offres (?:corrigees|verifiees)|(?:المبالغ|مبالغ العروض) بعد التصحيح",
            s,
        ):
            section, columns, numbered_bidders = "corrected", {}, False
            continue
        if re.match(
            r"montants? des actes|offres (?:financieres|des concurrents|recues|admises)|العروض المالية|مبالغ عروض المتنافسين",
            s,
        ):
            # A wrapped ranking header can contain just this fragment.
            if section != "ranked" or not re.fullmatch(r"montants? des actes", s):
                section, columns, numbered_bidders = "original", {}, False
            continue
        header = re.match(
            r"(?:concurrents? (?:retenu[e]?s?|attributaires?)|soumissionnaire retenu|attributaire(?: du (?:marche|lot))?|adjudicataire|(?:اسم )?(?:المتنافس الفايز|المتنافس الفائز|نائل الصفقة|نايل الصفقة|الحائز على الصفقة))\s*(?:[:|]\s*(.*)|$)",
            s,
        )
        if header and _offer_columns(_cells(raw)):
            header = None  # Tabular column captions are not an award decision.
        if header:
            section, columns, numbered_bidders = "winner", {}, False
            if not header[1]:
                continue
            if current_lot is None or current_lot == lot:
                line = re.split(r"[:|]\s*", line, maxsplit=1)[-1]
                if not OFFER_ROW.match(line):
                    if _NO_AWARD.match(fold(line)):
                        unsuccessful = True
                    elif name := _bidder_name(line):
                        winner = name
                    continue
        elif re.match(
            r"(?:la )?liste des (?:concurrents|soumissionnaires) (?:ecartes|evinces|elimines)|concurrents? (?:ecartes?|exclus?|elimines?)\s*:|المتنافس(?:ون|ين) المقص",
            s,
        ):
            section, columns = "excluded", {}
            continue
        elif re.match(
            r"(?:la )?liste des concurrents|justification|date\b|fait a\b|signature\b|motif d|مبررات|تاريخ", s
        ):
            section, columns = "", {}
        cells = _cells(raw)
        lot_column = columns.get("lot")
        row_lot = (
            re.fullmatch(r"(?:lot\s*(?:n[°ºo]?\s*)?)?(\d+)", fold(cells[lot_column]))
            if lot_column is not None and lot_column < len(cells)
            else None
        )
        if row_lot:
            current_lot = str(int(row_lot[1]))
            seen_lots.add(current_lot)
        elif marker := LOT.match(s.lstrip("-• ")):
            current_lot = str(int(marker[1]))
            seen_lots.add(current_lot)
            line = LOT.sub("", line, count=1).lstrip(" :|.-")
            s = fold(line)
        header_columns = _offer_columns(cells)
        if (
            current_lot is not None
            and current_lot != lot
            and not (header_columns and "lot" in header_columns[0])
        ):
            continue
        if not line:
            continue
        # Framework agreements can publish minimum and maximum commitments for
        # the same bidder. A single offer amount would misrepresent the PV.
        if section in ("original", "corrected", "ranked", "winner") and re.match(
            r"(?:min(?:imum)?|max(?:imum)?)\s*[:|=]\s*\d", s
        ):
            raise ValueError(f"Minimum/maximum financial commitments require review in lot {lot}")
        found_flags = list(_decision_flags(line))
        flags.extend(flag for flag in found_flags if flag not in flags)
        if re.search(r"\binfructueu[xs]|\bsans suite\b|عديم(?:ة)? الجدوى|غير مثمر", s):
            unsuccessful = True
        if section == "winner" and _NO_AWARD.match(s):
            unsuccessful = True
            section, columns = "", {}
            continue
        if re.match(r"(?:le )?prix de reference\b|الثمن المرجعي", s):
            found = re.match(
                rf"(?:(?:le )?prix de reference|الثمن المرجعي)\s*(?:est\b|de\b|هو)?\s*[:|=]?\s*({NUMERIC})",
                s,
            )
            if found:
                published_reference = mad(found[1])
            continue
        if re.match(r"^n[°º◦o](?:\s|\|)", s) and re.search(r"concurrent|soumissionnaire|entreprise", s):
            numbered_bidders = True
        if header_columns:
            columns, corrected_header, basis = header_columns
            if basis:
                bases.add(basis)
            if section == "" or corrected_header and section == "original":
                section = "corrected" if corrected_header else "original"
            continue
        if section in ("original", "corrected", "ranked", "winner") and (line_basis := _basis(line)):
            bases.add(line_basis)
        if section == "excluded":
            name = re.split(r"[:|–]| - ", line.strip("-• \uf0b7"), maxsplit=1)[0].strip()
            excluded[_identity(name)] = (
                "UNIT_PRICE_REJECTION"
                if any(f.rule.startswith("ART_44C") for f in found_flags)
                else "EXCLUDED"
            )
            continue
        if section not in ("original", "corrected", "ranked", "winner"):
            continue
        offer = None
        if columns and max(columns.values()) < len(cells):
            value = re.sub(r"\s*(?:T\.?T\.?C\.?|H\.?T\.?)$", "", cells[columns["amount"]], flags=re.I)
            if re.fullmatch(rf"{NUMERIC}(?:\s*{CURRENCY})?", value, re.I):
                offer = (cells[columns["bidder"]], mad(value))
            elif (
                "|" in line
                and _bidder_name(cells[columns["bidder"]])
                and not re.search(r"ecart|exclu|rejet", s)
            ):
                raise ValueError(f"Missing financial amount for {cells[columns['bidder']]} in lot {lot}")
        if (
            offer is None
            and (row := OFFER_ROW.match(line))
            and (re.search(r"[.,]", row[2]) or re.search(CURRENCY, line, re.I) or "|" in raw)
        ):
            name = row[1].strip(" |:")
            # Raster rows often contain both opening and corrected figures. The
            # first monetary column is not part of the company name.
            financial_cells = _cells(raw)
            if len(financial_cells) >= 3 and re.fullmatch(NUMERIC, financial_cells[-2]):
                name = " ".join(financial_cells[:-2])
            else:
                # Multiline PDF cells sometimes leave both monetary columns on a
                # single text line, separated by only one space.
                name = re.sub(r"\s+(?:\d{1,3}(?:[ .]\d{3})+|\d+)[,.]\d{2}$", "", name)
            if numbered_bidders:
                name = re.sub(r"^\d{1,3}\s+", "", name)
            offer = (name, mad(row[2]))
        if offer:
            candidate, amount = offer
            name = _bidder_name(candidate)
            if not name or amount <= 0:
                continue
            if section == "winner":
                winner, awarded = name, amount
            else:
                disposition = (
                    "UNIT_PRICE_REJECTION"
                    if any(f.rule.startswith("ART_44C") for f in found_flags)
                    else "EXCLUDED"
                    if re.search(r"ecart[eé]|exclu|rejet[eé]", s)
                    else "ADMITTED"
                )
                target = {"corrected": corrected, "original": original, "ranked": ranked}[section]
                key = _identity(name)
                record = PVOffer(bidder=name, amount=amount, disposition=disposition)
                if key in target and target[key] != record:
                    raise ValueError(f"Conflicting {section} offers for {name} in lot {lot}")
                target[key] = record
                if re.search(r"\b(?:retenu|attributaire|adjudicataire)\b", s) and not re.search(
                    r"\b(?:non|pas) retenu", s
                ):
                    winner, awarded = name, amount
        elif (
            section == "winner"
            and not winner
            and not re.match(r"montant|concurrent|neant|verification|date|fait a", s)
        ):
            if name := _bidder_name(line):
                winner = name
    if lot not in (seen_lots or {"1"}):
        raise ValueError(f"Lot {lot} is absent from the PV")
    # A PV can print the same offers at opening, after correction and in rank order.
    # Use the ranked table as a fallback when it is the only financial list.
    offers = corrected or original or ranked
    if len(bases) > 1:
        raise ValueError(f"PV financial offers use inconsistent HT/TTC bases in lot {lot}")
    for key, state in excluded.items():
        if key in offers:
            offers[key] = offers[key].model_copy(update={"disposition": state})
    ref = REF.search(" ".join(lines[:12]))
    return Minutes(
        reference=ref[1] if ref else None,
        lot=lot,
        award_date=_pv_date(lines),
        offers=tuple(offers.values()),
        winner=winner,
        awarded_amount=awarded,
        published_reference=published_reference,
        unsuccessful=unsuccessful,
        flags=tuple(flags),
        basis=next(iter(bases), None),
    )


class Verification(Model):
    status: Literal["MATCH", "REVIEW_REQUIRED", "MISMATCH", "INCOMPLETE", "UNSUCCESSFUL"]
    reference_price: Price | None = None
    expected_winners: tuple[str, ...] = ()
    winning_offer: Price | None = None
    retained_offers: tuple[PVOffer, ...] = ()
    matches_official: bool | None = None
    matches_published_reference: bool | None = None
    case_b: bool = False
    flags: tuple[PVFlag, ...] = ()
    audit: Audit


@exact_arithmetic
def verify_pv(
    minutes: Minutes, estimate, category: Category, regime: ProcurementRegimeConfig = CURRENT
) -> Verification:
    estimate = exact(estimate)
    eligible = [offer for offer in minutes.offers if offer.disposition != "EXCLUDED"]
    facts = dict(lot=minutes.lot, official=minutes.winner, estimate=estimate)
    log = audit("pv_reconciliation", ART_44 + " / " + ART_44C + " / art. 147", regime.version, **facts)
    if minutes.unsuccessful and not minutes.winner:
        return Verification(status="UNSUCCESSFUL", flags=minutes.flags, audit=log)
    admitted = tuple(
        o for o in eligible if regime.lower(category) * estimate <= o.amount <= regime.alpha_max * estimate
    )
    if not admitted:
        return Verification(status="INCOMPLETE", flags=minutes.flags, audit=log)
    result = rank_retained_bids(estimate, [o.amount for o in admitted], category, regime)
    names = tuple(o.bidder for o in admitted if o.amount == result.winning_offer)
    match = (
        (
            any(_identity(minutes.winner) == _identity(n) for n in names)
            and minutes.awarded_amount in (None, result.winning_offer)
        )
        if minutes.winner
        else None
    )
    match_p = (
        minutes.published_reference == result.reference_price
        if minutes.published_reference is not None
        else None
    )
    status = (
        "INCOMPLETE"
        if match is None
        else "REVIEW_REQUIRED"
        if minutes.flags
        else "MATCH"
        if match and match_p is not False
        else "MISMATCH"
    )
    return Verification(
        status=status,
        reference_price=result.reference_price,
        winning_offer=result.winning_offer,
        expected_winners=names,
        retained_offers=admitted,
        matches_official=match,
        matches_published_reference=match_p,
        case_b=result.review,
        flags=minutes.flags,
        audit=log,
    )
