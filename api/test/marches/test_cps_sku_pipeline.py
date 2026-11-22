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
    return {
        "id": key,
        "name": name,
        "baseUnit": base,
        "conversions": {},
        "cmup": price,
        "aliases": [],
    }


def test_two_page_vector_pdf_and_terms():
    doc = parse_cps((FIXTURES / "bordereau.pdf").read_bytes())
    assert doc["issues"] == []
    assert [
        (l["priceNo"], l["quantity"], l["sources"][0]["page"]) for l in doc["lines"]
    ] == [
        ("1", "3000.00", 1),
        ("2", "2000.00", 2),
    ]
    assert doc["lines"][0]["sources"][0]["bbox"] == [35, 120, 574, 146]
    assert doc["lines"][1]["printedUnitHtCentimes"] == "1500"
    risk = doc["compliance"]
    assert (risk["cautionProvisoireCentimes"], risk["delaiExecutionDays"]) == (
        "300000",
        90,
    )
    assert (risk["penaliteRetardRatePerDay"], risk["penaliteRetardCap"]) == (
        "0.001",
        "0.08",
    )
    assert risk["prixUnitairesPrincipaux"] == ["2"]
    assert risk["qualifications"] and risk["certificatesAndSamples"]


def test_headerless_continuation_has_real_original_page():
    lines = parse_cps((FIXTURES / "suite.pdf").read_bytes())["lines"]
    assert [l["sources"][0]["page"] for l in lines] == [1, 2]


def test_quality_weighted_study_requires_its_own_award_rule():
    doc = parse_cps(
        (FIXTURES / "bordereau.pdf").read_bytes(), declared_method="technical_financial"
    )
    assert {
        "reason": "award_method_requires_review",
        "method": "technical_financial",
    } in doc["issues"]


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
                            Row(
                                ("N° Prix", "Désignation", "Unité", "Quantité"),
                                (20, 35, 560, 50),
                            ),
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
    calibration = MatchCalibration(
        [(0.20, False), (0.55, False), (0.90, True), (0.99, True)]
    )
    (result,) = match_lines(
        [line], [good, bad], provider=FavorLast(), calibration=calibration
    )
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
    line = {
        "designation": query,
        "unit": "U",
        "sources": [{"page": 1, "bbox": [0, 0, 2, 4]}],
    }
    (result,) = match_lines([line], [sku("bad", candidate, "U")])
    assert (
        result["reason"] == "conflicting_specifications"
        and result["matchConfidence"] < 0.40
    )


def test_aliases_do_not_override_conflicting_catalog_and_equal_matches_need_review():
    line = {"designation": "Tube PVC PN16 DN110", "unit": "ml", "sources": []}
    wrong = sku("bad", "Tube PVC PN16 DN160")
    wrong["aliases"] = [line["designation"]]
    assert match_lines([line], [wrong])[0]["itemId"] is None
    assert (
        match_lines([line], [sku(), sku("duplicate")])[0]["reason"] == "ambiguous_match"
    )
    for c, reason in [
        (sku(price=None), "unverified_ht_cmup"),
        (sku(base="U"), "unknown_unit_conversion"),
    ]:
        assert match_lines([line], [c])[0]["reason"] == reason
    assert match_lines([line], [sku()], basis="ttc")[0]["cmupUnitHtCentimes"] is None


def test_labeled_calibration_and_unit_map():
    cal = MatchCalibration([(0.1, False), (0.5, False), (0.9, True), (0.99, True)])
    assert cal.score(0.1) < 0.4 and cal.score(0.99) >= 0.85
    assert [
        unit(x)
        for x in ["pièce", "ensemble", "m", "m²", "m³", "tonne", "kg", "forfait"]
    ] == [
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
        [line],
        [sku(price="103")],
        calibration=MatchCalibration([(0.5, False), (0.99, True)]),
    )
    assert (
        matched["cmupUnitHtCentimes"] == "17"
        and matched["estimatedCostCentimes"] == "1030"
    )
    offer = optimize(
        [matched],
        1150,
        "travaux",
        {"expectedCompetitorsLambda": 2, "compRatioMean": 0.98, "compRatioStd": 0.01},
    )
    assert (
        offer["costHtCentimes"] == "1030"
        and int(offer["lines"][0]["unitPriceHtCentimes"]) >= 18
    )


