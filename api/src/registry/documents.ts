// Internal op for the PDF route (Plan 4b V9): the seller's and the buyer's legal details as the
// caller may read them (sales.view first; the company's own legal row; the customer under RLS),
// plus the snapshots a posted invoice froze at posting (0029); documents.legal_purchase for purchase orders (A3d);
// documents.tender_bordereau for the bordereau des prix of a tender (MP1b).
// Never reachable through /v1/op.
import { defineOp, Ok, z } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { ok } from '../rows.js';

const Legal = z.record(z.string(), z.unknown()).nullable();

export const documentsLegal = defineOp({
  name: 'documents.legal',
  input: z.strictObject({ customerId: z.uuid(), invoiceId: z.uuid().nullable() }),
  output: z.strictObject({ companyName: z.string(), seller: Legal, buyer: Legal, sellerSnapshot: Legal, buyerSnapshot: Legal, buyerLanguage: z.enum(['fr', 'ar']).nullable() }),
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

/**
 * MP1b: everything the bordereau des prix PDF prints (tenders.view first; null for an unknown id or
 * another company's): our company's legal row, the tender header, one group per bid lot holding lines
 * (and the lines without a lot first), each with its lines (HT only; never the cost column), its
 * figures from app.tender_totals (VAT per lot and rate, Verdict MP1 F1) and its TTC in words
 * (app.amount_in_words, 0103); the tender figure = the groups added (= tenders.get bid*Centimes).
 */
const Money = z.number().int();
const VatByRate = z.array(z.strictObject({ rateBp: z.number().int(), htCentimes: Money, vatCentimes: Money }));
const Figures = { htCentimes: Money, vatCentimes: Money, ttcCentimes: Money, vatByRate: VatByRate, ttcWords: z.string() };
export const documentsTenderBordereau = defineOp({
  name: 'documents.tender_bordereau',
  input: z.strictObject({ tenderId: z.uuid() }),
  output: z
    .strictObject({
      companyName: z.string(),
      company: Legal,
      tender: z.strictObject({
        reference: z.string(),
        object: z.string(),
        buyerName: z.string(),
        stage: z.string(),
        submissionDeadlineLocal: z.string().nullable(),
        submittedAtLocal: z.string().nullable(),
        offerValidityDays: z.number().int().nullable(),
        createdAt: z.string(),
      }),
      groups: z.array(
        z.strictObject({
          lotId: z.uuid().nullable(),
          lotNo: z.number().int().nullable(),
          object: z.string().nullable(),
          lines: z.array(
            z.strictObject({
              kind: z.enum(['section', 'prix']),
              priceNo: z.string().nullable(),
              designation: z.string(),
              unit: z.string().nullable(),
              quantity: z.string().nullable(),
              unitPriceCentimes: Money.nullable(),
              htCentimes: Money.nullable(),
            }),
          ),
          ...Figures,
        }),
      ),
      total: z.strictObject(Figures),
    })
    .nullable(),
});

/**
 * W4-7b: everything the remittance / deposit-slip PDF prints for an existing bank_deposit
 * (payments.view first; null if not found or another company's): company legal row, the deposit
 * header + lines from app.bank_deposit_get, createdAt for deterministic CreationDate, and the
 * total in French words from app.amount_in_words.
 */
export const documentsBankDepositPdf = defineOp({
  name: 'documents.bank_deposit_pdf',
  input: z.strictObject({ depositId: z.uuid() }),
  output: z
    .strictObject({
      companyName: z.string(),
      company: Legal,
      createdAt: z.string(),
      totalWordsFr: z.string(),
      deposit: z.strictObject({
        id: z.uuid(),
        status: z.enum(['draft', 'done', 'cancelled']),
        displayNumber: z.string().nullable(),
        bankName: z.string().nullable(),
        bankAccount: z.string().nullable(),
        bankAccountId: z.uuid().nullable(),
        depositedOn: z.string().nullable(),
        totalCentimes: z.number().int(),
        note: z.string().nullable(),
        createdAtLocal: z.string(),
        doneAtLocal: z.string().nullable(),
        cancelledAtLocal: z.string().nullable(),
        lines: z.array(
          z.strictObject({
            paymentId: z.uuid(),
            method: z.enum(['cash', 'cheque', 'transfer', 'lcn']),
            instrumentNumber: z.string().nullable(),
            bankName: z.string().nullable(),
            drawerName: z.string().nullable(),
            dueDate: z.string().nullable(),
            paidOn: z.string(),
            amountCentimes: z.number().int(),
            status: z.enum(['recorded', 'deposited', 'cleared', 'bounced', 'cancelled', 'endorsed']),
            customerId: z.uuid(),
            customerName: z.string(),
          }),
        ),
      }),
    })
    .nullable(),
});

/** 1605: the company's letterhead (null: none) with its own live legal row, for the PDF routes. */
export const documentsLetterhead = defineOp({
  name: 'documents.letterhead',
  input: z.strictObject({}),
  output: z.strictObject({ companyId: z.uuid(), fileId: z.uuid(), companyName: z.string(), legal: Legal }).nullable(),
  shop: true,
});
/** 1605: sets a picture the upload route has just checked (never reachable with an unchecked file). */
export const documentsLetterheadSet = defineOp({
  name: 'documents.letterhead_set',
  input: z.strictObject({ fileId: z.uuid() }),
  output: Ok,
});

export const DOCUMENTS_INTERNAL_ENTRIES = [
  registerOp(documentsLetterhead, {
    sql: 'SELECT app.company_letterhead() AS v',
    params: () => [],
    guard: 'member',
    map: (rows) => (rows[0]?.v ?? null) as never,
  }),
  registerOp(documentsLetterheadSet, {
    sql: 'SELECT app.company_set_letterhead($1::uuid) AS done',
    params: (i) => [i.fileId],
    guard: { permission: 'company.edit' },
    map: ok,
  }),
  registerOp(documentsLegal, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT c.name FROM public.companies c WHERE c.id = app.current_company_id()) AS company_name,
                 (SELECT jsonb_build_object('legal_name', d.legal_name, 'legal_form', d.legal_form, 'capital', d.capital_text, 'ice', d.ice,
                                            'if', d.tax_id, 'rc', d.trade_register, 'trade_register_city', d.trade_register_city,
                                            'patente', d.professional_tax, 'cnss', d.cnss_number,
                                            'address', d.address, 'city', d.city, 'phone', d.phone, 'email', d.email)
                    FROM public.company_legal_details d WHERE d.company_id = app.current_company_id()) AS seller,
                 (SELECT jsonb_build_object('name', x.name, 'legal_name', x.legal_name, 'ice', x.ice, 'if', x.tax_id,
                                            -- 0197: the partner's RC (with its court city) and patente
                                            'rc', CASE WHEN x.trade_register IS NOT NULL THEN concat_ws(' ', x.trade_register, x.trade_register_city) END,
                                            'patente', x.professional_tax,
                                            'address', x.address, 'city', x.city, 'phone', x.phone)
                    FROM public.customers x WHERE x.company_id = app.current_company_id() AND x.id = $1) AS buyer,
                 (SELECT x.preferred_language FROM public.customers x WHERE x.company_id = app.current_company_id() AND x.id = $1) AS buyer_language,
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
        buyerLanguage: (r.buyer_language === 'ar' ? 'ar' : r.buyer_language === 'fr' ? 'fr' : null) as 'fr' | 'ar' | null,
      };
    },
  }),
  registerOp(documentsLegalPurchase, {
    sql: `WITH g AS (SELECT app.require_permission('purchases.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT c.name FROM public.companies c WHERE c.id = app.current_company_id()) AS company_name,
                 (SELECT jsonb_build_object('legal_name', d.legal_name, 'legal_form', d.legal_form, 'capital', d.capital_text, 'ice', d.ice,
                                            'if', d.tax_id, 'rc', d.trade_register, 'trade_register_city', d.trade_register_city,
                                            'patente', d.professional_tax, 'cnss', d.cnss_number,
                                            'address', d.address, 'city', d.city, 'phone', d.phone, 'email', d.email)
                    FROM public.company_legal_details d WHERE d.company_id = app.current_company_id()) AS company,
                 (SELECT jsonb_build_object('name', x.name, 'legal_name', x.legal_name, 'ice', x.ice, 'if', x.tax_id,
                                            -- 0197: the partner's RC (with its court city) and patente
                                            'rc', CASE WHEN x.trade_register IS NOT NULL THEN concat_ws(' ', x.trade_register, x.trade_register_city) END,
                                            'patente', x.professional_tax,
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
  // $1 tender. grp = the printed groups (no-lot lines, then each bid lot that has lines, by lot no.).
  registerOp(documentsTenderBordereau, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok),
          t AS MATERIALIZED (
            SELECT t.id, t.reference, t.object, t.buyer_name, t.stage, t.submission_deadline, t.submitted_at, t.offer_validity_days, t.created_at
              FROM public.tenders t WHERE t.company_id = app.current_company_id() AND t.id = $1::uuid AND EXISTS (SELECT 1 FROM g)
          ),
          tot AS MATERIALIZED (SELECT x.* FROM app.tender_totals($1::uuid) x WHERE NOT x.is_total AND EXISTS (SELECT 1 FROM t)),
          grp AS MATERIALIZED (
            SELECT NULL::uuid AS lot_id, NULL::integer AS lot_no, NULL::text AS object FROM t
             WHERE EXISTS (SELECT 1 FROM public.tender_price_lines x WHERE x.tender_id = t.id AND x.lot_id IS NULL)
            UNION ALL
            SELECT l.id, l.lot_no, l.object FROM public.tender_lots l JOIN t ON l.tender_id = t.id
             WHERE l.we_bid AND EXISTS (SELECT 1 FROM public.tender_price_lines x WHERE x.tender_id = t.id AND x.lot_id = l.id)
          ),
          fig AS MATERIALIZED (
            SELECT grp.lot_id, grp.lot_no, grp.object, coalesce(tot.ht_centimes, 0)::bigint AS ht, coalesce(tot.vat_centimes, 0)::bigint AS vat,
                   coalesce(tot.ttc_centimes, 0)::bigint AS ttc, coalesce(tot.vat_by_rate, '[]'::jsonb) AS by_rate
              FROM grp LEFT JOIN tot ON tot.lot_id IS NOT DISTINCT FROM grp.lot_id
          )
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT c.name FROM public.companies c WHERE c.id = app.current_company_id()) AS company_name,
                 (SELECT jsonb_build_object('legal_name', d.legal_name, 'legal_form', d.legal_form, 'capital', d.capital_text, 'ice', d.ice,
                                            'if', d.tax_id, 'rc', d.trade_register, 'trade_register_city', d.trade_register_city,
                                            'patente', d.professional_tax, 'cnss', d.cnss_number,
                                            'address', d.address, 'city', d.city, 'phone', d.phone, 'email', d.email)
                    FROM public.company_legal_details d WHERE d.company_id = app.current_company_id()) AS company,
                 (SELECT jsonb_build_object('reference', t.reference, 'object', t.object, 'buyerName', t.buyer_name, 'stage', t.stage,
                                            'submissionDeadlineLocal', app.casablanca_local(t.submission_deadline),
                                            'submittedAtLocal', app.casablanca_local(t.submitted_at),
                                            'offerValidityDays', t.offer_validity_days, 'createdAt', t.created_at)
                    FROM t) AS tender,
                 coalesce((SELECT jsonb_agg(jsonb_build_object(
                             'lotId', f.lot_id, 'lotNo', f.lot_no, 'object', f.object,
                             'lines', coalesce((SELECT jsonb_agg(jsonb_build_object(
                                                  'kind', x.kind, 'priceNo', x.price_no, 'designation', x.designation, 'unit', x.unit,
                                                  'quantity', x.quantity::text, 'unitPriceCentimes', x.unit_price_centimes, 'htCentimes', x.ht_centimes)
                                                  ORDER BY x.position, x.id)
                                                 FROM public.tender_price_lines x
                                                WHERE x.company_id = app.current_company_id() AND x.tender_id = $1::uuid
                                                  AND x.lot_id IS NOT DISTINCT FROM f.lot_id), '[]'::jsonb),
                             'htCentimes', f.ht, 'vatCentimes', f.vat, 'ttcCentimes', f.ttc, 'vatByRate', f.by_rate,
                             'ttcWords', app.amount_in_words(f.ttc))
                             ORDER BY f.lot_no NULLS FIRST)
                             FROM fig f), '[]'::jsonb) AS groups,
                 (SELECT jsonb_build_object(
                           'htCentimes', coalesce(sum(f.ht), 0)::bigint, 'vatCentimes', coalesce(sum(f.vat), 0)::bigint,
                           'ttcCentimes', coalesce(sum(f.ttc), 0)::bigint,
                           'vatByRate', coalesce((SELECT jsonb_agg(jsonb_build_object('rateBp', r.rate, 'htCentimes', r.ht, 'vatCentimes', r.vat) ORDER BY r.rate)
                                                    FROM (SELECT (e->>'rateBp')::integer AS rate, sum((e->>'htCentimes')::bigint)::bigint AS ht,
                                                                 sum((e->>'vatCentimes')::bigint)::bigint AS vat
                                                            FROM fig f2 CROSS JOIN LATERAL jsonb_array_elements(f2.by_rate) e GROUP BY 1) r), '[]'::jsonb),
                           'ttcWords', app.amount_in_words(coalesce(sum(f.ttc), 0)::bigint))
                    FROM fig f) AS total`,
    params: (i) => [i.tenderId],
    guard: { permission: 'tenders.view' },
    map: (rows) => {
      const r = rows[0] ?? {};
      if (!r.tender) return null;
      return {
        companyName: String(r.company_name ?? ''),
        company: (r.company ?? null) as never,
        tender: r.tender as never,
        groups: r.groups as never,
        total: r.total as never,
      };
    },
  }),
  registerOp(documentsBankDepositPdf, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('payments.view') AS ok),
          d AS MATERIALIZED (
            SELECT x.id, x.created_at, x.total_centimes
              FROM public.bank_deposits x
             WHERE x.company_id = app.current_company_id() AND x.id = $1::uuid AND EXISTS (SELECT 1 FROM g)
          )
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT c.name FROM public.companies c WHERE c.id = app.current_company_id()) AS company_name,
                 (SELECT jsonb_build_object('legal_name', l.legal_name, 'legal_form', l.legal_form, 'capital', l.capital_text, 'ice', l.ice,
                                            'if', l.tax_id, 'rc', l.trade_register, 'trade_register_city', l.trade_register_city,
                                            'patente', l.professional_tax, 'cnss', l.cnss_number,
                                            'address', l.address, 'city', l.city, 'phone', l.phone, 'email', l.email)
                    FROM public.company_legal_details l WHERE l.company_id = app.current_company_id()) AS company,
                 (SELECT d.created_at::text FROM d) AS created_at,
                 (SELECT CASE WHEN d.total_centimes > 0 THEN app.amount_in_words(d.total_centimes) ELSE 'zéro dirham' END FROM d) AS total_words_fr,
                 (SELECT app.bank_deposit_get(d.id) FROM d) AS deposit`,
    params: (i) => [i.depositId],
    guard: { permission: 'payments.view' },
    map: (rows) => {
      const r = rows[0] ?? {};
      if (!r.deposit) return null;
      return {
        companyName: String(r.company_name ?? ''),
        company: (r.company ?? null) as never,
        createdAt: String(r.created_at ?? ''),
        totalWordsFr: String(r.total_words_fr ?? ''),
        deposit: r.deposit as never,
      };
    },
  }),
];
