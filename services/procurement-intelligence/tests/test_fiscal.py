from datetime import date, datetime, timedelta
from decimal import Decimal as D

import pytest
from conftest import BUYER, PAYMENT, SELLER, line, transaction
from hypothesis import given, settings
from hypothesis import strategies as st

from erp_core.profiles import BRIEF, PUBLISHED, DirectorRate, ProfileBook
from erp_core.types import CENT, money
from fiscal.cgi_firewall import apportion, evaluate_transaction
from fiscal.models import History


def cash_at(amount, history=History(), **fields):
    # The separately stated zero-rated line permits an exact TTC boundary.
    return evaluate_transaction(
        transaction(payment_method="ESPECES", lines=(line("4000"), line(D(amount) - 4800, 0)), **fields),
        history,
    )


@pytest.mark.parametrize(("gross", "excess_ht"), [("4999.99", "0"), ("5000", "0"), ("5000.01", "0.01")])
def test_daily_centime_boundary(gross, excess_ht):
    r = cash_at(gross)
    assert r.status == "ACCEPTED" and r.total_ttc == D(gross)
    assert r.non_deductible_charge_ht_art_11 == D(excess_ht)
    assert r.recoverable_tva + r.lost_tva_art_106 == r.total_tva


@pytest.mark.parametrize(("prior", "excess"), [("45000", "0"), ("45000.01", ".01"), ("50000", "4200")])
def test_monthly_cap_independent_of_day(prior, excess):
    r = cash_at("5000", History(cash_month=prior))
    assert r.non_deductible_charge_ht_art_11 == D(excess)


def test_purchase_cash_double_cap_and_extracomptable_reintegration():
    r = evaluate_transaction(
        transaction(payment_method="ESPECES"), History(cash_today="1000", cash_month="48000")
    )
    assert r.recoverable_tva == D("333.33")
    assert r.lost_tva_art_106 == D("666.67")
    assert r.non_deductible_charge_ht_art_11 == D("3333.33")
    assert r.lost_tva_art_106 + r.non_deductible_charge_ht_art_11 == D(4000)
    assert cash_at("19999.99").status == "ACCEPTED"
    assert "seller_cash_art_193" in cash_at("20000").errors


@pytest.mark.parametrize("exception", ["RAW_AGRI", "RETURNED_CHECK", "DEPOT_BANCAIRE_JUSTIFIE"])
def test_documented_exceptions(exception):
    assert cash_at("20000", cash_exception=exception).status == "BLOCKED"
    assert cash_at("20000", cash_exception=exception, exception_document="Pièce 7").status == "ACCEPTED"


def test_seller_hard_gate_uses_invoice_value_even_on_partial_payment():
    assert cash_at("20000", direction="SALE", settlement_ttc="50").status == "BLOCKED"
    assert cash_at("6000", direction="SALE").non_deductible_charge_ht_art_11 == 0
    assert evaluate_transaction(transaction(payment_method="DEPOT_BANCAIRE_JUSTIFIE")).status == "BLOCKED"


@pytest.mark.parametrize(
    ("expense", "clause"), [("TOURISM_VEHICLE", "3°"), ("MISSION_RECEPTION", "6°"), ("NON_OPERATING", "1°")]
)
def test_article_106_i_no_double_denial(expense, clause):
    r = evaluate_transaction(transaction(payment_method="ESPECES", lines=(line(expense=expense),)))
    assert r.recoverable_tva == 0 and r.lost_tva_art_106 == 1000
    assert r.lines[0].excluded_art_106_i == 1000 and r.lines[0].lost_cash_art_106_ii == 0
    assert any("106-I-" + clause in a.citation for a in r.audit)


