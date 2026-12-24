"""Compare the published reference profile with the actual PostgreSQL centime calculation."""

from datetime import date, datetime, time, timedelta
from decimal import ROUND_HALF_UP, Decimal
from itertools import product
import os
from random import Random

import psycopg
from psycopg.types.json import Jsonb
import pytest

from fiscal.cgi_firewall import evaluate_transaction
from fiscal.models import GivenBack, History, InvoiceLine, OpenLine, Party, Transaction

D = Decimal
DAY = date(2026, 9, 1)


def amount(centimes):
    return D(centimes) / 100


def with_credit_cases():
    """What is left on each line after a credit note: some lines were paid beyond their new amount."""
    rng = Random(161500)
    for number in range(160):
        rates = rng.sample([0, 10, 20], rng.randint(1, 3)) + ([20] if number % 4 == 0 else [])
        left = []
        for i, rate in enumerate(rates):
            ht = rng.randint(1000, 90000)
            if i and rng.random() < 0.6:
                ht = -rng.randint(1, 3000)
            vat = int(D(ht * rate / D(100)).to_integral_value(ROUND_HALF_UP)) + rng.choice([0, 0, 1])
            lost = -rng.randint(0, abs(vat)) if ht < 0 and vat < 0 else 0
            back = (lost, -rng.randint(0, abs(ht)) if lost else 0)
            left.append((ht, vat, rate, back if ht + vat <= 0 else None))
        room = sum(ht + vat for ht, vat, _, _ in left)
        if room < 1:
            continue
        yield dict(
            left=left,
            gross=rng.choice([room, rng.randint(1, room)]),
            method=rng.choice(["ESPECES", "VIREMENT"]),
            cash_day=rng.choice([0, 499999, 500000]),
            cash_month=500000,
            operation=rng.choice(["GOODS", "EQUIPMENT_WORKS"]),
            direction=rng.choice(["PURCHASE", "PURCHASE", "SALE"]),
            basis=rng.randint(0, 9000),
            taken=rng.randint(0, 9000),
        )


def cents(value):
    return int(value * 100)


