// Calculateur screen polish (1448-1449): « Fabriqué » is a flag every reader of the calculation gets (no figure), and the
// métreur's « À chiffrer » becomes one activity in the owner's systray (replay-safe, no pile-up, done -> no longer asked).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { CalcEstimate } from '@erp/contract';
import { seedCompany, seedPartners, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedEstimateFixture, type EstimateFixture } from '../../db/test/fixtures/estimate.js';
import { buildServer } from '../src/server.js';
import { mirrorSessions, poolFor, testConfig } from './helpers.js';
import { lineToPatch, makeCalcClient, type CalcClient } from './calc-helpers.js';

let db: TestDb;
let co: SeededCompany;
let fx: EstimateFixture;
let client: CalcClient;
let app: ReturnType<typeof buildServer>;
let pool: ReturnType<typeof poolFor>;
let customer: string;
const owner = 'polish-owner';
/** The production template role, with calc.use ticked: the métreur (no calc.price). */
const metreur = 'worker';
/** The office template role, without calc.use. */
const stranger = 'office';

beforeAll(async () => {
  db = await createTestDb();
  co = await seedCompany(db, 'Chiffrage polish');
  fx = await seedEstimateFixture(db, co.companyId);
  ({ customer } = await seedPartners(db, co));
  await db.asAdmin(async (q) => {
    await q("UPDATE companies SET prices_include_vat=false, cost_basis='ht' WHERE id=$1", [co.companyId]);
    await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'calc.use') ON CONFLICT DO NOTHING`, [co.companyId, co.roleIds.production]);
  });
  pool = poolFor(db);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(async (_c, token) => {
    const role = token === metreur ? 'production' : token === stranger ? 'office' : 'owner';
    return { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId, isShop: false, pinVerifiedAt: new Date() };
  }) });
  client = makeCalcClient(app);
});
afterAll(async () => { await app?.close(); await pool?.end(); await db?.db.close(); });

async function newCalc(title: string): Promise<CalcEstimate> {
  const id = await client.create(owner, { templateKey: 'libre', customerId: customer, title });
  return client.get(owner, id);
}

it('« Fabriqué »: a line costed from a manufactured product answers manufactured=true, for the owner and for the métreur (no figure)', async () => {
  let e = await newCalc('Portail fabriqué');
  const l = e.lines[0]!;
  await client.save(owner, e, { lines: { upsert: [{ ...lineToPatch(l), kind: 'material', costCategory: 'material', qtyTyped: '2', unit: null }], remove: [e.lines[1]!.id] } });
  e = await client.get(owner, e.id);
  expect(e.lines[0]!.manufactured).toBe(false);
  await client.data('products.apply_calc_cost', owner, { id: e.id, revision: e.revision, lineId: l.id, productId: fx.product });
  const mine = await client.get(owner, e.id);
  expect(mine.lines[0]).toMatchObject({ manufactured: true, costSource: 'factory' });
  const his = await client.get(metreur, e.id);
  expect(his.canPrice).toBe(false);
  expect(his.lines[0]).toMatchObject({ manufactured: true, costSource: null, unitCostCentimes: null, costCentimes: null });
});

it('« À chiffrer »: the métreur sends, the owner gets one activity on the calculation; replay and a second send add none; done -> not asked', async () => {
  const e = await newCalc('Hangar 20 × 40');
  expect((await client.get(metreur, e.id)).priceAsked).toBe(false);
  const event = randomUUID();
  const first = await client.data<{ activityId: string; alreadyAsked: boolean }>('calc.ask_price', metreur, { clientEventId: event, id: e.id, lang: 'fr' });
  expect(first.alreadyAsked).toBe(false);
  // replay: the same answer, nothing new
  expect(await client.data('calc.ask_price', metreur, { clientEventId: event, id: e.id, lang: 'fr' })).toEqual(first);
  // a second send while the first is planned: the planned one
  expect(await client.data('calc.ask_price', metreur, { clientEventId: randomUUID(), id: e.id, lang: 'ar' })).toEqual({ activityId: first.activityId, alreadyAsked: true });
  expect((await client.get(metreur, e.id)).priceAsked).toBe(true);

  const page = await client.data<{ rows: { id: string; recordType: string; recordId: string; recordLabel: string | null; summary: string; typeKey: string }[] }>(
    'activities.mine', owner, {});
  const mineRows = page.rows.filter((r) => r.recordType === 'calc_estimate');
  expect(mineRows).toEqual([expect.objectContaining({ id: first.activityId, recordId: e.id, recordLabel: 'Hangar 20 × 40', summary: 'À chiffrer : Hangar 20 × 40', typeKey: 'todo' })]);
  const summary = await client.data<{ recordType: string; today: number }[]>('activities.my_summary', owner, {});
  expect(summary.find((s) => s.recordType === 'calc_estimate')).toMatchObject({ today: 1 });
  // the métreur's own systray is untouched (the activity is the owner's)
  const his = await client.data<{ rows: { recordType: string }[] }>('activities.mine', metreur, {});
  expect(his.rows.some((r) => r.recordType === 'calc_estimate')).toBe(false);

  await client.data('activities.done', owner, { activityId: first.activityId, feedback: null });
  expect((await client.get(metreur, e.id)).priceAsked).toBe(false);
});

it('« À chiffrer » in Arabic writes the Arabic summary; without calc.use it is refused; an unknown calculation is not found', async () => {
  const e = await newCalc('Abri');
  await client.data('calc.ask_price', metreur, { clientEventId: randomUUID(), id: e.id, lang: 'ar' });
  const page = await client.data<{ rows: { recordId: string; summary: string }[] }>('activities.mine', owner, {});
  expect(page.rows.find((r) => r.recordId === e.id)?.summary).toBe('للتسعير: Abri');
  expect((await client.op('calc.ask_price', stranger, { clientEventId: randomUUID(), id: e.id, lang: 'fr' })).body.code).toBe('forbidden_role');
  expect((await client.op('calc.ask_price', metreur, { clientEventId: randomUUID(), id: randomUUID(), lang: 'fr' })).body.code).toBe('not_found');
});
