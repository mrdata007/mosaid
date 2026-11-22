from datetime import date
from decimal import ROUND_CEILING, ROUND_FLOOR, Decimal
from fractions import Fraction
from math import lcm
from typing import Literal

import numpy as np
from pydantic import Field, model_validator
from scipy import sparse
from scipy.optimize import linprog
from scipy.stats import truncnorm

from erp_core.profiles import CURRENT, PROFILES, Category, ProcurementRegimeConfig
from erp_core.types import (
    CENT,
    ONE,
    ZERO,
    Amount,
    Audit,
    Model,
    Money,
    Number,
    Price,
    Quantity,
    Rate,
    TvaPercent,
    audit,
    exact,
    exact_arithmetic,
    money,
)

ART_44 = "Décret n° 2-22-431, arts. 43-II et 44-A/B"
ART_44C = "Décret n° 2-22-431, art. 44-C (prix unitaires principaux)"


class ERPCosts(Model):
    caution_provisoire_fee: Amount = ZERO
    caution_definitive_fee: Amount = ZERO
    retenue_garantie_financing_cost: Amount = ZERO
    ajal_working_capital_cost: Amount = ZERO
    ras_tva_cash_drag_cost: Amount = ZERO
    min_net_margin_ht: Amount = ZERO


@exact_arithmetic
def compute_erp_bid_floor(cmup_direct_cost_ht: Amount, costs: ERPCosts) -> Decimal:
    direct = exact(cmup_direct_cost_ht)
    if direct < 0 or direct != money(direct):
        raise ValueError("Direct cost must be a nonnegative MAD amount in centimes")
    return money(direct + sum(costs.model_dump().values(), ZERO))


class Simulation(Model):
    n_simulations: int = Field(25_000, ge=1, le=100_000)
    seed: int = Field(42, ge=0)
    lambda_m: Number = Field(default=Decimal(5), gt=0, le=64)
    mean_r: Number = Decimal("1")
    std_r: Number = Field(default=Decimal("0.06"), ge=0)
    grid_size: int = Field(101, ge=2, le=501)


class Tender(Model):
    fiscal_date: date
    category: Category
    estimate: Price
    basis: Literal["HT", "TTC"] = "HT"
    uniform_tva_rate: Rate | None = None  # Fraction, e.g. 0.20
    regime: str = CURRENT.version
    caution_provisoire_amount: Amount | None = None  # Face value in the estimate's basis
    costs: ERPCosts = ERPCosts()
    simulation: Simulation = Simulation()

    @model_validator(mode="after")
    def consistent_basis(self):
        if (self.basis == "TTC") != (self.uniform_tva_rate is not None):
            raise ValueError("Provide a uniform TVA rate exactly when the estimate is TTC")
        return self

    def quote(self, ht: Decimal) -> Decimal:
        return ht + money(ht * (self.uniform_tva_rate or ZERO))


class ReferenceResult(Model):
    reference_price: Money
    winning_offer: Money
    equivalent_offers: int
    review: bool
    retained: tuple[Price, ...]
    audit: Audit


@exact_arithmetic
def rank_retained_bids(
    estimate: Decimal, offers: list[Decimal], category: Category, regime: ProcurementRegimeConfig = CURRENT
) -> ReferenceResult:
    estimate = exact(estimate)
    if estimate <= 0 or estimate != money(estimate):
        raise ValueError("Estimate must be positive and expressed in centimes")
    bids = [exact(value) for value in offers]
    if any(bid <= 0 or bid != money(bid) for bid in bids):
        raise ValueError("Offer must be positive and expressed in centimes")
    retained = sorted(
        b for b in bids if estimate * regime.lower(category) <= b <= estimate * regime.alpha_max
    )
    if not retained:
        raise ValueError("No admissible offers")
    count = len(retained)
    numerator = estimate * count + sum(retained)
    denominator = 2 * count
    below = [b for b in retained if b * denominator <= numerator]
    use_reference = regime.attribution_mode == "MIEUX_DISANTE_BELOW_P"
    winner = below[-1] if below and use_reference else retained[0]
    return ReferenceResult(
        reference_price=money(numerator / denominator),
        winning_offer=winner,
        equivalent_offers=retained.count(winner),
        review=use_reference and not below,
        retained=tuple(retained),
        audit=audit(
            "award", ART_44, regime.version, numerator=numerator, denominator=denominator, winner=winner
        ),
    )


