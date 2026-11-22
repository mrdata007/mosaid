from datetime import date
from decimal import Decimal as D

import pytest

from procurement.bayesian_calibrator import (
    PriorQuery,
    Publication,
    fit_priors,
    size_bucket,
)
from procurement.bid_optimizer import Simulation
from procurement.pmmp_scraper import (
    ConsultationKey,
    Minutes,
    Notice,
    PVOffer,
    verify_pv,
)


def pub(
    ref,
    *,
    count=2,
    ratio="1",
    estimate="100000",
    category="TRAVAUX",
    region="Oriental",
    org="abc",
    day=date(2025, 2, 1),
):
    estimate = D(estimate)
    offers = tuple(PVOffer(bidder=f"Supplier {i}", amount=estimate * D(ratio)) for i in range(count))
    minutes = Minutes(
        reference=None,
        lot="1",
        award_date=day,
        offers=offers,
        winner=offers[0].bidder,
        awarded_amount=offers[0].amount,
        published_reference=None,
        unsuccessful=False,
        flags=(),
    )
    key = ConsultationKey(ref_consultation=str(ref), org_acronyme=org)
    return Publication(
        key=key,
        canonical_url=key.canonical_url,
        lot="1",
        award_date=day,
        category=category,
        region=region,
        estimate=estimate,
        basis="HT",
        notice=Notice(),
        minutes=minutes,
        verification=verify_pv(minutes, estimate, category),
        notice_sha256=None,
        pv_sha256="a" * 64,
    )


def test_cold_start_is_an_optimizer_simulation_prior():
    priors = fit_priors([])
    assert (priors.expected_competitors_lambda, priors.comp_ratio_mean, priors.comp_ratio_std) == (
        5,
        1,
        D(".06"),
    )
    assert priors.eligible_lots == priors.matched_lots == priors.excluded_lots == 0
    custom = Simulation(n_simulations=27, grid_size=9, seed=9)
    assert priors.to_simulation(custom) == custom


@pytest.mark.parametrize(
    ("e", "bucket"),
    [("999999.99", "SMALL"), ("1000000", "MEDIUM"), ("4999999.99", "MEDIUM"), ("5000000", "LARGE")],
)
def test_size_bounds(e, bucket):
    assert size_bucket(D(e)) == bucket


def test_each_level_contributes_sibling_evidence_and_leaf_is_counted_once():
    records = [
        pub(1, category="SERVICES", ratio=".90"),
        pub(2, region="Fès", ratio=".92"),
        pub(3, org="def", ratio=".94"),
        pub(4, estimate="1200000", ratio=".96"),
        pub(5, ratio="1.06"),
    ]
    query = PriorQuery(category="TRAVAUX", region="  ORIENTAL ", org_acronyme="ABC", size_bucket="SMALL")
    prior = fit_priors(records, query)
    assert [(e.level, e.lots, e.offers) for e in prior.evidence] == [
        ("global", 5, 10),
        ("category", 4, 8),
        ("region", 3, 6),
        ("org_acronyme", 2, 4),
        ("size_bucket", 1, 2),
    ]
    # Each of these peer groups contains one lot and two historical competitors.
    expected = D(1)
    for ratio in (".90", ".92", ".94", ".96", "1.06"):
        expected = (12 * expected + 2 * D(ratio)) / 14
    assert prior.comp_ratio_mean == expected.quantize(D(".00000001"))
    assert D(".94") < prior.comp_ratio_mean < D("1.06") and prior.comp_ratio_std > 0
    assert fit_priors(list(reversed(records)), query) == prior
    # The sole lot does not become five training records simply because its path is deep.
    assert fit_priors(records[-1:], query).comp_ratio_mean == fit_priors(records[-1:]).comp_ratio_mean


def test_as_of_and_disputed_awards_do_not_train_the_optimizer():
    first, next_year = pub(1), pub(2, day=date(2026, 2, 1))
    disputed = pub(3).model_copy(
        update={"verification": first.verification.model_copy(update={"status": "MISMATCH"})}
    )
    actual = fit_priors([first, next_year, disputed], PriorQuery(as_of=date(2025, 12, 31)))
    assert actual.eligible_lots == actual.excluded_lots == actual.matched_lots == 1
    assert actual.to_simulation() == fit_priors([first]).to_simulation()
    assert fit_priors([first], PriorQuery(as_of=date(2024, 1, 1))).eligible_lots == 0


def test_sparse_leaf_borrows_from_region_and_unknown_leaf_backs_off():
    siblings = [pub(i, org="b", ratio="1.10", count=4) for i in range(1, 41)]
    sparse = pub(41, org="a", ratio=".82", count=1)
    query = dict(category="TRAVAUX", region="Oriental", size_bucket="SMALL")
    local = fit_priors(siblings + [sparse], PriorQuery(**query, org_acronyme="a"))
    absent = fit_priors(siblings, PriorQuery(**query, org_acronyme="unknown"))
    assert D(".82") < local.comp_ratio_mean < absent.comp_ratio_mean < D("1.10")
    assert local.expected_competitors_lambda < absent.expected_competitors_lambda
    assert absent.matched_lots == 0 and absent.eligible_lots == len(siblings)
    assert local.comp_ratio_std > 0 and absent.comp_ratio_std > 0


def test_positive_poisson_calibrates_observed_count_and_dispersion():
    narrow = [pub(i, count=2, org="a" if i % 2 else "b", ratio="1") for i in range(50)]
    wide = [pub(i, count=2, org="a" if i % 2 else "b", ratio="1.15" if i % 3 else ".85") for i in range(50)]
    result = fit_priors(narrow)
    lam = result.expected_competitors_lambda
    assert D("2") < lam / (1 - (-lam).exp()) < D("2.4")
    assert lam < 2 and result.comp_ratio_std < fit_priors(wide).comp_ratio_std
    many = [pub(i, count=12, ratio=".95") for i in range(50)]
    assert fit_priors(many).expected_competitors_lambda > 10


@pytest.mark.parametrize(
    "params",
    [
        {"region": "Oriental"},
        {"category": "TRAVAUX", "size_bucket": "SMALL"},
        {"category": "TRAVAUX", "region": "  "},
        {"category": "invalid"},
    ],
)
def test_invalid_hierarchy(params):
    with pytest.raises(ValueError):
        PriorQuery(**params)


def test_peer_dispersion_changes_the_empirical_prior_strength():
    # Global fit sees two independent category-level groups with repeat observations.
    same = [
        pub(i, category=cat, count=n, ratio=r)
        for i, (cat, n, r) in enumerate(
            [("TRAVAUX", 2, ".91"), ("TRAVAUX", 4, "1.09"), ("SERVICES", 2, ".91"), ("SERVICES", 4, "1.09")]
        )
    ]
    different = [
        pub(i, category=cat, count=n, ratio=r)
        for i, (cat, n, r) in enumerate(
            [("TRAVAUX", 2, ".90"), ("TRAVAUX", 3, ".91"), ("SERVICES", 9, "1.09"), ("SERVICES", 10, "1.10")]
        )
    ]
    stable, hetero = fit_priors(same), fit_priors(different)
    assert stable.expected_competitors_lambda < hetero.expected_competitors_lambda
    assert stable.comp_ratio_mean != hetero.comp_ratio_mean
    assert fit_priors(same + same) == stable
    with pytest.raises(ValueError, match="current PV revision"):
        fit_priors([same[0], same[0].model_copy(update={"region": "Another region"})])
