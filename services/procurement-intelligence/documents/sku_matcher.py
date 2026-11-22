"""Offline lexical/vector inventory retrieval with explicit engineering and unit checks."""

import re
from collections import Counter, defaultdict
from decimal import Decimal
from typing import Literal

from rank_bm25 import BM25Plus

from erp_core.inventory import InventorySKU
from documents.cps_parser import CPS, BPDELine
from documents.reader import clean, fold
from erp_core.types import ONE, ZERO, Amount, Model, Rate, exact_arithmetic, money
from procurement.bid_optimizer import BordereauLine

STOP = set("a au aux avec de des du en et la le les un une pour fourniture pose compris y".split())
NUM = r"\d+(?:[.,]\d+)?"
AXES = re.compile(rf"(?<!\d)({NUM}(?:\s*[x×*]\s*{NUM}){{1,3}})\s*(mm2|cm2|mm|cm|m)?\b")
SCALE = {"mm": ONE, "cm": Decimal(10), "m": Decimal(1000)}
ROLL = r"\b(?:roul(?:eaux?)?|rlx?)(?=\W|\d|$)"
ROLL_LENGTH = re.compile(rf"{ROLL}\s*(?:de\s+)?[:(-]?\s*({NUM})\s*(?:m(?:etres?)?|ml)\b")


def _norm(text):
    return fold(text).replace("×", "x").replace(",", ".").replace("^2", "2").replace("^3", "3")


def _specifications(text):
    s = ROLL_LENGTH.sub(" ", _norm(text))
    specs = defaultdict(set)
    for match in AXES.finditer(s):
        values = tuple(Decimal(x.strip()) for x in re.split(r"[x*]", match[1]))
        unit = match[2]
        if unit in ("mm2", "cm2"):
            # First axis is the number of conductors, final axis is their section.
            values = (*values[:-1], values[-1] * (100 if unit == "cm2" else 1))
        else:
            values = tuple(x * SCALE.get(unit, ONE) for x in values)
        specs["dimensions"].add(values)
    remaining = AXES.sub(" ", s)
    diameter = rf"(?:\bdn\s*[-:]?\s*|[ø⌀]\s*|\bdiam(?:etre|\.)\s*)({NUM})\s*(mm|cm)?"
    for match in re.finditer(diameter, remaining):
        specs["diameter_mm"].add(Decimal(match[1]) * SCALE.get(match[2], ONE))
    for kind, pattern in (
        ("pressure_pn", rf"\bpn\s*[-:]?\s*({NUM})"),
        ("caliber", rf"\bcalibre\s*[:=-]?\s*({NUM})"),
        ("section_mm2", rf"({NUM})\s*mm2\b"),
        ("thickness_mm", rf"(?:epaisseur|ep\.?)\s*[:=]?\s*({NUM})\s*mm\b"),
        ("voltage_v", rf"({NUM})\s*v(?:olts?)?\b"),
        ("current_a", rf"({NUM})\s*a(?:mperes?)?\b"),
        ("gauge_awg", rf"\bawg\s*({NUM})"),
    ):
        specs[kind].update(Decimal(m[1]) for m in re.finditer(pattern, remaining))
    # Normalize standalone physical lengths, e.g. 11 cm and 110 mm.
    lengths = re.finditer(rf"({NUM})\s*(mm|cm|m)\b", re.sub(diameter, "", remaining))
    specs["length_mm"].update(Decimal(m[1]) * SCALE[m[2]] for m in lengths)
    for fraction in re.finditer(r'(\d+)\s*/\s*([1-9]\d*)\s*(?:"|″|pouces?\b)', remaining):
        specs["inch_caliber"].add(Decimal(fraction[1]) / Decimal(fraction[2]))
    return {key: vals for key, vals in specs.items() if vals}


def _words(text):
    s = re.sub(r"(?<=\d)\s*[x*]\s*(?=\d)", "x", _norm(text))
    s = re.sub(r"\b(dn|pn)\s*-?\s*(\d+)", r"\1\2", s)
    return [w for w in re.findall(r"[a-z0-9]+", s) if w not in STOP]


def _grams(words):
    chars = " " + " ".join(words) + " "
    return Counter(chars[i : i + 3] for i in range(len(chars) - 2))


