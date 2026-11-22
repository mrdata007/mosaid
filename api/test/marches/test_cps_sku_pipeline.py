from pathlib import Path
from io import BytesIO
import os
import subprocess
import sys

import numpy as np
import pytest

from worker.cps_parser import parse_cps
from worker.layout import Page, Row
from worker.optimizer import allocate_bordereau_lp, line_total, optimize
from worker.sku_matcher import MatchCalibration, PgvectorEmbeddings, match_lines, unit

FIXTURES = Path(__file__).parent / "fixtures"


def sku(key="pipe", name="Tube PVC PN16 DN110", base="barre de 6m", price="6000"):
    return {"id": key, "name": name, "baseUnit": base, "conversions": {}, "cmup": price, "aliases": []}


def test_two_page_vector_pdf_and_terms():
    doc = parse_cps((FIXTURES / "bordereau.pdf").read_bytes())
    assert doc["issues"] == []
    assert [(l["priceNo"], l["quantity"], l["sources"][0]["page"]) for l in doc["lines"]] == [
        ("1", "3000.00", 1),
        ("2", "2000.00", 2),
    ]
    assert doc["lines"][0]["sources"][0]["bbox"] == [35, 120, 574, 146]
    assert doc["lines"][1]["printedUnitHtCentimes"] == "1500"
    risk = doc["compliance"]
    assert (risk["cautionProvisoireCentimes"], risk["delaiExecutionDays"]) == ("300000", 90)
    assert (risk["penaliteRetardRatePerDay"], risk["penaliteRetardCap"]) == ("0.001", "0.08")
    assert risk["prixUnitairesPrincipaux"] == ["2"]
    assert risk["qualifications"] and risk["certificatesAndSamples"]


def test_headerless_continuation_has_real_original_page():
    lines = parse_cps((FIXTURES / "suite.pdf").read_bytes())["lines"]
    assert [l["sources"][0]["page"] for l in lines] == [1, 2]


def test_quality_weighted_study_requires_its_own_award_rule():
    doc = parse_cps((FIXTURES / "bordereau.pdf").read_bytes(), declared_method="technical_financial")
    assert {"reason": "award_method_requires_review", "method": "technical_financial"} in doc["issues"]


def test_layout_fallback_on_only_borderless_page():
    class Layout:
        def extract(self, raw, pages):
            assert raw.startswith(b"%PDF") and pages == [2]
            return [
                Page(
                    2,
                    "",
                    [
                        [
                            Row(("N° Prix", "Désignation", "Unité", "Quantité"), (20, 35, 560, 50)),
                            Row(("2", "Vanne DN200", "U", "3,25"), (20, 50, 560, 62)),
                        ]
                    ],
                )
            ]

    doc = parse_cps((FIXTURES / "borderless.pdf").read_bytes(), Layout())
    assert doc["lines"][1]["sources"] == [{"page": 2, "bbox": [20, 50, 560, 62]}]
    assert doc["lines"][1]["quantity"] == "3.25"


def test_no_provenance_requires_review():
    class Layout:
        def extract(self, raw, pages):
            return [
                Page(
                    2,
                    "",
                    [
                        [
                            Row(("N° Prix", "Désignation", "Unité", "Quantité"), None),
                            Row(("2", "Vanne", "U", "3"), None),
                        ]
                    ],
                )
            ]

    doc = parse_cps((FIXTURES / "borderless.pdf").read_bytes(), Layout())
    assert any(i["reason"] == "missing_row_bounds" for i in doc["issues"])


class FavorLast:
    def similarities(self, queries, documents):
        return np.tile(np.linspace(0.1, 1, len(documents)), (len(queries), 1))


def test_rrf_and_six_metre_stock_even_against_bad_semantic_vote():
    line = parse_cps((FIXTURES / "bordereau.pdf").read_bytes())["lines"][0]
    good, bad = sku(), sku("bad", "Tube PVC PN16 DN160")
    calibration = MatchCalibration([(0.20, False), (0.55, False), (0.90, True), (0.99, True)])
    (result,) = match_lines([line], [good, bad], provider=FavorLast(), calibration=calibration)
    assert result["itemId"] == "pipe" and result["cmupUnitHtCentimes"] == "1000"
    assert result["matchLevel"] == "HIGH" and result["sources"] == line["sources"]
    (wrong,) = match_lines([line], [bad], provider=FavorLast())
    assert wrong["matchConfidence"] < 0.40 and wrong["matchLevel"] == "REVIEW_REQUIRED"
    assert wrong["cmupUnitHtCentimes"] is None and wrong["itemId"] is None
    (undecided,) = match_lines([line], [good])
    assert undecided["matchLevel"] == "MEDIUM" and undecided["itemId"] is None


@pytest.mark.parametrize(
    ("query", "candidate"),
    [
        ("Câble 4×16 mm²", "Cable 4x25mm2"),
        ("Cable 16mm2", "câble 25 mm²"),
        ("Tube PN10 DN110", "Tube PN16 DN110"),
        ("Moteur 230 V", "Moteur 400V"),
        ("Tube ISO 1452", "Tube ISO 4422"),
    ],
)
def test_hard_conflict_never_auto_costs(query, candidate):
    line = {"designation": query, "unit": "U", "sources": [{"page": 1, "bbox": [0, 0, 2, 4]}]}
    (result,) = match_lines([line], [sku("bad", candidate, "U")])
    assert result["reason"] == "conflicting_specifications" and result["matchConfidence"] < 0.40


