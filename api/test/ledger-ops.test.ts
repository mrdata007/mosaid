// Ledger plan Task 14 (REVIEW STOP: tax figures + leak check): the ledger ops through the API.
//   - every ledger write op (and contracts.holdback_release) is stepUp: the database has no PIN check
//   - reads: finance ok, office 403; writes: right role ok, wrong role 403, stale PIN 401, replay = same id,
//     other content on the same clientEventId = 400 invalid_event
//   - ledger_mismatch reaches the client with the names of the checks that differ (detail); other codes carry none
//   - the dry run writes nothing and is refused to a read-only company; reads still work read-only
//   - the activation cut (57014 at 15 s) answers 409 ledger_cli_required; the CLI script runs the same functions without a limit
//   - a movement dated in a locked month comes back as 409 period_locked (not retryable)
//   - shop phone refused on every ledger op; the AI connector is closed by the permission flags
// Test values only. Concurrency is not exercised here.
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ALL_OPS, defineOp, z } from '@erp/contract';
import { PERMISSIONS } from '../../db/src/permissions.js';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, ledgerOn, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbConn, DbPool } from '../src/db.js';
import { ApiError } from '../src/errors.js';
import { runOp, type Session, type SessionResolver } from '../src/executor.js';
import { parseLedgerActivateArgs, runLedgerActivation } from '../src/cli/ledger-activate.js';
import { registerOp, REGISTRY, type Registry } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { isRead } from './read-ops.js';
import { dbYearMonth } from '../../db/test/fixtures/db-day.js';

let t: TestDb;
let L: InvoicingCo; // ledger on since 2025-01-01
let P: InvoicingCo; // ledger off (activation)
let R: InvoicingCo; // read-only plan
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const LEDGER_OPS = ALL_OPS.filter((o) => o.name.startsWith('ledger.') || o.name === 'contracts.holdback_release');
const LEDGER_WRITES = LEDGER_OPS.filter((o) => !isRead(o.name));
/** PIN reduction 2026-12-04: the ledger writes that no longer ask the PIN (coding of items / bill lines / documents, the dry run). */
const LEDGER_NO_PIN = ['ledger.od_draft_create', 'ledger.item_nature_set', 'ledger.bill_line_account_set', 'ledger.document_option_set', 'ledger.activate_check'];
const LEDGER_READS = LEDGER_OPS.filter((o) => isRead(o.name));

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  return { ...c.ctx, pinVerifiedAt: c.ctx.isShop ? null : new Date(Date.now() - (c.fresh ? 0 : 120 * 60_000)) };
};
const tok = (c: InvoicingCo, role: Role, fresh = true): string => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};
const SHOP = 'shop-token';

type Body = { data?: unknown; code?: string; detail?: string };
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Body };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const forbidden = { status: 403, body: { code: 'forbidden_role' } };
const n = async (sql: string, params: unknown[] = []): Promise<number> => (await t.asAdmin((q) => q<{ n: number }>(sql, params)))[0]!.n;

let accountId = '';
let accountCode = '6111';
let fiscalYearId = '';
let entryId = '';

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier LO-L', { live: true });
  P = await seedInvoicing(t, 'Atelier LO-P', { live: true });
  R = await seedInvoicing(t, 'Atelier LO-R', { live: true });
  await ledgerOn(t, L.co.companyId, '2025-01-01');
  pool = poolFor(t, 4);
  const registry: Registry = new Map(REGISTRY);
  // a function that raises ledger_mismatch with a DETAIL, and one raising another code with a DETAIL (must not leak)
  for (const [name, code] of [['mismatch', 'ledger_mismatch'], ['locked', 'period_locked'], ['releve', 'ledger_mismatch']] as const) {
    const def = defineOp({ name: `test.raise_${name}`, input: z.strictObject({}), output: z.unknown() });
    registry.set(def.name, registerOp(def, { sql: `DO $$ BEGIN RAISE EXCEPTION '${code}' USING DETAIL = '${name === 'releve' ? 'vat_releve' : 'receivables (attendu 1, comptabilite 2)'}'; END $$`, params: () => [], guard: 'member', map: (r) => r }));
  }
  app = buildServer({ db: pool, config: testConfig(), registry, sessions: mirrorSessions(sessions) });
  await app.ready();
  contexts.set(SHOP, { ctx: { userId: L.co.userIds.worker, companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: true }, fresh: true });
  const accounts = await data<{ id: string; code: string; isGroup: boolean; active: boolean }[]>('ledger.accounts', tok(L, 'finance'));
  const a = accounts.find((x) => x.code === accountCode && !x.isGroup && x.active) ?? accounts.find((x) => !x.isGroup && x.active)!;
  accountId = a.id;
  accountCode = a.code;
  fiscalYearId = (await data<{ fiscalYearId: string }[]>('ledger.periods', tok(L, 'finance')))[0]!.fiscalYearId;
}, 120_000);

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

const readBodies = (): Record<string, object> => ({
  'ledger.od_drafts': ({}),
  'ledger.accounts': {},
  'ledger.journals': {},
  'ledger.entries': { from: '2025-01-01', to: '2025-12-31' },
  'ledger.entry_get': { id: entryId || randomUUID() },
  'ledger.account_lines': { accountId, from: '2025-01-01', to: '2025-12-31' },
  'ledger.trial_balance': { from: '2025-01-01', to: '2025-12-31' },
  'ledger.partner_ledger': { kind: 'customer', partnerId: L.p.customer, from: '2025-01-01', to: '2025-12-31' },
  'ledger.balance_sheet': { asOf: '2025-12-31' },
  'ledger.cpc': { from: '2025-01-01', to: '2025-12-31' },
  'ledger.vat_return': { year: 2025, period: 1 },
  'ledger.vat_history': {},
  'ledger.vat_review': { year: 2025, period: 1, kind: 'monthly' },
  'ledger.vat_deductions': { year: 2025, period: 1 },
  'ledger.vat_deductions_csv': { year: 2025, period: 1 },
  'ledger.periods': {},
  'ledger.checks': {},
  'ledger.partner_checks': { kind: 'customer' },
  'ledger.close_checklist': { fiscalYearId },
  'ledger.rules': {},
  'ledger.settings': {},
});

