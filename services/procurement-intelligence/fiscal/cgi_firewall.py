import re
from datetime import date, timedelta
from decimal import Decimal

from dateutil.relativedelta import relativedelta

from erp_core.profiles import PROFILES, FiscalProfile
from erp_core.types import ZERO, audit, exact_arithmetic, money, month_after
from fiscal.models import (
    Delay,
    GivenBack,
    History,
    RasCertificate,
    TaxLineResult,
    Transaction,
    Verdict,
)

EXCLUSIONS = {
    "NON_OPERATING": "CGI art. 106-I-1°",
    "TOURISM_VEHICLE": "CGI art. 106-I-3°",
    "MISSION_RECEPTION": "CGI art. 106-I-6°",
}
CASH = "CGI arts. 11-II et 106-II"
DELAY = "Loi 69-21, Code de commerce arts. 78-2 et 78-3"


def apportion(total: Decimal, weights: list[Decimal]) -> list[Decimal]:
    """Allocate cents, conserving the total even for small partial payments."""
    remaining, denominator = total, sum(weights, ZERO)
    if not ZERO <= total <= denominator:
        raise ValueError("Allocation exceeds its basis")
    parts = []
    for weight in weights:
        portion = money(remaining * weight / denominator) if denominator else ZERO
        parts.append(portion)
        denominator -= weight
        remaining -= portion
    return parts


def _late_months(due: date, end: date) -> int:
    if end <= due:
        return 0
    months = (end.year - due.year) * 12 + end.month - due.month
    return months + int(end > month_after(due, months))


def _delay(
    tx: Transaction, outstanding_before: Decimal, pay: Decimal, profile: FiscalProfile, terms: FiscalProfile
) -> Delay:
    due = tx.issue_date + timedelta(days=tx.contractual_days or terms.default_due_days)
    as_of = tx.as_of_date or tx.payment_date
    first_end = month_after(due, 1)
    rates = [r for r in profile.bam_rates if r.effective_from <= first_end]
    if not rates:
        raise ValueError("Missing Bank Al-Maghrib director rate for first late month")
    rate = max(rates, key=lambda r: r.effective_from).rate

    def penalty(amount, months):
        return amount * (rate + (months - 1) * profile.extra_month_penalty_rate) if months else ZERO

    paid_late = _late_months(due, tx.payment_date)
    open_late = _late_months(due, as_of)
    outstanding = outstanding_before - pay
    total = penalty(pay, paid_late) + penalty(outstanding, open_late)
    if tx.document_type == "CreditNote":
        total = ZERO
    return Delay(
        due_date=due,
        as_of=as_of,
        late_months=max(paid_late if pay else 0, open_late if outstanding else 0),
        penalty_mad=money(total),
        director_rate=rate,
        first_month_end=first_end,
    )


def _mentions(tx: Transaction, h: History, p: FiscalProfile, issued: FiscalProfile) -> list[str]:
    errors = []
    for role, party in (("seller", tx.seller), ("buyer", tx.buyer)):
        if not re.fullmatch(r"[0-9]{15}", party.ice):
            errors.append(f"{role}.ice")
        for field in ("fiscal_id", "tp"):
            if not re.fullmatch(r"[0-9]+", getattr(party, field)):
                errors.append(f"{role}.{field}")
        if not re.search(r"[0-9]", party.rc):
            errors.append(f"{role}.rc")
    suffix = re.search(r"[0-9]+$", tx.invoice_number)
    if not tx.facture_seq_valid or not suffix or int(suffix[0]) != tx.sequence:
        errors.append("facture_seq_valid")
    if not h.registered and (
        tx.sequence != h.expected_sequence or (h.last_issue_date and tx.issue_date < h.last_issue_date)
    ):
        errors.append("invoice_sequence_or_chronology")
    if not h.immutable_fields_match:
        errors.append("posted_invoice_conflict")
    if tx.document_type == "CreditNote" and not (tx.credited_invoice_number or "").strip():
        errors.append("credited_invoice_number")
    if tx.payment_method is None:
        errors.append("payment_method")
    if any(line.tva_rate not in issued.vat_rates_pct for line in tx.lines):
        errors.append("line_tva_rate")
    if tx.amount_ttc is not None and tx.amount_ttc != tx.total_ttc:
        errors.append("amount_ttc_mismatch")
    if tx.payment_date < tx.issue_date or (tx.as_of_date and tx.as_of_date < tx.payment_date):
        errors.append("payment_chronology")
    if h.last_payment_date and tx.payment_date < h.last_payment_date:
        errors.append("backdated_settlement")
    if tx.contractual_days and tx.contractual_days > issued.max_due_days:
        errors.append("contractual_term_exceeds_limit")
    if (
        tx.fiscal_mode != p.mode
        or tx.payment_date < p.effective_from
        or issued.mode != tx.fiscal_mode
        or tx.issue_date < issued.effective_from
    ):
        errors.append("ineffective_fiscal_profile")
    return errors