class GridPoint(Model):
    bid_ht: Money
    bid_evaluation_basis: Money
    win_probability: Rate
    expected_net_profit_mad: Money
    expected_reference_price_mad: Money
    subcommission_review_risk: Rate


class BidResult(Model):
    verdict: Literal["OPTIMAL", "NO_BID_RECOMMENDED"]
    basis: Literal["HT", "TTC"]
    floor_ht: Money
    ceiling_ht: Money
    shortfall_mad: Amount = ZERO
    optimal: GridPoint | None = None
    reference_quantiles_mad: dict[str, Money] = Field(default_factory=dict)
    grid: tuple[GridPoint, ...] = ()
    audit: tuple[Audit, ...]


def _positive_poisson(rng, lam, size):
    # Inverse conditional CDF avoids repeated zero draws for tiny intensities.
    if lam < 1:
        draws = rng.random(size)
        counts = np.ones(size, dtype=np.int64)
        mass = lam / np.expm1(lam)
        cumulative = mass
        k = 1
        while np.any(draws > cumulative):
            counts[draws > cumulative] += 1
            k += 1
            mass *= lam / k
            cumulative = min(1.0, cumulative + mass)
            if mass < np.finfo(float).eps:
                break
        return counts
    counts = rng.poisson(lam, size)
    while (empty := counts == 0).any():
        counts[empty] = rng.poisson(lam, int(empty.sum()))
    return counts


def _scenarios(tender, estimate_ht, regime, candidates):
    sim = tender.simulation
    rng = np.random.default_rng(sim.seed)
    n = sim.n_simulations
    counts = _positive_poisson(rng, float(sim.lambda_m), n)
    sums = np.zeros(n, dtype=np.int64)
    tie_bins = int(counts.max()) + 2
    wins = np.zeros((len(candidates), tie_bins), dtype=np.int64)
    reviews = np.zeros_like(wins)
    estimate = int(estimate_ht / CENT)
    low, high = regime.lower(tender.category), regime.alpha_max
    inside_low = int((estimate * low).to_integral_value(rounding=ROUND_FLOOR)) + 1
    inside_high = int((estimate * high).to_integral_value(rounding=ROUND_CEILING)) - 1
    if inside_low > inside_high:
        raise ValueError("Regulatory interval contains no strictly interior competitor centime")
    if not sim.std_r and not low < sim.mean_r < high:
        raise ValueError("A constant competitor ratio must be strictly inside the regime")
    if sim.std_r:
        distribution = truncnorm(
            float((low - sim.mean_r) / sim.std_r),
            float((high - sim.mean_r) / sim.std_r),
            loc=float(sim.mean_r),
            scale=float(sim.std_r),
        )
    for start in range(0, n, 1024):
        rows = slice(start, min(start + 1024, n))
        m = counts[rows]
        shape = (len(m), int(m.max()))
        ratios = (
            distribution.rvs(size=shape, random_state=rng) if sim.std_r else np.full(shape, float(sim.mean_r))
        )
        if not np.isfinite(ratios).all():
            raise ValueError("Posterior parameters exceed numerical precision for the truncated distribution")
        quotes = np.clip(np.floor(ratios * estimate + 0.5), inside_low, inside_high).astype(np.int64)
        valid = np.arange(shape[1]) < m[:, None]
        sums[rows] = np.where(valid, quotes, 0).sum(axis=1)
        minimum = np.where(valid, quotes, inside_high + 1).min(axis=1)
        denominator = 2 * (m + 1)
        scaled_offers = quotes * denominator[:, None]
        base = estimate * (m + 1) + sums[rows]
        for j, bid in enumerate(candidates):
            numerator = base + bid
            tied = 1 + ((quotes == bid) & valid).sum(axis=1)
            if regime.attribution_mode == "LOWEST_RETAINED":
                wins[j] += np.bincount(tied[bid <= minimum], minlength=tie_bins)
                continue
            own_below = bid * denominator <= numerator
            better_below = ((quotes > bid) & valid & (scaled_offers <= numerator[:, None])).any(axis=1)
            fallback = ~own_below & (bid <= minimum)
            wins[j] += np.bincount(tied[(own_below & ~better_below) | fallback], minlength=tie_bins)
            reviews[j] += np.bincount(tied[fallback], minlength=tie_bins)
    return counts, sums, wins, reviews