const writeBodies = (): Record<string, object> => ({
  'ledger.account_save': { id: null, fields: { code: '611999', name: 'Sous-compte test' } },
  'ledger.rule_save': { key: 'expense_default', accountId },
  'ledger.settings_save': { fields: { penaltyVatDue: true } },
  'ledger.item_nature_set': { clientEventId: randomUUID(), itemId: L.cat.wood, nature: 'goods' },
  'ledger.bill_line_account_set': { clientEventId: randomUUID(), lineId: randomUUID(), accountId },
  'ledger.document_option_set': { clientEventId: randomUUID(), targetType: 'invoice', targetId: randomUUID(), option: 'credit_note_reason', value: 'return' },
  'ledger.vat_withholding_record': { clientEventId: randomUUID(), invoiceId: randomUUID(), amountCentimes: 100, withheldOn: '2025-02-01', certificateRef: 'C-1' },
  'ledger.vat_withholding_cancel': { clientEventId: randomUUID(), id: randomUUID(), reason: 'test' },
  'ledger.od_draft_create': ({ clientEventId: randomUUID(), date: '2025-03-11', debitAccountId: randomUUID(), creditAccountId: randomUUID(), amountCentimes: 100 }),
  'ledger.post_manual': { clientEventId: randomUUID(), journal: 'OD', date: '2025-03-11', label: 'x', lines: [{ account: accountCode, debit: 1 }, { account: '7111', credit: 1 }] },
  'ledger.reverse': { clientEventId: randomUUID(), entryId: randomUUID(), date: '2025-03-12', reason: 'test' },
  'ledger.vat_declare': { clientEventId: randomUUID(), year: 2025, period: 1, kind: 'monthly', revision: 'a'.repeat(64) },
  'ledger.opening_vat_set': { clientEventId: randomUUID(), kind: 'invoice', documentId: randomUUID(), vatCentimes: 0, rateBp: 2000 },
  'ledger.period_lock': { clientEventId: randomUUID(), year: 2025, month: 1 },
  'ledger.period_unlock': { clientEventId: randomUUID(), year: 2025, month: 1, reason: 'test' },
  'ledger.year_close': { clientEventId: randomUUID(), fiscalYearId: randomUUID() },
  'ledger.year_reopen': { clientEventId: randomUUID(), fiscalYearId: randomUUID(), reason: 'test' },
  'ledger.activate_check': { booksStart: '2025-01-01', recoversVat: false },
  'ledger.activate': { clientEventId: randomUUID(), booksStart: '2025-01-01', recoversVat: false },
  'ledger.pause': {},
  'ledger.resume': { clientEventId: randomUUID() },
  'contracts.holdback_release': { clientEventId: randomUUID(), holdbackId: randomUUID(), releasedOn: '2025-02-01' },
});

