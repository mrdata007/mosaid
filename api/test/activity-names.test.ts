// The clock menu and the activity view through the API (1597). What a phone showed on 2026-12-22: "Opportunité" and "Devis" repeated
// without a name, the confirmed quote DV-2026-0086 as "86". And what nobody could see at all: once a public contract had its final
// reception, the to-do the server plans on it (0131) made activities.mine and activities.my_summary answer 500 for that person.
// Which name each record type gets, and who may read it: db/test/activity-names.test.ts. Made-up data only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { createContract, seedContractsCo, type ContractsCo } from '../../db/test/fixtures/contracts.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let c: ContractsCo;
let pool: ReturnType<typeof poolFor>;
let app: ReturnType<typeof buildServer>;

beforeAll(async () => {
  t = await createTestDb();
  c = await seedContractsCo(t, 'BTP Noms');
  pool = poolFor(t);
  const sessions = mirrorSessions(async (_c, token) => ({ userId: c.co.userIds[token as Role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false, pinVerifiedAt: new Date() }));
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

/** The op's data; anything but 200 fails with what the server said. */
async function data<T>(name: string, who: Role, payload: object = {}): Promise<T> {
  const r = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(who), payload });
  if (r.statusCode !== 200) throw new Error(`${name}: ${r.statusCode} ${r.body}`);
  return (r.json() as { data: T }).data;
}
type Mine = { rows: { recordType: string; recordId: string; recordLabel: string | null; summary: string }[]; total: number };
const mine = async (who: Role) => (await data<Mine>('activities.mine', who)).rows;

it('a sent quote shows its printed number, a draft its customer, an opportunity its name', async () => {
  const lines = [{ description: 'Pose', qty: 1, unitPriceCentimes: 1000, vatRateBp: 2000 }];
  const quote = async () => (await data<{ id: string }>('quotes.create', 'ventes', { customerId: c.p.customer, lines })).id;
  const draft = await quote();
  const sent = await quote();
  await data('quotes.send', 'ventes', { quoteId: sent });
  const card = (await data<{ id: string }>('opportunities.create', 'ventes', { clientEventId: randomUUID(), name: 'Portail coulissant' })).id;
  const todo = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM activity_types WHERE company_id = $1 AND key = 'todo'`, [c.co.companyId])))[0]!.id;
  for (const [recordType, recordId] of [['quote', draft], ['quote', sent], ['opportunity', card]])
    await data('activities.plan', 'ventes', { recordType, recordId, activityTypeId: todo, summary: 'Relancer', dueDate: '2026-12-30', assignedUserId: c.co.userIds.ventes, clientEventId: randomUUID() });

  const names = new Map((await mine('ventes')).map((r) => [r.recordId, r.recordLabel]));
  const { displayNumber } = await data<{ displayNumber: string }>('quotes.get', 'ventes', { quoteId: sent });
  expect(displayNumber).toMatch(/^DV-20\d\d-0001$/);
  expect([names.get(sent), names.get(draft), names.get(card)]).toEqual([displayNumber, 'Client 1', 'Portail coulissant']);
});

it('after the final reception of a contract, the clock still answers and names the contract', async () => {
  const before = await mine('ventes');
  const contractId = await createContract(t, c, { number: 'M-044/2026' });
  const caution = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM guarantees WHERE contract_id = $1 AND kind = 'definitive'`, [contractId])))[0]!.id;
  // an active guarantee is what makes the final reception plan « Demander la mainlevée »
  await c.call(c.as('ventes'), 'SELECT app.contract_guarantee_save($1, $2, $3::jsonb)', [contractId, caution, JSON.stringify({ status: 'active', bank: 'Banque', reference: 'CD-1', issued_on: '2026-01-20' })]);
  await c.call(c.as('ventes'), 'SELECT app.service_order_save($1, NULL, $2::jsonb)', [contractId, JSON.stringify({ kind: 'commencement', notified_on: '2026-01-05', effective_on: '2026-01-15' })]);
  for (const [kind, receivedOn] of [['provisoire', '2026-04-20'], ['definitive', '2026-11-01']])
    await data('receptions.save', 'ventes', { clientEventId: randomUUID(), contractId, kind, fields: { receivedOn } });

  const after = await mine('ventes');
  expect(after).toHaveLength(before.length + 1);
  expect(after.find((r) => r.recordId === contractId)).toMatchObject({ recordType: 'public_contract', recordLabel: 'M-044/2026', summary: 'Demander la mainlevée' });
  const summary = await data<{ recordType: string; overdue: number; today: number; planned: number }[]>('activities.my_summary', 'ventes');
  const row = summary.find((s) => s.recordType === 'public_contract')!;
  expect(row.overdue + row.today + row.planned).toBe(1);
});
