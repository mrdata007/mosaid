from decimal import Decimal as D
from pathlib import Path

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from erp_core.inventory import InventorySKU
from documents.cps_parser import BPDELine, extract_bpde, parse_cps
from documents.reader import Document, Page, read_document
from documents.sku_matcher import SKUMatcher, auto_cost

FIX = Path(__file__).parent / "fixtures"
HEADER = "<tr><th>N°</th><th>Désignation</th><th>U</th><th>Qté</th><th>P.U. HT</th><th>TVA</th></tr>"


def bpde_html(rows):
    return (
        "<table>"
        + HEADER
        + "".join("<tr>" + "".join("<td>" + cell + "</td>" for cell in row) + "</tr>" for row in rows)
        + "</table>"
    )


def line(designation="Tube PVC DN110", unit="ml", quantity=1):
    return BPDELine(code="1", designation=designation, quantity=quantity, unit=unit, page=1)


def item(designation, unit="ml", sku="stock"):
    return InventorySKU(sku=sku, designation=designation, unit=unit)


def test_real_two_page_table_reports_and_cps_clauses():
    d = read_document((FIX / "cps-bpde.pdf").read_bytes())
    parsed = parse_cps(d)
    assert [(r.code, r.page, r.unit, r.quantity, r.tva_rate) for r in parsed.lines] == [
        ("P1", 1, "ml", 25, 7),
        ("P2", 1, "ml", 225, 20),
        ("P3", 2, "U", 2, 14),
    ]
    assert (
        parsed.lines[1].designation == "Câble cuivre 4x16 mm²" and parsed.lines[1].reference_unit_price == 16
    )
    assert parsed.caution_provisoire == D("12500.50")
    (penalty,) = parsed.delay_penalties
    assert (penalty.value, penalty.unit, penalty.period, penalty.cap_percent) == (
        D(".5"),
        "PER_MILLE",
        "DAY",
        8,
    )
    (requirement,) = parsed.required_classifications
    assert (requirement.sector, requirement.qualification, requirement.classe) == ("A", "A.5", "4")
    assert parsed.cps_sha256 == parsed.bpde_sha256 == d.digest


def test_html_split_cps_bpde_wraps_descriptions_and_preserves_unfilled_price():
    cps = read_document(
        "<p>Caution provisoire : Néant.</p><p>Pénalité de retard : 1/1000 par jour, sans dépasser 10 %.</p>"
        "<table><tr><th>Secteur</th><th>Qualification</th><th>Classe</th></tr>"
        "<tr><td>B</td><td>B.2</td><td>III</td></tr></table>"
    )
    bpde = read_document(
        bpde_html(
            [
                ["A", "Vanne", "U", "2,5", "", "Exonéré"],
                ["", "en fonte", "", "", "", ""],
                ["", "À reporter", "", "", "", ""],
                ["", "REPORT", "", "", "", ""],
            ]
        )
    )
    p = parse_cps(cps, bpde)
    assert p.cps_sha256 != p.bpde_sha256
    (l,) = p.lines
    assert (l.designation, l.quantity, l.tva_rate, l.reference_unit_price) == (
        "Vanne en fonte",
        D("2.5"),
        0,
        None,
    )
    assert p.caution_provisoire == 0
    assert (p.delay_penalties[0].unit, p.delay_penalties[0].cap_percent) == ("PER_MILLE", 10)
    assert any(c.classe == "III" and c.qualification == "B.2" for c in p.required_classifications)


@pytest.mark.parametrize(
    ("clause", "amount", "unit", "period", "cap"),
    [
        ("3 % par jour, plafonné à 10 % du montant", 3, "PERCENT", "DAY", 10),
        ("500,50 DH pour chaque jour de retard", D("500.50"), "MAD", "DAY", None),
        ("1 pour mille", 1, "PER_MILLE", "UNSPECIFIED", None),
    ],
)
def test_penalty_forms(clause, amount, unit, period, cap):
    p = parse_cps(
        read_document("<p>Pénalité de retard : " + clause + "</p>"),
        read_document(bpde_html([["2", "Pompe", "U", "1", "–", ""]])),
    )
    (got,) = p.delay_penalties
    assert (got.value, got.unit, got.period, got.cap_percent) == (amount, unit, period, cap)
    assert p.caution_provisoire is None and not p.required_classifications


def test_preserves_lines_on_next_page_without_repeated_header():
    columns = ("N° prix", "Désignation", "U", "Quantité")
    first = Page((), ((columns, ("A1", "Câble", "ml", "5"), ("", "À reporter", "", "")),))
    second = Page((), ((("", "Report", "", ""), ("A2", "Prise", "U", "9")),))
    items = extract_bpde(Document((first, second), "0" * 64))
    assert [(l.code, l.page) for l in items] == [("A1", 1), ("A2", 2)]


