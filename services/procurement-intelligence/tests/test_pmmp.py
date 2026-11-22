from datetime import date
from decimal import Decimal as D
from pathlib import Path

import httpx
import pytest

from publication import IngestPV, parse_publication
from documents.reader import (
    MAX_BYTES,
    DocumentInput,
    french_decimal,
    mad,
    read_document,
)
from procurement.pmmp_scraper import (
    ConsultationKey,
    PortalUnavailable,
    fetch_document,
    parse_minutes,
    parse_notice,
    pv_link,
    verify_pv,
)

FIX = Path(__file__).parent / "fixtures"
KEY = ConsultationKey(ref_consultation="101", org_acronyme="rsk")


@pytest.fixture(scope="module")
def works():
    return tuple(read_document((FIX / f"uit-27-{kind}.pdf").read_bytes()) for kind in ("notice", "pv"))


@pytest.fixture(scope="module")
def supplies():
    return tuple(read_document((FIX / f"uit-19-{kind}.pdf").read_bytes()) for kind in ("notice", "pv"))


@pytest.mark.parametrize(
    ("raw", "value"),
    [
        ("1\u00a0245\u00a0600,50 DH", "1245600.50"),
        ("1\u202f245\u202f600,50 Dhs", "1245600.50"),
        ("1.245.600,50 MAD", "1245600.50"),
        ("880 200.00", "880200.00"),
        ("1.500", "1500.00"),
        ("72 DIRHAMS", "72.00"),
        ("12,5", "12.50"),
        ("0", "0.00"),
    ],
)
def test_exact_moroccan_money(raw, value):
    assert mad(raw) == D(value)


@pytest.mark.parametrize(
    "raw", ["nan", "-10 DH", "2 50,00", "1.24.50", "1,234,5", "1,233", "1e4", "", "EUR 7"]
)
def test_invalid_money(raw):
    with pytest.raises(ValueError):
        mad(raw)


def test_fractional_quantity_not_rounded_to_money():
    assert french_decimal("2,375") == D("2.375")


def test_works_published_corrected_figures(works):
    notice, pv = parse_notice(works[0]), parse_minutes(works[1])
    assert notice.reference == pv.reference == "27/BI/2024"
    assert (notice.estimate, notice.basis, notice.category) == (D("1605128.88"), "TTC", "TRAVAUX")
    assert len(pv.offers) == 8
    assert pv.offers[0].bidder == "STE SATRED" and pv.offers[0].amount == D("1601717.23")
    assert pv.award_date == date(2024, 9, 25)
    result = verify_pv(pv, notice.estimate, notice.category)
    assert (result.status, result.reference_price, result.expected_winners, result.winning_offer) == (
        "MATCH",
        D("1640603.12"),
        ("ANFID TRAVAUX",),
        D("1620592.27"),
    )
    with pytest.raises(ValueError, match="absent"):
        parse_minutes(works[1], "2")


@pytest.mark.parametrize(
    ("lot", "published", "reference", "award", "review"),
    [
        ("1", "726000.00", "724821.00", "723642.00", False),
        ("2", "204000.00", None, None, False),
        ("3", "390000.00", "402375.00", "414750.00", True),
    ],
)
def test_published_lots_do_not_leak_into_each_other(supplies, lot, published, reference, award, review):
    notice = parse_notice(supplies[0], lot)
    pv = parse_minutes(supplies[1], lot)
    assert notice.estimate == D(published) and notice.category == "FOURNITURES"
    result = verify_pv(pv, notice.estimate, notice.category)
    if reference is None:
        assert result.status == "UNSUCCESSFUL" and len(result.retained_offers) == 0
    else:
        assert result.status == "MATCH" and result.case_b == review
        assert result.reference_price == D(reference) and result.winning_offer == D(award)
        assert len(result.retained_offers) == 1