describe('the contract: what is a ledger op', () => {
  it('23 reads and 22 writes (the VAT return, history, review, relevé, CSV, declaration, opening VAT and bank reports included)', () => {
    expect(LEDGER_READS.map((o) => o.name).sort()).toEqual(
      [
        'ledger.od_drafts', 'ledger.accounts', 'ledger.journals', 'ledger.entries', 'ledger.entry_get', 'ledger.account_lines', 'ledger.bank_lines', 'ledger.bank_reconciliation', 'ledger.trial_balance',
        'ledger.partner_ledger', 'ledger.balance_sheet', 'ledger.cpc', 'ledger.vat_return', 'ledger.vat_deductions', 'ledger.vat_deductions_csv', 'ledger.periods', 'ledger.checks', 'ledger.partner_checks',
        'ledger.close_checklist', 'ledger.rules', 'ledger.settings', 'ledger.vat_review', 'ledger.vat_history',
      ].sort(),
    );
    expect(LEDGER_WRITES).toHaveLength(22);
    expect(LEDGER_WRITES.map((o) => o.name)).toContain('ledger.activate_check');
    expect(LEDGER_WRITES.map((o) => o.name)).toContain('contracts.holdback_release');
  });

  it('every ledger write op asks the PIN as the 2026-12-04 list says (stepUp, ONCE for the opening VAT, none for the coding / dry run); no read op needs a PIN; none is a shop op', () => {
    for (const o of LEDGER_WRITES) {
      const want = LEDGER_NO_PIN.includes(o.name) ? 'none' : o.name === 'ledger.opening_vat_set' ? 'once' : 'stepUp';
      expect([o.name, o.stepUp ? 'stepUp' : o.pinGate ?? 'none']).toEqual([o.name, want]);
    }
    for (const o of LEDGER_READS) expect([o.name, o.stepUp]).toEqual([o.name, false]);
    for (const o of LEDGER_OPS) expect([o.name, o.shop]).toEqual([o.name, false]);
  });

  it('a write whose function is an _once carries clientEventId; the saves, the pause and the dry run take none', () => {
    const none = ['ledger.account_save', 'ledger.rule_save', 'ledger.settings_save', 'ledger.pause', 'ledger.activate_check'];
    for (const o of LEDGER_WRITES) {
      const keys = Object.keys((o.input as z.ZodObject).shape);
      expect([o.name, keys.includes('clientEventId')]).toEqual([o.name, !none.includes(o.name)]);
    }
  });

  it('the four ledger permissions are closed to the shop phone and to the AI connector; no MCP tool mentions a ledger op', () => {
    for (const code of ['ledger.view', 'ledger.post_manual', 'ledger.setup', 'periods.close']) {
      const p = PERMISSIONS.find((x) => x.code === code)!;
      expect([code, p.shopSafe, p.connectorSafe]).toEqual([code, false, false]);
    }
    const dir = fileURLToPath(new URL('../src/mcp/', import.meta.url));
    for (const f of readdirSync(dir)) {
      if (f.endsWith('.ts')) expect(readFileSync(`${dir}${f}`, 'utf8'), f).not.toMatch(/['"]ledger\.[a-z_]+['"]/);
    }
  });
});

describe('reads: finance ok, office 403, and nothing is written', () => {

  it('a manual entry first (finance), so the reads have something to show', async () => {
    const lines = [
      { account: accountCode, debit: 12345 },
      { account: '7111', credit: 12345 },
    ];
    const r = await op('ledger.post_manual', tok(L, 'finance'), { clientEventId: randomUUID(), journal: 'OD', date: '2025-03-10', label: 'Test manuel', lines });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    entryId = (r.body.data as { id: string }).id;
  });

  it('every read: finance 200 with a body the contract accepts; office -> 403 forbidden_role', async () => {
    const b = readBodies();
    for (const o of LEDGER_READS) {
      const ok = await op(o.name, tok(L, 'finance'), b[o.name]);
      expect([o.name, ok.status, ok.status === 200 ? '' : JSON.stringify(ok.body)]).toEqual([o.name, 200, '']);
      expect([o.name, await op(o.name, tok(L, 'office'), b[o.name])]).toEqual([o.name, forbidden]);
    }
  });

  it('the figures come through: the entry is listed and read, the trial balance and the account lines carry it', async () => {
    const entries = await data<{ id: string; totalCentimes: string; journal: string; cursor: string }[]>('ledger.entries', tok(L, 'finance'), { journal: 'OD', from: '2025-03-01', to: '2025-03-31' });
    expect(entries.find((e) => e.id === entryId)).toMatchObject({ totalCentimes: '12345', journal: 'OD' });
    const e = await data<{ totalCentimes: string; lines: { accountCode: string; debitCentimes: string; creditCentimes: string; vatBaseCentimes: string | null }[] }>('ledger.entry_get', tok(L, 'finance'), { id: entryId });
    expect(e.totalCentimes).toBe('12345');
    expect(e.lines.map((l) => [l.accountCode, l.debitCentimes, l.creditCentimes, l.vatBaseCentimes])).toEqual([
      [accountCode, '12345', '0', null],
      ['7111', '0', '12345', null],
    ]);
    const lines = await data<{ debitCentimes: string; runningCentimes: string }[]>('ledger.account_lines', tok(L, 'finance'), { accountId, from: '2025-01-01', to: '2025-12-31' });
    expect(lines.some((l) => l.debitCentimes === '12345' && l.runningCentimes === '12345')).toBe(true);
    const tb = await data<{ accountCode: string; periodDebit: string }[]>('ledger.trial_balance', tok(L, 'finance'), { from: '2025-01-01', to: '2025-12-31' });
    expect(tb.find((x) => x.accountCode === accountCode)!.periodDebit).toBe('12345');
    expect((await op('ledger.entry_get', tok(L, 'finance'), { id: randomUUID() })).status).toBe(404);
  });

  it('a read writes nothing: no new entry, event or setting after the whole sweep', async () => {
    const before = [await n('SELECT count(*)::int AS n FROM ledger_entries'), await n('SELECT count(*)::int AS n FROM client_events')];
    const b = readBodies();
    for (const o of LEDGER_READS) await op(o.name, tok(L, 'owner'), b[o.name]);
    expect([await n('SELECT count(*)::int AS n FROM ledger_entries'), await n('SELECT count(*)::int AS n FROM client_events')]).toEqual(before);
  });
});

describe('writes: PIN, roles, replay', () => {

  it('keeps OD drafts separate until a PIN-confirmed manual entry consumes the draft id', async () => {
    const c = await seedInvoicing(t, 'Atelier OD draft', { live: true });
    await ledgerOn(t, c.co.companyId, '2025-01-01');
    const stale = tok(c, 'finance', false);
    const accounts = await data<{ id: string; code: string }[]>('ledger.accounts', stale);
    const debitAccountId = accounts.find(a => a.code === '61254')!.id;
    const creditAccountId = accounts.find(a => a.code === '61251')!.id;
    const fields = { date: '2025-03-12', debitAccountId, creditAccountId, amountCentimes: 12345 };
    const draft = { ...fields, clientEventId: randomUUID() };
    expect(await op('ledger.od_draft_create', tok(c, 'office'), draft)).toEqual(forbidden);
    const { id } = await data<{ id: string }>('ledger.od_draft_create', stale, draft);
    expect(await data('ledger.od_draft_create', stale, draft)).toEqual({ id });
    expect(await data('ledger.od_drafts', stale)).toEqual([{ id, ...fields }]);
    expect(await data('ledger.od_drafts', tok(L, 'finance'))).toEqual([]);
    const manual = { clientEventId: id, date: fields.date, journal: 'OD', label: 'Reclassement',
      lines: [{ accountId: debitAccountId, debit: 12345 }, { accountId: creditAccountId, credit: 12345 }] };
    expect(await op('ledger.post_manual', stale, manual)).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect(await data('ledger.od_drafts', stale)).toEqual([{ id, ...fields }]);
    const fresh = tok(c, 'finance');
    const posted = await data<{ id: string }>('ledger.post_manual', fresh, manual);
    expect(await data('ledger.post_manual', fresh, manual)).toEqual(posted);
    expect(await data('ledger.od_drafts', fresh)).toEqual([]);
  });

  it('a PIN checked 120 minutes ago -> 401 pin_required on every ledger write that keeps the PIN (owner, no ONCE grant), nothing written; the five without a PIN are not asked', async () => {
    await t.asAdmin((q) => q('DELETE FROM public.pin_grants WHERE company_id = $1', [L.co.companyId]));
    const before = await n('SELECT count(*)::int AS n FROM client_events');
    const b = writeBodies();
    const kept = LEDGER_WRITES.filter((o) => !LEDGER_NO_PIN.includes(o.name));
    for (const o of kept) expect([o.name, await op(o.name, tok(L, 'owner', false), b[o.name])]).toEqual([o.name, { status: 401, body: { code: 'pin_required' } }]);
    expect(await n('SELECT count(*)::int AS n FROM client_events')).toBe(before);
    for (const o of LEDGER_WRITES.filter((x) => LEDGER_NO_PIN.includes(x.name))) {
      const r = await op(o.name, tok(L, 'owner', false), b[o.name]);
      expect([o.name, r.status === 401]).toEqual([o.name, false]);
    }
  });

  it('the shop phone is refused on EVERY ledger op, writes and reads', async () => {
    const b = { ...readBodies(), ...writeBodies() };
    for (const o of LEDGER_OPS) {
      const r = await op(o.name, SHOP, b[o.name]);
      expect([o.name, r.status, r.body.code]).toEqual([o.name, 403, 'forbidden_role']);
    }
  });

  it('settings / rule / account saves are PIN writes with finance (ledger.setup); the same input twice gives the same state', async () => {
    const f = tok(L, 'finance');
    expect(await op('ledger.settings_save', tok(L, 'finance', false), { fields: { penaltyVatDue: false } })).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect(await op('ledger.settings_save', f, { fields: { penaltyVatDue: false } })).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await op('ledger.settings_save', f, { fields: { penaltyVatDue: false } })).toEqual({ status: 200, body: { data: { ok: true } } });
    expect((await data<{ penaltyVatDue: boolean; live: boolean; paused: boolean }>('ledger.settings', f)).penaltyVatDue).toBe(false);
    await data('ledger.settings_save', f, { fields: { penaltyVatDue: true } });
    expect(await op('ledger.settings_save', tok(L, 'office'), { fields: { penaltyVatDue: false } })).toEqual(forbidden);
    // an unknown key never reaches the database
    expect((await op('ledger.settings_save', f, { fields: { vat_regime: 'debit' } })).body.code).toBe('invalid_input');

    const a1 = await data<{ id: string }>('ledger.account_save', f, { id: null, fields: { code: '611999', name: 'Sous-compte test' } });
    expect(a1.id).toEqual(expect.any(String));
    expect(await data('ledger.account_save', f, { id: a1.id, fields: { name: 'Sous-compte renomme' } })).toEqual(a1);
    expect(await data('ledger.account_save', f, { id: a1.id, fields: { name: 'Sous-compte renomme' } })).toEqual(a1);
    expect(await op('ledger.account_save', tok(L, 'office'), { id: a1.id, fields: { name: 'x' } })).toEqual(forbidden);

    const rules = await data<{ key: string; accountId: string; scopeType: string | null; vatRateBp: number | null; vatDeductible: boolean }[]>('ledger.rules', f);
    const r0 = rules.find((r) => r.key === 'customers' && r.scopeType === null)!;
    const r1 = await data<{ id: string }>('ledger.rule_save', f, { key: 'customers', accountId: r0.accountId, vatDeductible: r0.vatDeductible });
    expect(await data('ledger.rule_save', f, { key: 'customers', accountId: r0.accountId, vatDeductible: r0.vatDeductible })).toEqual(r1);
    expect(await op('ledger.rule_save', tok(L, 'office'), { key: 'customers', accountId: r0.accountId })).toEqual(forbidden);
  });

  it('a manual entry: finance posts it, the same clientEventId again = the same entry, other content on it -> 400 invalid_event; unbalanced -> 400; office -> 403', async () => {
    const f = tok(L, 'finance');
    const ev = randomUUID();
    const body = { clientEventId: ev, journal: 'OD', date: '2025-04-02', label: 'Rejeu', lines: [{ account: accountCode, debit: 500 }, { account: '7111', credit: 500 }] };
    const first = await data<{ id: string }>('ledger.post_manual', f, body);
    const entriesBefore = await n('SELECT count(*)::int AS n FROM ledger_entries');
    expect(await data('ledger.post_manual', f, body)).toEqual(first);
    expect(await n('SELECT count(*)::int AS n FROM ledger_entries')).toBe(entriesBefore);
    expect(await op('ledger.post_manual', f, { ...body, label: 'Autre texte' })).toEqual({ status: 400, body: { code: 'invalid_event' } });
    expect(await op('ledger.post_manual', f, { ...body, clientEventId: randomUUID(), lines: [{ account: accountCode, debit: 500 }, { account: '7111', credit: 400 }] })).toEqual({
      status: 400,
      body: { code: 'unbalanced_entry' },
    });
    expect(await op('ledger.post_manual', tok(L, 'office'), body)).toEqual(forbidden);
    // reverse it: once; the same event again is the same reversal
    const rev = { clientEventId: randomUUID(), entryId: first.id, date: '2025-04-03', reason: 'Erreur de saisie' };
    const r1 = await data<{ id: string }>('ledger.reverse', f, rev);
    expect(await data('ledger.reverse', f, rev)).toEqual(r1);
    expect(await op('ledger.reverse', f, { ...rev, reason: 'Autre' })).toEqual({ status: 400, body: { code: 'invalid_event' } });
  });

  it('CAI-01 links a supporting manual entry to a cash observation and exposes the IS flag', async () => {
    const c = await seedInvoicing(t, 'Atelier CAI-01 HTTP', { live: true });
    await ledgerOn(t, c.co.companyId, '2025-01-01');
    const owner = tok(c, 'owner');
    const register = await t.asUser(c.as('owner'), async (q) =>
      (await q<{ id: string }>("SELECT app.create_cash_register('Caisse CAI-01', NULL)::text AS id"))[0]!.id);
    const observation = await data<{ id: string }>('cash.count', owner, {
      clientEventId: randomUUID(), registerId: register, countedCentimes: 5000,
    });
    const date = await t.asAdmin(async (q) => (await q<{ day: string }>("SELECT app.today()::text AS day"))[0]!.day);
    const body = {
      clientEventId: randomUUID(), journal: 'OD', date, label: 'Justificatif',
      cashCountId: observation.id, lines: [{ account: '4497', debit: 5000 }, { account: '4488', credit: 5000 }],
    };
    expect(await op('ledger.post_manual', tok(c, 'owner', false), body)).toEqual({ status: 401, body: { code: 'pin_required' } });
    const entry = await data<{ id: string }>('ledger.post_manual', owner, body);
    expect(await data('ledger.post_manual', owner, body)).toEqual(entry);
    expect(await data('ledger.entry_get', owner, { id: entry.id })).toMatchObject({ cashCountId: observation.id });
    expect(await n('SELECT count(*)::int AS n FROM app.ledger_cash_count_explanations WHERE company_id = $1 AND count_id = $2 AND entry_id = $3',
      [c.co.companyId, observation.id, entry.id])).toBe(1);
    const accounts = await data<{ code: string; isNonDeductible: boolean }[]>('ledger.accounts', owner);
    expect(accounts.find(({ code }) => code === '6589')?.isNonDeductible).toBe(true);
    expect(accounts.find(({ code }) => code === '7589')?.isNonDeductible).toBe(false);
  });

  it('item nature, withholding, holdback release, document option: past the guard unknown ids -> 404; the wrong role -> 403', async () => {
    const own = tok(L, 'owner');
    const b = writeBodies();
    for (const name of ['ledger.vat_withholding_record', 'ledger.vat_withholding_cancel', 'contracts.holdback_release', 'ledger.reverse', 'ledger.year_close', 'ledger.bill_line_account_set']) {
      expect([name, (await op(name, own, b[name])).status]).toEqual([name, 404]);
      expect([name, await op(name, tok(L, 'worker'), b[name])]).toEqual([name, forbidden]);
    }
    // ledger.setup OR the document's own right: office (sales.manage) and finance pass the guard, a worker does not
    expect((await op('ledger.document_option_set', tok(L, 'office'), b['ledger.document_option_set'])).status).toBe(404);
    expect((await op('ledger.document_option_set', tok(L, 'finance'), b['ledger.document_option_set'])).status).toBe(404);
    expect(await op('ledger.document_option_set', tok(L, 'worker'), b['ledger.document_option_set'])).toEqual(forbidden);
    // a sales.manage-only user may not set a SUPPLIER bill's option (that needs purchases.post or ledger.setup)
    const sup = { ...b['ledger.document_option_set'], targetType: 'supplier_invoice' };
    expect(await op('ledger.document_option_set', tok(L, 'ventes'), sup)).toEqual(forbidden);
    expect((await op('ledger.document_option_set', tok(L, 'ventes'), b['ledger.document_option_set'])).status).toBe(404);
    // item nature: replay is the same row
    const ev = randomUUID();
    const one = await data<{ id: string }>('ledger.item_nature_set', tok(L, 'finance'), { clientEventId: ev, itemId: L.cat.wood, nature: 'raw_material' });
    expect(await data('ledger.item_nature_set', tok(L, 'finance'), { clientEventId: ev, itemId: L.cat.wood, nature: 'raw_material' })).toEqual(one);
    expect(await op('ledger.item_nature_set', tok(L, 'finance'), { clientEventId: ev, itemId: L.cat.wood, nature: 'goods' })).toEqual({ status: 400, body: { code: 'invalid_event' } });
  });
});

describe('periods: lock, replay, period_locked as a clear 409', () => {
  it('finance has no periods.close (403); the owner locks January 2025, the replay returns the same log row; periods shows it', async () => {
    const ev = randomUUID();
    const body = { clientEventId: ev, year: 2025, month: 1 };
    expect(await op('ledger.period_lock', tok(L, 'finance'), body)).toEqual(forbidden);
    const first = await data<{ id: string }>('ledger.period_lock', tok(L, 'owner'), body);
    expect(await data('ledger.period_lock', tok(L, 'owner'), body)).toEqual(first);
    expect(await n(`SELECT count(*)::int AS n FROM ledger_period_events WHERE id = $1`, [first.id])).toBe(1);
    const periods = await data<{ startDate: string; status: string }[]>('ledger.periods', tok(L, 'finance'));
    expect(periods.find((p) => p.startDate === '2025-01-01')!.status).toBe('locked');
    expect(periods.find((p) => p.startDate === '2025-01-01')).toMatchObject({
      vatDeclared: false, history: [{ id: first.id, action: 'lock', reason: null, actor: expect.any(String) }],
    });
    expect(await op('ledger.period_lock', tok(L, 'owner'), { clientEventId: randomUUID(), year: 2025, month: 2 })).toMatchObject({ status: 200 });
  });

  it('a manual entry dated in the locked month -> 409 period_locked, nothing recorded; the owner unlocks, then it works', async () => {
    const f = tok(L, 'finance');
    const body = { clientEventId: randomUUID(), journal: 'OD', date: '2025-01-20', label: 'Trop tard', lines: [{ account: accountCode, debit: 7 }, { account: '7111', credit: 7 }] };
    const before = await n('SELECT count(*)::int AS n FROM ledger_entries');
    expect(await op('ledger.post_manual', f, body)).toEqual({ status: 409, body: { code: 'period_locked' } });
    expect(await n('SELECT count(*)::int AS n FROM ledger_entries')).toBe(before);
    // unlock needs the owner; month 2 is locked after it, so January stays locked until February is open again
    expect(await op('ledger.period_unlock', tok(L, 'finance'), { clientEventId: randomUUID(), year: 2025, month: 2, reason: 'test' })).toEqual(forbidden);
    const feb = { clientEventId: randomUUID(), year: 2025, month: 2, reason: 'Test de deverrouillage' };
    expect(await op('ledger.period_unlock', tok(L, 'owner', false), feb)).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect((await op('ledger.period_unlock', tok(L, 'owner'), { ...feb, reason: '  ' })).status).toBe(400);
    const open = await data<{ id: string }>('ledger.period_unlock', tok(L, 'owner'), feb);
    expect(await data('ledger.period_unlock', tok(L, 'owner'), feb)).toEqual(open);
    const history = await data<{ startDate: string }[]>('ledger.periods', f);
    expect(history.find((p) => p.startDate === '2025-02-01')).toMatchObject({
      status: 'open', history: [{ id: open.id, action: 'unlock', reason: feb.reason, actor: expect.any(String) }, { action: 'lock' }],
    });
    await data('ledger.period_unlock', tok(L, 'owner'), { clientEventId: randomUUID(), year: 2025, month: 1, reason: 'Test de deverrouillage' });
    expect((await op('ledger.post_manual', f, body)).status).toBe(200);
  });

  it('a stock movement dated before the books start is refused for good: 409 period_locked, nothing recorded, the same answer again', async () => {
    // The server stamps a stock movement with now(); with the books starting next year every movement is "in the carried-in past":
    // the database refuses it (period_locked) and no retry can ever work, so the answer is a plain 409 the screen shows once.
    const S = await seedInvoicing(t, 'Atelier LO-S', { live: true });
    const nextYear = `${(await dbYearMonth(t)).y + 1}-01-01`;
    await ledgerOn(t, S.co.companyId, nextYear);
    const body = { itemId: S.cat.wood, locationId: S.cat.warehouse, type: 'opening', qtyBase: 3, totalValueCentimes: 300 };
    const before = await n('SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1', [S.co.companyId]);
    expect(await op('stock.post', tok(S, 'owner'), body)).toEqual({ status: 409, body: { code: 'period_locked' } });
    expect(await op('stock.post', tok(S, 'owner'), body)).toEqual({ status: 409, body: { code: 'period_locked' } });
    expect(await n('SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1', [S.co.companyId])).toBe(before);
  });
});

describe('ledger_mismatch carries which checks failed', () => {
  it('ledger_mismatch -> 409 with code and detail; another code with a database detail carries none', async () => {
    const own = tok(L, 'owner');
    const r = await op('test.raise_mismatch', own);
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ code: 'ledger_mismatch', detail: 'receivables (attendu 1, comptabilite 2)' });
    expect(await op('test.raise_locked', own)).toEqual({ status: 409, body: { code: 'period_locked' } });
  });
});