def test_integer_lp_checks_fractional_quantities_and_infeasible_targets():
    for target in range(40, 75):
        qty, cost = [1500, 2250], [4, 5]
        prices = allocate_bordereau_lp(qty, cost, target)
        feasible = any(
            line_total(qty[0], a) + line_total(qty[1], b) == target
            for a in range(4, 50)
            for b in range(5, 40)
        )
        assert (prices is not None) == feasible
        if prices:
            assert sum(line_total(q, p) for q, p in zip(qty, prices)) == target
    assert allocate_bordereau_lp([6000], [1000], 6001) is None


def test_pricing_seed_repeatability_and_cost_floor():
    lines = [
        {
            "quantity": "6",
            "cmupUnitHtCentimes": "1000",
            "priceNo": "1",
            "itemId": "pipe",
        }
    ]
    priors = {
        "expectedCompetitorsLambda": 2,
        "compRatioMean": 0.96,
        "compRatioStd": 0.02,
    }
    result = optimize(lines, 10000, "travaux", priors)
    assert result == optimize(lines, 10000, "travaux", priors)
    assert int(result["bidHtCentimes"]) == 6 * int(
        result["lines"][0]["unitPriceHtCentimes"]
    )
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
    assert [
        (l["priceNo"], l["quantity"], l["sources"][0]["page"]) for l in doc["lines"]
    ] == [(str(i), "2.125", i) for i in range(1, 101)]


def test_pgvector_text_and_native_vectors_are_ranked_in_snapshot_order():
    from pgvector import Vector

    vectors = {"pipe": "[0,1]", "cable": Vector([1, 0])}
    provider = PgvectorEmbeddings(
        lambda queries: np.array([[0, 1]] * len(queries)), lambda docs: vectors
    )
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


def lot_pdf():
    from reportlab.pdfgen.canvas import Canvas

    stream = BytesIO()
    canvas = Canvas(stream, pagesize=(600, 800))
    for no, top in [(1, 740), (2, 460), (3, 740)]:
        if no == 3:
            canvas.showPage()
        canvas.drawString(30, top, f"Lot {no} : fournitures")
        canvas.drawString(
            30, top - 22, f"Estimation du maitre d'ouvrage : {no * 1000} DH HT"
        )
        canvas.drawString(30, top - 45, f"Caution provisoire : {no * 50} DH")
        left = [30, 125, 315, 385, 490]
        y = top - 65
        for x in left:
            canvas.line(x, y - 48, x, y)
        for yy in (y, y - 24, y - 48):
            canvas.line(left[0], yy, left[-1], yy)
        for row, values in enumerate(
            [
                ("N° Prix", "Désignation", "Unité", "Quantité"),
                ("1", f"Article {no}", "U", "5"),
            ]
        ):
            for x, value in zip(left, values):
                canvas.drawString(x + 3, y - 17 - row * 24, value)
    canvas.save()
    return stream.getvalue()


def test_three_lots_same_page_reset_price_numbers_estimates_and_deposits():
    from worker.main import cost_package
    from worker.layout import page_preview
    import base64
    from PIL import Image

    raw = lot_pdf()
    doc = parse_cps(raw)
    assert doc["issues"] == [] and doc["lines"] == []
    assert doc["coordinates"] == {
        "pageBase": 1,
        "origin": "top-left",
        "unit": "pt",
        "box": "xyxy",
        "view": "rotated-cropbox",
    }
    for i, lot in enumerate(doc["lots"], start=1):
        assert lot["estimateHtCentimes"] == str(i * 100000)
        assert lot["compliance"]["cautionProvisoireCentimes"] == str(i * 5000)
        [line] = lot["lines"]
        assert (lot["lotNo"], line["priceNo"], line["designation"]) == (
            i,
            "1",
            f"Article {i}",
        )
        [source] = line["sources"]
        assert source["page"] == (1 if i < 3 else 2)
        bitmap = page_preview(raw, source["page"])
        image = Image.open(BytesIO(base64.b64decode(bitmap["png"]))).convert("L")
        x, y, r, b = source["bbox"]
        # The independently rasterized table's horizontal rule crosses the reported row's top edge.
        px = int((x + r) / 2 * image.width / 600)
        py = round(y * image.height / 800)
        assert min(image.getpixel((px, yy)) for yy in range(py - 2, py + 3)) < 150
    result = cost_package(
        doc,
        {
            "catalog": [],
            "basis": "ttc",
            "spec": {"category": "fournitures", "estimateHtCentimes": "9000000"},
            "priors": {
                "available": True,
                "expectedCompetitorsLambda": 2,
                "compRatioMean": 1,
                "compRatioStd": 0.02,
            },
            "costs": [
                {
                    "lotNo": i,
                    "priceNo": "1",
                    "unit": "U",
                    "unitCostHtCentimes": str(1000 * i),
                    "source": "inline",
                }
                for i in [1, 2, 3]
            ],
        },
    )
    assert result["optimization"] is None and result["bordereauLines"] == []
    assert [lot["optimization"]["costHtCentimes"] for lot in result["lots"]] == [
        "5000",
        "10000",
        "15000",
    ]
    assert all(
        int(lot["optimization"]["bidHtCentimes"])
        <= int(lot["estimateHtCentimes"]) * 1.2
        for lot in result["lots"]
    )