def cases():
    for paid, issue in [
        (DAY, date(2026, 3, 3)),
        (DAY, date(2026, 3, 1)),
        (DAY, DAY),
        (DAY, DAY + timedelta(days=1)),
        (date(2028, 2, 28), date(2027, 8, 31)),
        (date(2028, 2, 29), date(2027, 8, 31)),
        # Finance law 2027: six months until an issue on 2026-12-31, then 90 days.
        (date(2027, 6, 29), date(2026, 12, 31)),
        (date(2027, 6, 30), date(2026, 12, 31)),
        (date(2027, 3, 31), date(2027, 1, 1)),
        (date(2027, 4, 1), date(2027, 1, 1)),
        (date(2028, 3, 13), date(2027, 12, 15)),
        (date(2028, 3, 14), date(2027, 12, 15)),
        (DAY, None),
    ]:
        yield dict(paid=paid, arf=issue, operation="EQUIPMENT_WORKS")
    for buyer, seller, operation, valid in product(
        [
            "PRIVATE_ASSUJETTI",
            "LARGE_CORP_ASSUJETTI",
            "PUBLIC_ENTITY",
            "CREDIT_INSTITUTION",
            "INSURER",
            "OTHER",
        ],
        ["PRIVATE_ASSUJETTI", "INDIVIDUAL_SUPPLIER", "OTHER"],
        ["EQUIPMENT_WORKS", "LISTED_SERVICE"],
        [False, True],
    ):
        yield dict(
            buyer=buyer,
            seller=seller,
            operation=operation,
            arf=DAY if valid else None,
            direction="SALE",
        )
    for paid, threshold in [
        (date(2026, 6, 30), 50000000000),
        (date(2026, 7, 1), 50000000000),
        (date(2027, 1, 1), 35000000000),
        (date(2028, 1, 1), 20000000000),
    ]:
        for buyer, turnover in product(
            ["PRIVATE_ASSUJETTI", "LARGE_CORP_ASSUJETTI"],
            [None, threshold - 1, threshold, threshold + 1],
        ):
            yield dict(paid=paid, buyer=buyer, turnover=turnover, operation="LISTED_SERVICE")
    for total, prior in product(
        [499999, 500000, 500001], [0, 4499999, 4500000, 4500001, 5000000]
    ):
        yield dict(
            lines=[(400000, 20), (total - 480000, 0)],
            operation="LISTED_SERVICE",
            service=prior,
            buyer="PUBLIC_ENTITY",
        )
    for total, reason, evidence, traders in product(
        [1999999, 2000000],
        [None, "RAW_AGRI", "RETURNED_CHECK", "DEPOT_BANCAIRE_JUSTIFIE"],
        [None, "PV-14"],
        [True, False],
    ):
        yield dict(
            lines=[(500000, 20), (total - 600000, 0)],
            method="ESPECES",
            exception=reason,
            evidence=evidence,
            traders=traders,
            gross=17,
        )
    # Finance law 2027: a documented bank deposit is not cash for payments from 2027-01-01.
    for paid, reason, evidence, used in product(
        [date(2026, 12, 31), date(2027, 1, 1)],
        [None, "RAW_AGRI", "RETURNED_CHECK", "DEPOT_BANCAIRE_JUSTIFIE"],
        [None, "D-3"],
        [(0, 0), (499999, 4999999), (500000, 5000000)],
    ):
        yield dict(
            paid=paid,
            method="ESPECES",
            exception=reason,
            evidence=evidence,
            cash_day=used[0],
            cash_month=used[1],
        )
    rng = Random(117193)
    for _ in range(160):
        lines = [(rng.randint(1000, 90000), rate) for rate in [0, 10, 20, 10, 20]]
        gross = rng.randint(1, 3000)
        yield dict(
            lines=lines,
            previous=rng.randint(0, 1000),
            gross=gross,
            cash_day=rng.choice([0, 499999, 500000, 500001]),
            cash_month=rng.choice([1250000, 4999999, 5000000]),
            method="ESPECES",
            expense=rng.choice(["OPERATING", "TOURISM_VEHICLE"]),
            operation="EQUIPMENT_WORKS",
            basis=rng.randint(0, 117),
            public=False,
        )


@pytest.fixture(scope="module")
def db():
    with psycopg.connect(
        os.environ["FISCAL_PARITY_DATABASE_URL"], autocommit=True
    ) as conn:
        yield conn