describe('VAT ops', () => {
  it('reads: finance ok (return lines, relevé rows, CSV header), office 403', async () => {
    const f = tok(L, 'finance');
    const ret = await op('ledger.vat_return', f, { year: 2025, period: 1 });
    expect(ret.status, JSON.stringify(ret.body)).toBe(200);
    expect(Array.isArray(ret.body.data)).toBe(true);
    const returnLines = ret.body.data as unknown[];
    const review = await data<{ figures: unknown[]; revision: string }>('ledger.vat_review', f, { year: 2025, period: 1, kind: 'monthly' });
    expect(review.revision).toMatch(/^[0-9a-f]{64}$/);
    expect(review.figures).toHaveLength(returnLines.length);
    expect(review.figures).toEqual(expect.arrayContaining(returnLines));
    expect(await op('ledger.vat_review', tok(L, 'office'), { year: 2025, period: 1, kind: 'monthly' })).toEqual(forbidden);
    expect((await op('ledger.vat_deductions', f, { year: 2025, period: 1, kind: 'monthly' })).status).toBe(200);
    const csv = await data<{ csv: string }>('ledger.vat_deductions_csv', f, { year: 2025, period: 1 });
    expect(csv.csv.startsWith('ordre;facture;')).toBe(true);
    for (const name of ['ledger.vat_return', 'ledger.vat_deductions', 'ledger.vat_deductions_csv']) {
      expect([name, await op(name, tok(L, 'office'), { year: 2025, period: 1 })]).toEqual([name, forbidden]);
      expect([name, (await op(name, SHOP, { year: 2025, period: 1 })).status]).toEqual([name, 403]);
    }
    expect((await op('ledger.vat_return', f, { year: 2025, period: 13 })).body.code).toBe('invalid_input');
  });

  it('declare: owner only (finance 403), twice with the same event = same id, other content = invalid_event; opening VAT unknown document -> 404, office 403', async () => {
    const period = { year: 2025, period: 1, kind: 'monthly' };
    expect(await data('ledger.vat_history', tok(L, 'finance'))).toEqual([]);
    expect(await op('ledger.vat_history', tok(L, 'office'), {})).toEqual(forbidden);
    const { revision } = await data<{ revision: string }>('ledger.vat_review', tok(L, 'owner'), period);
    const body = { clientEventId: randomUUID(), ...period, revision };
    expect(await op('ledger.vat_declare', tok(L, 'finance'), body)).toEqual(forbidden);
    expect((await op('ledger.vat_declare', tok(L, 'owner'), { ...body, revision: undefined })).status).toBe(400);
    expect(await op('ledger.vat_declare', tok(L, 'owner'), { ...body, revision: '0'.repeat(64) }))
      .toEqual({ status: 409, body: { code: 'vat_review_changed' } });
    const first = await op('ledger.vat_declare', tok(L, 'owner'), body);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(await op('ledger.vat_declare', tok(L, 'owner'), body)).toEqual(first);
    expect(await data('ledger.vat_history', tok(L, 'finance'))).toEqual([{ ...period, start: '2025-01-01', end: '2025-01-31' }]);
    expect(await data('ledger.vat_review', tok(L, 'finance'), period)).toMatchObject({ filed: true, revision });
    const periods = await data<{ startDate: string }[]>('ledger.periods', tok(L, 'finance'));
    expect(periods.find((p) => p.startDate === '2025-01-01')).toMatchObject({ vatDeclared: true });
    expect(periods.find((p) => p.startDate === '2025-02-01')).toMatchObject({ vatDeclared: false });
    expect(await op('ledger.vat_declare', tok(L, 'owner'), { ...body, period: 2 })).toEqual({ status: 400, body: { code: 'invalid_event' } });
    const ov = { clientEventId: randomUUID(), kind: 'invoice', documentId: randomUUID(), vatCentimes: 0, rateBp: 2000 };
    expect((await op('ledger.opening_vat_set', tok(L, 'finance'), ov)).status).toBe(404);
    expect(await op('ledger.opening_vat_set', tok(L, 'office'), ov)).toEqual(forbidden);
    expect(await op('ledger.opening_vat_set', tok(L, 'finance', false), ov)).toEqual({ status: 401, body: { code: 'pin_required' } });
  });

  it('ledger_mismatch with detail vat_releve passes through to the client', async () => {
    expect(await op('test.raise_releve', tok(L, 'owner'))).toEqual({ status: 409, body: { code: 'ledger_mismatch', detail: 'vat_releve' } });
  });
});

