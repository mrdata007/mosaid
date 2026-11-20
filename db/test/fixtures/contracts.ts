// MP3 fixture (0130-0134): the spec's worked example. Contract M-001, public works, 20 % VAT, CCAG-T
// default set. L1 Terrassement m3 1 000 x 50,00 DH, L2 Béton m3 200 x 1 200,00 DH: initial HT
// 29 000 000 c, VAT 5 800 000, TTC 34 800 000. Made-up test data only (no real contract).
import type { TestDb, UserCtx } from '../../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './invoicing.js';

export const M001_LINES = [
  { kind: 'section', designation: 'Lot unique — gros œuvre' },
  { price_no: '1', designation: 'Terrassement', unit: 'm3', quantity: 1000, unit_price_centimes: 5000, vat_rate_bp: 2000 },
  { price_no: '2', designation: 'Béton', unit: 'm3', quantity: 200, unit_price_centimes: 120000, vat_rate_bp: 2000 },
];

export interface ContractsCo extends InvoicingCo {
  val: <T>(c: UserCtx, sql: string, params?: unknown[]) => Promise<T>;
  call: (c: UserCtx, sql: string, params?: unknown[]) => Promise<unknown>;
}

export async function seedContractsCo(t: TestDb, name: string): Promise<ContractsCo> {
  const c = await seedInvoicing(t, name);
  await t.asAdmin((q) => q(`UPDATE customers SET is_public_buyer = true, buyer_type = 'etat' WHERE id = $1`, [c.p.customer]));
  const val = async <T>(u: UserCtx, sql: string, params: unknown[] = []): Promise<T> => {
    const rows = await t.asUser(u, (q) => q<{ v: T }>(sql, params));
    return rows[0]!.v;
  };
  const call = (u: UserCtx, sql: string, params: unknown[] = []) => t.asUser(u, (q) => q(sql, params));
  return { ...c, val, call };
}

/** contract_create_once as ventes (contracts.manage). */
export function createContract(t: TestDb, c: ContractsCo, fields: object = {}, who: UserCtx = c.as('ventes'), ev = crypto.randomUUID()): Promise<string> {
  const body = {
    number: `M-${crypto.randomUUID().slice(0, 6)}`,
    object: 'Construction d’un mur de soutènement',
    nature: 'travaux',
    customer_id: c.p.customer,
    approval_notified_on: '2026-01-05',
    execution_days: 90,
    lines: M001_LINES,
    ...fields,
  };
  return c.val<string>(who, 'SELECT app.contract_create_once($1, $2::jsonb)::text AS v', [ev, JSON.stringify(body)]);
}

export async function priceLines(t: TestDb, contract: string): Promise<{ l1: string; l2: string }> {
  const rows = await t.asAdmin((q) =>
    q<{ id: string; price_no: string }>(
      `SELECT id::text, price_no FROM contract_price_lines WHERE contract_id = $1 AND kind = 'prix' ORDER BY position`,
      [contract],
    ),
  );
  return { l1: rows.find((r) => r.price_no === '1')!.id, l2: rows.find((r) => r.price_no === '2')!.id };
}

/** Terms check asked by ventes, approved by the checker. */
export async function approveTerms(t: TestDb, c: ContractsCo, contract: string): Promise<void> {
  const check = await c.val<string>(c.as('ventes'), 'SELECT app.contract_request_terms_check($1)::text AS v', [contract]);
  await c.call(c.as('checker'), 'SELECT app.decide_text_check($1, true)', [check]);
}

export interface DecompteRun {
  id: string;
  invoice?: string;
}

/**
 * One décompte to the end: created, our cumulative quantities, proposed, the buyer's figures recorded
 * (same quantities; the buyer net = the computed one unless given), its check approved, invoiced.
 */
export async function runDecompte(
  t: TestDb,
  c: ContractsCo,
  contract: string,
  qty: Record<string, number>,
  opts: { periodTo?: string; invoice?: boolean; buyerNet?: number; fields?: object; adjustments?: object[] } = {},
): Promise<DecompteRun> {
  const ventes = c.as('ventes');
  const id = await c.val<string>(ventes, 'SELECT app.decompte_create_once($1, $2, $3::jsonb)::text AS v', [
    crypto.randomUUID(),
    contract,
    JSON.stringify({ period_to: opts.periodTo ?? '2026-02-28', penalty_days_ours: 0, ...(opts.fields ?? {}) }),
  ]);
  const lines = Object.entries(qty).map(([price_line_id, q]) => ({ price_line_id, qty_cum_ours: q }));
  await c.call(ventes, 'SELECT app.decompte_save($1, $2::jsonb)', [
    id,
    JSON.stringify(opts.adjustments ? { lines, adjustments: opts.adjustments } : { lines }),
  ]);
  await c.call(ventes, 'SELECT app.decompte_propose($1)', [id]);
  const net =
    opts.buyerNet ?? Number((await c.val<{ buyer_net_cum: number }>(ventes, `SELECT app.decompte_compute($1, 'buyer') AS v`, [id])).buyer_net_cum);
  await c.call(ventes, 'SELECT app.decompte_record_approved($1, $2::jsonb)', [
    id,
    JSON.stringify({ approved_on: '2026-03-10', buyer_net_cum_centimes: net }),
  ]);
  if (opts.invoice === false) return { id };
  const check = await c.val<string>(ventes, 'SELECT app.decompte_request_check($1)::text AS v', [id]);
  await c.call(c.as('checker'), 'SELECT app.decide_text_check($1, true)', [check]);
  const invoice = await c.val<string>(c.as('admin'), 'SELECT app.create_invoice_from_decompte_once($1, $2, $3::date)::text AS v', [
    crypto.randomUUID(),
    id,
    '2026-03-15',
  ]);
  return { id, invoice };
}
