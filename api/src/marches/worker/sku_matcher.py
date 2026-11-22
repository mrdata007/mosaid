from __future__ import annotations

import re
import unicodedata
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP
from typing import Protocol

import numpy as np
from rank_bm25 import BM25Plus
from sklearn.decomposition import TruncatedSVD
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.isotonic import IsotonicRegression
from sklearn.metrics.pairwise import cosine_similarity

from .values import fold, number


class EmbeddingProvider(Protocol):
    def similarities(self, queries: list[str], documents: list[str]) -> np.ndarray: ...


class OfflineEmbeddings:
    """Fit once per catalog, transform all BPDE lines without a network call."""

    def similarities(self, queries, documents):
        vectorizer = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 5), dtype=np.float64)
        matrix = vectorizer.fit_transform(documents)
        query = vectorizer.transform(queries)
        if min(matrix.shape) > 3:
            svd = TruncatedSVD(n_components=min(64, min(matrix.shape) - 1), random_state=17)
            return cosine_similarity(svd.fit_transform(matrix), svd.transform(query)).T
        return cosine_similarity(query, matrix)


class MultilingualEmbeddings:
    """Inject a multilingual encoder or an adapter to already indexed catalog vectors."""

    def __init__(self, encode):
        self.encode = encode

    def similarities(self, queries, documents):
        return cosine_similarity(self.encode(queries), self.encode(documents))


class PgvectorEmbeddings:
    """Take catalog vectors from a caller-scoped pgvector index and encode just the queries.

    The lookup returns normalized designation -> vector for the requested catalog snapshot.
    A stale or incomplete index must be rebuilt before its results can be used.
    """

    def __init__(self, encode_queries, load_catalog_vectors):
        self.encode_queries = encode_queries
        self.load_catalog_vectors = load_catalog_vectors

    def similarities(self, queries, documents):
        from pgvector import Vector

        stored = self.load_catalog_vectors(documents)
        vectors = []
        for doc in documents:
            if doc not in stored:
                raise RuntimeError("missing_catalog_vector")
            v = stored[doc]
            if not isinstance(v, Vector):
                v = Vector.from_text(v) if isinstance(v, str) else Vector(v)
            vectors.append(v.to_numpy())
        return cosine_similarity(self.encode_queries(queries), vectors)


class MatchCalibration:
    """Isotonic calibration from held-out, human-adjudicated matches for this catalog."""

    def __init__(self, reviewed):
        if (
            not isinstance(reviewed, list)
            or any(len(pair) != 2 or type(pair[1]) is not bool or not 0 <= pair[0] <= 1 for pair in reviewed)
            or {correct for _, correct in reviewed} != {True, False}
        ):
            raise ValueError("calibration_needs_confirmed_and_rejected_pairs")
        self.model = IsotonicRegression(y_min=0, y_max=1, out_of_bounds="clip")
        self.model.fit([s for s, _ in reviewed], [int(v) for _, v in reviewed])

    def score(self, value):
        return float(self.model.predict([value])[0])


UNITS = {
    "u": "U",
    "unite": "U",
    "unites": "U",
    "piece": "U",
    "ens": "Ens",
    "ensemble": "Ens",
    "ml": "ml",
    "m": "ml",
    "metre": "ml",
    "metre lineaire": "ml",
    "m2": "m2",
    "m3": "m3",
    "t": "T",
    "tonne": "T",
    "kg": "Kg",
    "kilogramme": "Kg",
    "forfait": "Forfait",
    "fft": "Forfait",
    "متر": "ml",
    "وحدة": "U",
    "طن": "T",
    "كغ": "Kg",
}


def unit(value):
    return UNITS.get(fold(value).strip(" ."), fold(value).strip(" ."))