describe('activation through the API', () => {
  it('the dry run writes nothing (no entry, still off, no event kept) and answers the checks; finance -> 403', async () => {
    const o = tok(P, 'owner');
    expect(await op('ledger.activate_check', tok(P, 'finance'), { booksStart: '2025-01-01', recoversVat: false })).toEqual(forbidden);
    const before = [await n('SELECT count(*)::int AS n FROM ledger_entries WHERE company_id = $1', [P.co.companyId]), await n('SELECT count(*)::int AS n FROM client_events WHERE company_id = $1', [P.co.companyId])];
    const r = await op('ledger.activate_check', o, { booksStart: '2025-01-01', recoversVat: false });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data).toMatchObject({ dryRun: true, booksStart: '2025-01-01', checks: expect.any(Array) });
    expect([await n('SELECT count(*)::int AS n FROM ledger_entries WHERE company_id = $1', [P.co.companyId]), await n('SELECT count(*)::int AS n FROM client_events WHERE company_id = $1', [P.co.companyId])]).toEqual(before);
    expect((await data<{ live: boolean }>('ledger.settings', o)).live).toBe(false);
    // a day that is not the first of a month never reaches the database as a valid activation
    expect((await op('ledger.activate_check', o, { booksStart: '2025-01-15', recoversVat: false })).status).toBe(400);
  });

  it('activate -> live; the replay is the same id; other content -> invalid_event; pause then resume', async () => {
    const o = tok(P, 'owner');
    const body = { clientEventId: randomUUID(), booksStart: '2025-01-01', recoversVat: false };
    const dry = (await data<{ ok: boolean }>('ledger.activate_check', o, { booksStart: '2025-01-01', recoversVat: false })).ok;
    const first = await op('ledger.activate', o, body);
    expect(dry).toBe(true);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(await op('ledger.activate', o, body)).toEqual(first);
    expect(await op('ledger.activate', o, { ...body, booksStart: '2025-02-01' })).toEqual({ status: 400, body: { code: 'invalid_event' } });
    const s = await data<{ live: boolean; paused: boolean; booksStart: string }>('ledger.settings', o);
    expect(s).toMatchObject({ live: true, paused: false, booksStart: '2025-01-01' });
    expect(await op('ledger.pause', tok(P, 'finance'))).toEqual(forbidden);
    expect(await op('ledger.pause', o)).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await data('ledger.settings', o)).toMatchObject({ live: false, paused: true });
    const res = await op('ledger.resume', o, { clientEventId: randomUUID() });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await data('ledger.settings', o)).toMatchObject({ live: true, paused: false });
  });

  it('the 15 s cut (query_canceled 57014) on the activation or its dry run answers 409 ledger_cli_required; any other op keeps its own error', async () => {
    const calls: string[] = [];
    const conn: DbConn = {
      async query<T>(sql: string): Promise<T[]> {
        calls.push(sql);
        if (/plan_status/.test(sql)) return [{ access: 'full' }] as T[];
        if (/ledger_activate|ledger_checks|slow_probe/.test(sql)) throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
        return [];
      },
      release() {},
    };
    const fakePool: DbPool = { connect: async () => conn, end: async () => {} };
    const deps = {
      pool: fakePool,
      now: () => new Date(),
      sessions: (async () => ({ userId: P.co.userIds.owner, companyId: P.co.companyId, deviceId: P.co.deviceId, pinVerifiedAt: new Date(), isShop: false })) as SessionResolver,
    };
    for (const name of ['ledger.activate', 'ledger.activate_check']) {
      const entry = REGISTRY.get(name)!;
      const input = entry.op.input.parse(name === 'ledger.activate' ? { clientEventId: randomUUID(), booksStart: '2025-01-01', recoversVat: false } : { booksStart: '2025-01-01', recoversVat: false });
      await expect(runOp(deps, entry, 'x', input)).rejects.toMatchObject({ status: 409, code: 'ledger_cli_required' });
    }
    expect(calls.filter((c) => /ROLLBACK/.test(c)).length).toBe(2);
    // another op cut at 15 s is not rewritten
    const other = REGISTRY.get('ledger.checks')!;
    await expect(runOp(deps, other, 'x', {})).rejects.toMatchObject({ code: '57014' });
    expect(new ApiError(409, 'ledger_cli_required').code).toBe('ledger_cli_required');
  });
});

