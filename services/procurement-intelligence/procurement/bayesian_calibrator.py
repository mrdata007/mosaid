"""Hierarchical empirical priors for the optimizer's positive-Poisson and bid-ratio draws."""

from collections import defaultdict
from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import Field, model_validator

from documents.reader import clean, fold
from erp_core.profiles import Category
from erp_core.types import ONE, ZERO, Model, Number, Price, exact_arithmetic
from procurement.bid_optimizer import Simulation
from procurement.pmmp_scraper import ConsultationKey, Minutes, Notice, Verification

SizeBucket = Literal["SMALL", "MEDIUM", "LARGE"]
LEVELS = ("category", "region", "org_acronyme", "size_bucket")
PRECISION = Decimal("0.00000001")


def size_bucket(estimate: Decimal) -> SizeBucket:
    return "SMALL" if estimate < 1_000_000 else "MEDIUM" if estimate < 5_000_000 else "LARGE"


class Publication(Model):
    key: ConsultationKey
    canonical_url: str
    lot: str
    award_date: date
    category: Category
    region: str = Field(min_length=1)
    estimate: Price
    basis: Literal["HT", "TTC"]
    notice: Notice
    minutes: Minutes
    verification: Verification
    notice_sha256: str | None
    pv_sha256: str

    @property
    def path(self):
        return (self.category, clean(fold(self.region)), self.key.org_acronyme, size_bucket(self.estimate))


class PriorQuery(Model):
    category: Category | None = None
    region: str | None = Field(None, min_length=1)
    org_acronyme: str | None = Field(None, min_length=1)
    size_bucket: SizeBucket | None = None
    as_of: date | None = None

    @model_validator(mode="after")
    def hierarchy(self):
        values = [getattr(self, name) for name in LEVELS]
        for i, value in enumerate(values):
            if value is not None and (None in values[:i] or not value.strip()):
                raise ValueError("Provide each parent in category, region, org_acronyme, size_bucket order")
        return self

    @property
    def path(self):
        return tuple(
            clean(fold(value)) if name in ("region", "org_acronyme") else value
            for name in LEVELS
            if (value := getattr(self, name)) is not None
        )


class Evidence(Model):
    level: str
    value: str
    lots: int
    offers: int


class Priors(Model):
    expected_competitors_lambda: Number
    comp_ratio_mean: Number
    comp_ratio_std: Number
    evidence: tuple[Evidence, ...]
    eligible_lots: int
    matched_lots: int
    excluded_lots: int

    def to_simulation(self, settings: Simulation | None = None) -> Simulation:
        values = (settings or Simulation()).model_dump()
        return Simulation(
            **(
                values
                | dict(
                    lambda_m=self.expected_competitors_lambda,
                    mean_r=self.comp_ratio_mean,
                    std_r=self.comp_ratio_std,
                )
            )
        )


def _conditional_mean(lam):
    return lam / (ONE - (-lam).exp())


def _intensity(mean):
    # Invert E[M | M >= 1]. Assigning the observed mean to lambda biases small markets.
    low, high = ZERO, mean
    for _ in range(80):
        mid = (low + high) / 2
        if _conditional_mean(mid) < mean:
            low = mid
        else:
            high = mid
    return max(PRECISION, ((low + high) / 2).quantize(PRECISION))


def _strength(samples, fallback):
    """Effective prior sample size from within/between peer-group variation."""
    if len(samples) < 2 or any(len(group) < 2 for group in samples):
        return Decimal(fallback)
    means = [sum(group, ZERO) / len(group) for group in samples]
    within = sum(
        (sum((x - mean) ** 2 for x in group) for group, mean in zip(samples, means, strict=True)), ZERO
    )
    within /= sum(len(group) - 1 for group in samples)
    grand = sum(means, ZERO) / len(means)
    between = sum((mean - grand) ** 2 for mean in means) / (len(means) - 1)
    noise = within * sum(ONE / len(group) for group in samples) / len(samples)
    if between <= noise:
        return Decimal(32)
    return min(Decimal(32), max(ONE, within / (between - noise)))


def _update(moments, peers, level):
    if not peers:
        return moments
    counts, ratios = defaultdict(list), defaultdict(list)
    for pub in peers:
        key = pub.path[level] if level < len(LEVELS) else pub.key.org_acronyme
        retained = pub.verification.retained_offers
        counts[key].append(Decimal(len(retained)))
        ratios[key].extend(o.amount / pub.estimate for o in retained)
    count_prior = _strength(list(counts.values()), 4)
    ratio_prior = _strength(list(ratios.values()), 12)
    bidders = [x for group in counts.values() for x in group]
    prices = [x for group in ratios.values() for x in group]
    count_mean, ratio_mean, ratio_second = moments
    return (
        (count_prior * count_mean + sum(bidders)) / (count_prior + len(bidders)),
        (ratio_prior * ratio_mean + sum(prices)) / (ratio_prior + len(prices)),
        (ratio_prior * ratio_second + sum(x * x for x in prices)) / (ratio_prior + len(prices)),
    )


@exact_arithmetic
def fit_priors(publications: list[Publication], query: PriorQuery | None = None) -> Priors:
    # One retained historical offer represents one prospective competitor to a new entrant.
    # Only independently matched, unflagged awards enter the model.
    query = query or PriorQuery()
    unique = {}
    for pub in publications:
        if query.as_of and pub.award_date > query.as_of:
            continue
        key = (pub.key, pub.lot)
        if key in unique and unique[key] != pub:
            raise ValueError("Provide the current PV revision for each consultation and lot")
        unique[key] = pub
    before = list(unique.values())
    records = [p for p in before if p.verification.status == "MATCH" and p.verification.retained_offers]
    sample = records
    default = Simulation()
    moments = (_conditional_mean(default.lambda_m), default.mean_r, default.mean_r**2 + default.std_r**2)
    evidence = [
        Evidence(
            level="global",
            value="*",
            lots=len(sample),
            offers=sum(len(r.verification.retained_offers) for r in sample),
        )
    ]
    # Disjoint sibling samples provide the parent prior. Evidence from the requested
    # leaf is counted once even when every ancestor contains the very same tenders.
    for level, value in enumerate(query.path):
        peers = [p for p in sample if p.path[level] != value]
        moments = _update(moments, peers, level)
        sample = [p for p in sample if p.path[level] == value]
        evidence.append(
            Evidence(
                level=LEVELS[level],
                value=value,
                lots=len(sample),
                offers=sum(len(r.verification.retained_offers) for r in sample),
            )
        )
    count, mean, second = _update(moments, sample, len(query.path))
    return Priors(
        expected_competitors_lambda=_intensity(count),
        comp_ratio_mean=mean.quantize(PRECISION),
        comp_ratio_std=max(PRECISION, (second - mean**2).sqrt().quantize(PRECISION)),
        evidence=tuple(evidence),
        eligible_lots=len(records),
        matched_lots=len(sample),
        excluded_lots=len(before) - len(records),
    )