@pytest.mark.parametrize(
    ("operation", "buyer", "supplier", "age", "percent", "clause"),
    [
        ("GOODS", "PRIVATE_ASSUJETTI", "PRIVATE_ASSUJETTI", None, 0, "117-IV/V"),
        ("EQUIPMENT_WORKS", "PUBLIC_ENTITY", "PRIVATE_ASSUJETTI", None, 0, "117-IV"),
        ("EQUIPMENT_WORKS", "PRIVATE_ASSUJETTI", "PRIVATE_ASSUJETTI", 0, 0, "117-IV"),
        ("EQUIPMENT_WORKS", "PRIVATE_ASSUJETTI", "PRIVATE_ASSUJETTI", 179, 0, "117-IV"),
        ("EQUIPMENT_WORKS", "PRIVATE_ASSUJETTI", "PRIVATE_ASSUJETTI", 180, 0, "117-IV"),
        ("EQUIPMENT_WORKS", "PRIVATE_ASSUJETTI", "PRIVATE_ASSUJETTI", 181, 100, "117-IV"),
        ("EQUIPMENT_WORKS", "PRIVATE_ASSUJETTI", "PRIVATE_ASSUJETTI", -1, 100, "117-IV"),
        ("EQUIPMENT_WORKS", "PRIVATE_ASSUJETTI", "PRIVATE_ASSUJETTI", None, 100, "117-IV"),
        ("EQUIPMENT_WORKS", "OTHER", "PRIVATE_ASSUJETTI", None, 0, "117-IV"),
        ("LISTED_SERVICE", "PUBLIC_ENTITY", "PRIVATE_ASSUJETTI", 5, 75, "117-V-a"),
        ("LISTED_SERVICE", "PUBLIC_ENTITY", "PRIVATE_ASSUJETTI", None, 75, "117-V-a"),
        ("LISTED_SERVICE", "LARGE_CORP_ASSUJETTI", "PRIVATE_ASSUJETTI", 3, 75, "117-V-c"),
        ("LISTED_SERVICE", "LARGE_CORP_ASSUJETTI", "PRIVATE_ASSUJETTI", 181, 100, "117-V-c"),
        ("LISTED_SERVICE", "PRIVATE_ASSUJETTI", "INDIVIDUAL_SUPPLIER", 3, 75, "117-V-b"),
        ("LISTED_SERVICE", "PRIVATE_ASSUJETTI", "INDIVIDUAL_SUPPLIER", None, 100, "117-V-b"),
        ("LISTED_SERVICE", "PRIVATE_ASSUJETTI", "PRIVATE_ASSUJETTI", None, 0, "117-V"),
    ],
)
def test_ras_matrix(operation, buyer, supplier, age, percent, clause):
    tx = transaction(
        direction="SALE" if buyer in ("PUBLIC_ENTITY", "LARGE_CORP_ASSUJETTI") else "PURCHASE",
        operation=operation,
        buyer=BUYER.model_copy(update={"kind": buyer}),
        seller=SELLER.model_copy(update={"kind": supplier}),
        arf_issue_date=PAYMENT - timedelta(days=age) if age is not None else None,
    )
    r = evaluate_transaction(tx)
    assert r.status == "ACCEPTED"
    assert r.ras_tva_amount == 10 * percent
    assert r.net_cash_settlement + r.ras_tva_amount == r.total_ttc
    assert (r.certificate is not None) == bool(percent)
    if r.certificate:
        assert r.certificate.supplier_ice == tx.seller.ice and r.certificate.settled_tva == 1000
    assert any(a.rule == "ras" and clause in a.citation for a in r.audit)


@pytest.mark.parametrize(
    ("gross", "prior", "expected_ras"),
    [
        ("4999.99", "45000.01", "0"),
        ("5000", "45000", "0"),
        ("5000", "45000.01", "600"),
        ("5000.01", "0", "600"),
    ],
)
def test_small_service_two_inclusive_tests(gross, prior, expected_ras):
    tx = transaction(
        operation="LISTED_SERVICE",
        buyer=BUYER.model_copy(update={"kind": "PUBLIC_ENTITY"}),
        lines=(line("4000"), line(D(gross) - 4800, 0)),
    )
    assert evaluate_transaction(tx, History(service_month=prior)).ras_tva_amount == D(expected_ras)


def test_small_installment_of_large_service_and_partial_tax_base():
    tx = transaction(
        operation="LISTED_SERVICE",
        buyer=BUYER.model_copy(update={"kind": "PUBLIC_ENTITY"}),
        settlement_ttc="4000",
    )
    r = evaluate_transaction(tx)
    assert r.certificate.settled_tva == D("666.67") and r.ras_tva_amount == D("500.00")
    assert r.net_cash_settlement == D(3500)


def test_published_eligibility_and_documented_agriculture():
    tx = transaction(fiscal_mode="PUBLISHED", operation="LISTED_SERVICE")
    unknown = evaluate_transaction(tx, profile=PUBLISHED)
    assert (unknown.status, unknown.ras_tva_amount) == ("ACCEPTED", 0)
    assert next(a for a in unknown.audit if a.rule == "ras").facts["turnover_unknown"] == "True"
    large = BUYER.model_copy(update={"kind": "LARGE_CORP_ASSUJETTI"})
    assert (
        evaluate_transaction(tx.model_copy(update={"buyer": large}), profile=PUBLISHED).ras_tva_amount
        == 1000
    )
    bank = BUYER.model_copy(update={"kind": "CREDIT_INSTITUTION"})
    assert (
        evaluate_transaction(tx.model_copy(update={"buyer": bank}), profile=PUBLISHED).ras_tva_amount == 1000
    )
    agri = transaction(
        fiscal_mode="PUBLISHED",
        cash_exception="RAW_AGRI",
        exception_document="bordereau",
        payment_method="ESPECES",
    )
    assert evaluate_transaction(agri, profile=PUBLISHED).recoverable_tva == 1000


