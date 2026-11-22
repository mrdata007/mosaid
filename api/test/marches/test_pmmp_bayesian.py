from decimal import Decimal as D
import json
import subprocess
from pathlib import Path

import pytest

from worker.pv import parse_pv
from worker.values import ht_centimes, money, number

FIXTURES = Path(__file__).parent / "fixtures"
KEY = {"org": "q1s", "ref": "979488"}


def test_arabic_pv_estimate_and_corrected_bid():
    html = """<p>صاحب المشروع : الجماعة</p><p>الجهة : MA-06</p><p>الصنف : أشغال</p>
    <p>تاريخ فتح الأظرفة : 17/11/2026</p><p>التكلفة التقديرية دون احتساب الرسوم : ١٠٠٬٠٠٠ درهم</p>
    <table><tr><th>المتنافس</th><th>الحالة</th><th>بعد التصحيح دون احتساب الرسوم</th><th>الفائز</th></tr>
    <tr><td>المقاولة أ</td><td>مقبول</td><td>٩٥٬٠٠٠٫٥٠ درهم</td><td>نعم</td></tr></table>"""
    parsed = parse_pv(html.encode(), KEY)
    assert parsed["meta"]["category"] == "travaux"
    (lot,) = parsed["lots"]
    assert lot["estimateHtCentimes"] == "10000000"
    assert (
        lot["bids"][0]["afterHtCentimes"] == "9500050"
        and lot["bids"][0]["officialWinner"]
    )


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("1\u00a0450\u00a0000,00 DH", "1450000.00"),
        ("892.340,50", "892340.50"),
        ("1 245 600,50 DH HT", "1245600.50"),
        ("١٬٢٤٥٬٦٠٠٫٥٠ درهم", "1245600.50"),
        ("۱\u202f۲۳۴,۵ MAD", "1234.50"),
        ("0,01", "0.01"),
    ],
)
def test_money(raw, expected):
    assert money(raw) == D(expected)
    assert money(raw).as_tuple().exponent == -2


@pytest.mark.parametrize(
    "bad", [12.50, "1 2,00", "20 EUR", "1,2,3", D("NaN"), True, "-1"]
)
def test_refuse_ambiguous_amounts(bad):
    with pytest.raises(ValueError):
        money(bad)


def test_tax_basis_and_exact_fractional_quantity():
    assert money("120,00 DH TTC", vat_rate=D(".2")) == D("100.00")
    assert number("0,125") == D(".125")
    with pytest.raises(ValueError, match="VAT"):
        money("120,00 TTC")
    with pytest.raises(ValueError, match="conflict"):
        money("120,00 TTC", basis="HT", vat_rate=D(".2"))


@pytest.mark.parametrize("file", ["extrait.html", "extrait.pdf"])
def test_read_real_bytes_from_both_formats(file):
    parsed = parse_pv((FIXTURES / file).read_bytes(), KEY)
    assert parsed["meta"]["openingDate"] == "2026-11-17"
    assert parsed["meta"]["buyer"] == "Commune Exemple"
    (lot,) = parsed["lots"]
    assert lot["estimateHtCentimes"] == "10500000"
    a, b, c, d = lot["bids"]
    assert (a["beforeHtCentimes"], a["afterHtCentimes"], a["establishedInMorocco"]) == (
        "9900000",
        "9800000",
        False,
    )
    assert b["officialWinner"] and b["afterHtCentimes"] is None
    assert (
        c["status"] == "ECARTEE_ANORMALEMENT_BASSE"
        and d["establishedInMorocco"] is None
    )


def test_multiple_lots_cannot_reuse_notice_total_as_lot_estimate():
    html = (FIXTURES / "extrait.html").read_text()
    second = html[html.index("<table>") : html.index("</table>") + 8].replace(
        "Lot 1", "Lot 2"
    )
    with pytest.raises(ValueError, match="missing_lot_estimate"):
        parse_pv((html + second).encode(), KEY)
    html = (
        html.replace("Estimation HT", "Estimation lot 1 HT")
        + "<p>Estimation lot 2 HT : 90 000,00 DH</p>"
        + second
    )
    assert [l["estimateHtCentimes"] for l in parse_pv(html.encode(), KEY)["lots"]] == [
        "10500000",
        "9000000",
    ]