def test_canonical_pair_accepts_reordered_parameters_and_normalizes_org():
    alternate = "https://marchespublics.gov.ma/?orgAcronyme=RSK&refConsultation=101&page=entreprise.EntrepriseDetailsConsultation&lang=fr"
    assert ConsultationKey.from_url(alternate) == KEY
    assert ConsultationKey.from_url(KEY.canonical_url) == KEY
    assert (
        IngestPV.model_validate({"refConsultation": "101", "orgAcronyme": "RSK", "pv": {"html": "<p/>"}}).key
        == KEY
    )


@pytest.mark.parametrize(
    "url",
    [
        KEY.canonical_url + "&orgAcronyme=other",
        KEY.canonical_url.replace("https", "http"),
        "https://example.org",
        "https://user@www.marchespublics.gov.ma",
        KEY.canonical_url.replace("index.php", "else"),
        KEY.canonical_url.replace("101", "x"),
        KEY.canonical_url.replace("orgAcronyme", "org"),
        KEY.canonical_url.replace("www.", "wwwx."),
        KEY.canonical_url.replace(".ma/", ".ma:8080/"),
    ],
)
def test_rejects_invalid_identities(url):
    with pytest.raises(ValueError):
        ConsultationKey.from_url(url)


def test_ambiguous_and_missing_identity():
    with pytest.raises(ValueError):
        IngestPV(ref_consultation="101")
    with pytest.raises(ValueError):
        IngestPV()
    with pytest.raises(ValueError, match="disagree"):
        IngestPV(
            consultation_url=KEY.canonical_url,
            ref_consultation="102",
            org_acronyme="rsk",
            pv={"html": "<p/>"},
        )


def test_html_offers_corrections_and_explicit_regulatory_flags():
    base = (FIX / "pmmp-pv.html").read_text()
    n = parse_notice(read_document((FIX / "pmmp-notice.html").read_bytes()))
    original = parse_minutes(read_document(base))
    assert n.region == "Rabat-Salé-Kénitra" and n.estimate == D("1245600.50")
    verified = verify_pv(original, n.estimate, n.category)
    assert verified.status == "MATCH" and verified.matches_published_reference
    assert verified.expected_winners == ("RIF CANAL",) and len(verified.retained_offers) == 3
    different = base.replace("Attributaire : RIF CANAL", "Attributaire : ATLAS EAU")
    for clause, rule in [
        ("Préférence nationale de 15 % appliquée au titre de l’article 147.", "ART_147_NATIONAL_PREFERENCE"),
        (
            "RIF CANAL écarté pour prix unitaires principaux excessifs, art. 44-C.",
            "ART_44C_UNIT_PRICE_REJECTION",
        ),
    ]:
        p = parse_minutes(read_document(different.replace("</html>", "<p>" + clause + "</p></html>")))
        result = verify_pv(p, n.estimate, n.category)
        assert result.matches_official is False and result.status == "REVIEW_REQUIRED"
        assert [(flag.rule, flag.evidence) for flag in result.flags] == [(rule, clause)]
    plain = verify_pv(parse_minutes(read_document(different)), n.estimate, n.category)
    assert plain.status == "MISMATCH" and not plain.flags
    no_preference = base.replace("</html>", "<p>Préférence nationale non appliquée (15 %).</p></html>")
    assert verify_pv(parse_minutes(read_document(no_preference)), n.estimate, n.category).status == "MATCH"


def test_reference_mismatch_missing_winner_and_tied_bidders():
    doc = read_document(
        "<h1>Offres financières</h1><p>A | 100,00</p><p>B | 100,00</p><p>Concurrent retenu : B</p>"
    )
    minutes = parse_minutes(doc)
    result = verify_pv(minutes, 100, "TRAVAUX")
    assert result.expected_winners == ("A", "B") and result.status == "MATCH"
    assert (
        verify_pv(minutes.model_copy(update={"published_reference": D(99)}), 100, "TRAVAUX").status
        == "MISMATCH"
    )
    assert (
        verify_pv(minutes.model_copy(update={"awarded_amount": D(99)}), 100, "TRAVAUX").status == "MISMATCH"
    )
    assert verify_pv(minutes.model_copy(update={"winner": None}), 100, "TRAVAUX").status == "INCOMPLETE"
    assert verify_pv(minutes, 1000, "TRAVAUX").status == "INCOMPLETE"


