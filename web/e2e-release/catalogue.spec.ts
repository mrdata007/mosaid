import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { appOrigin, json, local, op, signInFixture, webHeaders } from './browser';

test('the proposals inbox accepts a transfer once, creates the partner and refuses a filing', async ({ page, browser }) => {
  await signInFixture(page, 'owner');
  const cat = local().cat;
  await op(page, 'stock.post', { clientEventId: randomUUID(), itemId: cat.wood, locationId: cat.warehouse, type: 'opening', qtyBase: 10, totalValueCentimes: 10000 });
  const draft = (kind: string, fields: object) => op<{ id: string }>(page, 'ai_drafts.' + kind, { clientEventId: randomUUID(), ...fields });
  const { id: transfer } = await draft('transfer_create', { fromLocationId: cat.warehouse, toLocationId: cat.vehicle, lines: [{ itemId: cat.wood, qtyBase: 3 }] });
  const { id: partner } = await draft('partner_create', { partnerKind: 'customer', name: 'Client proposition R2' });
  const folders = await op<{ id: string; systemKey: string }[]>(page, 'drive_folders.list');
  const achats = folders.find(f => f.systemKey === 'achats')!.id;
  const target = await op<{ id: string }>(page, 'drive_folders.save', { clientEventId: randomUUID(), parentId: achats, name: 'Archives R2' });
  const fileId = randomUUID();
  await json(await page.request.post('/v1/files', { params: { id: fileId, kind: 'drive' },
    headers: { ...webHeaders, 'content-type': 'application/octet-stream' }, data: Buffer.from('%PDF-1.4\nR2\n%%EOF') }), 'Drive upload');
  const doc = await op<{ id: string }>(page, 'drive_documents.create', { clientEventId: randomUUID(), folderId: achats, fileId, name: 'Bon R2.pdf' });
  const { id: filing } = await draft('filing_propose', { documentId: doc.id, folderId: target.id });
  const path = '/a/inbox/propositions-ia';
  const reader = await browser.newContext({ baseURL: appOrigin });
  try {
    const limited = await reader.newPage();
    await signInFixture(limited, 'checker');
    await limited.goto(path);
    const row = limited.locator(`[data-proposal="${transfer}"]`);
    await expect(row.getByRole('button', { name: 'Refuser' })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Valider le transfert' })).toHaveCount(0);
  } finally { await reader.close(); }
  await page.goto(path);
  const card = (id: string) => page.locator(`[data-proposal="${id}"]`);
  let accepts = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === '/v1/op/ai_drafts.accept_transfer') accepts++; });
  await card(transfer).getByRole('button', { name: 'Valider le transfert' }).click();
  await expect(card(transfer)).toHaveCount(0);
  expect(accepts).toBe(1);
  await card(partner).getByRole('button', { name: 'Accepter' }).click();
  await expect(card(partner)).toHaveCount(0);
  await card(filing).getByRole('button', { name: 'Refuser' }).click();
  await expect(card(filing)).toHaveCount(0);
  const list = '**/v1/op/ai_drafts.list';
  await page.route(list, route => route.abort('connectionreset'));
  await page.reload();
  const retry = page.getByRole('button', { name: /Réessayer/i });
  await expect(retry).toBeVisible();
  await page.unroute(list);
  await retry.click();
  await expect(page.getByText('Aucune proposition en attente.')).toBeVisible();
  for (const [id, status] of [[transfer, 'accepted'], [partner, 'accepted'], [filing, 'rejected']]) {
    expect(await op(page, 'ai_drafts.get', { id })).toMatchObject({ status });
  }
  expect(await op(page, 'customers.list', { search: { field: 'name', text: 'Client proposition R2' } })).toMatchObject({ total: 1 });
  expect(await op(page, 'drive_documents.get', { id: doc.id })).toMatchObject({ folderId: achats });
  const stock = await op<{ rows: { itemId: string; qtyBase: string }[] }>(page, 'stock.on_hand', { locationId: cat.vehicle });
  expect(Number(stock.rows.find(r => r.itemId === cat.wood)?.qtyBase)).toBe(3);
});