def _unit(value, designation):
    s = clean(_norm(value)).rstrip(".")
    if re.search(ROLL, s):
        length = ROLL_LENGTH.search(s) or ROLL_LENGTH.search(_norm(designation))
        if length and (n := Decimal(length[1])) > 0:
            return "length", n
        return None
    for kind, scale, aliases in (
        ("length", ONE, {"m", "ml", "m/l", "m.l", "metre", "metres", "metre lineaire", "metres lineaires"}),
        ("area", ONE, {"m2", "metre carre", "metres carres"}),
        ("volume", ONE, {"m3", "metre cube", "metres cubes"}),
        ("pieces", ONE, {"u", "un", "unite", "unites", "piece", "pieces", "pc", "pcs"}),
        ("mass", ONE, {"kg", "kilogramme", "kilogrammes"}),
        ("mass", Decimal(1000), {"t", "tonne", "tonnes"}),
        ("length", Decimal(1000), {"km", "kilometre", "kilometres"}),
        ("liquid", ONE, {"l", "litre", "litres"}),
        ("lump_sum", ONE, {"ens", "ensemble", "forfait", "ff"}),
    ):
        if s in aliases:
            return kind, scale
    return None


class Match(Model):
    status: Literal["MATCHED", "REVIEW_REQUIRED"]
    sku: str | None = None
    confidence: Rate
    reasons: tuple[str, ...] = ()
    conflicting_specs: tuple[str, ...] = ()
    bm25_rank: int | None = None
    cosine_rank: int | None = None
    rrf_score: Decimal | None = None
    inventory_quantity: Decimal | None = None
    inventory_cmup_ht: Amount | None = None
    cmup_per_bpde_unit_ht: Amount | None = None
    line_cost_ht: Amount | None = None


class CostedLine(Model):
    source: BPDELine
    match: Match
    optimizer_line: BordereauLine | None = None
    optimizer_issue: (
        Literal["MATCH_REQUIRES_REVIEW", "MISSING_REFERENCE_PRICE", "CONVERTED_UNIT_ROUNDING"] | None
    ) = None


class AutoCost(Model):
    cps: CPS
    lines: tuple[CostedLine, ...]
    confirmed_subtotal_ht: Amount
    total_cmup_ht: Amount | None
    ready_for_optimizer: bool


RRF_K = 60


def _ranks(scores):
    # Equal scores share a rank; catalogue order cannot break a semantic tie.
    by_score = {}
    for position, score in enumerate(sorted(scores, reverse=True), 1):
        by_score.setdefault(score, position)
    return [by_score[score] for score in scores]


