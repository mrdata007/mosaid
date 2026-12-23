from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import Field, model_validator

from erp_core.types import Amount, Model, Number, Rate

Category = Literal["TRAVAUX", "FOURNITURES", "SERVICES"]
Mode = Literal["MIEUX_DISANTE_BELOW_P", "LOWEST_RETAINED"]
FiscalMode = Literal["BRIEF", "PUBLISHED"]


class ProcurementRegimeConfig(Model):
    version: str = "DECRET_2_22_431_CURRENT"
    effective_from: date = date(2023, 9, 1)
    travaux_min: Rate = Decimal("0.80")
    fournitures_services_min: Rate = Decimal("0.75")
    alpha_max: Number = Field(default=Decimal("1.20"), gt=1, le=2)
    caution_provisoire_cap_pct: Rate = Decimal("0.02")
    attribution_mode: Mode = "MIEUX_DISANTE_BELOW_P"

    def lower(self, category: Category) -> Decimal:
        return self.travaux_min if category == "TRAVAUX" else self.fournitures_services_min


CURRENT = ProcurementRegimeConfig()
DRAFT = ProcurementRegimeConfig(
    version="PROJET_REFORME_15PCT",
    travaux_min=Decimal("0.85"),
    fournitures_services_min=Decimal("0.85"),
    alpha_max=Decimal("1.15"),
)


class CorporateThreshold(Model):
    effective_from: date
    turnover_ht: Amount


class DirectorRate(Model):
    effective_from: date
    rate: Rate


class FiscalProfile(Model):
    version: str = "CGI_2026_BRIEF_v2"
    mode: FiscalMode = "BRIEF"
    effective_from: date = date(2026, 1, 1)
    vat_rates_pct: tuple[int, ...] = (0, 7, 10, 14, 20)
    cash_daily: Amount = Decimal("5000")
    cash_monthly: Amount = Decimal("50000")
    cash_seller_block: Amount = Decimal("20000")
    service_small: Amount = Decimal("5000")
    service_monthly: Amount = Decimal("50000")
    arf_months: int = Field(6, gt=0)
    # Finance law 2027 (60-26), art. 7: CGI art. 117-IV, certificates issued from this date.
    arf_days: int = Field(90, gt=0)
    arf_days_from: date = date(2027, 1, 1)
    # Same law: CGI arts. 11-II and 106-II accept a documented bank deposit for payments from this date.
    cash_deposit_from: date = date(2027, 1, 1)
    ras_partial_rate: Rate = Decimal("0.75")
    ras_full_rate: Rate = Decimal("1")
    corporate_thresholds: tuple[CorporateThreshold, ...] = (
        CorporateThreshold(effective_from=date(2026, 7, 1), turnover_ht="500000000"),
        CorporateThreshold(effective_from=date(2027, 1, 1), turnover_ht="350000000"),
        CorporateThreshold(effective_from=date(2028, 1, 1), turnover_ht="200000000"),
    )
    default_due_days: int = Field(60, gt=0)
    max_due_days: int = Field(120, gt=0)
    extra_month_penalty_rate: Rate = Decimal("0.0085")
    # Bank Al-Maghrib communiqué of 18 March 2025, effective 20 March.
    # Subsequent decisions belong in the installation's dated profile book.
    bam_rates: tuple[DirectorRate, ...] = (DirectorRate(effective_from=date(2025, 3, 20), rate="0.0225"),)
    provisional_retention_rate: Rate = Decimal("0.10")
    initial_contract_cap: Rate = Decimal("0.07")
    dgi_active_from: date | None = None

    @model_validator(mode="after")
    def valid_thresholds(self):
        if self.default_due_days > self.max_due_days or self.cash_daily > self.cash_monthly:
            raise ValueError("Inconsistent fiscal limits")
        return self


BRIEF = FiscalProfile()
PUBLISHED = FiscalProfile(mode="PUBLISHED", version="CGI_2026_PUBLISHED_v1", vat_rates_pct=(0, 10, 20))


class ProfileBook(Model):
    fiscal: tuple[FiscalProfile, ...] = (BRIEF, PUBLISHED)
    procurement: tuple[ProcurementRegimeConfig, ...] = (CURRENT, DRAFT)

    def fiscal_on(self, day: date, mode: FiscalMode) -> FiscalProfile:
        candidates = [p for p in self.fiscal if p.mode == mode and p.effective_from <= day]
        if not candidates:
            raise ValueError("No fiscal profile effective for this date")
        return max(candidates, key=lambda p: p.effective_from)

    def tender_on(self, day: date, version: str) -> ProcurementRegimeConfig:
        candidates = [p for p in self.procurement if p.version == version and p.effective_from <= day]
        if not candidates:
            raise ValueError("No tender profile effective for this date")
        return max(candidates, key=lambda p: p.effective_from)


PROFILES = ProfileBook()
