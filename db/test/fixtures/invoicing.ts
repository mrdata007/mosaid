// Invoicing fixture (Plan 3 Task 10): a company whose seller and buyer details fill every PROVISIONAL
// mention of invoice_mention_rules, approved by the checker (seedPartners approves revision 1; the
// extra columns are written directly by the admin, so the revision and its approval stay valid).
// Every value is a TEST VALUE, not a Moroccan legal fact [Verify].
// 0035: invoicing_live is switched on DIRECTLY by the admin (fixtures only, `live` defaults to true),
// so posting works without verifying the mention rules. The real switch is app.set_invoicing_live
// (owner only, every required rule verified); test/plan3-final-fixes.test.ts covers it.
import {
  seedCatalog,
  seedChair,
  seedCompany,
  seedPartners,
  seedProduction,
  type Role,
  type SeededCatalog,
  type SeededCompany,
  type SeededPartners,
  type SeededProduction,
} from '../../src/seed.js';
import type { TestDb, UserCtx } from '../../src/testing.js';

export interface InvoicingCo {
  co: SeededCompany;
  cat: SeededCatalog;
  prod: SeededProduction;
  p: SeededPartners;
  chair: string;
  as: (role: Role) => UserCtx;
}

/**
 * 0653: a new company gets 7 % / 14 % INACTIVE. A test about 2025 documents (or 2025 history) stands for a company
 * made before 0653, whose 7 % / 14 % are still active: `oldRates: true` switches them on (admin, test only).
 */
export async function activateOldRates(t: TestDb, companyId: string): Promise<void> {
  await t.asAdmin((q) => q('UPDATE vat_rates SET active = true WHERE company_id = $1 AND rate_bp IN (700, 1400)', [companyId]));
}

export async function seedInvoicing(t: TestDb, name: string, opts: { live?: boolean; oldRates?: boolean } = {}): Promise<InvoicingCo> {
  const co = await seedCompany(t, name);
  const cat = await seedCatalog(t, co.companyId);
  const prod = await seedProduction(t, co.companyId);
  const chair = await seedChair(t, co.companyId, cat, prod.product);
  const p = await seedPartners(t, co);
  await t.asAdmin(async (q) => {
    await q(
      `UPDATE company_legal_details
          SET legal_form = 'SARL', capital_text = '100 000 DH', tax_id = 'IF-TEST', trade_register = 'RC-TEST',
              professional_tax = 'TP-TEST', cnss_number = 'CNSS-TEST', address = '1 rue Test'
        WHERE company_id = $1`,
      [co.companyId],
    );
    await q(`UPDATE customers SET address = '2 rue Client', payment_terms_days = 30 WHERE id = $1`, [p.customer]);
    if (opts.live ?? true) await q('UPDATE companies SET invoicing_live = true WHERE id = $1', [co.companyId]);
  });
  if (opts.oldRates) await activateOldRates(t, co.companyId);
  return { co, cat, prod, p, chair, as: (role) => ({ userId: co.userIds[role], companyId: co.companyId }) };
}

/** Line keys of app.create_invoice. */
export const chairLine = (c: InvoicingCo, qty: number, price: number, extra: object = {}): object => ({
  item_id: c.chair,
  qty,
  unit_price_centimes: price,
  vat_rate_bp: 2000,
  ...extra,
});

export const serviceLine = (price: number, description = 'Pose', extra: object = {}): object => ({
  description,
  qty: 1,
  unit_price_centimes: price,
  vat_rate_bp: 2000,
  ...extra,
});

export async function createInvoice(
  t: TestDb,
  who: UserCtx,
  customer: string,
  lines: object[],
  date: string | null = null,
  order: string | null = null,
): Promise<string> {
  const rows = await t.asUser(who, (q) =>
    q<{ v: string }>('SELECT app.create_invoice($1, $2::jsonb, $3::date, NULL, $4)::text AS v', [customer, JSON.stringify(lines), date, order]),
  );
  return rows[0]!.v;
}

/** Office asks for the invoice's text check, the checker approves it. */
export async function approveInvoiceText(t: TestDb, c: InvoicingCo, invoice: string): Promise<void> {
  const check = (await t.asUser(c.as('office'), (q) => q<{ v: string }>('SELECT app.request_invoice_check($1)::text AS v', [invoice])))[0]!.v;
  await t.asUser(c.as('checker'), (q) => q('SELECT app.decide_text_check($1, true)', [check]));
}