def test_lot_major_pv_and_administrative_exclusion():
    doc = read_document(
        "<p>Lot n°1 :</p><h2>Offres financières</h2><p>A | 99,00 DH</p><p>Attributaire : A</p>"
        "<p>Lot n°2 :</p><h2>Offres financières</h2><p>B | 100,00 DH</p><p>C | 101,00 DH</p>"
        "<p>Liste des concurrents écartés :</p><p>C : pièces manquantes</p><p>Attributaire : B</p>"
    )
    assert [o.bidder for o in parse_minutes(doc, "1").offers] == ["A"]
    second = parse_minutes(doc, "2")
    assert second.winner == "B" and [o.disposition for o in second.offers] == ["ADMITTED", "EXCLUDED"]
    with pytest.raises(ValueError):
        parse_minutes(doc, "0")
    with pytest.raises(ValueError):
        parse_minutes(doc, "3")


def test_conflicting_duplicate_offer_is_rejected():
    doc = read_document("<h2>Offres financières</h2><p>A | 100 DH</p><p>A | 110 DH</p>")
    with pytest.raises(ValueError, match="Conflicting"):
        parse_minutes(doc)


def test_uploaded_notice_and_minutes_are_deterministic():
    request = IngestPV(
        consultation_url=KEY.canonical_url,
        notice={"html": (FIX / "pmmp-notice.html").read_text()},
        pv={"html": (FIX / "pmmp-pv.html").read_text()},
    )
    result = parse_publication(request)
    assert result.verification.status == "MATCH"
    assert parse_publication(request) == result


@pytest.mark.parametrize(
    ("status", "target", "error"),
    [
        (403, None, PortalUnavailable),
        (302, "https://example.org/file", ValueError),
        (302, "/index.php?again", PortalUnavailable),
    ],
)
def test_upstream_errors_and_redirects(status, target, error):
    with httpx.Client(
        transport=httpx.MockTransport(
            lambda req: httpx.Response(status, headers={"location": target} if target else {})
        )
    ) as client:
        with pytest.raises(error):
            fetch_document(KEY.canonical_url, client)


def test_portal_download_limit_and_missing_link():
    with httpx.Client(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, content=b"x" * (MAX_BYTES + 1)))
    ) as client:
        with pytest.raises(ValueError, match="12 MiB"):
            fetch_document(KEY.canonical_url, client)
    with pytest.raises(ValueError, match="unique"):
        pv_link(read_document("<html><p>No PV</p></html>"), KEY.canonical_url)


@pytest.mark.parametrize(
    "doc",
    [
        {},
        {"html": "<p>x</p>", "pdf_base64": "AAAA"},
        {"pdf_base64": "%%%%"},
        {"pdf_base64": "AAAA"},
        {"html": "unsupported"},
    ],
)
def test_rejects_invalid_document_inputs(doc):
    with pytest.raises(ValueError):
        DocumentInput(**doc).read()


def test_invalid_binary_and_blank_sources():
    for data in (b"", b"%PDF-1.4\nbroken pdf", b"json", b"<x>" + b"x" * MAX_BYTES):
        with pytest.raises(ValueError):
            read_document(data)