def test_borderless_layout_with_aligned_columns_and_repeated_heading():
    # Same unruled layout representation produced by pdfplumber's layout text.
    p = Page(
        (
            "N° prix   Désignation          Unité    Quantité   P.U. HT",
            "1         Tuyau souple         ml       10         3,50",
            "          À reporter",
            "N° prix   Désignation          Unité    Quantité   P.U. HT",
            "2         Raccord              U        2          1,00",
        ),
        (),
    )
    lines = extract_bpde(Document((p,), "x"))
    assert [l.reference_unit_price for l in lines] == [D("3.50"), D("1.00")]


@pytest.mark.parametrize(
    ("rows", "message"),
    [
        ([["1", "Tube", "U", "1", "", ""], ["1", "Autre", "U", "2", "", ""]], "Duplicate"),
        ([["2", "Tube", "U", "illisible", "", ""]], "Invalid BPDE"),
        ([["2", "Tube", "U", "1", "2", "9 %"]], "Invalid BPDE"),
        ([], "No BPDE"),
    ],
)
def test_malformed_or_empty_bpde(rows, message):
    with pytest.raises(ValueError, match=message):
        extract_bpde(read_document(bpde_html(rows)))


def test_conflicting_security_amounts_require_lot_selection():
    with pytest.raises(ValueError, match="Multiple provisional"):
        parse_cps(read_document("<p>Caution provisoire : 100 DH.</p><p>Caution provisoire : 300 DH.</p>"))


@pytest.mark.parametrize(
    ("demand", "stock", "kind"),
    [
        ("Tube PVC DN110", "Tube PVC DN160", "diameter_mm"),
        ("Câble cuivre 4x16mm²", "Câble cuivre 4x25mm²", "dimensions"),
        ("Câble cuivre 4 × 16 mm²", "Câble cuivre 3 x 16 mm²", "dimensions"),
        ("Vanne DN 50 PN16", "Vanne DN 50 PN25", "pressure_pn"),
        ("Fusible calibre 10", "Fusible calibre 16", "caliber"),
        ("Conducteur cuivre 2,5 mm²", "Conducteur cuivre 4 mm²", "section_mm2"),
        ("Plaque 80x100x10 mm", "Plaque 80x100x12 mm", "dimensions"),
        ("Lampe industrielle 220 V", "Lampe industrielle 24 V", "voltage_v"),
    ],
)
def test_conflicting_spec_always_below_point_four(demand, stock, kind):
    result = SKUMatcher([item(stock)]).match(line(demand), {"stock": D(33)})
    assert result.status == "REVIEW_REQUIRED" and 0 <= result.confidence < D(".40")
    assert kind in result.conflicting_specs and "SPECIFICATION_CONFLICT" in result.reasons
    assert result.line_cost_ht is None


@given(st.integers(10, 599), st.integers(1, 50))
@settings(max_examples=30, deadline=None)
def test_numeric_guardrail_is_independent_of_how_much_text_matches(dn, delta):
    common = "Conduite sous pression qualité industrielle série renforcée PVC DN"
    r = SKUMatcher([item(common + str(dn + delta))]).match(line(common + str(dn)), {"stock": D(10)})
    assert r.confidence < D(".40") and r.status == "REVIEW_REQUIRED"


def test_hybrid_ranking_and_unit_costing_in_both_directions():
    cat = (
        item("Câble cuivre 4x25 mm²", sku="25"),
        item("Câble cuivre 4x16 mm²", "rouleau 100m", "16"),
        item("Tube PVC DN110", sku="X"),
    )
    m = SKUMatcher(cat).match(
        line("Câble cuivre 4x16 mm²", "ml", 225), {"16": D("850.00"), "25": D(800), "X": D(12)}
    )
    assert m.status == "MATCHED" and m.sku == "16" and m.bm25_rank and m.cosine_rank == 1 and m.rrf_score > 0
    assert (m.inventory_quantity, m.cmup_per_bpde_unit_ht, m.line_cost_ht) == (
        D("2.25"),
        D("8.50"),
        D("1912.50"),
    )
    inverse = SKUMatcher([item("Câble cuivre 4x16 mm²")]).match(
        line("Câble cuivre 4x16 mm²", "rouleau 100m", 2), {"stock": D("8.50")}
    )
    assert (inverse.inventory_quantity, inverse.cmup_per_bpde_unit_ht, inverse.line_cost_ht) == (
        200,
        850,
        1700,
    )


@pytest.mark.parametrize(
    ("demand", "stock", "unit", "expected"),
    [
        ("Vis inox", "Vis inox", "kg", "UNRESOLVED_UNIT_CONVERSION"),
        ("Cable", "Cable", "rouleau", "UNRESOLVED_UNIT_CONVERSION"),
        ("Tube DN110", "Tube", "ml", "SPECIFICATION_MISSING"),
        ("Compresseur", "Stylo vert", "ml", "LOW_SIMILARITY"),
    ],
)
def test_other_review_cases(demand, stock, unit, expected):
    m = SKUMatcher([item(stock, unit)]).match(line(demand), {"stock": D(10)})
    assert expected in m.reasons and m.status == "REVIEW_REQUIRED"