class SKUMatcher:
    def __init__(self, catalog):
        self.catalog = tuple(sorted(catalog, key=lambda item: item.sku))
        if len({item.sku for item in self.catalog}) != len(self.catalog):
            raise ValueError("Duplicate SKU in inventory catalogue")
        words = [_words(item.designation + " " + item.sku) for item in self.catalog]
        self.bm25 = BM25Plus([w or ["_"] for w in words]) if words else None
        self.words = [set(_words(item.designation)) for item in self.catalog]
        vectors = [_grams(_words(item.designation)) for item in self.catalog]
        df = Counter(key for vector in vectors for key in vector)
        n = len(vectors)
        self.idf = {key: ONE + (Decimal(1 + n) / (1 + count)).ln() for key, count in df.items()}
        self.unknown_idf = ONE + Decimal(n + 1).ln()
        self.vectors = [self._vector(v) for v in vectors]
        self.specs = [_specifications(item.designation + " " + item.sku) for item in self.catalog]

    def _vector(self, grams):
        v = {k: count * self.idf.get(k, self.unknown_idf) for k, count in grams.items()}
        return v, sum((x * x for x in v.values()), ZERO).sqrt()

    @exact_arithmetic
    def match(self, line: BPDELine, costs: dict[str, Decimal]) -> Match:
        if not self.catalog:
            return Match(status="REVIEW_REQUIRED", confidence=ZERO, reasons=("EMPTY_CATALOG",))
        words = _words(line.designation)
        wanted = _specifications(line.designation)
        query, norm = self._vector(_grams(words))
        cosine = [
            sum((value * vec.get(k, ZERO) for k, value in query.items()), ZERO) / (norm * length)
            if norm and length
            else ZERO
            for vec, length in self.vectors
        ]
        # BM25 scores are dimensionless. Numeric stock costs enter only after a match.
        lexical = self.bm25.get_scores(words)
        br, cr = _ranks(lexical), _ranks(cosine)
        candidates = []
        for i, item in enumerate(self.catalog):
            fused = ONE / (RRF_K + br[i]) + ONE / (RRF_K + cr[i])
            overlap = len(set(words) & self.words[i]) / Decimal(max(1, len(set(words) | self.words[i])))
            confidence = min(
                ONE, (cosine[i] * Decimal(".7") + overlap * Decimal(".3")) * fused * (RRF_K + 1) / 2
            )
            conflicts = tuple(
                sorted(
                    key for key in wanted.keys() & self.specs[i].keys() if wanted[key] != self.specs[i][key]
                )
            )
            missing = wanted.keys() - self.specs[i].keys()
            candidates.append((i, fused, confidence, conflicts, missing))
        # Guarded candidates may still be presented as review suggestions. Prefer a
        # compatible candidate with positive evidence over a conflicting suggestion.
        viable = [c for c in candidates if not c[3] and not c[4] and c[2] >= Decimal(".48")]
        ordered = sorted(viable or candidates, key=lambda c: (-c[1], -c[2], self.catalog[c[0]].sku))
        i, fused, confidence, conflicts, missing = ordered[0]
        item = self.catalog[i]
        reasons = []
        if conflicts:
            confidence = min(confidence, Decimal(".39"))
            reasons.append("SPECIFICATION_CONFLICT")
        if missing:
            confidence = min(confidence, Decimal(".39"))
            reasons.append("SPECIFICATION_MISSING")
        if confidence < Decimal(".58"):
            reasons.append("LOW_SIMILARITY")
        if (
            len(ordered) > 1
            and abs(confidence - ordered[1][2]) < Decimal(".035")
            and (abs(fused - ordered[1][1]) < Decimal(".0005") or self.words[i] == self.words[ordered[1][0]])
        ):
            reasons.append("AMBIGUOUS_SKU")
        src, dst = _unit(line.unit, line.designation), _unit(item.unit, item.designation)
        factor = next((v for u, v in item.conversions.items() if _norm(u) == _norm(line.unit)), None)
        if _norm(line.unit) == _norm(item.unit):
            factor = ONE
        if factor is None and src and dst and src[0] == dst[0]:
            factor = src[1] / dst[1]
        if factor is None:
            reasons.append("UNRESOLVED_UNIT_CONVERSION")
        if item.sku not in costs:
            reasons.append("NO_VALUED_STOCK")
        result = dict(
            sku=item.sku,
            confidence=confidence.quantize(Decimal(".0001")),
            reasons=tuple(reasons),
            conflicting_specs=conflicts,
            bm25_rank=br[i],
            cosine_rank=cr[i],
            rrf_score=fused.quantize(Decimal(".00000001")),
        )
        if reasons:
            return Match(status="REVIEW_REQUIRED", **result)
        cmup = costs[item.sku]
        units = line.quantity * factor
        return Match(
            status="MATCHED",
            inventory_quantity=units,
            inventory_cmup_ht=cmup,
            cmup_per_bpde_unit_ht=money(cmup * factor),
            line_cost_ht=money(line.quantity * cmup * factor),
            **result,
        )


@exact_arithmetic
def auto_cost(cps: CPS, catalog: tuple[InventorySKU, ...], costs: dict[str, Decimal]) -> AutoCost:
    matcher = SKUMatcher(catalog)
    rows = []
    subtotal = ZERO
    for line in cps.lines:
        match = matcher.match(line, costs)
        optimizer_line = None
        issue = "MATCH_REQUIRES_REVIEW"
        if match.status == "MATCHED":
            subtotal += match.line_cost_ht
            if line.reference_unit_price is None:
                issue = "MISSING_REFERENCE_PRICE"
            elif money(line.quantity * match.cmup_per_bpde_unit_ht) != match.line_cost_ht:
                issue = "CONVERTED_UNIT_ROUNDING"
            else:
                issue = None
                optimizer_line = BordereauLine(
                    code=line.code,
                    designation=line.designation,
                    quantity=line.quantity,
                    cmup_unit_cost=match.cmup_per_bpde_unit_ht,
                    reference_unit_price=line.reference_unit_price,
                    tva_rate=line.tva_rate,
                )
        rows.append(
            CostedLine(source=line, match=match, optimizer_line=optimizer_line, optimizer_issue=issue)
        )
    complete = all(row.match.status == "MATCHED" for row in rows)
    return AutoCost(
        cps=cps,
        lines=tuple(rows),
        confirmed_subtotal_ht=subtotal,
        total_cmup_ht=subtotal if complete else None,
        ready_for_optimizer=all(row.optimizer_line is not None for row in rows),
    )