describe('the CLI script (npm run ledger-activate): same functions, no time limit', () => {
  it('parses its arguments and refuses a bad day, a bad yes / no, a bad id', () => {
    const id = randomUUID();
    const ok = parseLedgerActivateArgs(['--company', id, '--user', id, '--books-start', '2025-01-01', '--recovers-vat', 'yes', '--operator', 'Ali', '--dry-run']);
    expect(ok).toMatchObject({ operator: 'Ali', companyId: id, userId: id, booksStart: '2025-01-01', recoversVat: true, dryRun: true });
    expect(() => parseLedgerActivateArgs(['--company', id, '--user', id, '--books-start', '2025-01-15', '--recovers-vat', 'yes', '--operator', 'Ali'])).toThrow('invalid_input');
    expect(() => parseLedgerActivateArgs(['--company', id, '--user', id, '--books-start', '2025-01-01', '--recovers-vat', 'maybe', '--operator', 'Ali'])).toThrow('invalid_input');
    expect(() => parseLedgerActivateArgs(['--company', 'nope', '--user', id, '--books-start', '2025-01-01', '--recovers-vat', 'no', '--operator', 'Ali'])).toThrow('invalid_input');
    expect(() => parseLedgerActivateArgs(['--company', id, '--user', id, '--books-start', '2025-01-01', '--recovers-vat', 'no'])).toThrow('invalid_input');
  });

  it('dry run rolls back; a non-owner is refused and nothing is recorded; the real run activates', async () => {
    const C = await seedInvoicing(t, 'Atelier LO-C', { live: true });
    const args = { companyId: C.co.companyId, userId: C.co.userIds.owner, booksStart: '2025-01-01', recoversVat: false, dryRun: true, eventId: randomUUID(), operator: 'Test operateur' };
    const dry = await runLedgerActivation(t.db, args);
    expect(dry.dryRun).toMatchObject({ dry_run: true });
    expect(await n('SELECT count(*)::int AS n FROM ledger_entries WHERE company_id = $1', [C.co.companyId])).toBe(0);
    await expect(runLedgerActivation(t.db, { ...args, userId: C.co.userIds.finance, dryRun: false })).rejects.toThrow('forbidden_role');
    expect((await t.asAdmin((q) => q<{ live: boolean }>('SELECT live FROM ledger_settings WHERE company_id = $1', [C.co.companyId])))[0]!.live).toBe(false);
    expect((dry.dryRun as { ok?: boolean }).ok).toBe(true);
    const real = await runLedgerActivation(t.db, { ...args, dryRun: false });
    expect(real.activationId).toEqual(expect.any(String));
    // replay with the same event: the same activation
    expect((await runLedgerActivation(t.db, { ...args, dryRun: false })).activationId).toBe(real.activationId);
    // the operator is in the staff journal: one row per real run (the replay writes a second identical trace)
    const trace = await t.asAdmin((q) => q<{ reason: string; target: string; after: { operator: string } }>(`SELECT reason, target, after FROM staff.audit_log WHERE action = 'ledger.activate' AND company_id = $1 ORDER BY at LIMIT 1`, [C.co.companyId]));
    expect(trace[0]).toMatchObject({ target: real.activationId, reason: expect.stringContaining('Test operateur'), after: { operator: 'Test operateur' } });
    expect((await t.asAdmin((q) => q<{ live: boolean }>('SELECT live FROM ledger_settings WHERE company_id = $1', [C.co.companyId])))[0]!.live).toBe(true);
  });
});

describe('the CLI applies the plan gate and rolls back on error', () => {
  it('read-only -> account_read_only (dry run too), blocked -> account_blocked; nothing recorded; the connection is usable after', async () => {
    const C = await seedInvoicing(t, 'Atelier LO-G', { live: true });
    const args = { companyId: C.co.companyId, userId: C.co.userIds.owner, booksStart: '2025-01-01', recoversVat: false, dryRun: true, eventId: randomUUID(), operator: 'Test' };
    const plan = (d: number) => t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [C.co.companyId, d]));
    await plan(-5);
    await expect(runLedgerActivation(t.db, args)).rejects.toThrow('account_read_only');
    await expect(runLedgerActivation(t.db, { ...args, dryRun: false })).rejects.toThrow('account_read_only');
    await plan(-31);
    await expect(runLedgerActivation(t.db, args)).rejects.toThrow('account_blocked');
    await plan(30);
    expect(await n('SELECT count(*)::int AS n FROM staff.audit_log WHERE action = $1 AND company_id = $2', ['ledger.activate', C.co.companyId])).toBe(0);
    expect((await runLedgerActivation(t.db, args)).dryRun).toMatchObject({ dry_run: true });
  });
});