def test_unreadable_status_aborts_whole_document():
    raw = (
        (FIXTURES / "extrait.html")
        .read_bytes()
        .replace(b"Retenue", b"Analyse en cours", 1)
    )
    with pytest.raises(ValueError, match="unknown_bid_status"):
        parse_pv(raw, KEY)


def test_unknown_tax_basis_requires_evidence_and_rectification_is_not_an_initial_bid():
    with pytest.raises(ValueError, match="unknown_amount_tax_basis"):
        ht_centimes("120,00 DH")
    assert ht_centimes("120,00 DH", vat_rate=D(".2"), default_basis="TTC") == "10000"
    raw = (
        (FIXTURES / "extrait.html")
        .read_text()
        .replace("avant correction HT", "avant rectification HT")
    )
    raw = raw.replace("après correction HT", "après rectification HT")
    assert (
        parse_pv(raw.encode(), KEY)["lots"][0]["bids"][0]["afterHtCentimes"]
        == "9800000"
    )


def test_article_44_and_147_on_corrected_offers_in_the_native_audit():
    (lot,) = parse_pv((FIXTURES / "extrait.pdf").read_bytes(), KEY)["lots"]
    native = Path(__file__).resolve().parents[2]
    script = """import {auditLot} from './src/marches/audit.ts';
import {readFileSync} from 'node:fs';
console.log(JSON.stringify(auditLot(JSON.parse(readFileSync(0,'utf8')))));"""
    proc = subprocess.run(
        ["node", "--import", "tsx", "--input-type=module", "-e", script],
        cwd=native,
        input=json.dumps(lot),
        capture_output=True,
        text=True,
        check=True,
        timeout=30,
    )
    audit = json.loads(proc.stdout)
    assert (
        audit["referenceHtCentimes"],
        audit["theoreticalWinners"],
        audit["divergenceFlag"],
    ) == (
        "10100000",
        ["Entreprise A"],
        True,
    )
    assert audit["preferenceComparisonHtCentimes"] == "8330000"


def test_hierarchical_buyer_precision_in_native_fitter():
    native = Path(__file__).resolve().parents[2]
    script = """import {fitPriors} from './src/marches/priors.ts';
const row = (org,i,r,n) => ({org,ref:String(i),region:'MA-06',estimate:'100000',mean:r,second:r*r+.0001,turnout:n,eligible:n,outliers:0,financial:n});
const peers = Array.from({length:50}, (_,i)=>row('peer',i,.9,4));
const fit = n => fitPriors([...peers,...Array.from({length:n},(_,i)=>row('buyer',i,1.1,9))],'buyer','MA-06',100000n);
console.log(JSON.stringify([fit(1),fit(50)]));"""
    proc = subprocess.run(
        ["node", "--import", "tsx", "--input-type=module", "-e", script],
        cwd=native,
        capture_output=True,
        text=True,
        check=True,
        timeout=30,
    )
    sparse, dense = json.loads(proc.stdout)
    assert 0.90 < sparse["compRatioMean"] < 0.94 < 1.07 < dense["compRatioMean"] < 1.10
    assert (
        4
        < sparse["expectedCompetitorsLambda"]
        < 5
        < 8
        < dense["expectedCompetitorsLambda"]
        < 9
    )
    assert [p["diagnostics"][-1]["tenders"] for p in [sparse, dense]] == [1, 50]


def test_latin1_exhibit_preserves_accents_and_original_hash():
    from hashlib import sha256

    path = Path(__file__).parent / "fixtures" / "extrait.html"
    source = (
        path.read_text()
        .replace("Entreprise A", "Société d’Études")
        .replace('charset="utf-8"', 'charset="windows-1252"')
    )
    raw = source.encode("cp1252")
    result = parse_pv(raw, {"org": "q1s", "ref": "979488", "encoding": "windows-1252"})
    assert any(
        b["competitorName"] == "Société d’Études"
        for l in result["lots"]
        for b in l["bids"]
    )
    assert sha256(raw).digest() != sha256(source.encode()).digest()
