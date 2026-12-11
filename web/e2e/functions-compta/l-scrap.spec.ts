// Rebut: the form lists its fields; the effect of stock.scrap is checked through the API (usable stock vs scrap place).
import { test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { login, op, rec, shot, sql, STATE } from './lib';

test.use({ actionTimeout: 8_000 });
test('Rebut: stock.scrap leaves usable stock and lands in the scrap place', async ({ browser }) => {
  test.setTimeout(90_000);
  const o = await login(browser, 'owner3');
  const wood = (await sql<{ id: string }>(`select id::text id from items where code='WOOD'`))[0]!.id;
  const read = async () => (await op(o, 'stock.by_location', { itemIds: [wood] })).data as { locationId: string; locationKind: string; qtyBase: string }[];
  const usable = (r: { locationKind: string; qtyBase: string }[]) => r.filter((x) => x.locationKind !== 'damaged').reduce((a, x) => a + Number(x.qtyBase), 0);
  const scrapped = (r: { locationKind: string; qtyBase: string }[]) => r.filter((x) => x.locationKind === 'damaged').reduce((a, x) => a + Number(x.qtyBase), 0);
  const b = await read();
  const r = await op(o, 'stock.scrap', { clientEventId: randomUUID(), itemId: wood, fromLocationId: STATE.warehouse, qtyBase: 2, reason: 'Casse en atelier', kind: 'quarantine' });
  const a = await read();
  console.log('SCRAP', r.status, r.code, usable(b), '->', usable(a), 'scrap place', scrapped(b), '->', scrapped(a));
  rec('inventaire', 'Enregistrer = `stock.scrap`', r.status === 200 && usable(b) - usable(a) === 2 && scrapped(a) - scrapped(b) === 2 ? '✅' : '❌',
    `op effect: usable stock ${usable(b)} -> ${usable(a)}, scrap place ${scrapped(b)} -> ${scrapped(a)} (2 expected); form driven by hand only partly`);
  await o.goto('/a/inventaire/rebut');
  await o.waitForTimeout(1000);
  const rows = await o.locator('tbody tr').count();
  rec('inventaire', 'Rebut — scrap orders', rows > 0 ? '✅' : '❌', `list shows ${rows} scrap(s) after the op`);
  await o.goto('/a/inventaire/rebut/new');
  await o.waitForTimeout(800);
  console.log('REBUT FORM', (await o.locator('.o-sheet').innerText()).replace(/\s+/g, ' ').slice(0, 400));
  await shot(o, '_explore', 'rebut-form');
});