def _arf_in_days(issued, profile):
    return issued is not None and issued >= profile.arf_days_from


def _arf_valid(tx, profile):
    issued = tx.arf_issue_date
    if not issued or issued > tx.payment_date:
        return False
    if _arf_in_days(issued, profile):
        return tx.payment_date < issued + timedelta(days=profile.arf_days)
    return tx.payment_date < issued + relativedelta(months=profile.arf_months)


def _corporate_buyer(tx, profile):
    bank = tx.buyer.kind in ("CREDIT_INSTITUTION", "INSURER")
    if profile.mode == "BRIEF":
        return bank or tx.buyer.kind == "LARGE_CORP_ASSUJETTI"
    rules = [r for r in profile.corporate_thresholds if r.effective_from <= tx.payment_date]
    if not rules:
        return False
    threshold = max(rules, key=lambda r: r.effective_from).turnover_ht
    if tx.buyer.last_closed_turnover_ht is None:
        return bank or tx.buyer.kind == "LARGE_CORP_ASSUJETTI"
    return bank or tx.buyer.last_closed_turnover_ht >= threshold


def _ras_rate(tx, profile, arf, service_month):
    buyer, supplier = tx.buyer.kind, tx.seller.kind
    if tx.operation == "EQUIPMENT_WORKS":
        public_exempt = buyer == "PUBLIC_ENTITY" and tx.buyer.subject_to_public_procurement
        return (
            ZERO
            if arf or public_exempt or buyer == "OTHER" or supplier == "OTHER"
            else profile.ras_full_rate,
            "CGI art. 117-IV",
        )
    if tx.operation != "LISTED_SERVICE" or supplier == "OTHER":
        return ZERO, "CGI art. 117-IV/V, champ d’application"
    if tx.total_ttc <= profile.service_small and service_month <= profile.service_monthly:
        return ZERO, "CGI art. 117-V, exclusion des petites opérations de services"
    if buyer == "PUBLIC_ENTITY":
        return profile.ras_partial_rate, "CGI art. 117-V-a"
    if supplier == "INDIVIDUAL_SUPPLIER" and buyer != "OTHER":
        return (profile.ras_partial_rate if arf else profile.ras_full_rate), "CGI art. 117-V-b"
    if buyer != "OTHER" and _corporate_buyer(tx, profile):
        return (
            profile.ras_partial_rate if arf else profile.ras_full_rate
        ), "CGI arts. 117-V-c et 247-XXXXVI, LF 2026"
    return ZERO, "CGI art. 117-V, champ d’application"


