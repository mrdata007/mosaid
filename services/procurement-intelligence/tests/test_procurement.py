import json
from decimal import Decimal as D
from pathlib import Path

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from erp_core.profiles import CURRENT, DRAFT
from erp_core.types import CENT, ZERO, money
from procurement.bid_optimizer import (
    BordereauLine,
    ERPCosts,
    Simulation,
    Tender,
    allocate_bordereau_lp,
    compute_erp_bid_floor,
    optimize_total_bid,
    rank_retained_bids,
)

FIXTURES = json.loads((Path(__file__).parent / "fixtures/tender_minutes.json").read_text())


def tender(**fields):
    return Tender(
        **(
            dict(
                fiscal_date="2026-07-02",
                category="TRAVAUX",
                estimate="100",
                simulation=Simulation(n_simulations=50, grid_size=11, seed=5),
            )
            | fields
        )
    )


def bpde(code, quantity, reference, cost="0", principal=False):
    return BordereauLine(
        code=code,
        designation=code,
        quantity=quantity,
        cmup_unit_cost=cost,
        reference_unit_price=reference,
        is_principal_price=principal,
    )


@pytest.mark.parametrize("fixture", FIXTURES, ids=[v["reference"] for v in FIXTURES])
def test_published_minutes(fixture):
    r = rank_retained_bids(
        D(fixture["estimate"]), list(map(D, fixture["verified_offers"])), fixture["category"]
    )
    assert (r.reference_price, r.winning_offer, r.review) == (
        D(fixture["computed_p"]),
        D(fixture["awarded"]),
        fixture["review"],
    )


@pytest.mark.parametrize(
    ("category", "minimum"), [("TRAVAUX", "80"), ("FOURNITURES", "75"), ("SERVICES", "75")]
)
def test_inclusive_bounds(category, minimum):
    low = D(minimum)
    r = rank_retained_bids(D(100), [low - CENT, low, D(120), D("120.01")], category)
    assert r.retained == (low, D(120))


def test_exact_ranking_before_display_rounding():
    # P = 100.0075. The bid at the displayed 100.01 is above the real P.
    r = rank_retained_bids(D("100.01"), [D("100"), D("100.01")], "TRAVAUX")
    assert r.reference_price == D("100.01") and r.winning_offer == D(100)
    tie = rank_retained_bids(D(100), [D(100), D(100)], "TRAVAUX")
    assert tie.equivalent_offers == 2 and not tie.review
    with pytest.raises(ValueError):
        rank_retained_bids(D(100), [D(50)], "TRAVAUX")


def test_works_all_above_and_draft_alternative():
    bids = [D(108), D(110)]
    r = rank_retained_bids(D(100), bids, "TRAVAUX")
    assert (r.reference_price, r.winning_offer, r.review) == (D("104.50"), D(108), True)
    low_mode = DRAFT.model_copy(update={"attribution_mode": "LOWEST_RETAINED"})
    assert rank_retained_bids(D(100), [D(85), D(99), D(115)], "SERVICES", low_mode).winning_offer == D(85)


def test_floor_costs_and_structured_shortfall():
    costs = ERPCosts(
        caution_provisoire_fee="1.01",
        caution_definitive_fee="2.02",
        retenue_garantie_financing_cost="3.03",
        ajal_working_capital_cost="4.04",
        ras_tva_cash_drag_cost="5.05",
        min_net_margin_ht="6.06",
    )
    assert compute_erp_bid_floor(D(100), costs) == D("121.21")
    r = optimize_total_bid(tender(costs=costs), D(100))
    assert (r.verdict, r.shortfall_mad, r.optimal) == ("NO_BID_RECOMMENDED", D("1.21"), None)


def test_uniform_ttc_and_bond_face_distinct_from_fee():
    t = tender(estimate="120", basis="TTC", uniform_tva_rate="0.20", caution_provisoire_amount="2.40")
    r = optimize_total_bid(t, D(80))
    assert r.ceiling_ht == D(120)
    assert r.basis == "HT"
    assert all(p.bid_evaluation_basis == p.bid_ht for p in r.grid)
    assert r.grid[0].bid_evaluation_basis == D(80)
    assert r.grid == optimize_total_bid(tender(estimate="100"), D(80)).grid
    with pytest.raises(ValueError, match="art. 24"):
        optimize_total_bid(t.model_copy(update={"caution_provisoire_amount": D("2.41")}), D(80))
    with pytest.raises(ValueError):
        tender(basis="TTC")


def test_deterministic_simulation_exact_reference_and_profit():
    # Small positive lambda gives exactly one competitor in this seeded sample.
    sim = Simulation(n_simulations=100, grid_size=3, mean_r="1.10", std_r=0, lambda_m="0.00000001")
    t = tender(simulation=sim, costs=ERPCosts(min_net_margin_ht="10"))
    r = optimize_total_bid(t, D(90))
    assert r == optimize_total_bid(t, D(90))
    for point in r.grid:
        ref = rank_retained_bids(D(100), [point.bid_ht, D(110)], "TRAVAUX")
        winning_share = D(1) / ref.equivalent_offers if point.bid_ht == ref.winning_offer else ZERO
        assert point.expected_reference_price_mad == ref.reference_price
        assert point.win_probability == winning_share
        assert point.expected_net_profit_mad == money(winning_share * (point.bid_ht - D(90)))
        assert point.subcommission_review_risk == (winning_share if ref.review else ZERO)
    assert r.optimal.bid_ht == D(100)
    assert all(v == r.optimal.expected_reference_price_mad for v in r.reference_quantiles_mad.values())


