"""Tenant-bound read projections. Only Fastify can issue service requests."""
import os
import secrets
from contextlib import contextmanager
from datetime import date
from decimal import Decimal
from typing import Annotated
from uuid import UUID

import psycopg
from fastapi import Header, HTTPException
from erp_core.inventory import InventorySKU
from erp_core.types import money
from procurement.bayesian_calibrator import Publication


class MosaidReader:
    def __init__(self, company: UUID, user: UUID, device: UUID):
        self.context = tuple(map(str, (company, user, device)))

    @contextmanager
    def transaction(self):
        with psycopg.connect(os.environ["DATABASE_PROCUREMENT_URL"], connect_timeout=4) as con:
            con.execute("SET TRANSACTION READ ONLY")
            con.execute("SET LOCAL ROLE app_procurement_reader")
            con.execute("SET LOCAL statement_timeout = '10s'")
            con.execute(
                "SELECT set_config('app.company_id', %s, true), set_config('app.user_id', %s, true), "
                "set_config('app.device_id', %s, true)", self.context,
            )
            yield con

    def catalog_on(self, day: date, keys: set[str] | None = None):
        with self.transaction() as con:
            rows = con.execute(
                "SELECT sku, designation, base_unit, conversions, unit_cost_centimes, cost_basis "
                "FROM app.procurement_catalog(%s, %s::text[])", (day, sorted(keys) if keys is not None else None),
            ).fetchall()
        catalog = []
        costs = {}
        for sku, name, unit, conversions, cents, basis in rows:
            catalog.append(InventorySKU(sku=sku, designation=name, unit=unit, conversions=conversions))
            if cents is not None and basis == "ht":
                costs[sku] = money(cents / Decimal(100))
        return tuple(catalog), costs

    def pmmp_awards(self, as_of: date | None):
        with self.transaction() as con:
            return [Publication.model_validate(row[0]) for row in con.execute(
                "SELECT * FROM app.procurement_publications(%s)", (as_of,),
            )]


def authorized_context(
    x_pi_key: Annotated[str, Header()],
    x_company_id: Annotated[UUID, Header()],
    x_user_id: Annotated[UUID, Header()],
    x_device_id: Annotated[UUID, Header()],
) -> MosaidReader:
    secret = os.getenv("PROCUREMENT_INTERNAL_KEY", "")
    if not secret or not secrets.compare_digest(secret.encode(), x_pi_key.encode()):
        raise HTTPException(403, "Invalid internal credentials")
    return MosaidReader(x_company_id, x_user_id, x_device_id)