def _line_splits(tx, h, pay, eligible, logs, profile):
    open_lines = h.open_lines or (None,) * len(tx.lines)
    # After a credit note a line can be paid beyond its amount: it is given back whole, the others receive it.
    given = [line is not None and line.gross <= 0 and bool(line.gross or line.vat) for line in open_lines]
    weights = [
        ZERO if back else line.gross
        for back, line in zip(given, h.open_lines if h.open_lines is not None else tx.lines, strict=True)
    ]
    kept = [(line.back or GivenBack()) if back else GivenBack() for back, line in zip(given, open_lines, strict=True)]
    moved = -sum((line.gross for back, line in zip(given, open_lines, strict=True) if back), ZERO)
    moved_ok = moved + sum((b.lost_cash_art_106_ii + b.reintegration_ht for b in kept), ZERO)
    taxes = (
        [line.vat for line in h.open_lines] if h.open_lines is not None else [line.tva for line in tx.lines]
    )
    prior = ZERO if h.open_lines is not None else h.previously_settled
    before = apportion(prior, weights)
    after = apportion(prior + pay + moved, weights)
    eligible_through = apportion(min(max(prior + eligible + moved_ok, prior), prior + pay + moved), weights)
    rows = []
    for i, (line, old, new, cut) in enumerate(zip(tx.lines, before, after, eligible_through, strict=True)):

        def vat_at(amount):
            return money(taxes[i] * amount / weights[i]) if weights[i] else ZERO

        vat = vat_at(new) - vat_at(old)
        gross, allowed = new - old, cut - old
        denied = vat_at(new) - vat_at(cut)
        charge = gross - allowed - denied
        if given[i]:
            vat, gross = taxes[i], open_lines[i].gross
            denied, charge = kept[i].lost_cash_art_106_ii, kept[i].reintegration_ht
        excluded = lost = recovered = reintegrate = ZERO
        if h.credit_source and tx.direction == "PURCHASE":
            source = h.credit_source.refundable[i]
            recovered, excluded, lost = apportion(
                vat, [source.recovered, source.excluded_art_106_i, source.lost_cash_art_106_ii]
            )
            reintegrate = (
                money(source.reintegration_ht * (gross - vat) / source.settled_ht)
                if source.settled_ht
                else ZERO
            )
        elif tx.direction == "PURCHASE":
            reintegrate = charge
            if line.expense in EXCLUSIONS:
                excluded = vat
                logs.append(
                    audit(
                        "vat_exclusion",
                        EXCLUSIONS[line.expense],
                        profile.version,
                        line=i + 1,
                        expense=line.expense,
                        excluded_tva=vat,
                    )
                )
            else:
                lost, recovered = denied, vat - denied
        rows.append(
            TaxLineResult(
                base_ht=line.base_ht,
                tva=line.tva,
                settled_ht=gross - vat,
                settled_tva=vat,
                recovered=recovered,
                excluded_art_106_i=excluded,
                lost_cash_art_106_ii=lost,
                reintegration_ht=reintegrate,
            )
        )
    return tuple(rows)


def counts_toward_cash_cap(tx: Transaction, profile: FiscalProfile) -> bool:
    if tx.payment_method != "ESPECES" or tx.direction != "PURCHASE" or tx.document_type != "Invoice":
        return False
    documented = bool((tx.exception_document or "").strip())
    spared = tx.cash_exception == "RAW_AGRI" or (
        tx.cash_exception == "DEPOT_BANCAIRE_JUSTIFIE" and tx.payment_date >= profile.cash_deposit_from
    )
    return not (profile.mode == "PUBLISHED" and documented and spared)