def test_lot_table_with_complex_cells_uses_the_selected_corrected_amount_and_basis():
    notice = read_document(
        "<div>Catégorie : Fournitures</div><table><tr><th>Lot</th><th>Estimation HT</th></tr>"
        "<tr><td colspan='2'>Lots de matériel</td></tr><tr><td>1</td><td>100,00 DH</td></tr><tr><td>2</td><td>250,00 DH</td></tr></table>"
    )
    assert parse_notice(notice, "1").estimate == 100 and parse_notice(notice, "2").estimate == 250
    assert parse_notice(notice, "3").estimate is None and parse_notice(notice, "2").basis == "HT"
    pv = read_document(
        "<h2>Offres corrigées</h2><table><tr><th>N° lot</th><th>Nom du concurrent</th>"
        "<th>Montant vérifié HT</th><th>Décision</th></tr><tr><td>1</td><td><p>A</p></td><td>95,00 DH</td><td>Retenu</td></tr>"
        "<tr><td>2</td><td><div>B</div></td><td>255,00 DH</td><td>Retenu</td></tr>"
        "<tr><td>2</td><td>C</td><td>275,00 DH</td><td>Non retenu</td></tr></table><p>Date du PV : 2025-03-28</p>"
    )
    assert parse_minutes(pv, "1").winner == "A" and parse_minutes(pv, "1").basis == "HT"
    lot2 = parse_minutes(pv, "2")
    assert lot2.winner == "B" and len(lot2.offers) == 2 and lot2.award_date == date(2025, 3, 28)


def test_reconcile_complete_corrected_list_and_french_written_award_date():
    pv = read_document(
        "<h2>Offres financières</h2><p>X | 120</p><p>Y | 110</p>"
        "<h2>Vérification des montants</h2><p>X | 105</p><h2>Attributaire</h2><p>X</p>"
        "<p>Date d’attribution : 1er mars 2026</p><p>Fait à Rabat le 2 mars 2026.</p>"
    )
    p = parse_minutes(pv)
    assert p.winner == "X" and [(o.bidder, o.amount) for o in p.offers] == [("X", 105)]
    assert p.award_date == date(2026, 3, 1)


def test_reject_incompatible_sources_and_illegible_admitted_financial_amount():
    notice = (FIX / "pmmp-notice.html").read_text()
    minutes = (FIX / "pmmp-pv.html").read_text()
    with pytest.raises(ValueError, match="different HT/TTC"):
        parse_publication(
            IngestPV(
                ref_consultation="101",
                org_acronyme="rsk",
                notice={"html": notice},
                pv={"html": minutes.replace("Offre corrigée", "Offre corrigée HT")},
            ),
        )
    bad = minutes.replace("1 200 000,00 DH", "illisible")
    with pytest.raises(ValueError, match="Missing financial amount"):
        parse_minutes(read_document(bad))
    headers = "<table><tr><th>Concurrent</th><th>Montant {}</th></tr><tr><td>A</td><td>100</td></tr></table>"
    with pytest.raises(ValueError, match="inconsistent"):
        parse_minutes(read_document(headers.format("HT") + headers.format("TTC")))


def test_pv_can_supply_its_own_estimate_and_metadata():
    data = "<p>Catégorie : Services</p><p>Estimation HT : 105,00 MAD</p><p>Offres vérifiées</p><p>A | 100,00</p><p>Attributaire : A</p><p>Date du PV : 31 mai 2026</p>"
    p = parse_publication(IngestPV(ref_consultation="102", org_acronyme="rsk", pv={"html": data}))
    assert p.estimate == 105 and p.basis == "HT" and p.verification.status == "MATCH"


def test_ingestion_requires_archived_pv():
    with pytest.raises(ValueError):
        IngestPV(consultation_url=KEY.canonical_url, pv_url="https://www.marchespublics.gov.ma/pv")


def test_prado_attachment_is_selected_by_consultation_and_nonempty_id():
    path = "index.php?page=entreprise.EntrepriseDownloadAvisJAL&refConsultation=101&orgAcronyme=rsk&idAvis="

    def link(url, text):
        return f'<a href="{url}">{text}</a>'

    notice = read_document(
        link(path, "-")
        + link(path + "47", "Fichier joint – Avis complémentaire en ligne")
        + link(path.replace("101", "404") + "44", "Fichier joint – Avis complémentaire en ligne")
        + link("index.php?page=entreprise.EntrepriseAdvancedSearch&AvisExtraitPV=", "Tous les extraits de PV")
    )
    assert pv_link(notice, KEY.canonical_url) == "https://www.marchespublics.gov.ma/" + path + "47"
    with pytest.raises(ValueError, match="unique"):
        pv_link(read_document(link(path, "Fichier joint – Avis complémentaire en ligne")), KEY.canonical_url)


