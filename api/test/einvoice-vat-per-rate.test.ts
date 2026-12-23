// W3-A4 (0735-0737): UBL export passes BR-CO-17 per rate on new 'rate' invoices and credit notes;
// exact 0-centime check on HT 'rate' invoices, ±1 centime on TTC 'rate' invoices and credit notes;
// warning header on legacy 'line' documents drifting > 1 centime (still renders);
// pre-0735 posted invoice UBL bytes identical before and after 0735-0737. Amounts are test values only.
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { migrate } from '../../db/src/migrate.js';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, postInvoice, seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import { checkVatRounding, EinvoiceError, invoiceToUbl, roundRateVat, type EinvoiceInput } from '../src/einvoice/index.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let HT: InvoicingCo;
let TTC: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};

beforeAll(async () => {
  t = await createTestDb();
  HT = await seedInvoicing(t, 'Atlas UBL Rate HT');
  TTC = await seedInvoicing(t, 'Atlas UBL Rate TTC');
  await t.asUser(HT.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  await t.asUser(TTC.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(true)'));
  await t.asAdmin((q) =>
    q(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 1000, '10 %') ON CONFLICT (company_id, rate_bp) DO NOTHING`, [HT.co.companyId]),
  );
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

const json = (x: unknown) => JSON.stringify(x);
const ubl = (c: InvoicingCo, id: string) => app.inject({ method: 'GET', url: `/v1/invoices/${id}/ubl`, headers: bearer(tok(c, 'ventes')) });
const blocks = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]!);
const first = (xml: string, tag: string) => blocks(xml, tag)[0] ?? null;

describe('W3-A4 UBL BR-CO-17 per-rate VAT', () => {
  it('new HT invoice (3 x 10,02 at 20 % + 3 x 1,05 at 10 %): UBL subtotals pass BR-CO-17 exactly per rate, no warning header', async () => {
    const owner = HT.as('owner');
    const lines = [
      { description: 'A1', qty: 1, unit_price_centimes: 1002, vat_rate_bp: 2000 },
      { description: 'A2', qty: 1, unit_price_centimes: 1002, vat_rate_bp: 2000 },
      { description: 'A3', qty: 1, unit_price_centimes: 1002, vat_rate_bp: 2000 },
      { description: 'B1', qty: 1, unit_price_centimes: 105, vat_rate_bp: 1000 },
      { description: 'B2', qty: 1, unit_price_centimes: 105, vat_rate_bp: 1000 },
      { description: 'B3', qty: 1, unit_price_centimes: 105, vat_rate_bp: 1000 },
    ];
    const inv = (await t.asUser(owner, (q) => q<{ v: string }>('SELECT app.create_invoice($1, $2::jsonb)::text AS v', [HT.p.customer, json(lines)])))[0]!.v;
    await approveInvoiceText(t, HT, inv);
    await postInvoice(t, owner, inv);

    const source = (await t.asUser(HT.as('ventes'), (q) => q<{ v: EinvoiceInput }>('SELECT app.invoice_ubl_source($1) AS v', [inv])))[0]!.v;
    expect(source.vatRounding).toBe('rate');
    expect(source.pricesIncludeVat).toBe(false);
    for (const vt of source.vatTotals) {
      expect(vt.vatCentimes).toBe(roundRateVat(vt.htCentimes, vt.vatRateBp));
    }

    const r = await ubl(HT, inv);
    expect(r.statusCode).toBe(200);
    expect(r.headers['x-clearance-status']).toBe('VALIDATED_LOCAL');
    expect(r.headers['x-vat-rounding-warning']).toBeUndefined();
    const subs = blocks(r.body, 'cac:TaxSubtotal').map((s) => [first(s, 'cbc:Percent'), first(s, 'cbc:TaxableAmount'), first(s, 'cbc:TaxAmount')]);
    expect(subs).toEqual([
      ['10', '3.15', '0.32'],
      ['20', '30.06', '6.01'],
    ]);
  });

  it('new TTC invoice S = 0,09 (3 x 0,03 TTC at 20 %): 1-centime gap accepted, VALIDATED_LOCAL, no warning', async () => {
    const owner = TTC.as('owner');
    const lines = [1, 2, 3].map((k) => ({ description: `T${k}`, qty: 1, unit_price_centimes: 3, vat_rate_bp: 2000 }));
    const inv = (await t.asUser(owner, (q) => q<{ v: string }>('SELECT app.create_invoice($1, $2::jsonb)::text AS v', [TTC.p.customer, json(lines)])))[0]!.v;
    await approveInvoiceText(t, TTC, inv);
    await postInvoice(t, owner, inv);

    const source = (await t.asUser(TTC.as('ventes'), (q) => q<{ v: EinvoiceInput }>('SELECT app.invoice_ubl_source($1) AS v', [inv])))[0]!.v;
    expect(source.vatRounding).toBe('rate');
    expect(source.pricesIncludeVat).toBe(true);

    const r = await ubl(TTC, inv);
    expect(r.statusCode).toBe(200);
    expect(r.headers['x-clearance-status']).toBe('VALIDATED_LOCAL');
    expect(r.headers['x-vat-rounding-warning']).toBeUndefined();
    const subs = blocks(r.body, 'cac:TaxSubtotal').map((s) => [first(s, 'cbc:TaxableAmount'), first(s, 'cbc:TaxAmount')]);
    expect(subs).toEqual([['0.07', '0.02']]);
  });

  it('renderer enforces EXACT 0-centime BR-CO-17 on HT rate-mode invoices, and ±1 centime on TTC invoices and credit notes', async () => {
    const owner = HT.as('owner');
    const inv = (await t.asUser(owner, (q) => q<{ v: string }>('SELECT app.create_invoice($1, $2::jsonb)::text AS v', [HT.p.customer, json([{ description: 'X', qty: 1, unit_price_centimes: 1002, vat_rate_bp: 2000 }])])))[0]!.v;
    await approveInvoiceText(t, HT, inv);
    await postInvoice(t, owner, inv);
    const source = (await t.asUser(HT.as('ventes'), (q) => q<{ v: EinvoiceInput }>('SELECT app.invoice_ubl_source($1) AS v', [inv])))[0]!.v;
    const shiftVat = (src: EinvoiceInput, delta: number, extra: Partial<EinvoiceInput> = {}): EinvoiceInput => ({
      ...src,
      ...extra,
      vatCentimes: src.vatCentimes + delta,
      ttcCentimes: src.ttcCentimes + delta,
      lines: [{ ...src.lines[0]!, vatCentimes: src.lines[0]!.vatCentimes + delta, ttcCentimes: src.lines[0]!.ttcCentimes + delta }],
      vatTotals: [{ ...src.vatTotals[0]!, vatCentimes: src.vatTotals[0]!.vatCentimes + delta }],
    });

    // HT 'rate' invoice off by even 1 centime (+1 or -1) is REFUSED (exact BR-CO-17)
    expect(() => invoiceToUbl(shiftVat(source, 1, { vatRounding: 'rate', pricesIncludeVat: false }))).toThrow(EinvoiceError);
    expect(() => invoiceToUbl(shiftVat(source, -1, { vatRounding: 'rate', pricesIncludeVat: false }))).toThrow(EinvoiceError);

    // TTC 'rate' invoice off by 1 centime passes; off by 2 centimes is refused
    expect(() => invoiceToUbl(shiftVat(source, 1, { vatRounding: 'rate', pricesIncludeVat: true }))).not.toThrow();
    expect(() => invoiceToUbl(shiftVat(source, 2, { vatRounding: 'rate', pricesIncludeVat: true }))).toThrow(EinvoiceError);

    // 'rate' credit note off by 1 centime passes; off by 2 centimes is refused
    const cnBase: Partial<EinvoiceInput> = {
      kind: 'credit_note',
      vatRounding: 'rate',
      pricesIncludeVat: false,
      correctedInvoiceDisplayNumber: 'FA-2026-0001',
      correctedInvoiceDate: '2026-11-27',
    };
    expect(() => invoiceToUbl(shiftVat(source, 1, cnBase))).not.toThrow();
    expect(() => invoiceToUbl(shiftVat(source, 2, cnBase))).toThrow(EinvoiceError);

    // Legacy 'line' invoice drifting by +2 centimes still renders (does not throw)
    const badLine = shiftVat(source, 2, { vatRounding: 'line', pricesIncludeVat: false });
    expect(checkVatRounding(badLine)).toHaveLength(1);
    expect(() => invoiceToUbl(badLine)).not.toThrow();
  });

  it('legacy line-mode posted invoice drifting by > 1 centime still renders 200 VALIDATED_LOCAL with X-Vat-Rounding-Warning', async () => {
    const owner = HT.as('owner');
    // Create a draft, flip it to 'line' before posting (simulating a pre-0735 draft), with 6 lines of 10,02 HT at 20 %:
    // per-line VAT = 200 x 6 = 1200; per-rate round(6012 x 0.2) = round(1202.4) = 1202 -> diff = -2!
    const six = Array.from({ length: 6 }, (_, i) => ({ description: `Old${i + 1}`, qty: 1, unit_price_centimes: 1002, vat_rate_bp: 2000 }));
    const inv = (await t.asUser(owner, (q) => q<{ v: string }>('SELECT app.create_invoice($1, $2::jsonb)::text AS v', [HT.p.customer, json(six)])))[0]!.v;
    await t.asAdmin((q) => q(`UPDATE invoices SET vat_rounding = 'line' WHERE id = $1`, [inv]));
    // Re-write lines under 'line' mode -> per-line VAT 200 each = 1200 total
    await t.asUser(owner, (q) => q('SELECT app.update_invoice_draft($1, NULL, $2::jsonb)', [inv, json(six)]));
    await approveInvoiceText(t, HT, inv);
    await postInvoice(t, owner, inv);

    const r = await ubl(HT, inv);
    expect(r.statusCode).toBe(200);
    expect(r.headers['x-clearance-status']).toBe('VALIDATED_LOCAL');
    expect(r.headers['x-vat-rounding-warning']).toBe('2000:-2');
    const subs = blocks(r.body, 'cac:TaxSubtotal').map((s) => [first(s, 'cbc:TaxableAmount'), first(s, 'cbc:TaxAmount')]);
    expect(subs).toEqual([['60.12', '12.00']]);
  });

  it('new rate-mode credit notes (partial and remaining) pass UBL XSD and BR-CO-17 guard with no warning', async () => {
    const owner = HT.as('owner');
    const three = [1, 2, 3].map((k) => ({ description: `CN${k}`, qty: 1, unit_price_centimes: 1002, vat_rate_bp: 2000 }));
    const inv = (await t.asUser(owner, (q) => q<{ v: string }>('SELECT app.create_invoice($1, $2::jsonb)::text AS v', [HT.p.customer, json(three)])))[0]!.v;
    await approveInvoiceText(t, HT, inv);
    await postInvoice(t, owner, inv);
    const ils = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv]));

    const cn1 = (await t.asUser(owner, (q) =>
      q<{ v: string }>('SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [inv, json([{ invoice_line_id: ils[0]!.id, qty: 1 }])]),
    ))[0]!.v;
    await t.asUser(owner, (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn1]));

    // Second partial credit note for line 2 alone: cumulative 2004 -> VAT 401 -> carries 201 (1 centime above round(1002 x 20%) = 200!)
    const cn2 = (await t.asUser(owner, (q) =>
      q<{ v: string }>('SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [inv, json([{ invoice_line_id: ils[1]!.id, qty: 1 }])]),
    ))[0]!.v;
    await t.asUser(owner, (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn2]));

    const cn3 = (await t.asUser(owner, (q) =>
      q<{ v: string }>('SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [inv, json([{ invoice_line_id: ils[2]!.id, qty: 1 }])]),
    ))[0]!.v;
    await t.asUser(owner, (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn3]));

    const r1 = await ubl(HT, cn1);
    expect(r1.statusCode).toBe(200);
    expect(r1.headers['x-clearance-status']).toBe('VALIDATED_LOCAL');
    expect(r1.headers['x-vat-rounding-warning']).toBeUndefined();
    expect(blocks(r1.body, 'cac:TaxSubtotal').map((s) => [first(s, 'cbc:TaxableAmount'), first(s, 'cbc:TaxAmount')])).toEqual([['10.02', '2.00']]);

    // cn2 is legitimately 1 centime off (2.01 vs round(10.02 x 20%) = 2.00) and MUST pass the credit-note ±1 centime tolerance
    const r2 = await ubl(HT, cn2);
    expect(r2.statusCode).toBe(200);
    expect(r2.headers['x-clearance-status']).toBe('VALIDATED_LOCAL');
    expect(r2.headers['x-vat-rounding-warning']).toBeUndefined();
    expect(blocks(r2.body, 'cac:TaxSubtotal').map((s) => [first(s, 'cbc:TaxableAmount'), first(s, 'cbc:TaxAmount')])).toEqual([['10.02', '2.01']]);

    const r3 = await ubl(HT, cn3);
    expect(r3.statusCode).toBe(200);
    expect(r3.headers['x-clearance-status']).toBe('VALIDATED_LOCAL');
    expect(blocks(r3.body, 'cac:TaxSubtotal').map((s) => [first(s, 'cbc:TaxableAmount'), first(s, 'cbc:TaxAmount')])).toEqual([['10.02', '2.00']]);
  });

  it('UBL XML bytes of an invoice posted BEFORE 0735 are byte-for-byte identical after applying 0735-0737', async () => {
    const staged = mkdtempSync(join(tmpdir(), 'mosaid-w3a4-ubl-frozen-'));
    const stage = (name: string) => copyFileSync(join(MIGRATIONS_DIR, name), join(staged, name));
    let db2: TestDb | undefined;
    try {
      for (const name of readdirSync(MIGRATIONS_DIR)) {
        if (/^\d{4}_.*\.sql$/.test(name) && name.slice(0, 4) < '0735') stage(name);
      }
      db2 = await createTestDb(staged);
      const co = await seedInvoicing(db2, 'Atlas UBL Avant 0735');
      const owner = co.as('owner');
      await db2.asUser(owner, (q) => q('SELECT app.set_company_prices_include_vat(false)'));
      const three = [1, 2, 3].map((k) => ({ description: `Pre${k}`, qty: 1, unit_price_centimes: 1002, vat_rate_bp: 2000 }));
      const inv = (await db2.asUser(owner, (q) => q<{ v: string }>('SELECT app.create_invoice($1, $2::jsonb)::text AS v', [co.p.customer, json(three)])))[0]!.v;
      await approveInvoiceText(db2, co, inv);
      await postInvoice(db2, owner, inv);

      const srcBefore = (await db2.asUser(co.as('ventes'), (q) => q<{ v: EinvoiceInput }>('SELECT app.invoice_ubl_source($1) AS v', [inv])))[0]!.v;
      const xmlBefore = invoiceToUbl(srcBefore);

      stage('0735_vat_rounding_per_rate.sql');
      stage('0736_post_invoice_per_rate.sql');
      stage('0737_credit_note_per_rate.sql');
      expect(await migrate(db2.db, staged)).toEqual(['0735', '0736', '0737']);

      const srcAfter = (await db2.asUser(co.as('ventes'), (q) => q<{ v: EinvoiceInput }>('SELECT app.invoice_ubl_source($1) AS v', [inv])))[0]!.v;
      expect(srcAfter.vatRounding).toBe('line');
      expect(srcAfter.pricesIncludeVat).toBe(false);
      const xmlAfter = invoiceToUbl(srcAfter);
      expect(xmlAfter).toBe(xmlBefore);
    } finally {
      await db2?.db.close();
      rmSync(staged, { recursive: true, force: true });
    }
  }, 180000);
});
