"""Boundary models for a public PMMP import. Transport is injectable for offline replay."""

from datetime import date

import httpx
from typing import Literal

from pydantic import AliasChoices, Field, model_validator

from documents.reader import DocumentInput
from erp_core.profiles import CURRENT, PROFILES, Category
from erp_core.types import Model, Price
from procurement.bayesian_calibrator import Publication
from procurement.pmmp_scraper import (
    ConsultationKey,
    fetch_document,
    pv_link,
    lot_numbers,
    parse_minutes,
    parse_notice,
    verify_pv,
)


class IngestPV(Model):
    consultation_url: str | None = Field(
        None, validation_alias=AliasChoices("consultation_url", "canonical_url")
    )
    ref_consultation: str | None = Field(
        None, validation_alias=AliasChoices("ref_consultation", "refConsultation")
    )
    org_acronyme: str | None = Field(None, validation_alias=AliasChoices("org_acronyme", "orgAcronyme"))
    lot: str = Field("1", pattern=r"^[1-9]\d{0,8}$")
    notice: DocumentInput | None = None
    pv: DocumentInput | None = None
    fetch_from_portal: bool = False
    estimate: Price | None = None
    category: Category | None = None
    region: str | None = Field(None, min_length=1)
    basis: Literal["HT", "TTC"] | None = None
    award_date: date | None = None

    @property
    def key(self):
        if self.ref_consultation is not None or self.org_acronyme is not None:
            return ConsultationKey(ref_consultation=self.ref_consultation, org_acronyme=self.org_acronyme)
        if self.consultation_url:
            return ConsultationKey.from_url(self.consultation_url)
        raise ValueError("Supply a consultation URL or both refConsultation and orgAcronyme")

    @model_validator(mode="after")
    def check_sources(self):
        key = self.key
        if self.fetch_from_portal == (self.pv is not None) or self.fetch_from_portal and self.notice:
            raise ValueError("Choose an archived PV or an explicit portal fetch")
        if self.consultation_url and ConsultationKey.from_url(self.consultation_url) != key:
            raise ValueError("Consultation URL and identity disagree")
        return self


def _field(label, parsed, supplied):
    if parsed is not None and supplied is not None and parsed != supplied:
        raise ValueError(f"Supplied {label} disagrees with the source document")
    value = parsed if parsed is not None else supplied
    if value is None:
        raise ValueError(f"Supply {label}; it could not be extracted from the documents")
    return value


def parse_publication(request: IngestPV, *, client: httpx.Client | None = None) -> Publication:
    key = request.key
    if request.fetch_from_portal:
        if client is None:
            with httpx.Client(timeout=15) as portal:
                return parse_publication(request, client=portal)
        notice_doc = fetch_document(key.canonical_url, client)
        pv_doc = fetch_document(pv_link(notice_doc, key.canonical_url), client)
    else:
        notice_doc = request.notice.read() if request.notice else None
        pv_doc = request.pv.read()
    notice = parse_notice(notice_doc or pv_doc, request.lot)
    minutes = parse_minutes(pv_doc, request.lot)
    if notice.reference and minutes.reference and notice.reference.casefold() != minutes.reference.casefold():
        raise ValueError("Notice and PV consultation references disagree")
    if not minutes.offers and not minutes.unsuccessful and not minutes.winner:
        raise ValueError("No financial offers, award or unsuccessful decision found in this PV")
    # Some real detail pages display an empty estimate field. A single-lot PV
    # can itself give the buyer's explicit estimate and tax basis.
    amount_source = notice
    if notice_doc and notice.estimate is None and lot_numbers(pv_doc) == [request.lot]:
        amount_source = parse_notice(pv_doc, request.lot)
    estimate = _field("estimate", amount_source.estimate, request.estimate)
    category = _field("category", notice.category, request.category)
    basis = _field("basis", amount_source.basis or minutes.basis, request.basis)
    if minutes.basis and minutes.basis != basis:
        raise ValueError("PV offers and estimate use different HT/TTC bases")
    day = _field("award_date", minutes.award_date, request.award_date)
    policy = PROFILES.tender_on(day, CURRENT.version)
    return Publication(
        key=key,
        canonical_url=key.canonical_url,
        lot=request.lot,
        award_date=day,
        category=category,
        region=request.region or notice.region or "UNKNOWN",
        estimate=estimate,
        basis=basis,
        notice=notice,
        minutes=minutes,
        verification=verify_pv(minutes, estimate, category, policy),
        notice_sha256=notice_doc.digest if notice_doc else None,
        pv_sha256=pv_doc.digest,
    )
