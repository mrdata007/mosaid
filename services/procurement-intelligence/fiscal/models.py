from datetime import date, datetime
from decimal import Decimal
from hashlib import sha256
from typing import Literal

from pydantic import Field, model_validator

from erp_core.profiles import FiscalMode
from erp_core.types import ZERO, Amount, Audit, Model, Money, Number, Quantity, Rate, money

EntityKind = Literal[
    "PRIVATE_ASSUJETTI",
    "PUBLIC_ENTITY",
    "LARGE_CORP_ASSUJETTI",
    "CREDIT_INSTITUTION",
    "INSURER",
    "INDIVIDUAL_SUPPLIER",
    "OTHER",
]
Method = Literal[
    "ESPECES",
    "VIREMENT",
    "CHEQUE_BARRE",
    "CARTE",
    "EFFET_COMMERCE",
    "ELECTRONIQUE",
    "COMPENSATION",
    "DEPOT_BANCAIRE_JUSTIFIE",
]


class Party(Model):
    name: str = Field(min_length=1)
    ice: str = ""
    fiscal_id: str = ""
    rc: str = ""
    tp: str = ""
    kind: EntityKind = "PRIVATE_ASSUJETTI"
    subject_to_public_procurement: bool = True
    last_closed_turnover_ht: Amount | None = None


class InvoiceLine(Model):
    description: str = Field(min_length=1)
    base_ht: Amount
    tva_rate: Number = Field(ge=0, le=100)  # Percent points, e.g. 20
    quantity: Quantity = Decimal(1)
    nature: Literal["GOODS", "MATERIAL", "SERVICE", "ASSET"] = "GOODS"
    asset_account: str = Field("2332", pattern=r"^23[0-9]{2,6}$")
    expense: Literal["OPERATING", "TOURISM_VEHICLE", "MISSION_RECEPTION", "NON_OPERATING"] = "OPERATING"
    original_line_number: int | None = Field(None, ge=1)

    @property
    def tva(self) -> Decimal:
        return money(self.base_ht * self.tva_rate / 100)

    @property
    def gross(self) -> Decimal:
        return self.base_ht + self.tva


class Transaction(Model):
    direction: Literal["PURCHASE", "SALE"]
    seller: Party
    buyer: Party
    document_type: Literal["Invoice", "CreditNote"] = "Invoice"
    invoice_number: str = Field(min_length=1)
    series: str = Field("MAIN", min_length=1)
    sequence: int = Field(ge=1)
    facture_seq_valid: bool = True
    credited_invoice_number: str | None = None
    credited_series: str | None = None
    issue_timestamp: datetime
    payment_date: date
    payment_method: Method | None = None
    operation: Literal["GOODS", "EQUIPMENT_WORKS", "LISTED_SERVICE"] = "GOODS"
    lines: tuple[InvoiceLine, ...] = Field(min_length=1, max_length=1000)
    amount_ttc: Amount | None = None  # Optional control total from the source document
    settlement_ttc: Amount | None = None  # Gross liability discharged in this installment
    arf_issue_date: date | None = None
    cash_exception: Literal["RAW_AGRI", "DEPOT_BANCAIRE_JUSTIFIE", "RETURNED_CHECK"] | None = None
    exception_document: str | None = None
    between_traders: bool = False
    contractual_days: int | None = Field(None, gt=0)
    as_of_date: date | None = None
    fiscal_mode: FiscalMode = "BRIEF"

    @property
    def issue_date(self) -> date:
        return self.issue_timestamp.date()

    @property
    def total_ttc(self) -> Decimal:
        return sum((line.gross for line in self.lines), ZERO)

    @property
    def owner_ice(self) -> str:
        return self.buyer.ice if self.direction == "PURCHASE" else self.seller.ice

    @property
    def digest(self) -> str:
        return sha256(self.model_dump_json().encode()).hexdigest()


class PaidTax(Model):
    settled_ht: Amount = ZERO
    settled_tva: Amount = ZERO
    recovered: Amount = ZERO
    excluded_art_106_i: Amount = ZERO
    lost_cash_art_106_ii: Amount = ZERO
    reintegration_ht: Amount = ZERO


class GivenBack(Model):
    """What the cash limit took on a line now paid beyond its amount (both zero or negative)."""

    lost_cash_art_106_ii: Money = ZERO
    reintegration_ht: Money = ZERO


class OpenLine(Model):
    """What is left on a line after the credit notes and the earlier payments; below zero, it is given back."""

    ht: Money
    vat: Money
    back: GivenBack | None = None

    @property
    def gross(self):
        return self.ht + self.vat


class CreditSource(Model):
    refundable: tuple[PaidTax, ...]
    unrefunded_ras: Amount
    unrefunded_vat: Amount
    refund_due: Amount


class History(Model):
    cash_today: Amount = ZERO
    cash_month: Amount = ZERO
    service_month: Amount = ZERO
    service_registered: bool = False
    expected_sequence: int = Field(1, ge=1)
    last_issue_date: date | None = None
    registered: bool = False
    immutable_fields_match: bool = True
    previously_settled: Amount = ZERO
    ras_bases_by_rate: dict[str, Money] = Field(default_factory=dict)
    ras_taken_by_rate: dict[str, Amount] = Field(default_factory=dict)
    last_payment_date: date | None = None
    open_lines: tuple[OpenLine, ...] | None = None
    credit_source: CreditSource | None = None
    credit_reference_id: int | None = None
    credit_error: str | None = None

    @model_validator(mode="after")
    def cumulative(self):
        if self.cash_today > self.cash_month:
            raise ValueError("Daily cash cannot exceed monthly cash")
        return self


class TaxLineResult(PaidTax):
    base_ht: Amount
    tva: Amount
    # Negative when a payment gives back a line paid beyond its amount.
    settled_ht: Money = ZERO
    settled_tva: Money = ZERO
    recovered: Money = ZERO
    excluded_art_106_i: Money = ZERO
    lost_cash_art_106_ii: Money = ZERO
    reintegration_ht: Money = ZERO


class RasCertificate(Model):
    invoice_number: str
    payer_ice: str
    supplier_ice: str
    payment_date: date
    settled_tva: Money
    rate: Rate
    withheld_mad: Amount
    citation: str


class Delay(Model):
    due_date: date
    as_of: date
    late_months: int
    penalty_mad: Amount
    director_rate: Rate
    first_month_end: date


class Verdict(Model):
    status: Literal["ACCEPTED", "BLOCKED"]
    errors: tuple[str, ...] = ()
    profile: str
    transaction_digest: str
    previously_settled: Amount = ZERO
    total_ht: Amount
    total_tva: Amount
    total_ttc: Amount
    settlement_ttc: Amount = ZERO
    recoverable_tva: Money = ZERO
    lost_tva_art_106: Money = ZERO
    non_deductible_charge_ht_art_11: Money = ZERO
    ras_tva_amount: Amount = ZERO
    ras_rate: Rate = ZERO
    ras_basis_tva: Money = ZERO
    net_cash_settlement: Amount = ZERO
    certificate: RasCertificate | None = None
    delay: Delay | None = None
    lines: tuple[TaxLineResult, ...] = ()
    audit: tuple[Audit, ...]