def normalize(s):
    text = fold(s).replace("×", "x").replace("ø", " diam ").replace("⌀", " diam ")
    text = "".join(str(unicodedata.decimal(c)) if c.isdecimal() else c for c in text)
    text = re.sub(r"(?<=\d),(?=\d)", ".", text)
    text = re.sub(r"(?<=\d)\s*x\s*(?=\d)", "x", text)
    text = re.sub(r"\b(dn|pn|iso|nm|diam)\s*[-:]?\s*(?=\d)", r"\1", text)
    text = re.sub(r"(?<=\d)\s+(?=(?:mm[23]?|cm|kw|kv|kva|v|w|hz|a)\b)", "", text)
    return " ".join(re.findall(r"[\w]+(?:[.-][\w]+)*", text))


def specs(text):
    out = defaultdict(set)
    for prefix, val in re.findall(r"\b(dn|pn|iso|nm|diam)(\d+(?:[.-]\d+)*)", text):
        out[prefix].add(val)
    for v in re.findall(r"\b\d+(?:\.\d+)?(?:x\d+(?:\.\d+)?)+(?:mm[23]?|cm|m)?\b", text):
        out["dimensions"].add(v)
    for value, suffix in re.findall(r"(?<![\d.])(\d+(?:\.\d+)?)(mm2|mm3|mm|cm|kv|v|kw|w|kva|hz|a)\b", text):
        family, scale = {
            "kv": ("voltage", 1000),
            "v": ("voltage", 1),
            "kw": ("power", 1000),
            "w": ("power", 1),
            "cm": ("length", 10),
            "mm": ("length", 1),
        }.get(suffix, (suffix, 1))
        out[family].add(str((Decimal(value) * scale).normalize()))
    return out


def incompatible(left, right):
    return any(left[k] != right[k] for k in left.keys() & right.keys())


def tokens(text, technical):
    return text.split() + [k + "=" + v for k, values in technical.items() for v in values for _ in range(5)]


def unit_factor(sku, requested):
    target, base = unit(requested), unit(sku["baseUnit"])
    if target == base:
        return Decimal(1)
    factors = {Decimal(v) for k, v in sku["conversions"].items() if unit(k) == target}
    if len(factors) == 1:
        return factors.pop()
    if len(factors) > 1:
        return None
    if (base, target) == ("T", "Kg"):
        return Decimal(".001")
    if (base, target) == ("Kg", "T"):
        return Decimal(1000)
    pack = re.fullmatch(
        r"(?:barre|rouleau|couronne)\s+(?:de\s+)?(\d+(?:[.,]\d+)?)\s*(?:m|ml|metres?)", fold(sku["baseUnit"])
    )
    if pack and target == "ml" and number(pack[1]) > 0:
        return Decimal(1) / number(pack[1])
    return None