def test_missing_estimate_in_one_lot_never_uses_document_estimate():
    from worker.main import cost_package

    doc = parse_cps(lot_pdf())
    doc["lots"][1]["estimateHtCentimes"] = None
    result = cost_package(
        doc,
        {
            "catalog": [],
            "basis": "ht",
            "spec": {"category": "travaux", "estimateHtCentimes": "9000000"},
            "priors": {
                "available": True,
                "expectedCompetitorsLambda": 2,
                "compRatioMean": 1,
                "compRatioStd": 0.02,
            },
            "costs": [
                {
                    "lotNo": i,
                    "priceNo": "1",
                    "unit": "U",
                    "unitCostHtCentimes": "100",
                    "source": "inline",
                }
                for i in (1, 2, 3)
            ],
        },
    )
    assert result["lots"][0]["optimization"] and result["lots"][2]["optimization"]
    assert (
        result["lots"][1]["optimization"] is None
        and {"reason": "missing_lot_estimate"} in result["lots"][1]["issues"]
    )


def test_cropbox_alignment_with_an_independent_raster():
    from worker.layout import page_preview, vector_pages
    from pypdf import PdfReader, PdfWriter
    import base64
    from PIL import Image

    for rotation in (0, 90, 180, 270):
        page = PdfReader(BytesIO(lot_pdf())).pages[0]
        page.cropbox.lower_left = (15, 55)
        page.cropbox.upper_right = (550, 775)
        page.rotate(rotation)
        writer = PdfWriter()
        writer.add_page(page)
        output = BytesIO()
        writer.write(output)
        raw = output.getvalue()
        view = vector_pages(raw)[0]
        image = Image.open(
            BytesIO(base64.b64decode(page_preview(raw, 1)["png"]))
        ).convert("L")
        assert abs(image.width / image.height - view.width / view.height) < 0.002
        sx, sy = image.width / view.width, image.height / view.height
        for table in view.tables:
            for row in table:
                x, y, r, b = row.box
                assert 0 <= x < r <= view.width and 0 <= y < b <= view.height
                ix, iy = round((x + r) / 2 * sx), round(y * sy)
                assert (
                    min(image.getpixel((ix, py)) for py in range(iy - 2, iy + 3)) < 150
                )
        assert view.tables


def test_unlocated_or_parallel_lot_labels_require_review():
    from worker.lots import split_lots, lot_number, lot_estimate

    assert lot_number("BPDE — LOT n° 02 : plomberie") == 2
    assert lot_number("Lot 2. Plomberie") == 2
    assert lot_number("الحصة رقم ٣") == 3
    for page in [
        Page(1, "Estimation du lot 1 : 400 DH HT\nEstimation du lot 2 : 500 DH HT", []),
        Page(1, "Lot I : Plomberie\nLot II : Peinture", []),
        Page(
            1,
            "Lot 1 : Est\nLot 2 : Ouest",
            [],
            text_lines=[(44, "Lot 1 : Est"), (44, "Lot 2 : Ouest")],
        ),
    ]:
        assert split_lots([page])[2]
    issues = []
    assert (
        lot_estimate(
            [Page(1, "Estimation du lot n° 2 : 3 200,50 DH HT", [])], None, issues
        )
        == "320050"
    )
    assert not issues


def test_explicit_cover_page_deposits_and_estimates_stay_with_the_named_lot():
    from worker.lots import financial_clauses, lot_estimate
    from worker.cps_parser import compliance

    cover = [
        Page(
            1,
            "Caution provisoire lot 2 : 75 DH\nEstimation du lot 2 : 3 000 DH HT\nEstimation globale : 8 000 DH HT",
            [],
        )
    ]
    groups = {
        1: [Page(2, "Caution provisoire : 20 DH\nEstimation : 5 000 DH HT", [])],
        2: [Page(3, "Lot 2", [])],
    }
    for no, expected in [(1, ("2000", "500000")), (2, ("7500", "300000"))]:
        issues = []
        clauses, values = financial_clauses(cover, groups, no, issues)
        assert (
            compliance(clauses, issues).cautionProvisoireCentimes,
            lot_estimate(values, None, issues),
        ) == expected
        assert not issues
