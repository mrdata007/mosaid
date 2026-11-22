from datetime import date
from decimal import ROUND_HALF_UP, Context, Decimal, localcontext
from functools import wraps
from typing import Annotated

from pydantic import AfterValidator, BaseModel, BeforeValidator, ConfigDict, Field

CENT = Decimal("0.01")
ZERO = Decimal("0.00")
ONE = Decimal(1)
_FINANCIAL_CONTEXT = Context(prec=60, rounding=ROUND_HALF_UP)


def exact_arithmetic(function):
    """Isolate public calculations from a host ERP's ambient Decimal settings."""

    @wraps(function)
    def wrapped(*args, **kwargs):
        with localcontext(_FINANCIAL_CONTEXT):
            return function(*args, **kwargs)

    return wrapped


def exact(value: object) -> Decimal:
    if isinstance(value, bool) or not isinstance(value, (Decimal, int, str)):
        raise ValueError("Use an exact decimal string or integer")
    try:
        result = Decimal(value)
    except ArithmeticError as error:
        raise ValueError("Invalid decimal") from error
    if not result.is_finite():
        raise ValueError("A finite decimal is required")
    return result


def money(value: Decimal) -> Decimal:
    with localcontext(_FINANCIAL_CONTEXT):
        return value.quantize(CENT, rounding=ROUND_HALF_UP)


# Input bounds keep intermediate products exact within the Decimal context.
Number = Annotated[
    Decimal, BeforeValidator(exact, json_schema_input_type=str | int), Field(max_digits=17, decimal_places=8)
]
Money = Annotated[
    Decimal,
    BeforeValidator(exact, json_schema_input_type=str | int),
    Field(max_digits=15, decimal_places=2),
    AfterValidator(money),
]
Amount = Annotated[Money, Field(ge=ZERO)]
Price = Annotated[Money, Field(gt=ZERO)]
Quantity = Annotated[Number, Field(gt=0, le=10**9)]
Rate = Annotated[Number, Field(ge=0, le=1)]


def _bpde_rate(value: Decimal) -> Decimal:
    if value not in (0, 7, 10, 14, 20):
        raise ValueError("BPDE TVA must be 0, 7, 10, 14 or 20 percent")
    return value


def _strip_percent(value):
    return value.strip().removesuffix("%").strip() if isinstance(value, str) else value


TvaPercent = Annotated[Number, BeforeValidator(_strip_percent), AfterValidator(_bpde_rate)]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, validate_default=True)


class Audit(Model):
    rule: str
    citation: str
    profile: str
    facts: dict[str, str]


def audit(rule: str, citation: str, profile: str, **facts: object) -> Audit:
    return Audit(rule=rule, citation=citation, profile=profile, facts={k: str(v) for k, v in facts.items()})


def month_after(day: date, months: int) -> date:
    from calendar import monthrange

    index = day.year * 12 + day.month - 1 + months
    year, month = divmod(index, 12)
    month += 1
    return date(year, month, min(day.day, monthrange(year, month)[1]))