def test_empty_catalog_duplicate_sku_ambiguous_and_missing_stock():
    assert SKUMatcher([]).match(line(), {}).reasons == ("EMPTY_CATALOG",)
    with pytest.raises(ValueError, match="Duplicate SKU"):
        SKUMatcher([item("Tube"), item("Vanne")])
    two = [item("Tube PVC DN110", sku="A"), item("Tube PVC DN110", sku="B")]
    m = SKUMatcher(two).match(line(), {"A": D(4), "B": D(8)})
    assert "AMBIGUOUS_SKU" in m.reasons
    assert "NO_VALUED_STOCK" in SKUMatcher(two[:1]).match(line(), {}).reasons


def test_physical_cost_preserved_when_conversion_cannot_fit_centime_optimizer_unit():
    doc = read_document(bpde_html([["A", "Câble cuivre", "ml", "100", "3,00", "20"]]))
    result = auto_cost(parse_cps(doc), (item("Câble cuivre", "rouleau 100m"),), {"stock": D("199.99")})
    assert result.total_cmup_ht == D("199.99") and result.lines[0].match.cmup_per_bpde_unit_ht == 2
    assert result.lines[0].optimizer_line is None and not result.ready_for_optimizer


def test_unknown_rate_or_reference_is_not_invented():
    doc = read_document(bpde_html([["A", "Vanne", "U", "2", "", ""]]))
    result = auto_cost(parse_cps(doc), (item("Vanne", "U"),), {"stock": D(10)})
    assert result.total_cmup_ht == 20 and result.lines[0].optimizer_line is None
    assert result.cps.lines[0].tva_rate is None


def test_cps_metadata_across_page_break_and_no_false_table_line():
    cps = Document(
        (
            Page(("Article 8 – Caution provisoire",), ()),
            Page(("10 000,00 DH.", "Classifications requises : catégorie spéciale."), ()),
        ),
        "a",
    )
    source = read_document(
        bpde_html([["A", "Tube", "kg", "4", "1", "0"]])
        + "<table><tr><td>Annexe</td><td>Signature</td></tr></table>"
    )
    result = parse_cps(cps, source)
    assert result.caution_provisoire == 10000 and result.required_classifications[0].evidence.endswith(
        "spéciale."
    )
    assert len(result.lines) == 1


def test_unknown_units_lower_auto_cost_readiness_and_rate_suffix_is_supported():
    from procurement.bid_optimizer import BordereauLine

    r = SKUMatcher([item("Raccord", "boîte de dimensions diverses")]).match(
        line("Raccord", "paquet"), {"stock": D(4)}
    )
    assert "UNRESOLVED_UNIT_CONVERSION" in r.reasons
    assert (
        BordereauLine(
            code="A",
            designation="Raccord",
            reference_unit_price=3,
            quantity=1,
            cmup_unit_cost=2,
            tva_rate=" 7 %",
        ).tva_rate
        == 7
    )


def test_guard_handles_diameter_symbol_and_equivalent_cable_measurements():
    conflict = SKUMatcher([item("Tube PVC Ø 160 mm")]).match(line("Tube PVC DN110"), {"stock": D(8)})
    assert conflict.confidence < D(".40") and "diameter_mm" in conflict.conflicting_specs
    same = SKUMatcher([item("Tube PVC DN110")]).match(line("Tube PVC Ø110 mm"), {"stock": D(8)})
    assert "SPECIFICATION_MISSING" not in same.reasons and not same.conflicting_specs
    eq = SKUMatcher([item("Plaque 10 x 20 cm")]).match(line("Plaque 100 x 200 mm"), {"stock": D(8)})
    assert not eq.conflicting_specs


@pytest.mark.parametrize(
    ("required", "stock", "field"),
    [
        ("Profil aluminium 25 cm", "Profil aluminium 30 cm", "length_mm"),
        ('Robinet laiton 1/2"', 'Robinet laiton 3/4"', "inch_caliber"),
        ("Fil AWG 12", "Fil AWG 16", "gauge_awg"),
    ],
)
def test_metric_and_inch_calibers_cannot_be_automatically_substituted(required, stock, field):
    m = SKUMatcher([item(stock)]).match(line(required), {"stock": D(10)})
    assert m.status == "REVIEW_REQUIRED" and m.confidence < D(".40") and field in m.conflicting_specs


def test_roll_length_from_master_description_must_identify_the_pack():
    stock = item("Câble cuivre 4x16 mm², rouleau de 100 m", unit="rouleau")
    m = SKUMatcher([stock]).match(line("Câble cuivre 4x16 mm²", "ml", 200), {"stock": D(850)})
    assert m.status == "MATCHED" and m.inventory_quantity == 2 and m.line_cost_ht == D(1700)