@pytest.mark.parametrize("case", [*cases(), *with_credit_cases()])
def test_settlement(db, case):
    paid = case.get("paid", DAY)

    def party(kind, ice, turnover=None):
        return Party(
            name="Atlas",
            ice=ice,
            fiscal_id="1234",
            rc="4321",
            tp="1234",
            kind=kind,
            subject_to_public_procurement=case.get("public", True),
            last_closed_turnover_ht=amount(turnover) if turnover is not None else None,
        )

    turnover = case.get("turnover", 50000000000)
    left = case.get("left")
    if left:
        case = case | dict(lines=[(90000, rate) for _, _, rate, _ in left])
    lines = tuple(
        InvoiceLine(
            description="Poste",
            base_ht=amount(ht),
            tva_rate=rate,
            expense=case.get("expense", "OPERATING"),
        )
        for ht, rate in case.get("lines", [(500000, 20)])
    )
    total = sum(cents(line.gross) for line in lines)
    previous = case.get("previous", 0)
    gross = case.get("gross", total - previous)
    tx = Transaction(
        invoice_number="F-1",
        sequence=1,
        seller=party(case.get("seller", "PRIVATE_ASSUJETTI"), "001234567890123"),
        buyer=party(
            case.get("buyer", "PRIVATE_ASSUJETTI"), "009876543210987", turnover
        ),
        lines=lines,
        issue_timestamp=datetime.combine(paid, time()),
        payment_date=paid,
        direction=case.get("direction", "PURCHASE"),
        payment_method=case.get("method", "VIREMENT"),
        operation=case.get("operation", "GOODS"),
        arf_issue_date=case.get("arf"),
        cash_exception=case.get("exception"),
        exception_document=case.get("evidence"),
        between_traders=case.get("traders", False),
        settlement_ttc=amount(gross),
        fiscal_mode="PUBLISHED",
    )
    basis = case.get("basis", 0)
    h = History(
        previously_settled=amount(previous),
        cash_today=amount(case.get("cash_day", 0)),
        cash_month=amount(case.get("cash_month", 0)),
        service_month=amount(case.get("service", 0)),
        ras_bases_by_rate={key: amount(basis) for key in ("0", "0.75", "1")},
        ras_taken_by_rate={key: amount(case.get("taken", 0)) for key in ("0", "0.75", "1")},
        open_lines=tuple(
            OpenLine(
                ht=amount(ht),
                vat=amount(vat),
                back=back and GivenBack(lost_cash_art_106_ii=amount(back[0]), reintegration_ht=amount(back[1])),
            )
            for ht, vat, _, back in left
        )
        if left
        else None,
    )
    expected = evaluate_transaction(tx, h)
    terms = dict(
        paid_on=paid.isoformat(),
        direction="out" if tx.direction == "PURCHASE" else "in",
        operation=tx.operation,
        method="cash" if tx.payment_method == "ESPECES" else "transfer",
        buyer_kind=tx.buyer.kind,
        seller_kind=tx.seller.kind,
        public_procurement=tx.buyer.subject_to_public_procurement,
        turnover_centimes=turnover,
        arf_issued_on=tx.arf_issue_date.isoformat() if tx.arf_issue_date else None,
        cash_exception=tx.cash_exception,
        exception_reference=tx.exception_document,
        between_traders=tx.between_traders,
    )
    native_lines = [
        dict(
            gross=cents(l.gross),
            vat=cents(l.tva),
            excluded=l.expense != "OPERATING",
            rate_bp=int(l.tva_rate * 100),
        )
        for l in lines
    ]
    if left:
        terms["credit_rule"] = 2
        terms["document_total"] = total
        native_lines = [
            dict(gross=ht + vat, vat=vat, excluded=False, rate_bp=rate * 100)
            | (dict(back=dict(lost=back[0], reintegration_ht=back[1])) if back else {})
            for ht, vat, rate, back in left
        ]
    history = dict(
        previous=previous,
        cash_today=cents(h.cash_today),
        cash_month=cents(h.cash_month),
        service_month=cents(h.service_month),
        ras_bases={key: basis for key in ("0", "7500", "10000")},
        ras_taken={key: case.get("taken", 0) for key in ("0", "7500", "10000")},
    )
    actual = db.execute(
        "SELECT app._cgi_settlement(%s,%s,%s,%s)",
        (Jsonb(native_lines), Jsonb(terms), Jsonb(history), gross),
    ).fetchone()[0]
    assert actual["status"] == expected.status
    if expected.status == "BLOCKED":
        assert actual["errors"] == list(expected.errors)
        return
    assert actual["ras_bp"] == int(expected.ras_rate * 10000)
    assert (
        actual["ras"],
        actual["net"],
        actual["vat"],
        actual["recovered"],
        actual["lost"] + actual["excluded"],
        actual["reintegration_ht"],
    ) == tuple(
        map(
            cents,
            (
                expected.ras_tva_amount,
                expected.net_cash_settlement,
                expected.ras_basis_tva,
                expected.recoverable_tva,
                expected.lost_tva_art_106,
                expected.non_deductible_charge_ht_art_11,
            ),
        )
    )
    for row, exp in zip(actual["lines"], expected.lines, strict=True):
        assert [
            row[key]
            for key in (
                "ht",
                "vat",
                "recovered",
                "lost",
                "excluded",
                "reintegration_ht",
            )
        ] == list(
            map(
                cents,
                (
                    exp.settled_ht,
                    exp.settled_tva,
                    exp.recovered,
                    exp.lost_cash_art_106_ii,
                    exp.excluded_art_106_i,
                    exp.reintegration_ht,
                ),
            )
        )