def _mean_mad(centime_numerator: int, denominator: int) -> Decimal:
    """Round the exact ratio half-up, including means exactly on a half-cent."""
    whole, remainder = divmod(abs(centime_numerator), denominator)
    cents = whole + int(2 * remainder >= denominator)
    return money(CENT * (cents if centime_numerator >= 0 else -cents))


def _reference_quantiles(bases, factors, bid, denominator):
    values = sorted(base + bid * factor for base, factor in zip(bases, factors, strict=True))
    last = len(values) - 1
    quantiles = {}
    for percentile in (5, 50, 95):
        index, remainder = divmod(last * percentile, 100)
        numerator = (100 - remainder) * values[index] + remainder * values[min(index + 1, last)]
        quantiles[f"p{percentile:02}"] = _mean_mad(numerator, 100 * denominator)
    return quantiles


@exact_arithmetic
def optimize_total_bid(
    tender: Tender, cmup_direct_cost_ht: Decimal, regime: ProcurementRegimeConfig | None = None
) -> BidResult:
    regime = regime or PROFILES.tender_on(tender.fiscal_date, tender.regime)
    if tender.regime != regime.version or tender.fiscal_date < regime.effective_from:
        raise ValueError("Tender and effective procurement profile disagree")
    guarantee_cap = (tender.estimate * regime.caution_provisoire_cap_pct).quantize(CENT, rounding=ROUND_FLOOR)
    if tender.caution_provisoire_amount is not None and tender.caution_provisoire_amount > guarantee_cap:
        raise ValueError(f"Décret 2-22-431 art. 24: provisional guarantee exceeds {guarantee_cap} MAD")
    floor = compute_erp_bid_floor(cmup_direct_cost_ht, tender.costs)
    estimate_ht = money(tender.estimate / (ONE + (tender.uniform_tva_rate or ZERO)))
    lo = int(
        (max(floor, estimate_ht * regime.lower(tender.category)) / CENT).to_integral_value(ROUND_CEILING)
    )
    hi = int((estimate_ht * regime.alpha_max / CENT).to_integral_value(ROUND_FLOOR))
    logs = [
        audit(
            "guarantee_cap",
            "Décret 2-22-431, art. 24",
            regime.version,
            estimate=tender.estimate,
            basis=tender.basis,
            cap=guarantee_cap,
            face=tender.caution_provisoire_amount,
        ),
        audit(
            "erp_floor",
            ART_44 + " ; politique ERP de marge HT",
            regime.version,
            cmup_direct_cost_ht=cmup_direct_cost_ht,
            estimate_ht=estimate_ht,
            **tender.costs.model_dump(),
            floor_ht=floor,
            ceiling_ht=hi * CENT,
        ),
    ]
    common = dict(basis="HT", floor_ht=floor, ceiling_ht=hi * CENT)
    if lo > hi:
        return BidResult(
            **common,
            verdict="NO_BID_RECOMMENDED",
            shortfall_mad=max(ZERO, floor - hi * CENT),
            audit=tuple(logs),
        )
    steps = min(hi - lo, tender.simulation.grid_size - 1)
    ht = [CENT * (lo + (hi - lo) * i // max(steps, 1)) for i in range(steps + 1)]
    quoted = [int(b / CENT) for b in ht]
    counts, sums, wins, reviews = _scenarios(tender, estimate_ht, regime, quoted)
    n = tender.simulation.n_simulations
    estimate = int(estimate_ht / CENT)
    base = estimate * (counts + 1) + sums
    # Integer weights share a common denominator across scenarios. Python ints
    # also avoid overflow when adding many individually valid large MAD bids.
    divisors = 2 * (counts + 1)
    reference_den = lcm(*map(int, np.unique(divisors)))
    factors = [reference_den // int(d) for d in divisors]
    bases = [int(value) * factor for value, factor in zip(base, factors, strict=True)]
    base_sum, factor_sum = sum(bases), sum(factors)
    tie_den = lcm(*range(1, wins.shape[1]))
    tie_weights = [tie_den // k for k in range(1, wins.shape[1])]
    probability_den = tie_den * n
    variable_cost = floor - tender.costs.min_net_margin_ht
    grid, scores = [], []
    for j, bid_ht in enumerate(ht):
        win_units = sum(int(count) * w for count, w in zip(wins[j, 1:], tie_weights, strict=True))
        review_units = sum(int(count) * w for count, w in zip(reviews[j, 1:], tie_weights, strict=True))
        profit_cents_numerator = int((bid_ht - variable_cost) / CENT) * win_units
        grid.append(
            GridPoint(
                bid_ht=bid_ht,
                bid_evaluation_basis=quoted[j] * CENT,
                win_probability=(Decimal(win_units) / probability_den).quantize(Decimal("0.00000001")),
                expected_net_profit_mad=_mean_mad(profit_cents_numerator, probability_den),
                expected_reference_price_mad=_mean_mad(base_sum + quoted[j] * factor_sum, n * reference_den),
                subcommission_review_risk=(Decimal(review_units) / probability_den).quantize(
                    Decimal("0.00000001")
                ),
            )
        )
        scores.append((profit_cents_numerator, win_units, -bid_ht))
    best = max(range(len(ht)), key=scores.__getitem__)
    quantiles = _reference_quantiles(bases, factors, quoted[best], reference_den)
    logs.append(
        audit(
            "optimization",
            ART_44 + " ; hypothèses ERP (simulation et revue du cas B)",
            regime.version,
            seed=tender.simulation.seed,
            simulations=n,
            lambda_m=tender.simulation.lambda_m,
            posterior_mean=tender.simulation.mean_r,
            posterior_std=tender.simulation.std_r,
            alpha_min=regime.lower(tender.category),
            alpha_max=regime.alpha_max,
            bid_ht=ht[best],
            attribution=regime.attribution_mode,
            objective="expected_net_profit_mad",
        )
    )
    return BidResult(
        **common,
        verdict="OPTIMAL",
        optimal=grid[best],
        grid=tuple(grid),
        audit=tuple(logs),
        reference_quantiles_mad=quantiles,
    )


class LineSpec(Model):
    code: str = Field(min_length=1)
    designation: str = Field(min_length=1)
    quantity: Quantity
    reference_unit_price: Price
    is_principal_price: bool = False
    tva_rate: TvaPercent | None = None  # Percentage points. An omitted rate is unknown.


class BordereauLine(LineSpec):
    cmup_unit_cost: Amount


class AllocatedLine(Model):
    code: str
    quantity: Quantity
    unit_price_ht: Money
    total_ht: Money
    tva_rate: TvaPercent | None


class BlockingLine(Model):
    code: str
    quantity: Quantity
    reasons: tuple[
        Literal["UNIT_FLOOR_ABOVE_CEILING", "TOTAL_FLOORS_ABOVE_TARGET", "TOTAL_CEILINGS_BELOW_TARGET"], ...
    ]
    unit_floor_ht: Decimal
    unit_ceiling_ht: Decimal
    # Unrounded difference between the economic floor and the regulatory ceiling.
    markup_gap_per_unit_mad: Decimal
    unit_bound_gap_per_unit_mad: Decimal
    # Exact ratio in MAD per unit, including non-terminating decimal quotients.
    aggregate_gap_per_unit_exact: str
    # Minimum printable unit-price change, holding the other lines at their bounds.
    gap_per_unit_mad: Decimal
    aggregate_change_per_unit_mad: Decimal


class TaxSubtotal(Model):
    tva_rate: TvaPercent
    base_ht: Money
    tva: Money
    total_ttc: Money


class SubmissionSummary(Model):
    total_ht: Money
    by_rate: tuple[TaxSubtotal, ...]
    total_tva: Money
    total_ttc: Money


def _submission_summary(lines):
    bases = {}
    for line in lines:
        bases[line.tva_rate] = bases.get(line.tva_rate, ZERO) + line.total_ht
    groups = []
    for rate, base in sorted(bases.items()):
        tax = money(base * rate / 100)
        groups.append(TaxSubtotal(tva_rate=rate, base_ht=base, tva=tax, total_ttc=base + tax))
    ht = sum(bases.values(), ZERO)
    tax = sum((g.tva for g in groups), ZERO)
    return SubmissionSummary(total_ht=ht, by_rate=tuple(groups), total_tva=tax, total_ttc=ht + tax)


class Allocation(Model):
    status: Literal["ALLOCATED", "INFEASIBLE", "ROUNDING_RESIDUAL"]
    submittable: bool
    target_ht: Money
    lines: tuple[AllocatedLine, ...] = ()
    residual_mad: Money | None = None
    exact_difference: str | None = None  # Preserves a fractional cent from fractional quantities.
    reason: str | None = None
    blocking_lines: tuple[BlockingLine, ...] = ()
    aggregate_floor_shortfall_mad: Decimal = ZERO
    aggregate_ceiling_shortfall_mad: Decimal = ZERO
    submission_summary: SubmissionSummary | None = None
    missing_tva_codes: tuple[str, ...] = ()
    audit: Audit


@exact_arithmetic
def allocate_bordereau_lp(
    target: Decimal,
    lines: list[BordereauLine],
    category: Category,
    regime: ProcurementRegimeConfig = CURRENT,
    min_line_markup: Decimal = ZERO,
) -> Allocation:
    target, markup = exact(target), exact(min_line_markup)
    if target <= 0 or target != money(target) or markup < 0 or not lines:
        raise ValueError("A positive centime target, lines and nonnegative markup are required")
    if len({line.code for line in lines}) != len(lines):
        raise ValueError("BPDE codes must be unique")
    low = [
        max(
            line.cmup_unit_cost * (ONE + markup), regime.lower(category) * line.reference_unit_price
        ).quantize(CENT, rounding=ROUND_CEILING)
        for line in lines
    ]
    high = [
        (line.reference_unit_price * regime.alpha_max).quantize(CENT, rounding=ROUND_FLOOR) for line in lines
    ]
    quantities = [line.quantity for line in lines]

    def total(units):
        return sum((q * u for q, u in zip(quantities, units, strict=True)), ZERO)

    minimum, maximum = total(low), total(high)
    floor_gap, ceiling_gap = max(ZERO, minimum - target), max(ZERO, target - maximum)
    facts = dict(target=target, minimum_total=minimum, maximum_total=maximum, markup=markup)

    def infeasible(reason):
        blockers = []
        for line, lower, upper in zip(lines, low, high, strict=True):
            reasons = []
            if lower > upper:
                reasons.append("UNIT_FLOOR_ABOVE_CEILING")
            if floor_gap and lower:
                reasons.append("TOTAL_FLOORS_ABOVE_TARGET")
            if ceiling_gap:
                reasons.append("TOTAL_CEILINGS_BELOW_TARGET")
            if reasons:
                change = (max(floor_gap, ceiling_gap) / line.quantity).quantize(CENT, rounding=ROUND_CEILING)
                raw_gap = line.cmup_unit_cost * (ONE + markup) - regime.alpha_max * line.reference_unit_price
                blockers.append(
                    BlockingLine(
                        code=line.code,
                        quantity=line.quantity,
                        reasons=tuple(reasons),
                        unit_floor_ht=lower,
                        unit_ceiling_ht=upper,
                        markup_gap_per_unit_mad=max(ZERO, raw_gap),
                        unit_bound_gap_per_unit_mad=max(ZERO, lower - upper),
                        aggregate_gap_per_unit_exact=str(
                            Fraction(max(floor_gap, ceiling_gap)) / Fraction(line.quantity)
                        ),
                        gap_per_unit_mad=max(lower - upper, change),
                        aggregate_change_per_unit_mad=change,
                    )
                )
        return Allocation(
            status="INFEASIBLE",
            submittable=False,
            target_ht=target,
            reason=reason,
            blocking_lines=tuple(blockers),
            aggregate_floor_shortfall_mad=floor_gap,
            aggregate_ceiling_shortfall_mad=ceiling_gap,
            audit=audit("bpde_infeasible", ART_44C, regime.version, reason=reason, **facts),
        )

    if any(a > b for a, b in zip(low, high, strict=True)) or floor_gap or ceiling_gap:
        return infeasible("Target outside attainable unit-price and markup bounds")
    size = len(lines)
    refs = np.array([float(line.reference_unit_price) for line in lines])
    identity, diagonal = sparse.eye(size), sparse.diags(refs)
    # u - r <= r*z and r - u <= r*z
    aub = sparse.bmat([[identity, -diagonal], [-identity, -diagonal]], format="csr")
    obj = np.r_[np.zeros(size), [3 if line.is_principal_price else 1 for line in lines]]
    bounds = [(float(a), float(b)) for a, b in zip(low, high, strict=True)] + [(0, None)] * size
    result = linprog(
        obj,
        A_ub=aub,
        b_ub=np.r_[refs, -refs],
        A_eq=[np.r_[np.array(quantities, dtype=float), np.zeros(size)]],
        b_eq=[float(target)],
        bounds=bounds,
        method="highs",
    )
    if not result.success:
        return infeasible(f"HiGHS: {result.message}")
    units = [
        min(b, max(a, money(Decimal(str(u))))) for u, a, b in zip(result.x[:size], low, high, strict=True)
    ]
    delta = target - total(units)
    adjustable = [i for i, line in enumerate(lines) if not line.is_principal_price]
    if delta and adjustable:
        i = max(adjustable, key=lambda k: quantities[k] * units[k])
        proposed = money(units[i] + delta / quantities[i])
        if low[i] <= proposed <= high[i] and (proposed - units[i]) * quantities[i] == delta:
            units[i] = proposed
    allocations = tuple(
        AllocatedLine(
            code=line.code,
            quantity=line.quantity,
            unit_price_ht=u,
            total_ht=money(line.quantity * u),
            tva_rate=line.tva_rate,
        )
        for line, u in zip(lines, units, strict=True)
    )
    raw_difference = target - total(units)
    printed_difference = target - sum((line.total_ht for line in allocations), ZERO)
    success = raw_difference == printed_difference == 0
    missing_rates = tuple(line.code for line in allocations if line.tva_rate is None)
    return Allocation(
        status="ALLOCATED" if success else "ROUNDING_RESIDUAL",
        submittable=success,
        target_ht=target,
        lines=allocations,
        missing_tva_codes=missing_rates,
        submission_summary=_submission_summary(allocations) if success and not missing_rates else None,
        residual_mad=money(raw_difference or printed_difference),
        exact_difference=str(raw_difference),
        reason=None if success else "No exact permitted centime adjustment",
        audit=audit(
            "bpde_reconciliation",
            ART_44C + " ; contrôle arithmétique ERP",
            regime.version,
            raw_difference=raw_difference,
            printed_difference=printed_difference,
            **facts,
        ),
    )