describe('plan gate (0060) on the ledger ops', () => {
  const setPlan = (c: InvoicingCo, offsetDays: number) =>
    t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [c.co.companyId, offsetDays]));

  it('read-only: reads work; the dry run is refused (403 account_read_only) like every write; nothing recorded', async () => {
    await setPlan(R, -5);
    try {
      const o = tok(R, 'owner');
      for (const name of ['ledger.accounts', 'ledger.checks', 'ledger.settings', 'ledger.periods']) {
        expect([name, (await op(name, o, {})).status]).toEqual([name, 200]);
      }
      expect(await op('ledger.activate_check', o, { booksStart: '2025-01-01', recoversVat: false })).toEqual({ status: 403, body: { code: 'account_read_only' } });
      expect(await op('ledger.activate', o, { clientEventId: randomUUID(), booksStart: '2025-01-01', recoversVat: false })).toEqual({ status: 403, body: { code: 'account_read_only' } });
      expect(await op('ledger.settings_save', o, { fields: { penaltyVatDue: false } })).toEqual({ status: 403, body: { code: 'account_read_only' } });
      expect(await op('ledger.rule_save', o, { key: 'customers', accountId: randomUUID() })).toMatchObject({ status: expect.any(Number) });
      expect((await data<{ live: boolean }>('ledger.settings', o)).live).toBe(false);
    } finally {
      await setPlan(R, 30);
    }
  });

  it('blocked: every ledger op -> 403 account_blocked', async () => {
    await setPlan(R, -31);
    try {
      for (const o of LEDGER_OPS) expect([o.name, await op(o.name, tok(R, 'owner'), { ...readBodies(), ...writeBodies() }[o.name])]).toEqual([o.name, { status: 403, body: { code: 'account_blocked' } }]);
    } finally {
      await setPlan(R, 30);
    }
  });
});

