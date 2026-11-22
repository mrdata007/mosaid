"""Private computation API. Document and accounting writes belong to Fastify."""
from datetime import date
from decimal import Decimal
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Query
from pydantic import Field, model_validator
from adapters import MosaidReader, authorized_context
from documents.cps_parser import parse_cps
from documents.reader import DocumentInput
from documents.sku_matcher import AutoCost, auto_cost
from erp_core.profiles import PROFILES
from erp_core.types import ZERO, Amount, Model, Number, money
from procurement.bayesian_calibrator import Publication, PriorQuery, Priors, fit_priors
from procurement.bid_optimizer import (
    Allocation, BidResult, BordereauLine, LineSpec, Tender, allocate_bordereau_lp, optimize_total_bid,
)
from publication import IngestPV, parse_publication

app = FastAPI(title="Mosaid procurement intelligence", docs_url=None, redoc_url=None)
Reader = Annotated[MosaidReader, Depends(authorized_context)]


@app.get("/healthz")
def health():
    return {"ok": True}


class TenderLine(LineSpec):
    inventory_sku: str | None = Field(None, min_length=1)
    cmup_unit_cost: Amount | None = None

    @model_validator(mode="after")
    def cost_source(self):
        if (self.inventory_sku is None) == (self.cmup_unit_cost is None):
            raise ValueError("Specify a stock SKU or one costed non-stock input per line")
        return self


class TenderRequest(Tender):
    lines: list[TenderLine] = Field(min_length=1, max_length=1000)
    min_line_markup: Number = Field(default=Decimal(0), ge=0)
    pmmp_priors: PriorQuery | None = None


class AutoCostRequest(Model):
    fiscal_date: date
    cps: DocumentInput
    bpde: DocumentInput | None = None


class TenderResponse(Model):
    bid: BidResult
    allocation: Allocation | None
    submittable: bool


@app.post("/api/v1/tenders/optimize-bid")
def optimize(request: TenderRequest, repo: Reader) -> TenderResponse:
    try:
        policy = PROFILES.tender_on(request.fiscal_date, request.regime)
        skus = {line.inventory_sku for line in request.lines if line.inventory_sku}
        stocks = repo.catalog_on(request.fiscal_date, skus)[1] if skus else {}
        if skus - stocks.keys():
            raise ValueError("REVIEW_REQUIRED: missing dated HT stock value")
        lines = []
        for line in request.lines:
            rate = line.tva_rate
            if request.uniform_tva_rate is not None:
                uniform = request.uniform_tva_rate * 100
                if rate is not None and rate != uniform:
                    raise ValueError("Provide an HT estimate for a mixed-rate BPDE")
                rate = uniform
            lines.append(
                BordereauLine(
                    **line.model_dump(exclude={"inventory_sku", "cmup_unit_cost", "tva_rate"}),
                    cmup_unit_cost=stocks[line.inventory_sku]
                    if line.inventory_sku
                    else line.cmup_unit_cost,
                    tva_rate=rate,
                )
            )
        if len({line.code for line in lines}) != len(lines):
            raise ValueError("Duplicate bordereau line code")
        direct = sum((money(line.quantity * line.cmup_unit_cost) for line in lines), ZERO)
        if request.pmmp_priors is not None:
            query = request.pmmp_priors
            if query.category not in (None, request.category) or (
                query.as_of and query.as_of > request.fiscal_date
            ):
                raise ValueError(
                    "Historical priors must match the tender category and predate or equal its fiscal date"
                )
            day = query.as_of or request.fiscal_date
            priors = fit_priors(repo.pmmp_awards(day), query.model_copy(update={"as_of": day}))
            request = request.model_copy(update={"simulation": priors.to_simulation(request.simulation)})
        result = optimize_total_bid(request, direct, policy)
        allocation = (
            allocate_bordereau_lp(
                result.optimal.bid_ht, lines, request.category, policy, request.min_line_markup
            )
            if result.optimal
            else None
        )
        return TenderResponse(
            bid=result, allocation=allocation, submittable=bool(allocation and allocation.submittable)
        )
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


@app.post("/api/v1/pmmp/ingest-pv")
def parse_pv(request: IngestPV, repo: Reader) -> Publication:
    try:
        return parse_publication(request)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


@app.get("/api/v1/pmmp/priors")
def priors(query: Annotated[PriorQuery, Query()], repo: Reader) -> Priors:
    return fit_priors(repo.pmmp_awards(query.as_of), query)


@app.post("/api/v1/tenders/auto-cost-cps")
def cost(request: AutoCostRequest, repo: Reader) -> AutoCost:
    try:
        cps = parse_cps(request.cps.read(), request.bpde.read() if request.bpde else None)
        catalog, costs = repo.catalog_on(request.fiscal_date)
        return auto_cost(cps, catalog, costs)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
