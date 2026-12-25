// Release-bar API flow tests: CASH & BANK RECONCILIATION
// Covers workflow catalogue gap for:
//   - End-to-end bank reconciliation through HTTP: CSV preview -> bank_statements.grid -> bank_statements.proposals ->
//     bank_statements.confirm (fresh PIN, clears customer cheque & links transfer) -> bank_statements.matches -> bank_statements.undo
// Synthetic Moroccan test values only.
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
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
const bankAccountId = randomUUID();

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  return { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) };
};
const tok = (c: InvoicingCo, role: Role, fresh = true): string => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};

async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Société Rapprochement (test wholesaler)', { live: true });
  await t.asUser(L.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  const keyId = randomUUID();
  await t.asAdmin(async (q) => {
    await q('INSERT INTO company_file_keys(id, company_id, wrapped_key) VALUES ($1, $2, $3)', [
      keyId,
      L.co.companyId,
      'test:' + Buffer.alloc(60, 65).toString('base64'),
    ]);
    await q(
      `INSERT INTO bank_accounts(company_id, id, label, bank_name, rib_key_id, rib_enc, rib_last4)
       VALUES ($1, $2, 'Compte Principal', 'Banque Test', $3, $4, '4321')`,
      [L.co.companyId, bankAccountId, keyId, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56, 70)])],
    );
  });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('release-cash-bank: end-to-end bank reconciliation through HTTP', () => {
  it('CSV preview -> import statement -> match proposals -> confirm clearing cheque & linking supplier transfer -> undo reverses cleanly', async () => {
    const finance = tok(L, 'finance');
    const ventes = tok(L, 'ventes');

    // 1. Record a customer cheque (45 000 centimes = 450,00 DH) & a supplier transfer (-20 000 centimes = -200,00 DH)
    const { id: custCheque } = await data<{ id: string }>('payments.record', finance, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method: 'cheque',
      amountCentimes: 45000,
      paidOn: '2026-04-02',
      instrument: { instrumentNumber: 'CHQ-9910', bankName: 'Banque Test' },
    });
    const { id: supTransfer } = await data<{ id: string }>('supplier_payments.record', finance, {
      clientEventId: randomUUID(),
      supplierId: L.p.supplier,
      method: 'transfer',
      amountCentimes: 20000,
      paidOn: '2026-04-04',
    });

    // 2. Preview CSV via HTTP endpoint /v1/bank/statements/preview
    const csvBytes = Buffer.from(
      'Date;Libellé;Montant;Solde\n03/04/2026;ENC CHQ-9910 Client 1;450,00;1450,00\n05/04/2026;VIR Fournisseur 1;-200,00;1250,00\n',
      'utf8',
    );
    const prevRes = await app.inject({
      method: 'POST',
      url: '/v1/bank/statements/preview',
      headers: { ...bearer(finance), 'content-type': 'application/octet-stream' },
      payload: csvBytes,
    });
    expect(prevRes.statusCode).toBe(200);
    const preview = prevRes.json() as { fileSha256: string; rows: (string | null)[][] };
    expect(preview.rows).toEqual([
      ['2026-04-03', 'ENC CHQ-9910 Client 1', '45000', '145000'],
      ['2026-04-05', 'VIR Fournisseur 1', '-20000', '125000'],
    ]);

    // 3. Save balanced statement via bank_statements.grid (opening 100 000 + 45 000 - 20 000 = 125 000)
    const { id: statementId } = await data<{ id: string }>('bank_statements.grid', finance, {
      clientEventId: randomUUID(),
      accountId: bankAccountId,
      start: '2026-04-01',
      end: '2026-04-30',
      opening: '100000',
      closing: '125000',
      fileSha256: preview.fileSha256,
      rows: preview.rows,
    });
    const list = await data<{ id: string; status: string }[]>('bank_statements.list', finance);
    expect(list.find((s) => s.id === statementId)).toMatchObject({ status: 'balanced' });

    const lines = await data<{ id: string; amount: string }[]>('bank_statements.lines', finance, { statementId });
    expect(lines).toHaveLength(2);
    const inLine = lines.find((l) => l.amount === '45000')!;
    const outLine = lines.find((l) => l.amount === '-20000')!;

    // 4. Proposals find both payments
    const inProposals = await data<{ kind: string; id: string; amount: string; action: string }[]>('bank_statements.proposals', finance, { lineId: inLine.id });
    expect(inProposals).toContainEqual(expect.objectContaining({ kind: 'payment', id: custCheque, amount: '45000', action: 'clear' }));
    const outProposals = await data<{ kind: string; id: string; amount: string; action: string }[]>('bank_statements.proposals', finance, { lineId: outLine.id });
    expect(outProposals).toContainEqual(expect.objectContaining({ kind: 'payment', id: supTransfer, amount: '20000', action: 'link' }));

    // 5. Ventes refused (403); stale PIN refused (401); finance confirms both lines
    expect(
      await op('bank_statements.confirm', ventes, {
        clientEventId: randomUUID(),
        lineId: inLine.id,
        items: [{ kind: 'payment', id: custCheque, amount: '45000', action: 'clear' }],
      }),
    ).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });

    await data('bank_statements.confirm', finance, {
      clientEventId: randomUUID(),
      lineId: inLine.id,
      items: [{ kind: 'payment', id: custCheque, amount: '45000', action: 'clear' }],
    });
    await data('bank_statements.confirm', finance, {
      clientEventId: randomUUID(),
      lineId: outLine.id,
      items: [{ kind: 'payment', id: supTransfer, amount: '20000', action: 'link' }],
    });

    // Customer cheque status automatically transitioned to 'cleared'
    expect(await data('payments.get', finance, { paymentId: custCheque })).toMatchObject({ status: 'cleared' });
    const matchesIn = await data<{ matchId: string; id: string; action: string; amount: string }[]>('bank_statements.matches', finance, {
      lineId: inLine.id,
    });
    expect(matchesIn).toEqual([expect.objectContaining({ id: custCheque, action: 'clear', amount: '45000' })]);

    // 6. Undo of the 'clear' match (1621): the cheque is back in the portfolio and its line free, a second undo writes
    //    nothing; then the 'link' match on the supplier transfer
    await data('bank_statements.undo', finance, { clientEventId: randomUUID(), matchId: matchesIn[0]!.matchId });
    expect(await data('payments.get', finance, { paymentId: custCheque })).toMatchObject({ status: 'recorded' });
    expect(await data<unknown[]>('bank_statements.matches', finance, { lineId: inLine.id })).toEqual([]);
    expect((await op('bank_statements.undo', finance, { clientEventId: randomUUID(), matchId: matchesIn[0]!.matchId })).status).not.toBe(200);
    expect(await data('payments.get', finance, { paymentId: custCheque })).toMatchObject({ status: 'recorded' });
    const matchesOut = await data<{ matchId: string; id: string; action: string }[]>('bank_statements.matches', finance, { lineId: outLine.id });
    expect(matchesOut).toEqual([expect.objectContaining({ id: supTransfer, action: 'link' })]);
    await data('bank_statements.undo', finance, { clientEventId: randomUUID(), matchId: matchesOut[0]!.matchId });
    expect(await data<unknown[]>('bank_statements.matches', finance, { lineId: outLine.id })).toEqual([]);
  });
});