@pytest.mark.parametrize(
    ("paid", "exception", "document", "excess_ht"),
    [
        (date(2026, 12, 31), "DEPOT_BANCAIRE_JUSTIFIE", "Dép-3", "833.33"),
        (date(2027, 1, 1), "DEPOT_BANCAIRE_JUSTIFIE", "Dép-3", "0"),
        (date(2027, 1, 1), "DEPOT_BANCAIRE_JUSTIFIE", " ", "833.33"),
        (date(2027, 1, 1), "RETURNED_CHECK", "Ch-12", "833.33"),
        (date(2026, 12, 31), "RAW_AGRI", "PV-7", "0"),
        (date(2027, 1, 1), "RAW_AGRI", "PV-7", "0"),
    ],
)
def test_documented_bank_deposit_is_not_cash_from_2027(paid, exception, document, excess_ht):
    tx = transaction(
        fiscal_mode="PUBLISHED",
        payment_method="ESPECES",
        payment_date=paid,
        cash_exception=exception,
        exception_document=document,
    )
    r = evaluate_transaction(tx, profile=PUBLISHED)
    assert r.status == "ACCEPTED"
    assert r.non_deductible_charge_ht_art_11 == D(excess_ht)
    assert r.recoverable_tva == D("1000") - r.lost_tva_art_106
    assert (r.lost_tva_art_106 == 0) == (D(excess_ht) == 0)


@pytest.mark.parametrize("profile", [BRIEF, PUBLISHED])
def test_182_day_march_september_arf_expires_on_calendar_anniversary(profile):
    issued, pay = date(2026, 3, 4), date(2026, 9, 2)
    assert (pay - issued).days == 182
    tx = transaction(
        operation="EQUIPMENT_WORKS", fiscal_mode=profile.mode, payment_date=pay, arf_issue_date=issued
    )
    assert evaluate_transaction(tx, profile=profile).ras_tva_amount == 0
    anniversary = tx.model_copy(update={"payment_date": date(2026, 9, 4)})
    assert evaluate_transaction(anniversary, profile=profile).ras_tva_amount == 1000


def test_arf_month_end_clamps_to_february():
    tx = transaction(
        operation="EQUIPMENT_WORKS", arf_issue_date=date(2026, 8, 31), payment_date=date(2027, 2, 27)
    )
    assert evaluate_transaction(tx).ras_tva_amount == 0
    assert (
        evaluate_transaction(tx.model_copy(update={"payment_date": date(2027, 2, 28)})).ras_tva_amount == 1000
    )


@pytest.mark.parametrize("profile", [BRIEF, PUBLISHED])
@pytest.mark.parametrize(
    ("issued", "paid", "ras"),
    [
        (date(2026, 12, 31), date(2027, 6, 29), 0),
        (date(2026, 12, 31), date(2027, 6, 30), 1000),
        (date(2027, 1, 1), date(2027, 3, 31), 0),
        (date(2027, 1, 1), date(2027, 4, 1), 1000),
        (date(2027, 12, 15), date(2028, 3, 13), 0),
        (date(2027, 12, 15), date(2028, 3, 14), 1000),
    ],
)
def test_arf_ninety_days_from_2027(profile, issued, paid, ras):
    tx = transaction(
        operation="EQUIPMENT_WORKS", fiscal_mode=profile.mode, payment_date=paid, arf_issue_date=issued
    )
    result = evaluate_transaction(tx, profile=profile)
    assert result.status == "ACCEPTED" and result.ras_tva_amount == ras


@pytest.mark.parametrize(
    ("paid", "turnover", "ras"),
    [
        ("2026-06-30", "600000000", 0),
        ("2026-07-01", "499999999.99", 0),
        ("2026-07-01", "500000000", 750),
        ("2027-01-01", "350000000", 750),
        ("2027-01-01", "349999999.99", 0),
    ],
)
def test_published_corporate_phase_in(paid, turnover, ras):
    day = date.fromisoformat(paid)
    buyer = BUYER.model_copy(update={"last_closed_turnover_ht": D(turnover)})
    tx = transaction(
        operation="LISTED_SERVICE",
        direction="SALE",
        payment_date=day,
        issue_timestamp=datetime.combine(day, datetime.min.time()),
        arf_issue_date=day,
        buyer=buyer,
        fiscal_mode="PUBLISHED",
    )
    assert evaluate_transaction(tx, profile=PUBLISHED).ras_tva_amount == ras


