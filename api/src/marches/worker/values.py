"""Exact numeric boundaries for French and Arabic procurement documents."""

from __future__ import annotations

import re
import unicodedata
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

CENT = Decimal("0.01")
BASIS = re.compile(r"\b(?:h\.?\s*t\.?|hors\s+taxes?|t\.?\s*t\.?\s*c\.?|toutes?\s+taxes?\s+comprises?)\b", re.I)
CURRENCY = re.compile(r"(?:\b(?:mad|dhs?|dirhams?)\b|درهم|د\.م\.)", re.I)
SPACE = re.compile(r"[\s\u200e\u200f\u061c]+")
VALUE = re.compile(r"[+-]?\d+(?:[.,\u066b\u066c'’ \u00a0\u202f]\d+)*")


def fold(text: str) -> str:
    text = unicodedata.normalize("NFKD", text).casefold().replace("’", "'").replace("٪", "%")
    return " ".join("".join(c for c in text if not unicodedata.combining(c)).split())


def tax_basis(value: str) -> str | None:
    labels = {"TTC" if m[0].lower().startswith("t") else "HT" for m in BASIS.finditer(value)}
    if "مع احتساب الرسوم" in value or "شامل الرسوم" in value:
        labels.add("TTC")
    if "دون احتساب الرسوم" in value or "دون الرسوم" in value:
        labels.add("HT")
    if len(labels) > 1:
        raise ValueError("Contradictory HT and TTC labels")
    return next(iter(labels), None)


def number(value: str | int | Decimal) -> Decimal:
    if isinstance(value, bool) or not isinstance(value, (str, int, Decimal)):
        raise ValueError("Supply a decimal string, integer or Decimal")
    if isinstance(value, (Decimal, int)):
        result = Decimal(value)
    else:
        raw = unicodedata.normalize("NFKC", value).strip()
        raw = "".join(str(unicodedata.decimal(c)) if c.isdecimal() else c for c in raw)
        raw = re.sub(r"[\u200e\u200f\u061c]", "", raw).strip()
        if not raw or not re.fullmatch(r"[+-]?\d[\d.,'’ \u066b\u066c]*", raw):
            raise ValueError(f"Invalid decimal value {value!r}")
        sign = raw[0] if raw[0] in "+-" else ""
        digits = raw.lstrip("+-").replace("’", "'")
        if "\u066b" in digits:
            decimal_mark = "\u066b"
        elif "," in digits:
            decimal_mark = "." if "." in digits and digits.rfind(".") > digits.rfind(",") else ","
        else:
            # French dotted groups (892.340); a leading 0 denotes a fraction.
            grouped = re.fullmatch(r"[1-9]\d{0,2}(?:\.\d{3})+", digits)
            decimal_mark = "." if "." in digits and not grouped else ""
        parts = digits.split(decimal_mark) if decimal_mark else [digits]
        if len(parts) > 2 or len(parts) == 2 and not parts[1].isdigit():
            raise ValueError(f"Invalid fractional part in {value!r}")
        groups = re.split(r"[.,' \u066c]", parts[0])
        if (
            not all(g.isdigit() for g in groups)
            or len(groups) > 1
            and (len(groups[0]) > 3 or any(len(g) != 3 for g in groups[1:]))
        ):
            raise ValueError(f"Invalid thousands grouping in {value!r}")
        result = Decimal(sign + "".join(groups) + ("." + parts[1] if len(parts) == 2 else ""))
    if not result.is_finite():
        raise ValueError("Expected a finite decimal")
    return result


def cents(value: Decimal) -> Decimal:
    try:
        return value.quantize(CENT, rounding=ROUND_HALF_UP)
    except InvalidOperation as exc:
        raise ValueError("Amount exceeds supported precision") from exc


def money(
    value: str | int | Decimal, *, basis: str | None = None, vat_rate: Decimal | None = None, as_ht: bool = True
) -> Decimal:
    label = None
    if isinstance(value, str):
        label = tax_basis(value)
        value = BASIS.sub("", CURRENCY.sub("", value))
        for phrase in ("مع احتساب الرسوم", "دون احتساب الرسوم", "شامل الرسوم", "دون الرسوم"):
            value = value.replace(phrase, "")
        value = value.strip()
    if label and basis and label != basis:
        raise ValueError("Amount and column have conflicting tax labels")
    amount = number(value)
    if amount < 0:
        raise ValueError("Negative procurement amount")
    if as_ht and (label or basis) == "TTC":
        if not isinstance(vat_rate, Decimal) or not vat_rate.is_finite() or not 0 <= vat_rate <= 1:
            raise ValueError("TTC amount requires an explicit VAT fraction to produce HT")
        amount /= 1 + vat_rate
    return cents(amount)


def ht_centimes(
    value: str, column: str | None = None, vat_rate: Decimal | None = None, default_basis: str | None = None
) -> str:
    if not (column or tax_basis(value) or default_basis):
        raise ValueError("unknown_amount_tax_basis")
    amount = money(value, basis=column or (None if tax_basis(value) else default_basis), vat_rate=vat_rate)
    if amount > Decimal("1000000000000"):
        raise ValueError("amount_out_of_range")
    return str(int(amount * 100))