def match_lines(lines, catalog, *, basis="ht", provider: EmbeddingProvider | None = None, calibration=None):
    if not lines:
        return []
    documents, owners, doc_specs, doc_words = [], [], [], []
    canon = [normalize(s["name"]) for s in catalog]
    canonical_specs = [specs(s) for s in canon]
    for i, sku in enumerate(catalog):
        for desc in dict.fromkeys([canon[i], *(normalize(a) for a in sku.get("aliases", []))]):
            technical = specs(desc)
            if desc and not incompatible(technical, canonical_specs[i]):
                documents.append(desc)
                owners.append(i)
                doc_specs.append(technical)
                doc_words.append(set(desc.split()))
    if not documents:
        return [
            {
                **line,
                "matchConfidence": 0.0,
                "matchLevel": "REVIEW_REQUIRED",
                "itemId": None,
                "proposedItemId": None,
                "cmupUnitHtCentimes": None,
                "reason": "empty_catalog",
            }
            for line in lines
        ]
    queries = [normalize(line["designation"]) for line in lines]
    bm25 = BM25Plus([tokens(doc, tech) for doc, tech in zip(documents, doc_specs, strict=True)])
    dense = (provider or OfflineEmbeddings()).similarities(queries, documents)
    if dense.shape != (len(queries), len(documents)) or not np.isfinite(dense).all():
        raise ValueError("invalid_embedding_scores")
    results = []
    for line, query, similarities in zip(lines, queries, dense, strict=True):
        qspec = specs(query)
        words = set(query.split())
        lexical = bm25.get_scores(tokens(query, qspec))
        # One vote per SKU in each ranking, however many invoice descriptions were linked to it.
        records = {}
        for j, doc in enumerate(documents):
            i = owners[j]
            if i not in records:
                records[i] = {
                    "lex": -np.inf,
                    "sem": -np.inf,
                    "coverage": 0.0,
                    "exact": False,
                    "complete": False,
                }
            s = records[i]
            if incompatible(qspec, doc_specs[j]):
                continue
            s["lex"] = max(s["lex"], float(lexical[j]))
            s["sem"] = max(s["sem"], float(similarities[j]))
            s["coverage"] = max(s["coverage"], len(words & doc_words[j]) / max(1, len(words)))
            s["exact"] |= doc == query
            s["complete"] |= all(vs == doc_specs[j].get(k) for k, vs in qspec.items())
        for i, r in records.items():
            r["conflict"] = incompatible(qspec, canonical_specs[i]) or not np.isfinite(r["lex"])
            r["rrf"] = 0.0
        for key in ("lex", "sem"):
            ranks = sorted(records, key=lambda i: records[i][key], reverse=True)
            for position, i in enumerate(ranks, start=1):
                if position == 1 or records[i][key] != records[ranks[position - 2]][key]:
                    rank = position
                records[i]["rrf"] += 1 / (60 + rank)
        ordered = sorted(
            records,
            key=lambda i: (not records[i]["conflict"], records[i]["exact"], records[i]["rrf"]),
            reverse=True,
        )
        i = ordered[0]
        best, sku = records[i], catalog[i]
        tied = (
            len(ordered) > 1
            and not records[ordered[1]]["conflict"]
            and (
                (best["exact"] and records[ordered[1]]["exact"])
                or (not best["exact"] and abs(best["rrf"] - records[ordered[1]]["rrf"]) < 1e-10)
            )
        )
        score = (
            0.99
            if best["exact"]
            else 0.55 * best["coverage"] + 0.35 * max(0.0, best["sem"]) + 0.10 * best["rrf"] * 61 / 2
        )
        retrieval = max(0.0, min(1.0, score))
        reason = "exact_catalog_or_invoice" if best["exact"] else "hybrid_retrieval"
        if calibration is not None:
            score = calibration.score(retrieval)
        else:
            score = min(0.84, score)
            reason = "uncalibrated_catalog"
        if best["conflict"]:
            score, reason = 0.15, "conflicting_specifications"
        elif tied or not best["complete"]:
            score, reason = min(score, 0.55), "ambiguous_match" if tied else "unverified_specifications"
        factor = unit_factor(sku, line["unit"])
        if reason != "conflicting_specifications":
            if not factor:
                score, reason = min(score, 0.55), "unknown_unit_conversion"
            elif basis != "ht" or sku["cmup"] is None:
                score, reason = min(score, 0.55), "unverified_ht_cmup"
        sources = line.get("sources", [])
        if score >= 0.60 and (not sources or any(s["page"] < 1 or not s.get("bbox") for s in sources)):
            score, reason = 0.30, "missing_row_bounds"
        score = round(score, 4)
        level = "HIGH" if score >= 0.85 else "MEDIUM" if score >= 0.60 else "REVIEW_REQUIRED"
        cost, line_cost = None, None
        if level == "HIGH" and factor is not None:
            per_unit = Decimal(sku["cmup"]) * factor
            cost = str(per_unit.quantize(Decimal("1"), rounding=ROUND_HALF_UP))
            line_cost = str(
                (per_unit * Decimal(line["quantity"])).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
            )
        results.append(
            {
                **line,
                "matchConfidence": score,
                "matchLevel": level,
                "reason": reason,
                "retrievalScore": round(retrieval, 6),
                "estimatedCostCentimes": line_cost,
                "scoreBasis": "reviewed_pairs" if calibration else "uncalibrated",
                "proposedItemId": sku["id"],
                "itemId": sku["id"] if cost is not None else None,
                "cmupUnitHtCentimes": cost,
                "factorToBase": str(factor) if factor else None,
            }
        )
    return results