@pytest.mark.parametrize(
    ("overrides", "code"),
    [
        ({"seller": SELLER.model_copy(update={"ice": "１２３４５６７８９０１２３４５"})}, "seller.ice"),
        ({"buyer": BUYER.model_copy(update={"fiscal_id": ""})}, "buyer.fiscal_id"),
        ({"seller": SELLER.model_copy(update={"tp": ""})}, "seller.tp"),
        ({"buyer": BUYER.model_copy(update={"rc": ""})}, "buyer.rc"),
        ({"payment_method": None}, "payment_method"),
        ({"facture_seq_valid": False}, "facture_seq_valid"),
        ({"invoice_number": "F-2"}, "facture_seq_valid"),
        ({"sequence": 2, "invoice_number": "F-2"}, "invoice_sequence_or_chronology"),
        ({"lines": (line(rate=11),)}, "line_tva_rate"),
        ({"amount_ttc": "1"}, "amount_ttc_mismatch"),
        ({"contractual_days": 121}, "contractual_term_exceeds_limit"),
        ({"settlement_ttc": "6000.01"}, "settlement_exceeds_outstanding"),
        ({"document_type": "CreditNote"}, "credited_invoice_number"),
    ],
)
def test_mentions_and_input_guards(overrides, code):
    r = evaluate_transaction(transaction(**overrides))
    assert r.status == "BLOCKED" and code in r.errors


@pytest.mark.parametrize("rate", [0, 7, 10, 14, 20])
def test_brief_line_tva_rates(rate):
    assert evaluate_transaction(transaction(lines=(line(rate=rate),))).status == "ACCEPTED"


@pytest.mark.parametrize(
    ("day", "periods", "penalty"),
    [("2026-08-30", 0, "0"), ("2026-08-31", 1, "135"), ("2026-09-30", 1, "135"), ("2026-10-01", 2, "186")],
)
def test_delay_accrues_overdue_months_and_fractions(day, periods, penalty):
    d = evaluate_transaction(transaction(payment_date=day)).delay
    assert (d.due_date, d.late_months, d.penalty_mad) == (date(2026, 8, 30), periods, D(penalty))


def test_contractual_terms_partial_delays_and_rate_history():
    p = BRIEF.model_copy(
        update={
            "bam_rates": (
                DirectorRate(effective_from=date(2026, 1, 1), rate="0.03"),
                DirectorRate(effective_from=date(2026, 11, 1), rate="0.04"),
            )
        }
    )
    tx = transaction(
        contractual_days=120, payment_date="2026-10-30", as_of_date="2026-12-01", settlement_ttc="3000"
    )
    d = evaluate_transaction(tx, profile=p).delay
    assert d.due_date == date(2026, 10, 29) and d.director_rate == D(".04")
    assert d.penalty_mad == D("265.50")  # 3,000 x 4% and 3,000 x 4.85%.
    next_p = BRIEF.model_copy(update={"version": "2027-test", "effective_from": date(2027, 1, 1)})
    book = ProfileBook(fiscal=(next_p, BRIEF))
    assert book.fiscal_on(date(2026, 12, 31), "BRIEF") == BRIEF
    assert book.fiscal_on(date(2027, 1, 1), "BRIEF") == next_p


@given(st.lists(st.integers(0, 30000), min_size=1, max_size=8), st.integers(0, 1000))
def test_cent_apportionment_is_conservative_and_monotone(weights, fraction):
    parts = [CENT * w for w in weights]
    total = sum(weights) * fraction // 1000
    a = apportion(CENT * total, parts)
    b = apportion(CENT * min(total + 1, sum(weights)), parts)
    assert sum(a) == CENT * total
    assert all(0 <= x <= y <= weight for x, y, weight in zip(a, b, parts, strict=True))


@given(st.integers(1, 60000), st.integers(1, 60000), st.integers(0, 1000))
@settings(max_examples=70)
def test_partial_mixed_rate_payments_reconcile(first, second, fraction):
    tx = transaction(lines=(line(CENT * first, 20), line(CENT * second, 7)), payment_method="ESPECES")
    pay = money(tx.total_ttc * fraction / 1000)
    r1 = evaluate_transaction(tx.model_copy(update={"settlement_ttc": pay}))
    r2 = evaluate_transaction(tx, History(previously_settled=pay, cash_today=pay, cash_month=pay))
    assert r1.status == r2.status == "ACCEPTED"
    for i, original in enumerate(tx.lines):
        assert r1.lines[i].settled_tva + r2.lines[i].settled_tva == original.tva
        assert r1.lines[i].settled_ht + r2.lines[i].settled_ht == original.base_ht
    for r in (r1, r2):
        assert r.recoverable_tva + r.lost_tva_art_106 == sum(row.settled_tva for row in r.lines)
        assert r.net_cash_settlement + r.ras_tva_amount == r.settlement_ttc