def test_arabic_award_and_unsuccessful_evidence_are_kept_separate():
    raw = (
        "<h2>العروض المالية</h2><p>شركة ألف | ١٠٠٫٠٠</p><p>شركة باء | ١٠٥٫٠٠</p><p>نائل الصفقة : شركة ألف</p>"
    )
    result = parse_minutes(read_document(raw))
    assert result.winner == "شركة ألف"
    assert [o.amount for o in result.offers] == [D("100"), D("105")]
    empty = parse_minutes(read_document("<p>الحصة رقم ٢</p><p>الصفقة عديمة الجدوى</p>"), "2")
    assert empty.unsuccessful and empty.winner is None
    excluded = parse_minutes(
        read_document(
            "<p>العروض المالية</p><p>شركة ألف | ١٠٠٫٠٠</p>"
            "<p>المتنافسون المقصون :</p><p>شركة ألف : ملف ناقص</p>"
        )
    )
    assert excluded.offers[0].disposition == "EXCLUDED"


def test_two_financial_columns_are_not_part_of_the_winners_name():
    result = parse_minutes(
        read_document(
            "<p>Montant des actes d'engagement des concurrents</p>"
            "<table><tr><td>Sté ATLAS</td><td>1 230,00</td><td>1 240,00</td></tr></table>"
            "<p>Concurrent retenu :</p><p>Sté ATLAS | 1 240,00 DHS TTC</p>"
        )
    )
    assert [(o.bidder, o.amount) for o in result.offers] == [("Sté ATLAS", D("1240"))]
    assert result.winner == "Sté ATLAS" and result.awarded_amount == D("1240")


def test_a_ranking_can_supply_the_only_bids_and_the_published_reference_is_separate():
    result = parse_minutes(
        read_document(
            "<p>Le classement donne les résultats suivants :</p>"
            "<p>Montant des actes</p><p>1 Sté B | 1 100,00</p><p>2 Sté A | 1 000,00</p>"
            "<p>Le prix de référence est : 1 125,00</p><p>Soumissionnaire retenu : Sté B</p>"
        )
    )
    assert [(offer.bidder, offer.amount) for offer in result.offers] == [("Sté B", D("1100")), ("Sté A", D("1000"))]
    assert result.published_reference == D("1125") and result.winner == "Sté B"


def test_portal_collector_follows_only_the_award_attachment():
    path = "index.php?page=entreprise.EntrepriseDownloadAvisJAL&refConsultation=101&orgAcronyme=rsk&idAvis="
    html = (
        (FIX / "pmmp-notice.html")
        .read_text()
        .replace(
            "</html>",
            f'<a href="{path}9">Fichier joint - Avis complémentaire en ligne</a><a href="{path}">-</a></html>',
        )
    )
    fetched = []

    def serve(req):
        fetched.append(str(req.url))
        return httpx.Response(
            200, content=html.encode() if len(fetched) == 1 else (FIX / "pmmp-pv.html").read_bytes()
        )

    with httpx.Client(transport=httpx.MockTransport(serve)) as client:
        notice_doc = fetch_document(KEY.canonical_url, client)
        pv_doc = fetch_document(pv_link(notice_doc, KEY.canonical_url), client)
    assert fetched == [KEY.canonical_url, "https://www.marchespublics.gov.ma/" + path + "9"]
    notice = parse_notice(notice_doc)
    assert verify_pv(parse_minutes(pv_doc), notice.estimate, notice.category).status == "MATCH"


def test_pv_upload_requires_the_document_and_rejects_a_fetch_flag():
    with pytest.raises(ValueError, match="pv"):
        IngestPV(consultation_url=KEY.canonical_url)
    with pytest.raises(ValueError, match="fetch_from_portal"):
        IngestPV(consultation_url=KEY.canonical_url, pv={"html": "<p/>"}, fetch_from_portal=True)