def test_seeded_default_size_and_draft_limits():
    t = tender(simulation=Simulation(), regime=DRAFT.version)
    r = optimize_total_bid(t, D(75), DRAFT)
    assert r.grid[0].bid_ht == D(85) and r.grid[-1].bid_ht == D(115)
    assert r.optimal.expected_net_profit_mad == max(p.expected_net_profit_mad for p in r.grid)
    assert D(0) <= r.optimal.subcommission_review_risk <= r.optimal.win_probability <= D(1)
    assert (
        r.reference_quantiles_mad["p05"]
        <= r.reference_quantiles_mad["p50"]
        <= r.reference_quantiles_mad["p95"]
    )


def test_principal_weight_changes_solution_and_exact_cent_repair():
    target = D("349.99")
    r = allocate_bordereau_lp(target, [bpde("P", 3, 100, principal=True), bpde("N", 1, 50)], "TRAVAUX")
    assert r.submittable and [v.unit_price_ht for v in r.lines] == [D(100), D("49.99")]
    protected = allocate_bordereau_lp(
        D(205), [bpde("P", 1, 100, principal=True), bpde("N", 1, 100)], "TRAVAUX"
    )
    assert [v.unit_price_ht for v in protected.lines] == [D(100), D(105)]


@pytest.mark.parametrize("principal", [False, True])
def test_unrepresentable_quantity_residual(principal):
    r = allocate_bordereau_lp(D(100), [bpde("X", 3, 34, 28, principal)], "TRAVAUX")
    assert r.status == "ROUNDING_RESIDUAL" and not r.submittable and r.residual_mad == CENT


def test_fractional_extensions_and_printed_total_must_both_match():
    r = allocate_bordereau_lp(D("1.01"), [bpde("A", "0.5", "1.01"), bpde("B", "0.5", "1.01")], "TRAVAUX")
    assert not r.submittable and D(r.exact_difference) == 0 and r.residual_mad == -CENT


def test_markup_and_infeasible_paths():
    lines = [bpde("A", 1, 100, 95)]
    assert allocate_bordereau_lp(D(100), lines, "TRAVAUX", min_line_markup=D(".1")).status == "INFEASIBLE"
    assert allocate_bordereau_lp(D(110), lines, "TRAVAUX", min_line_markup=D(".1")).submittable
    with pytest.raises(ValueError, match="unique"):
        allocate_bordereau_lp(D(200), lines * 2, "TRAVAUX")


@given(st.integers(100, 50000), st.integers(1, 15), st.integers(0, 20))
@settings(max_examples=60, deadline=None)
def test_exact_feasible_allocation(reference_cents, quantity, increase):
    ref = reference_cents * CENT
    unit = money(ref * (1 + D(increase) / 100))
    unit = min(unit, (ref * CURRENT.alpha_max // CENT) * CENT)
    target = quantity * unit
    r = allocate_bordereau_lp(target, [bpde("A", quantity, ref, ref)], "TRAVAUX")
    assert r.submittable and sum(v.quantity * v.unit_price_ht for v in r.lines) == target
    assert ref <= r.lines[0].unit_price_ht <= ref * CURRENT.alpha_max


@pytest.mark.parametrize("field,value", [("estimate", 100.01), ("estimate", "100.001"), ("estimate", "NaN")])
def test_invalid_monetary_inputs(field, value):
    with pytest.raises(ValueError):
        tender(**{field: value})


def test_vectorized_scores_match_exact_per_scenario_oracle(monkeypatch):
    import numpy as np

    import procurement.bid_optimizer as opt

    opponents = [[93], [98, 105], [109, 110], [97, 100, 105]]
    monkeypatch.setattr(opt, "_positive_poisson", lambda *args: np.array([len(o) for o in opponents]))

    class FixedRatios:
        def rvs(self, *, size, random_state):
            return np.array([o + [100] * (size[1] - len(o)) for o in opponents]) / 100

    monkeypatch.setattr(opt, "truncnorm", lambda *args, **kwargs: FixedRatios())
    result = optimize_total_bid(tender(simulation=Simulation(n_simulations=4, grid_size=9)), D(80))
    for point in result.grid:
        wins = reviews = expected_p = ZERO
        for other in opponents:
            bids = [point.bid_ht, *map(D, other)]
            ranking = rank_retained_bids(D(100), bids, "TRAVAUX")
            share = D(1) / ranking.equivalent_offers if point.bid_ht == ranking.winning_offer else ZERO
            wins += share
            reviews += share if ranking.review else ZERO
            expected_p += (D(100) + sum(bids) / len(bids)) / 2
        assert point.win_probability == wins / 4
        assert point.subcommission_review_risk == reviews / 4
        assert point.expected_reference_price_mad == money(expected_p / 4)
