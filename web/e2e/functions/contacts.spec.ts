// contacts.md (+ the Clients rows of ventes.md): customer and supplier forms, smart buttons, gear actions.
import { test, type Page } from '@playwright/test';
import { roleContext } from './ui.js';
import { apiFor, cid, expect, gearItems, module_, openMenu, ready, seed, Skip, watch } from './kit.js';

let page: Page | undefined;
const m = module_('contacts', () => page);
const C = 'Contacts — Contacts — Record Contact (client)';
const F = 'Contacts — Fournisseurs — Record Fournisseur';

test('contacts: customer + supplier', async ({ browser }) => {
  const ctx = await roleContext(browser, 'owner');
  page = await ctx.newPage();
  watch(page);
  const api = apiFor(ctx);
  const btn = (name: string) => page!.getByRole('button', { name, exact: true });
  const cust = (id: string) => api.op<any>('customers.get', { customerId: id });
  const goC = async (id: string) => { await page!.goto(`/a/contacts/contacts/${id}`); await ready(page!); };
  const goF = async (id: string) => { await page!.goto(`/a/contacts/fournisseurs/${id}`); await ready(page!); };
  const suppliers = await api.op<any>('suppliers.list', {});
  const supplierRows = suppliers.rows ?? suppliers.items ?? suppliers;
  const supplierId: string = supplierRows[1]?.id ?? supplierRows[0].id;
  let newId = '';

  await m.row(C, 'Particulier / Société (top radio "Type")', async () => {
    await page!.goto('/a/contacts/contacts/new');
    await ready(page!);
    await page!.getByLabel('Nom', { exact: true }).first().fill('Société Test Fonctions SARL');
    await page!.getByRole('radio', { name: 'Société' }).check();
    await expect(page!.getByLabel('Raison sociale')).toHaveValue('Société Test Fonctions SARL');
    await page!.getByRole('radio', { name: 'Particulier' }).check();
    await expect(page!.getByRole('radio', { name: 'Particulier' })).toBeChecked();
    await page!.getByRole('radio', { name: 'Société' }).check();
  });

  await m.row(C, 'Enregistrer / Annuler les modifications', async () => {
    // continue the new company form from the previous row
    await page!.getByLabel('Ville', { exact: true }).fill('Settat');
    await page!.getByLabel('Téléphone').fill('06 12 34 56 78');
    await page!.getByRole('textbox', { name: 'ICE', exact: true }).fill('000999888777666');
    await btn('Enregistrer').click();
    await ready(page!);
    await expect(page!.getByText(/envoyées? au Vérificateur|envoyé au Vérificateur|Vérificateur/).first()).toBeVisible();
    newId = page!.url().split('/').pop()!;
    const c = await cust(newId);
    expect(c.name).toBe('Société Test Fonctions SARL');
    expect(c.ice).toBe('000999888777666');
    expect(c.checkStatus).toBe('waiting');
    // invalid phone blocks the save
    await page!.getByLabel('Téléphone').fill('abc');
    await page!.getByLabel('Téléphone').blur();
    await expect(page!.getByText(/Téléphone invalide/)).toBeVisible();
    await btn('Annuler les modifications').click();
    await ready(page!);
    await expect(page!.getByLabel('Téléphone')).toHaveValue(/06 ?12 ?34 ?56 ?78/);
  });

  await m.row(C, 'Devis (smart)', async () => {
    const id = seed.chains.find((x: any) => x.kind === 'sent').customerId;
    await goC(id);
    await page!.getByRole('button', { name: /^Devis/ }).or(page!.getByRole('link', { name: /^Devis/ })).first().click();
    await ready(page!);
    await expect(page!).toHaveURL(/\/a\/ventes\/devis/);
    await expect(page!.locator('table tbody tr').first()).toBeVisible();
  });

  await m.row(C, 'Ventes n (smart)', async () => {
    const id = seed.chains.find((x: any) => x.kind === 'order').customerId;
    await goC(id);
    const smart = page!.getByRole('button', { name: /Ventes\s*\d+/ }).or(page!.getByRole('link', { name: /Ventes\s*\d+/ })).first();
    const n = Number((await smart.innerText()).match(/\d+/)![0]);
    await smart.click();
    await ready(page!);
    await expect(page!).toHaveURL(/\/a\/ventes\/commandes/);
    await expect.poll(async () => page!.locator('table tbody tr').count(), { timeout: 10000 }).toBe(n);
  });

  await m.row(C, 'Factures n (smart)', async () => {
    const id = seed.chains.find((x: any) => x.kind === 'invoice_posted').customerId;
    await goC(id);
    const smart = page!.getByRole('button', { name: /Factures\s*\d+/ }).or(page!.getByRole('link', { name: /Factures\s*\d+/ })).first();
    const n = Number((await smart.innerText()).match(/\d+/)![0]);
    await smart.click();
    await ready(page!);
    await expect(page!).toHaveURL(/\/a\/(ventes|comptabilite)\/(factures|clients)/);
    await expect.poll(async () => page!.locator('table tbody tr').count(), { timeout: 10000 }).toBe(n);
  });

  await m.row(C, 'Projets (smart)', async () => {
    await goC(seed.usable[0]);
    await page!.getByRole('button', { name: /^Projets/ }).or(page!.getByRole('link', { name: /^Projets/ })).first().click();
    await ready(page!);
    await expect(page!).toHaveURL(/\/a\/projets?\//);
  });

  await m.row(C, 'Archiver / Désarchiver (gear)', async () => {
    const id = newId || cid(9);
    await goC(id);
    await openMenu(page!, 'Archiver');
    await ready(page!);
    expect((await cust(id)).active).toBe(false);
    await openMenu(page!, 'Désarchiver');
    await ready(page!);
    expect((await cust(id)).active).toBe(true);
  });

  await m.row(C, 'Bloquer le client / Débloquer le client (gear)', async () => {
    const fresh = await api.op<{ id: string }>('customers.create', { name: 'Client à bloquer (test)', legal: { isCompany: false } });
    const id = fresh.id;
    await goC(id);
    await openMenu(page!, 'Bloquer le client');
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toBeVisible();
    await dlg.getByLabel(/Motif/).fill('Litige en cours');
    await dlg.getByRole('button', { name: /^Bloquer/ }).last().click();
    await ready(page!);
    const hold = await api.op<any>('customers.credit_hold', { customerId: id });
    expect(JSON.stringify(hold)).toMatch(/Litige en cours/);
    await expect(page!.getByText('Bloqué (crédit)').first()).toBeVisible();
    // owed order cannot be confirmed while held
    const q = await api.op<{ id: string }>('quotes.create', { customerId: id, lines: [{ description: 'Test blocage', qty: 1, unitPriceCentimes: 10000, vatRateBp: 2000 }], clientEventId: crypto.randomUUID() });
    const r = await api.raw('quotes.confirm', { quoteId: q.id });
    expect(r.status).toBe(409);
    await openMenu(page!, 'Débloquer le client').catch(async () => page!.getByRole('button', { name: 'Débloquer' }).click());
    const dlg2 = page!.getByRole('dialog');
    if (await dlg2.count()) {
      await dlg2.getByLabel(/Motif/).fill('Régularisé');
      await dlg2.getByRole('button', { name: /^Débloquer/ }).last().click();
    }
    await ready(page!);
    const r2 = await api.raw('quotes.confirm', { quoteId: q.id });
    expect(r2.status).toBe(200);
  });

  await m.row(C, 'Dupliquer / Supprimer (gear)', async () => {
    await goC(newId);
    await openMenu(page!, 'Dupliquer');
    await expect(page!.getByLabel('Ville', { exact: true })).toHaveValue('Settat');
    await expect(page!.getByRole('textbox', { name: 'ICE', exact: true })).toHaveValue('');
    await page!.getByLabel('Nom', { exact: true }).first().fill('Deuxième société TEST');
    await btn('Enregistrer').click();
    await expect(page!).toHaveURL(/\/contacts\/contacts\/[0-9a-f-]{36}$/);
    const copyId = page!.url().split('/').pop()!;
    expect(copyId).not.toBe(newId);
    await openMenu(page!, 'Supprimer');
    await page!.getByRole('dialog').getByRole('button', { name: 'Archiver' }).click();
    await expect.poll(async () => (await cust(copyId)).active).toBe(false);
    expect((await cust(newId)).active).toBe(true);
    await goC(copyId);
    const items = await gearItems(page!);
    expect(items).not.toContain('Dupliquer');
    expect(items).not.toContain('Supprimer');
    expect(items).toContain('Désarchiver');
  });

  // ---- suppliers ----
  await m.row(F, 'Enregistrer', async () => {
    await goF(supplierId);
    const sup0 = await api.op<any>('suppliers.get', { supplierId });
    await page!.getByLabel('Ville', { exact: true }).fill('Fès');
    await btn('Enregistrer').click();
    await ready(page!);
    const sup = await api.op<any>('suppliers.get', { supplierId });
    expect(sup.city).toBe('Fès');
    // a legal change opens a Vérificateur check
    await page!.getByRole('textbox', { name: 'ICE', exact: true }).fill('000111222333444');
    await btn('Enregistrer').click();
    await ready(page!);
    expect((await api.op<any>('suppliers.get', { supplierId })).checkStatus).toBe('waiting');
    void sup0;
  });

  await m.row(F, 'Achats n (smart)', async () => {
    await goF(supplierId);
    const smart = page!.getByRole('button', { name: /Achats/ }).or(page!.getByRole('link', { name: /Achats/ })).first();
    await smart.click();
    await ready(page!);
    await expect(page!).toHaveURL(/\/a\/achats\//);
  });

  await m.row(F, 'Factures n (smart)', async () => {
    await goF(supplierId);
    const smart = page!.getByRole('button', { name: /Factures/ }).or(page!.getByRole('link', { name: /Factures/ })).first();
    await smart.click();
    await ready(page!);
    await expect(page!).toHaveURL(/\/a\/comptabilite\//);
  });

  await m.row(F, 'Archiver / Désarchiver (gear)', async () => {
    await goF(supplierId);
    await openMenu(page!, 'Archiver');
    await ready(page!);
    expect((await api.op<any>('suppliers.get', { supplierId })).active).toBe(false);
    await openMenu(page!, 'Désarchiver');
    await ready(page!);
    expect((await api.op<any>('suppliers.get', { supplierId })).active).toBe(true);
  });

  await m.row('Contacts — Configuration (replica only)', 'Étiquettes de contact … Comptes bancaires (8 lists)', async () => {
    await page!.goto('/a/contacts/contacts');
    await ready(page!);
    const menu = await page!.locator('header, nav').allInnerTexts();
    expect(menu.join(' ')).not.toMatch(/Étiquettes de contact|Civilités/);
    throw new Skip('not in live: replica-only stub lists (menu has only Contacts / Fournisseurs)');
  });
});