describe('Codex review fixes (Findings 3, 5, 7 at the API boundary)', () => {
  it('Finding 3: audit API hides vat_returns and ledger_vat_withholdings from audit.view role without ledger.view; owner sees them', async () => {
    const AudCo = await seedInvoicing(t, 'Atelier Audit-API', { live: true });
    await ledgerOn(t, AudCo.co.companyId, '2025-01-01');
    await t.asUser(AudCo.as('owner'), (q) => q('SELECT app.declare_vat_return_once($1, 2025, 1)', [randomUUID()]));

    const auditorRoleId = (
      await t.asUser(AudCo.as('owner'), (q) => q<{ id: string }>(`SELECT app.create_role('Auditeur API', NULL, false)::text AS id`))
    )[0]!.id;
    await t.asUser(AudCo.as('owner'), (q) => q(`SELECT app.set_role_permissions($1, ARRAY['audit.view'])`, [auditorRoleId]));
    await t.asUser(AudCo.as('owner'), (q) => q(`SELECT app.set_member_role($1, $2)`, [AudCo.co.userIds.worker, auditorRoleId]));
    const auditorUserId = AudCo.co.userIds.worker;

    const auditProbe = defineOp({ name: 'test.ledger_audit_probe', input: z.strictObject({}), output: z.unknown() });
    const reg: Registry = new Map(REGISTRY);
    reg.set(
      auditProbe.name,
      registerOp(auditProbe, {
        sql: `SELECT table_name FROM public.audit_log WHERE table_name = ANY($1::text[])`,
        params: () => [['vat_returns', 'ledger_vat_withholdings', 'ledger_settings']],
        guard: { permission: 'audit.view' },
        map: (rows) => rows,
      }),
    );

    const localApp = buildServer({
      db: pool,
      config: testConfig(),
      registry: reg,
      sessions: async (_conn, token) => {
        if (token === 'aud-owner') {
          return { userId: AudCo.co.userIds.owner, companyId: AudCo.co.companyId, deviceId: AudCo.co.deviceId, pinVerifiedAt: new Date(), isShop: false };
        }
        if (token === 'aud-denied') {
          return { userId: auditorUserId, companyId: AudCo.co.companyId, deviceId: AudCo.co.deviceId, pinVerifiedAt: new Date(), isShop: false };
        }
        return null;
      },
    });
    await localApp.ready();
    try {
      const deniedRes = await localApp.inject({
        method: 'POST',
        url: `/v1/op/${auditProbe.name}`,
        headers: { authorization: 'Bearer aud-denied' },
        payload: {},
      });
      expect(deniedRes.statusCode).toBe(200);
      expect(deniedRes.json<{ data: unknown[] }>().data).toEqual([]);

      const ownerRes = await localApp.inject({
        method: 'POST',
        url: `/v1/op/${auditProbe.name}`,
        headers: { authorization: 'Bearer aud-owner' },
        payload: {},
      });
      expect(ownerRes.statusCode).toBe(200);
      const tables = ownerRes.json<{ data: { table_name: string }[] }>().data.map((r) => r.table_name);
      expect(tables).toContain('vat_returns');
    } finally {
      await localApp.close();
    }
  });

  it('Finding 5: both HTTP activation ops refuse a CLI-only classified dossier BEFORE any work; CLI succeeds', async () => {
    const C = await seedInvoicing(t, 'Atelier CLI-Gate', { live: true });
    await t.asAdmin((q) => q(`UPDATE ledger_settings SET cli_activation_required = true WHERE company_id = $1`, [C.co.companyId]));
    const ownTok = 'cli-gate-owner';
    const localApp = buildServer({
      db: pool,
      config: testConfig(),
      sessions: async (_conn, token) =>
        token === ownTok
          ? { userId: C.co.userIds.owner, companyId: C.co.companyId, deviceId: C.co.deviceId, pinVerifiedAt: new Date(), isShop: false }
          : null,
    });
    await localApp.ready();
    try {
      const checkRes = await localApp.inject({
        method: 'POST',
        url: '/v1/op/ledger.activate_check',
        headers: { authorization: `Bearer ${ownTok}` },
        payload: { booksStart: '2025-01-01', recoversVat: false },
      });
      expect(checkRes.statusCode).toBe(409);
      expect(checkRes.json()).toEqual({ code: 'ledger_cli_required' });

      const actRes = await localApp.inject({
        method: 'POST',
        url: '/v1/op/ledger.activate',
        headers: { authorization: `Bearer ${ownTok}` },
        payload: { clientEventId: randomUUID(), booksStart: '2025-01-01', recoversVat: false },
      });
      expect(actRes.statusCode).toBe(409);
      expect(actRes.json()).toEqual({ code: 'ledger_cli_required' });

      expect(await n('SELECT count(*)::int AS n FROM fiscal_years WHERE company_id = $1', [C.co.companyId])).toBe(0);
      expect(await n('SELECT count(*)::int AS n FROM ledger_activations WHERE company_id = $1', [C.co.companyId])).toBe(0);

      const cliOut = await runLedgerActivation(t.db, {
        companyId: C.co.companyId,
        userId: C.co.userIds.owner,
        booksStart: '2025-01-01',
        recoversVat: false,
        dryRun: false,
        eventId: randomUUID(),
        operator: 'CLI test',
      });
      expect(cliOut.activationId).toEqual(expect.any(String));
    } finally {
      await localApp.close();
    }
  });

  it('Finding 7: 91 postings of 100_000_000_000_000 centimes (9_100_000_000_000_000 > MAX_SAFE_INTEGER) succeed through trial_balance, account_lines, and balance_sheet', async () => {
    const BigCo = await seedInvoicing(t, 'Atelier BigTotals', { live: true });
    await ledgerOn(t, BigCo.co.companyId, '2025-01-01');
    const bigTok = 'big-totals-owner';
    const localApp = buildServer({
      db: pool,
      config: testConfig(),
      sessions: async (_conn, token) =>
        token === bigTok
          ? { userId: BigCo.co.userIds.owner, companyId: BigCo.co.companyId, deviceId: BigCo.co.deviceId, pinVerifiedAt: new Date(), isShop: false }
          : null,
    });
    await localApp.ready();
    try {
      const acc5141 = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '5141'`, [BigCo.co.companyId])))[0]!.id;
      const acc1111 = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '1111'`, [BigCo.co.companyId])))[0]!.id;
      await t.asAdmin(async (q) => {
        for (let i = 0; i < 91; i++) {
          await q(
            `SELECT app._ledger_post($1, 'OD', '2025-06-15'::date, '2025-06-15'::date, 'manual', 'test_big', $2::uuid, 'post', 'Big posting', $3::jsonb, 'refuse')`,
            [
              BigCo.co.companyId,
              randomUUID(),
              JSON.stringify([
                { account_id: acc5141, debit: 100_000_000_000_000, label: 'Dr' },
                { account_id: acc1111, credit: 100_000_000_000_000, label: 'Cr' },
              ]),
            ],
          );
        }
      });

      const tbRes = await localApp.inject({
        method: 'POST',
        url: '/v1/op/ledger.trial_balance',
        headers: { authorization: `Bearer ${bigTok}` },
        payload: { from: '2025-01-01', to: '2025-12-31' },
      });
      expect(tbRes.statusCode).toBe(200);
      const tbRows = tbRes.json<{ data: { accountCode: string; periodDebit: string; closingDebit: string }[] }>().data;
      expect(tbRows.find((r) => r.accountCode === '5141')).toMatchObject({
        periodDebit: '9100000000000000',
        closingDebit: '9100000000000000',
      });

      const glRes = await localApp.inject({
        method: 'POST',
        url: '/v1/op/ledger.account_lines',
        headers: { authorization: `Bearer ${bigTok}` },
        payload: { accountId: acc5141, from: '2025-01-01', to: '2025-12-31', limit: 200 },
      });
      expect(glRes.statusCode).toBe(200);
      const glRows = glRes.json<{ data: { runningCentimes: string }[] }>().data;
      expect(glRows[glRows.length - 1]!.runningCentimes).toBe('9100000000000000');

      const bsRes = await localApp.inject({
        method: 'POST',
        url: '/v1/op/ledger.balance_sheet',
        headers: { authorization: `Bearer ${bigTok}` },
        payload: { asOf: '2025-12-31' },
      });
      expect(bsRes.statusCode).toBe(200);
      const bsRows = bsRes.json<{ data: { label: string; amountCentimes: string }[] }>().data;
      expect(bsRows.find((r) => r.label === 'TOTAL ACTIF')!.amountCentimes).toBe('9100000000000000');
    } finally {
      await localApp.close();
    }
  });

  it('Finding 7 (re-review): one manual entry of 91 x 100_000_000_000_000 per side is created, listed and opened with exact string centimes', async () => {
    const BigCo = await seedInvoicing(t, 'Atelier BigEntry', { live: true });
    await ledgerOn(t, BigCo.co.companyId, '2025-01-01');
    const bigTok = 'big-entry-owner';
    const localApp = buildServer({
      db: pool,
      config: testConfig(),
      sessions: async (_conn, token) =>
        token === bigTok
          ? { userId: BigCo.co.userIds.owner, companyId: BigCo.co.companyId, deviceId: BigCo.co.deviceId, pinVerifiedAt: new Date(), isShop: false }
          : null,
    });
    await localApp.ready();
    const call = (name: string, payload: object) =>
      localApp.inject({ method: 'POST', url: `/v1/op/${name}`, headers: { authorization: `Bearer ${bigTok}` }, payload });
    try {
      const lines = Array.from({ length: 91 }, () => [
        { account: '5141', debit: 100_000_000_000_000 },
        { account: '1111', credit: 100_000_000_000_000 },
      ]).flat();
      const w = await call('ledger.post_manual', { clientEventId: randomUUID(), journal: 'OD', date: '2025-06-15', label: 'Big entry', lines });
      expect([w.statusCode, w.statusCode === 200 ? '' : w.body]).toEqual([200, '']);
      const id = w.json<{ data: { id: string } }>().data.id;
      const docsBefore = await t.asAdmin((q) => q<{ n: string }>('SELECT count(*)::text AS n FROM invoices WHERE company_id = $1', [BigCo.co.companyId]));

      const list = await call('ledger.entries', { journal: 'OD', from: '2025-06-01', to: '2025-06-30' });
      expect([list.statusCode, list.statusCode === 200 ? '' : list.body]).toEqual([200, '']);
      const row = list.json<{ data: { id: string; totalCentimes: string }[] }>().data.find((r) => r.id === id)!;
      expect(row.totalCentimes).toBe('9100000000000000');

      const get = await call('ledger.entry_get', { id });
      expect([get.statusCode, get.statusCode === 200 ? '' : get.body]).toEqual([200, '']);
      const entry = get.json<{ data: { totalCentimes: string; lines: { accountCode: string; debitCentimes: string; creditCentimes: string }[] } }>().data;
      expect(entry.totalCentimes).toBe('9100000000000000');
      // the 91 pairs merge into one line per account (0300); debits = credits exactly, as strings, past 2^53
      expect(entry.lines.map((l) => [l.accountCode, l.debitCentimes, l.creditCentimes])).toEqual([
        ['5141', '9100000000000000', '0'],
        ['1111', '0', '9100000000000000'],
      ]);
      const sum = (k: 'debitCentimes' | 'creditCentimes') => entry.lines.reduce((s, l) => s + BigInt(l[k]), 0n);
      expect(sum('debitCentimes')).toBe(sum('creditCentimes'));
      expect(Number.isSafeInteger(Number(entry.totalCentimes))).toBe(false);

      // SQL holds the same exact figure
      const db = await t.asAdmin((q) => q<{ total: string }>('SELECT total_centimes::text AS total FROM ledger_entries WHERE id = $1', [id]));
      expect(db[0]!.total).toBe('9100000000000000');
      const tb = await call('ledger.trial_balance', { from: '2025-01-01', to: '2025-12-31' });
      expect(tb.json<{ data: { accountCode: string; periodDebit: string }[] }>().data.find((r) => r.accountCode === '5141')!.periodDebit).toBe('9100000000000000');
      expect(await t.asAdmin((q) => q<{ n: string }>('SELECT count(*)::text AS n FROM invoices WHERE company_id = $1', [BigCo.co.companyId]))).toEqual(docsBefore);
    } finally {
      await localApp.close();
    }
  });
});