/**
 * Saves the Art. 145 exemption evidence (0543) on the draft's 0 % lines that have none yet,
 * through the ordinary draft save. `article` is one CGI article for every such line, or one per
 * 0 % line in position order. Call it after the last line replacement and before the text check.
 */
export async function addZeroRateEvidence(
  t: TestDb,
  who: UserCtx,
  invoice: string,
  article: '91' | '92' | '94' | ('91' | '92' | '94')[] = '92',
  reference = 'Attestation d exoneration (test)',
): Promise<void> {
  const zero = await t.asUser(who, (q) =>
    q<{ id: string; has: boolean }>(
      `SELECT id::text AS id, (vat_exemption_article IS NOT NULL OR coalesce((to_jsonb(l)->>'vat_out_of_scope')::boolean,false)) AS has
         FROM invoice_lines l WHERE invoice_id = $1 AND vat_rate_bp = 0 ORDER BY position`,
      [invoice],
    ),
  );
  const entries = zero
    .map((l, i) => ({ line_id: l.id, article: Array.isArray(article) ? article[i]! : article, reference, has: l.has }))
    .filter((e) => !e.has)
    .map(({ has: _has, ...e }) => e);
  if (!entries.length) return;
  await t.asUser(who, (q) => q("SELECT app.update_invoice_draft($1, '{}', NULL, $2::jsonb)", [invoice, JSON.stringify(entries)]));
}

export async function postInvoice(t: TestDb, who: UserCtx, invoice: string, location: string | null = null): Promise<number> {
  const rows = await t.asUser(who, (q) => q<{ v: number }>('SELECT app.post_invoice($1, $2) AS v', [invoice, location]));
  return rows[0]!.v;
}

/** Save proof, request approval and post a new fixture through the normal sales operations. */
export async function approveAndPostWithExemptions(
  t: TestDb, c: InvoicingCo, invoice: string, location: string | null, article: '91' | '92' | '94',
): Promise<number> {
  await addZeroRateEvidence(t, c.as('office'), invoice, article);
  await approveInvoiceText(t, c, invoice);
  return postInvoice(t, c.as('office'), invoice, location);
}

/** Seed a Checker approval that a historical invoice could have received before migration 0543. */
export async function approveLegacyInvoiceText(t: TestDb, c: InvoicingCo, invoice: string): Promise<void> {
  const checkId = await t.asAdmin(async (q) => {
    const who = c.as('office');
    await q("SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)", [who.userId, who.companyId]);
    return (await q<{ id: string }>(`SELECT app._open_text_check('invoice', i.id, i.text_rev,
      jsonb_build_object('customer_id', i.customer_id, 'payment_terms_text', i.payment_terms_text, 'lines', app._invoice_text(i.id))) AS id
      FROM public.invoices i WHERE i.company_id = $1 AND i.id = $2`, [who.companyId, invoice]))[0]!.id;
  });
  await t.asUser(c.as('checker'), (q) => q('SELECT app.decide_text_check($1, true)', [checkId]));
}

/** Reproduce a historical posting before the statutory and ledger evidence triggers existed, inside this test database transaction. */
export async function postLegacyInvoice(t: TestDb, who: UserCtx, invoice: string, location: string | null = null): Promise<number> {
  return t.asAdmin(async (q) => {
    await q('ALTER TABLE public.invoices DISABLE TRIGGER invoice_vat_exemption_required');
    await q('ALTER TABLE public.invoices DISABLE TRIGGER invoice_document_vat_evidence');
    await q("SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)", [who.userId, who.companyId]);
    await q('SET LOCAL ROLE app_user');
    const rows = await q<{ v: number }>('SELECT app.post_invoice($1, $2) AS v', [invoice, location]);
    await q('RESET ROLE');
    await q('ALTER TABLE public.invoices ENABLE TRIGGER invoice_document_vat_evidence');
    await q('ALTER TABLE public.invoices ENABLE TRIGGER invoice_vat_exemption_required');
    return rows[0]!.v;
  });
}

/** Fixtures only: switch invoicing on directly as the admin (no mention-rule check). */
export async function goLive(t: TestDb, companyId: string): Promise<void> {
  await t.asAdmin((q) => q('UPDATE companies SET invoicing_live = true WHERE id = $1', [companyId]));
}
