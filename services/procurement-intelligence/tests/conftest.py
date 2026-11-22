from datetime import date, datetime
from decimal import Decimal


from fiscal.models import InvoiceLine, Party, Transaction

D = Decimal
SELLER = Party(name="Fournisseur Atlas", ice="001234567890123", fiscal_id="1101", rc="301", tp="401")
BUYER = Party(name="Client Rif", ice="009876543210987", fiscal_id="1102", rc="302", tp="402")
PAYMENT = date(2026, 7, 2)


def line(ht="5000", rate=20, **fields):
    return InvoiceLine(description="Fourniture", base_ht=ht, tva_rate=rate, **fields)


def transaction(**fields):
    base = dict(
        direction="PURCHASE",
        seller=SELLER,
        buyer=BUYER,
        invoice_number="F-0001",
        sequence=1,
        issue_timestamp=datetime.fromisoformat("2026-07-01T09:30:00+01:00"),
        payment_date=PAYMENT,
        payment_method="VIREMENT",
        lines=(line(),),
    )
    return Transaction.model_validate(base | fields)
