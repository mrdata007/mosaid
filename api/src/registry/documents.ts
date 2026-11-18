// Internal op for the PDF route (Plan 4b V9): the seller's and the buyer's legal details as the
// caller may read them (sales.view first; the company's own legal row; the customer under RLS),
// plus the snapshots a posted invoice froze at posting (0029); documents.legal_purchase for purchase orders (A3d).
// Never reachable through /v1/op.
import { defineOp, z } from '@erp/contract';
import { registerOp } from '../op-registry.js';

const Legal = z.record(z.string(), z.unknown()).nullable();

export const documentsLegal = defineOp({
  name: 'documents.legal',
  input: z.strictObject({ customerId: z.uuid(), invoiceId: z.uuid().nullable() }),
  output: z.strictObject({ companyName: z.string(), seller: Legal, buyer: Legal, sellerSnapshot: Legal, buyerSnapshot: Legal }),
});

/**
 * A3d: the same for a purchase order / request (purchases.view first): our company's legal row (it
 * issues the order) and the supplier's details under RLS. No snapshot (orders freeze nothing).
 */
export const documentsLegalPurchase = defineOp({
  name: 'documents.legal_purchase',
  input: z.strictObject({ supplierId: z.uuid() }),
  output: z.strictObject({ companyName: z.string(), company: Legal, supplier: Legal }),
});

export const DOCUMENTS_INTERNAL_ENTRIES = [
  registerOp(documentsLegal, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT c.name FROM public.companies c WHERE c.id = app.current_company_id()) AS company_name,
                 (SELECT jsonb_build_object('legal_name', d.legal_name, 'legal_form', d.legal_form, 'capital', d.capital_text, 'ice', d.ice,
                                            'if', d.tax_id, 'rc', d.trade_register, 'patente', d.professional_tax, 'cnss', d.cnss_number,
                                            'address', d.address, 'city', d.city, 'phone', d.phone, 'email', d.email)
                    FROM public.company_legal_details d WHERE d.company_id = app.current_company_id()) AS seller,
                 (SELECT jsonb_build_object('name', x.name, 'legal_name', x.legal_name, 'ice', x.ice, 'if', x.tax_id,
                                            'address', x.address, 'city', x.city, 'phone', x.phone)
                    FROM public.customers x WHERE x.company_id = app.current_company_id() AND x.id = $1) AS buyer,
                 (SELECT i.seller_legal FROM public.invoices i WHERE i.company_id = app.current_company_id() AND i.id = $2) AS seller_snapshot,
                 (SELECT i.buyer_legal FROM public.invoices i WHERE i.company_id = app.current_company_id() AND i.id = $2) AS buyer_snapshot
            FROM g`,
    params: (i) => [i.customerId, i.invoiceId],
    guard: { permission: 'sales.view' },
    map: (rows) => {
      const r = rows[0] ?? {};
      return {
        companyName: String(r.company_name ?? ''),
        seller: (r.seller ?? null) as never,
        buyer: (r.buyer ?? null) as never,
        sellerSnapshot: (r.seller_snapshot ?? null) as never,
        buyerSnapshot: (r.buyer_snapshot ?? null) as never,
      };
    },
  }),
  registerOp(documentsLegalPurchase, {
    sql: `WITH g AS (SELECT app.require_permission('purchases.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT c.name FROM public.companies c WHERE c.id = app.current_company_id()) AS company_name,
                 (SELECT jsonb_build_object('legal_name', d.legal_name, 'legal_form', d.legal_form, 'capital', d.capital_text, 'ice', d.ice,
                                            'if', d.tax_id, 'rc', d.trade_register, 'patente', d.professional_tax, 'cnss', d.cnss_number,
                                            'address', d.address, 'city', d.city, 'phone', d.phone, 'email', d.email)
                    FROM public.company_legal_details d WHERE d.company_id = app.current_company_id()) AS company,
                 (SELECT jsonb_build_object('name', x.name, 'legal_name', x.legal_name, 'ice', x.ice, 'if', x.tax_id,
                                            'address', x.address, 'city', x.city, 'phone', x.phone)
                    FROM public.suppliers x WHERE x.company_id = app.current_company_id() AND x.id = $1) AS supplier
            FROM g`,
    params: (i) => [i.supplierId],
    guard: { permission: 'purchases.view' },
    map: (rows) => {
      const r = rows[0] ?? {};
      return { companyName: String(r.company_name ?? ''), company: (r.company ?? null) as never, supplier: (r.supplier ?? null) as never };
    },
  }),
];
