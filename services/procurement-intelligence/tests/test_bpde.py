from decimal import Decimal as D
from fractions import Fraction

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from erp_core.types import CENT, money
from procurement.bid_optimizer import BordereauLine, allocate_bordereau_lp


def item(code, ref, cost=0, qty=1, rate=None):
    return BordereauLine(
        code=code,
        designation=code,
        quantity=qty,
        reference_unit_price=ref,
        cmup_unit_cost=cost,
        tva_rate=rate,
    )


def test_all_bound_conflicts_are_identified_even_when_total_feasible():
    lines = [item("A", "10.01", 12), item("B", 5, 7), item("C", 100, 10)]
    result = allocate_bordereau_lp(D(122), lines, "TRAVAUX", min_line_markup=D(".01"))
    assert result.status == "INFEASIBLE" and result.aggregate_floor_shortfall_mad == 0
    assert [b.code for b in result.blocking_lines] == ["A", "B"]
    a, b = result.blocking_lines
    assert a.reasons == ("UNIT_FLOOR_ABOVE_CEILING",)
    assert a.markup_gap_per_unit_mad == D(".108")
    assert (a.unit_floor_ht, a.unit_ceiling_ht, a.gap_per_unit_mad) == (D("12.12"), D("12.01"), D(".11"))
    assert b.gap_per_unit_mad == D("1.07")
    assert result.submission_summary is None


def test_aggregate_diagnostic_is_exact_and_reports_each_floor_once():
    lines = [item("A", 10, 14, qty=3), item("B", 30, 9, qty="0.5")]
    result = allocate_bordereau_lp(D("53.00"), lines, "TRAVAUX")
    assert result.aggregate_floor_shortfall_mad == D("1.00")
    a, b = result.blocking_lines
    assert a.reasons == ("UNIT_FLOOR_ABOVE_CEILING", "TOTAL_FLOORS_ABOVE_TARGET")
    assert b.reasons == ("TOTAL_FLOORS_ABOVE_TARGET",)
    assert a.aggregate_gap_per_unit_exact == "1/3" and a.aggregate_change_per_unit_mad == D(".34")
    assert b.aggregate_gap_per_unit_exact == "2" and b.aggregate_change_per_unit_mad == 2
    for row in result.blocking_lines:
        assert Fraction(row.aggregate_gap_per_unit_exact) * Fraction(row.quantity) == Fraction(
            result.aggregate_floor_shortfall_mad
        )


def test_aggregate_fractional_cent_and_upper_limit_diagnostics():
    tiny = allocate_bordereau_lp(D(".01"), [item("x", ".03", qty=".5")], "TRAVAUX")
    assert tiny.aggregate_floor_shortfall_mad == D(".005")
    too_high = allocate_bordereau_lp(D(29), [item("a", 10, qty=2)], "TRAVAUX")
    (block,) = too_high.blocking_lines
    assert block.reasons == ("TOTAL_CEILINGS_BELOW_TARGET",)
    assert (too_high.aggregate_ceiling_shortfall_mad, block.gap_per_unit_mad) == (5, D("2.50"))


def test_all_five_tax_bands_and_rounding_once_per_band():
    # The two seven-percent lines each generate .0035 MAD of tax.
    lines = [
        item(str(i), base, rate=rate)
        for i, (base, rate) in enumerate(
            [("1.00", 0), (".05", 7), (".05", 7), ("4.55", 10), ("3.25", 14), ("2.25", 20)]
        )
    ]
    result = allocate_bordereau_lp(D("11.15"), lines, "FOURNITURES")
    s = result.submission_summary
    assert result.submittable and s.total_ht == result.target_ht == D("11.15")
    assert [(g.tva_rate, g.base_ht, g.tva) for g in s.by_rate] == [
        (0, D("1.00"), 0),
        (7, D(".10"), D(".01")),
        (10, D("4.55"), D(".46")),
        (14, D("3.25"), D(".46")),
        (20, D("2.25"), D(".45")),
    ]
    assert s.total_tva == D("1.38") and s.total_ttc == D("12.53")
    assert all(g.base_ht + g.tva == g.total_ttc for g in s.by_rate)


def test_omitted_rates_and_unreconciled_prices_have_no_tax_summary():
    legacy = allocate_bordereau_lp(D(100), [item("a", 100)], "TRAVAUX")
    assert legacy.submittable and legacy.missing_tva_codes == ("a",) and legacy.submission_summary is None
    residual = allocate_bordereau_lp(D("30.01"), [item("a", 10, qty=3, rate=20)], "SERVICES")
    assert residual.status == "ROUNDING_RESIDUAL" and residual.submission_summary is None


@pytest.mark.parametrize("rate", [1, 5, 19, 21, "0.20", True])
def test_reject_unsupported_rate(rate):
    with pytest.raises(ValueError):
        item("a", 100, rate=rate)


@given(
    st.lists(
        st.tuples(st.integers(1, 100000), st.integers(1, 10), st.sampled_from([0, 7, 10, 14, 20])),
        min_size=1,
        max_size=6,
    )
)
@settings(max_examples=35, deadline=None)
def test_mixed_bpde_cross_totals(values):
    lines = [item(str(i), p * CENT, qty=q, rate=r) for i, (p, q, r) in enumerate(values)]
    target = sum(line.quantity * line.reference_unit_price for line in lines)
    result = allocate_bordereau_lp(target, lines, "TRAVAUX")
    by_rate = {
        rate: sum(p * CENT * q for p, q, r in values if r == rate) for rate in {r for _, _, r in values}
    }
    tax = sum(money(base * rate / 100) for rate, base in by_rate.items())
    assert result.submission_summary.total_ttc == target + tax