@exact_arithmetic
def evaluate_transaction(
    tx: Transaction,
    history: History | None = None,
    profile: FiscalProfile | None = None,
    *,
    invoice_profile: FiscalProfile | None = None,
) -> Verdict:
    """Evaluate one proposed installment using only the supplied committed history."""
    h = history or History()
    p = profile or PROFILES.fiscal_on(tx.payment_date, tx.fiscal_mode)
    issued = invoice_profile or profile or PROFILES.fiscal_on(tx.issue_date, tx.fiscal_mode)
    errors = _mentions(tx, h, p, issued)
    if h.credit_error:
        errors.append(h.credit_error)
    total = tx.total_ttc
    outstanding = (
        sum((row.gross for row in h.open_lines), ZERO)
        if h.open_lines is not None
        else total - h.previously_settled
    )
    suggested = min(outstanding, h.credit_source.refund_due) if h.credit_source else outstanding
    pay = suggested if tx.settlement_ttc is None else tx.settlement_ttc
    if not ZERO <= pay <= outstanding:
        errors.append("settlement_exceeds_outstanding")
    documented = bool((tx.exception_document or "").strip())
    exemption = bool(tx.cash_exception and documented)
    if p.mode == "PUBLISHED" and tx.cash_exception == "RAW_AGRI" and tx.between_traders:
        exemption = False
    is_cash = tx.payment_method == "ESPECES"
    if tx.payment_method == "DEPOT_BANCAIRE_JUSTIFIE" and not documented:
        errors.append("bank_deposit_evidence")
    if is_cash and total >= p.cash_seller_block and not exemption and tx.document_type == "Invoice":
        errors.append("seller_cash_art_193")
    service_month = h.service_month + (
        total if tx.operation == "LISTED_SERVICE" and not h.service_registered else ZERO
    )
    turnover_unknown = (
        p.mode == "PUBLISHED"
        and not h.credit_source
        and tx.operation == "LISTED_SERVICE"
        and tx.seller.kind not in ("OTHER", "INDIVIDUAL_SUPPLIER")
        and tx.buyer.kind == "PRIVATE_ASSUJETTI"
        and tx.buyer.last_closed_turnover_ht is None
        and (total > p.service_small or service_month > p.service_monthly)
        and any(t.effective_from <= tx.payment_date for t in p.corporate_thresholds)
    )
    logs = [
        audit(
            "invoice_mentions",
            "CGI arts. 145-III, 145-VIII, 146 et 99",
            issued.version,
            invoice=tx.invoice_number,
            expected_sequence=h.expected_sequence,
            payment_method=tx.payment_method,
            errors=",".join(errors),
        ),
        audit(
            "seller_cash",
            "CGI art. 193 ; politique ERP de blocage et justificatifs",
            p.version,
            amount_ttc=total,
            threshold=p.cash_seller_block,
            evidence=tx.exception_document,
            exception=tx.cash_exception,
            blocked="seller_cash_art_193" in errors,
        ),
    ]
    common = dict(
        profile=p.version,
        transaction_digest=tx.digest,
        previously_settled=h.previously_settled,
        total_ht=sum((line.base_ht for line in tx.lines), ZERO),
        total_tva=sum((line.tva for line in tx.lines), ZERO),
        total_ttc=total,
    )
    if errors:
        if "contractual_term_exceeds_limit" in errors:
            logs.append(
                audit(
                    "contractual_due_date",
                    DELAY,
                    issued.version,
                    days=tx.contractual_days,
                    limit=issued.max_due_days,
                )
            )
        if h.credit_error:
            logs.append(
                audit(
                    "credit_origin",
                    "CGI arts. 106, 117 et 145 ; CGNC justification des écritures",
                    p.version,
                    original=tx.credited_invoice_number,
                    error=h.credit_error,
                )
            )
        return Verdict(**common, status="BLOCKED", errors=tuple(errors), audit=tuple(logs))
    cash_purchase = counts_toward_cash_cap(tx, p)
    allowed = (
        min(pay, max(ZERO, p.cash_daily - h.cash_today), max(ZERO, p.cash_monthly - h.cash_month))
        if cash_purchase
        else pay
    )
    rows = _line_splits(tx, h, pay, allowed, logs, p)
    lost = sum((row.excluded_art_106_i + row.lost_cash_art_106_ii for row in rows), ZERO)
    recovered = sum((row.recovered for row in rows), ZERO)
    reintegrate = sum((row.reintegration_ht for row in rows), ZERO)
    logs.append(
        audit(
            "purchase_cash_and_deductions",
            CASH,
            p.version,
            paid=pay,
            day_before=h.cash_today,
            month_before=h.cash_month,
            daily_cap=p.cash_daily,
            monthly_cap=p.cash_monthly,
            eligible_ttc=allowed,
            lost_tva=lost,
            recoverable_tva=recovered,
            reintegration_ht=reintegrate,
        )
    )
    arf = _arf_valid(tx, p)
    rate, citation = _ras_rate(tx, p, arf, service_month)
    settled_vat = sum((r.settled_tva for r in rows), ZERO)
    prior_basis = h.ras_bases_by_rate.get(format(rate.normalize(), "f"), ZERO)
    if h.open_lines is not None and not h.credit_source:
        # What was withheld in excess counts first; never negative, and one centime at least stays to pay.
        taken = h.ras_taken_by_rate.get(format(rate.normalize(), "f"), ZERO)
        ras = max(ZERO, min(money((prior_basis + settled_vat) * rate) - taken, pay - Decimal("0.01")))
    else:
        ras = money((prior_basis + settled_vat) * rate) - money(prior_basis * rate)
    if h.credit_source:
        source = h.credit_source
        rate = (
            (source.unrefunded_ras / source.unrefunded_vat).quantize(Decimal("0.00000001"))
            if source.unrefunded_vat
            else ZERO
        )
        ras = (
            money(settled_vat * source.unrefunded_ras / source.unrefunded_vat)
            if source.unrefunded_vat
            else ZERO
        )
        citation = "CGI arts. 106 et 117 ; extourne des imputations de la facture d’origine"
        logs.append(
            audit(
                "credit_reversal",
                citation,
                p.version,
                original=tx.credited_invoice_number,
                refundable_vat=source.unrefunded_vat,
                refundable_ras=source.unrefunded_ras,
                refund_ttc=pay,
            )
        )
    certificate = (
        RasCertificate(
            invoice_number=tx.invoice_number,
            payer_ice=tx.buyer.ice,
            supplier_ice=tx.seller.ice,
            payment_date=tx.payment_date,
            settled_tva=settled_vat,
            rate=rate,
            withheld_mad=ras,
            citation=citation,
        )
        if ras
        else None
    )
    logs.append(
        audit(
            "ras",
            citation,
            p.version,
            arf_issue_date=tx.arf_issue_date,
            arf_valid=arf,
            arf_convention=(
                f"{p.arf_days} days"
                if _arf_in_days(tx.arf_issue_date, p)
                else f"{p.arf_months} calendar months"
            ),
            buyer=tx.buyer.kind,
            supplier=tx.seller.kind,
            turnover_unknown=turnover_unknown,
            monthly_service_ttc=service_month,
            settled_vat=settled_vat,
            prior_basis_at_rate=prior_basis,
            rate=rate,
            withheld=ras,
            net=pay - ras,
        )
    )
    delay = _delay(tx, outstanding, pay, p, issued)
    logs.append(
        audit(
            "payment_delay",
            DELAY,
            p.version,
            due=delay.due_date,
            first_month_end=delay.first_month_end,
            director_rate=delay.director_rate,
            subsequent_rate=p.extra_month_penalty_rate,
            late_months=delay.late_months,
            penalty=delay.penalty_mad,
        )
    )
    return Verdict(
        **common,
        status="ACCEPTED",
        settlement_ttc=pay,
        recoverable_tva=recovered,
        lost_tva_art_106=lost,
        non_deductible_charge_ht_art_11=reintegrate,
        ras_tva_amount=ras,
        ras_rate=rate,
        ras_basis_tva=settled_vat,
        net_cash_settlement=pay - ras,
        certificate=certificate,
        delay=delay,
        lines=rows,
        audit=tuple(logs),
    )