def test_aliases_do_not_override_conflicting_catalog_and_equal_matches_need_review():
    line = {"designation": "Tube PVC PN16 DN110", "unit": "ml", "sources": []}
    wrong = sku("bad", "Tube PVC PN16 DN160")
    wrong["aliases"] = [line["designation"]]
    assert match_lines([line], [wrong])[0]["itemId"] is None
    assert match_lines([line], [sku(), sku("duplicate")])[0]["reason"] == "ambiguous_match"
    for c, reason in [(sku(price=None), "unverified_ht_cmup"), (sku(base="U"), "unknown_unit_conversion")]:
        assert match_lines([line], [c])[0]["reason"] == reason
    assert match_lines([line], [sku()], basis="ttc")[0]["cmupUnitHtCentimes"] is None


def test_labeled_calibration_and_unit_map():
    cal = MatchCalibration([(0.1, False), (0.5, False), (0.9, True), (0.99, True)])
    assert cal.score(0.1) < 0.4 and cal.score(0.99) >= 0.85
    assert [unit(x) for x in ["pièce", "ensemble", "m", "m²", "m³", "tonne", "kg", "forfait"]] == [
        "U",
        "Ens",
        "ml",
        "m2",
        "m3",
        "T",
        "Kg",
        "Forfait",
    ]


def test_fractional_stock_centimes_are_rounded_once_for_the_whole_cost_line():
    line = {
        "priceNo": "1",
        "designation": "Tube PVC PN16 DN110",
        "unit": "ml",
        "quantity": "60",
        "sources": [{"page": 1, "bbox": [1, 2, 3, 4]}],
    }
    (matched,) = match_lines(
        [line], [sku(price="103")], calibration=MatchCalibration([(0.5, False), (0.99, True)])
    )
    assert matched["cmupUnitHtCentimes"] == "17" and matched["estimatedCostCentimes"] == "1030"
    offer = optimize(
        [matched],
        1150,
        "travaux",
        {"expectedCompetitorsLambda": 2, "compRatioMean": 0.98, "compRatioStd": 0.01},
    )
    assert offer["costHtCentimes"] == "1030" and int(offer["lines"][0]["unitPriceHtCentimes"]) >= 18


def test_integer_lp_checks_fractional_quantities_and_infeasible_targets():
    for target in range(40, 75):
        qty, cost = [1500, 2250], [4, 5]
        prices = allocate_bordereau_lp(qty, cost, target)
        feasible = any(
            line_total(qty[0], a) + line_total(qty[1], b) == target for a in range(4, 50) for b in range(5, 40)
        )
        assert (prices is not None) == feasible
        if prices:
            assert sum(line_total(q, p) for q, p in zip(qty, prices)) == target
    assert allocate_bordereau_lp([6000], [1000], 6001) is None


def test_pricing_seed_repeatability_and_cost_floor():
    lines = [{"quantity": "6", "cmupUnitHtCentimes": "1000", "priceNo": "1", "itemId": "pipe"}]
    priors = {"expectedCompetitorsLambda": 2, "compRatioMean": 0.96, "compRatioStd": 0.02}
    result = optimize(lines, 10000, "travaux", priors)
    assert result == optimize(lines, 10000, "travaux", priors)
    assert int(result["bidHtCentimes"]) == 6 * int(result["lines"][0]["unitPriceHtCentimes"])
    assert optimize(lines, 1000, "travaux", priors) is None


def test_one_hundred_page_bordereau_preserves_page_and_exact_quantity():
    from reportlab.pdfgen.canvas import Canvas
    from reportlab.platypus import Table, TableStyle

    stream = BytesIO()
    pdf = Canvas(stream)
    for page in range(1, 101):
        rows = [
            ["N° Prix", "Désignation", "Unité", "Quantité"],
            [str(page), "Vanne DN110", "U", "2,125"],
            ["", "À reporter", "", "2,125"],
        ]
        grid = Table(rows, colWidths=[70, 240, 65, 85], rowHeights=20)
        grid.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 1, "black")]))
        grid.wrapOn(pdf, 500, 700)
        grid.drawOn(pdf, 35, 600)
        pdf.showPage()
    pdf.save()
    doc = parse_cps(stream.getvalue())
    assert not doc["issues"]
    assert [(l["priceNo"], l["quantity"], l["sources"][0]["page"]) for l in doc["lines"]] == [
        (str(i), "2.125", i) for i in range(1, 101)
    ]


def test_pgvector_text_and_native_vectors_are_ranked_in_snapshot_order():
    from pgvector import Vector

    vectors = {"pipe": "[0,1]", "cable": Vector([1, 0])}
    provider = PgvectorEmbeddings(lambda queries: np.array([[0, 1]] * len(queries)), lambda docs: vectors)
    assert np.allclose(provider.similarities(["tube"], ["cable", "pipe"]), [[0, 1]])
    with pytest.raises(RuntimeError, match="missing_catalog_vector"):
        provider.similarities(["tube"], ["unindexed"])


def test_fastify_cps_to_reviewed_bordereau_on_the_repository_database():
    native = Path(__file__).resolve().parents[2]
    run = subprocess.run(
        [
            "node",
            "node_modules/vitest/vitest.mjs",
            "run",
            "test/marches-costing.test.ts",
            "--maxWorkers=1",
            "--hookTimeout=180000",
            "--testTimeout=120000",
        ],
        cwd=native,
        env={**os.environ, "MARCHES_PYTHON": sys.executable},
        text=True,
        capture_output=True,
        timeout=270,
    )
    assert run.returncode == 0, run.stdout + run.stderr
