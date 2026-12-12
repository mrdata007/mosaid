import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) } : null;
};
const tok = (c: InvoicingCo, role: Role, fresh = true) => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};

async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

const makeRib = (suffix: '1111' | '2222') => suffix === '1111' ? '007780000123456789361111' : '007780000123456789852222';
const filesMasterKey = { id: 'test-k1', key: Buffer.alloc(32, 7) };

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'API Multi Bank A');
  B = await seedInvoicing(t, 'API Multi Bank B');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({ filesMasterKey }), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 300_000);

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('W4-5 API: per-bank ledger sub-accounts, journals, matching, and reports', () => {
  it('routes multi-bank payments, slips, statements, and reports through HTTP ops', async () => {
    const ownerA = tok(A, 'owner');
    const finA = tok(A, 'finance');

    // Add two bank accounts via API (bank_accounts.add).
    const b1 = (await data<{ id: string }>('bank_accounts.add', ownerA, {
      clientEventId: randomUUID(),
      label: 'Attijari Compte 1',
      bankName: 'Attijariwafa bank',
      rib: makeRib('1111'),
    })).id;

    // Activate ledger while having 1 bank -> only 5141 / BQ exist.
    await data('ledger.activate', ownerA, { clientEventId: randomUUID(), booksStart: '2026-01-01', recoversVat: true });
    const legacyPay = (await data<{ id: string }>('payments.record', finA, {
      clientEventId: randomUUID(),
      customerId: A.p.customer,
      method: 'transfer',
      amountCentimes: 10000,
      paidOn: '2026-01-10',
      bankAccountId: b1,
    })).id;
    expect(legacyPay).toBeTruthy();

    const journals1 = await data<{ code: string; bankAccountId: string | null }[]>('ledger.journals', ownerA);
    expect(journals1.some((j) => j.code === 'BQ1')).toBe(false);

    // Add second bank account -> provisions 51411 / BQ1 and 51412 / BQ2.
    const b2 = (await data<{ id: string }>('bank_accounts.add', ownerA, {
      clientEventId: randomUUID(),
      label: 'BMCE Compte 2',
      bankName: 'BMCE Bank',
      rib: makeRib('2222'),
    })).id;

    const journals2 = await data<{ code: string; bankAccountId: string | null }[]>('ledger.journals', ownerA);
    expect(journals2.filter((j) => j.code.startsWith('BQ')).map((j) => ({ code: j.code, bankAccountId: j.bankAccountId }))).toEqual([
      { code: 'BQ', bankAccountId: null },
      { code: 'BQ1', bankAccountId: b1 },
      { code: 'BQ2', bankAccountId: b2 },
    ]);

    const rules = await data<{ key: string; scopeType: string | null; scopeId: string | null; accountCode: string }[]>('ledger.rules', ownerA);
    const bankRules = rules.filter((r) => r.key === 'bank' && r.scopeType === 'bank_account');
    expect(bankRules.map((r) => [r.scopeId, r.accountCode]).sort()).toEqual([
      [b1, '51411'],
      [b2, '51412'],
    ].sort());

    // Record customer transfer on b1 and supplier transfer on b2.
    await data('payments.record', finA, {
      clientEventId: randomUUID(),
      customerId: A.p.customer,
      method: 'transfer',
      amountCentimes: 80000,
      paidOn: '2026-02-05',
      bankAccountId: b1,
    });
    await data('supplier_payments.record', finA, {
      clientEventId: randomUUID(),
      supplierId: A.p.supplier,
      method: 'transfer',
      amountCentimes: 30000,
      paidOn: '2026-02-06',
      bankAccountId: b2,
    });

    const entriesBq1 = await data<{ journal: string; totalCentimes: string }[]>('ledger.entries', ownerA, {
      journal: 'BQ1',
      from: '2026-01-01',
      to: '2026-02-28',
    });
    expect(entriesBq1).toHaveLength(1);
    expect(entriesBq1[0]).toMatchObject({ journal: 'BQ1', totalCentimes: '80000' });

    const entriesBq2 = await data<{ journal: string; totalCentimes: string }[]>('ledger.entries', ownerA, {
      journal: 'BQ2',
      from: '2026-01-01',
      to: '2026-02-28',
    });
    expect(entriesBq2).toHaveLength(1);
    expect(entriesBq2[0]).toMatchObject({ journal: 'BQ2', totalCentimes: '30000' });

    const detail = async (journal: string) => {
      const [row] = await data<{ id: string }[]>('ledger.entries', ownerA, { journal, from: '2026-01-01', to: '2026-02-28' });
      return data('ledger.entry_get', ownerA, { id: row!.id });
    };
    expect(await detail('BQ1')).toMatchObject({ sourceType: 'payment', paymentDirection: 'in' });
    expect(await detail('BQ2')).toMatchObject({ sourceType: 'payment', paymentDirection: 'out' });

    // Import statement on b1 and reconcile.
    const stB1 = (await data<{ id: string }>('bank_statements.grid', ownerA, {
      clientEventId: randomUUID(),
      accountId: b1,
      start: '2026-02-01',
      end: '2026-02-28',
      opening: '0',
      closing: '80000',
      rows: [['2026-02-05', 'Vir client B1', '80000', '80000']],
    })).id;
    const linesSt1 = await data<{ id: string }[]>('bank_statements.lines', ownerA, { statementId: stB1 });
    const props1 = await data<{ kind: string; id: string }[]>('bank_statements.proposals', ownerA, { lineId: linesSt1[0]!.id });
    expect(props1).toHaveLength(1);
    await data('bank_statements.confirm', ownerA, {
      clientEventId: randomUUID(),
      lineId: linesSt1[0]!.id,
      items: [{ kind: 'payment', id: props1[0]!.id, amount: '80000', action: 'link' }],
    });

    // Manual entry on BQ1.
    const manualId = (await data<{ id: string }>('ledger.post_manual', ownerA, {
      clientEventId: randomUUID(),
      journal: 'BQ1',
      date: '2026-02-10',
      label: 'Commission virement',
      lines: [
        { account: '6147', debit: 500 },
        { account: '51411', credit: 500 },
      ],
    })).id;
    expect(manualId).toBeTruthy();

    // Reports: ledger.bank_reconciliation & ledger.bank_lines.
    const rec = await data<{
      live: boolean;
      accounts: { bankAccountId: string | null; accountCode: string; ledgerBalanceCentimes: string; statementBalanceCentimes: string | null }[];
      total: { ledgerBalanceCentimes: string; statementBalanceCentimes: string | null };
    }>('ledger.bank_reconciliation', ownerA, { asOf: '2026-02-28' });
    expect(rec.live).toBe(true);
    // 5141 legacy = 10000, 51411 = 79500 (80000 - 500), 51412 = -30000. Total = 59500.
    expect(rec.total.ledgerBalanceCentimes).toBe('59500');
    expect(rec.total.statementBalanceCentimes).toBe('80000');

    const glB1 = await data<{ accountCode: string; closingBalanceCentimes: string }[]>('ledger.bank_lines', ownerA, {
      bankAccountId: b1,
      from: '2026-01-01',
      to: '2026-02-28',
    });
    expect(glB1.map((l) => l.accountCode)).toEqual(['5141', '51411', '51411']);
    expect(glB1[0]!.closingBalanceCentimes).toBe('89500');

    const glAll = await data<{ closingBalanceCentimes: string }[]>('ledger.bank_lines', ownerA, {
      from: '2026-01-01',
      to: '2026-02-28',
    });
    expect(glAll[0]!.closingBalanceCentimes).toBe('59500');

    // Permission & cross-company checks.
    expect(await call('ledger.bank_reconciliation', tok(A, 'driver'))).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await call('ledger.bank_lines', tok(B, 'owner'), { bankAccountId: b1 })).toEqual({ status: 404, body: { code: 'not_found' } });
  });
});
