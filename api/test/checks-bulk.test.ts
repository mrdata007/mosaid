import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ALL_OPS } from '@erp/contract';
import { SEED_DISPLAY_NAMES } from '../../db/src/seed.js';
import { csvFile, setPermission, startHarness, type Harness } from './fixtures/imports-harness.js';

let h: Harness;
beforeAll(async () => { h = await startHarness(['Atelier vérification', 'Atelier voisin']); });
afterAll(async () => { await h?.close(); });

async function createContact() {
  const { body } = await h.op('customers.create', h.tok(h.A, 'office'), { name: 'Client test L2' });
  const [check] = await h.t.asAdmin(q => q<{ id: string; subject_rev: number }>(
    'SELECT id,subject_rev FROM text_checks WHERE company_id=$1 AND subject_id=$2', [h.A.companyId, (body.data as { id: string }).id]));
  return { checkId: check!.id, expectedRev: check!.subject_rev };
}

it('resolves the requesting colleague in the existing queue under the checker’s real role', async () => {
  const item = await createContact();
  const res = await h.op('checks.waiting', h.tok(h.A, 'checker'), { includePartnerName: true });
  expect(res.status).toBe(200);
  const rows = res.body.data as { id: string; requestedByName: string | null }[];
  expect(rows.find(r => r.id === item.checkId)?.requestedByName).toBe(SEED_DISPLAY_NAMES.office);
});

it('demands a fresh PIN only for a batch and returns contract-validated counts, ids, page and history', async () => {
  const item = await createContact();
  const fresh = h.tok(h.A, 'checker');
  const cold = h.tok(h.A, 'checker', { fresh: false });
  const data = { clientEventId: randomUUID(), approve: true, items: [item] };
  expect(await h.op('checks.decide_many', cold, data)).toEqual({ status: 401, body: { code: 'pin_required' } });
  for (const [name, input] of [['checks.count', {}], ['checks.page', { status: 'waiting', limit: 50 }], ['checks.bulk_ids', {}]] as const) {
    const r = await h.op(name, cold, input);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(ALL_OPS.find(o => o.name === name)!.output.safeParse(r.body.data).success).toBe(true);
  }
  const r = await h.op('checks.decide_many', fresh, data);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.data).toMatchObject({ results: [{ checkId: item.checkId, outcome: 'approved' }], counts: { approved: 1, rejected: 0, skipped: 0 } });
  const history = await h.op('checks.page', cold, { status: 'decided', decision: 'approved', decidedBy: h.A.userIds.checker });
  expect(history.body.data).toMatchObject({ rows: expect.arrayContaining([expect.objectContaining({ id: item.checkId, batchSize: 1 })]) });
  expect((await h.op('checks.decide', cold, { ...(await createContact()), approve: true })).status).toBe(200);
});

it('refuses writes on a read-only plan and invalid filters, item counts and revisions', async () => {
  const item = await createContact();
  const owner = h.tok(h.A, 'owner');
  const valid = { clientEventId: randomUUID(), approve: true, items: [item] };
  for (const payload of [{ ...valid, items: [] }, { ...valid, items: [item, item] }, { ...valid, items: [{ checkId: item.checkId }] }, { ...valid, approve: false, note: ' ' }]) {
    expect((await h.op('checks.decide_many', owner, payload)).status).toBe(400);
  }
  for (const filter of [{ limit: 81 }, { search: 'x'.repeat(101) }]) expect((await h.op('checks.page', owner, filter)).status).toBe(400);
  const prior = { ...valid, clientEventId: randomUUID(), items: [await createContact()] };
  expect((await h.op('checks.decide_many', owner, prior)).status).toBe(200);
  await h.t.asAdmin(q => q("UPDATE companies SET trial_ends_on=app._casablanca_day(now())-5, plan_state='trial' WHERE id=$1", [h.A.companyId]));
  try {
    expect(await h.op('checks.decide_many', owner, valid)).toEqual({ status: 403, body: { code: 'account_read_only' } });
    expect(await h.op('checks.decide_many', owner, prior)).toEqual({ status: 403, body: { code: 'account_read_only' } });
    expect((await h.op('checks.count', owner)).status).toBe(200);
  } finally {
    await h.t.asAdmin(q => q("UPDATE companies SET trial_ends_on=app._casablanca_day(now())+10 WHERE id=$1", [h.A.companyId]));
  }
});

it.each(['customers', 'suppliers'] as const)('applies decision 1 only to newly imported %s, preserving manual and existing cards', async target => {
  const company = h.B;
  await setPermission(h, company, 'office', 'data.import', true);
  const owner = h.tok(company, 'owner');
  const office = h.tok(company, 'office');
  const manual = 'Saisie manuelle ' + target;
  expect((await h.op(target + '.create', owner, { name: manual })).status).toBe(200);
  const type = target === 'customers' ? 'customer' : 'supplier';
  const contactState = (name: string) => h.t.asAdmin(q => q<{ status: string; decided_by: string | null }>(
    `SELECT k.status,k.decided_by FROM text_checks k JOIN ${target} p ON p.company_id=k.company_id AND p.id=k.subject_id
      WHERE k.company_id=$1 AND k.subject_type=$2 AND p.name=$3`, [company.companyId, type, name]));
  for (const [token, name, expected] of [[owner, 'Import direction', 'approved'], [office, 'Import bureau', 'waiting']] as const) {
    const job = randomUUID();
    expect((await h.upload(token, job, csvFile(['Nom'], [[manual], [name]]), target)).status).toBe(200);
    const hash = await h.mapJob(token, job, { name: 0 });
    await h.checkAll(token, job);
    expect(await contactState(name)).toEqual([]);
    const counts = (await h.runAll(token, job, hash)).counts;
    expect(counts.created).toBe(1);
    expect(token === owner ? counts.exists : counts.already_imported).toBe(1);
    expect(await contactState(name)).toEqual([{ status: expected, decided_by: token === owner ? company.userIds.owner : null }]);
    expect(await contactState(manual)).toEqual([{ status: 'waiting', decided_by: null }]);
  }
});

it('keeps the self-approval flag on server history, including single decisions without a batch', async () => {
  const owner = h.tok(h.A,'owner');
  const name = 'Fiche de la direction L2';
  expect((await h.op('customers.create', owner, { name })).status).toBe(200);
  const item = (await h.op('checks.bulk_ids', owner, { search: name })).body.data as { checkId: string; expectedRev: number }[];
  expect((await h.op('checks.decide', owner, { ...item[0], approve: true })).status).toBe(200);
  expect((await h.op('checks.page', owner, { status: 'decided', search: name })).body.data).toMatchObject({
    total: 1, rows: [{ selfApproved: true, batchSize: null, decidedByName: SEED_DISPLAY_NAMES.owner }],
  });
});
