// Catalog-only buyer with explicit product codes and generated ones. All data is synthetic.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { csvFile, startHarness, type Harness } from './fixtures/imports-harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(['Catalogue essai', 'Catalogue témoin']);
});
afterAll(async () => { await h.close(); });

it('imports catalog-only rows, then recognizes both generated codes after rollover', async () => {
  const company = h.A;
  const owner = { userId: company.userIds.owner, companyId: company.companyId };
  const [role] = await h.t.asUser(owner, q => q<{ id: string }>("SELECT app.create_role('Acheteur catalogue') AS id"));
  await h.t.asUser(owner, q => q('SELECT app.set_role_permissions($1, $2)', [role!.id, ['purchases.view', 'catalog.edit', 'data.import']]));
  await h.t.asAdmin(q => q('UPDATE memberships SET role_id = $1 WHERE company_id = $2 AND user_id = $3', [role!.id, company.companyId, company.userIds.achats]));
  const buyer = h.tok(company, 'achats');
  const admin = h.tok(company, 'owner');
  expect((await h.op('units.save', admin, { code: 'sac' })).status).toBe(200);

  const map = async (rows: string[][]) => {
    const id = randomUUID();
    const uploaded = await h.upload(buyer, id, csvFile(['Code', 'Nom', 'Unité'], rows), 'items');
    expect(uploaded.status).toBe(200);
    expect(uploaded.body.suggested).toEqual({ code: 0, name: 1, unit: 2 });
    const hash = await h.mapJob(buyer, id, uploaded.body.suggested, { createMissingUnits: true });
    return { id, hash };
  };
  const first = await map([
    ['IT-0001', 'Premier code', 'sac'], ['IT-' + '9'.repeat(37), 'Borne haute', 'sac'],
    ['', 'Rouleau A', 'sac'], ['', 'Rouleau B', 'sac'],
  ]);
  expect((await h.checkAll(buyer, first.id)).counts).toEqual({ ok: 4 });
  expect((await h.runAll(buyer, first.id, first.hash)).counts).toEqual({ created: 4 });
  const allocated = await h.t.asUser(owner, q => q<{ code: string; name: string }>(
    "SELECT code, name FROM items WHERE name IN ('Rouleau A', 'Rouleau B') ORDER BY name"));
  expect(allocated.map(row => row.code)).toEqual(['IT-0002', 'IT-0003']);
  const next = await map(allocated.map(row => [row.code, row.name, 'sac']));
  expect((await h.checkAll(buyer, next.id)).counts).toEqual({ warning: 2 });
  expect((await h.rowsOf(buyer, next.id)).rows.map(row => row.code)).toEqual(['exists', 'exists']);
  expect((await h.runAll(buyer, next.id, next.hash)).counts).toEqual({ exists: 2 });
});
