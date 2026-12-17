// ventes.md — Devis record rows. Real API, seeded volume. Each row checks the EFFECT (state / record / PDF), not "no error".
import { test, type Page } from '@playwright/test';
import { roleContext } from './ui.js';
import { checkSalesMail } from './sales-mail.js';
import { apiFor, clickForPdf, expect, fmt, gearItems, module_, openMenu, pdfText, ready, seed, Skip, take, takeBy, watch } from './kit.js';

let page: Page | undefined;
const m = module_('ventes', () => page);
const S = 'Devis — Record Devis';

test('ventes: devis record', async ({ browser }) => {
  const ctx = await roleContext(browser, 'owner');
  page = await ctx.newPage();
  const w = watch(page);
  const api = apiFor(ctx);
  const quote = (id: string) => api.op<any>('quotes.get', { quoteId: id });
  const go = async (id: string) => { await page!.goto(`/a/ventes/devis/${id}`); await ready(page!); };
  const btn = (name: string) => page!.getByRole('button', { name, exact: true });

  await m.row(S, 'Enregistrer / Annuler les modifications', async () => {
    const c = take('draft');
    await go(c.quoteId);
    const before = await quote(c.quoteId);
    const qtyBox = page!.locator('table tbody tr').first().getByRole('spinbutton').first();
    const inputs = page!.locator('table tbody tr').first().locator('input');
    const n = await inputs.count();
    // the quantity cell is the first numeric input of the first line
    const qty = page!.getByLabel(/Quantité/).first();
    const start = Number(before.lines[0].qty);
    await qty.fill(String(start + 3));
    await qty.blur();
    await btn('Enregistrer').click();
    await ready(page!);
    const after = await quote(c.quoteId);
    expect(Number(after.lines[0].qty)).toBe(start + 3);
    expect(after.ttcCentimes).toBeGreaterThan(before.ttcCentimes);
    // Annuler les modifications puts back the stored value
    await qty.fill('99');
    await btn('Annuler les modifications').click();
    await ready(page!);
    await expect(qty).toHaveValue(String(start + 3).replace('.', ','), { timeout: 5000 }).catch(async () => expect(Number(await qty.inputValue())).toBe(start + 3));
    void qtyBox; void n;
  });

  await m.row(S, 'Envoyer par e-mail', async () => {
    const c = take('draft');
    await go(c.quoteId);
    await btn('Envoyer par e-mail').click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Envoyer le devis par e-mail/);
    await dlg.getByRole('textbox').first().fill('client.test@exemple.ma');
    await dlg.getByRole('button', { name: 'Envoyer', exact: true }).click();
    await ready(page!);
    const after = await quote(c.quoteId);
    if (after.status !== 'sent') throw new Error(`quote still ${after.status} after Envoyer; dialog: ${(await dlg.innerText().catch(() => '')).slice(0, 220)}`);
    expect(after.displayNumber).toMatch(/^DV-2026-/);
    const box = (await (await fetch('http://127.0.0.1:8411/outbox')).json()) as any[];
    const mail = box.find((x) => x.to === 'client.test@exemple.ma' && x.subject.includes(after.displayNumber));
    expect(mail, 'no outbox item for the quote').toBeTruthy();
    expect(mail.attachments.length).toBe(1);
  });

  await m.row(S, 'Envoyer la facture pro forma', async () => {
    const { quoteId } = take('draft');
    await go(quoteId);
    const before = await quote(quoteId);
    await checkSalesMail(page!, 'quote_proforma', quoteId, null);
    expect(await quote(quoteId)).toMatchObject({ status: 'draft', displayNumber: before.displayNumber, ttcCentimes: before.ttcCentimes });
  });

  await m.row(S, 'Confirmer', async () => {
    const c = take('draft');
    await go(c.quoteId);
    await btn('Confirmer').click();
    await ready(page!);
    const after = await quote(c.quoteId);
    expect(after.status).toBe('accepted');
    expect(after.orderId).toBeTruthy();
    const ord = await api.op<any>('orders.get', { orderId: after.orderId });
    expect(ord.displayNumber).toMatch(/^BC-2026-/);
    expect(ord.ttcCentimes).toBe(after.ttcCentimes);
    await expect(page!.getByText('Fait — et ensuite ?')).toBeVisible();
  });

  await m.row(S, 'Aperçu', async () => {
    const c = take('draft');
    await go(c.quoteId);
    await btn('Aperçu').click();
    await ready(page!);
    await expect(page!.getByRole('article', { name: 'Document' })).toBeVisible();
    await expect(page!.getByRole('link', { name: /Retour en mode édition/ }).or(page!.getByRole('button', { name: /Retour en mode édition/ }))).toBeVisible();
  });

  await m.row(S, 'Annuler', async () => {
    const c = take('draft');
    await go(c.quoteId);
    await openMenu(page!, 'Annuler');
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Annuler le devis/);
    await dlg.getByRole('button').last().click();
    await ready(page!);
    expect((await quote(c.quoteId)).status).toBe('cancelled');
  });

  await m.row(S, 'Créer la facture', async () => {
    const c = take('order');
    await go(c.quoteId);
    await btn('Créer la facture').click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Créer les factures/);
    await dlg.getByRole('button', { name: /Créer une facture en brouillon/ }).click();
    await expect.poll(async () => (await api.op<any>('orders.get', { orderId: c.orderId })).invoices.length, { timeout: 10000 }).toBeGreaterThan(0);
    const ord = await api.op<any>('orders.get', { orderId: c.orderId });
    expect(ord.invoices[0].status).toBe('draft');
  });

  await m.row(S, 'Annuler (grey)', async () => { throw new Skip('not in live: replica stub'); });

  await m.row(S, 'Bon de commande (smart button)', async () => {
    const c = take('order');
    await go(c.quoteId);
    const sm = page!.getByRole('link', { name: /Bon de commande/ }).or(page!.getByRole('button', { name: /Bon de commande/ })).first();
    await sm.click();
    await ready(page!);
    await expect(page!).toHaveURL(new RegExp(`/a/ventes/commandes/${c.orderId}`));
  });

  await m.row(S, 'Calculer avec le Calculateur de devis', async () => {
    await page!.goto('/a/ventes/devis/new');
    await ready(page!);
    const link = page!.getByRole('link', { name: /Calculateur/ }).or(page!.getByRole('button', { name: /Calculer avec le Calculateur/ }));
    await expect(link.first()).toBeVisible();
    await link.first().click();
    await ready(page!);
    await expect(page!).toHaveURL(/\/a\/calculateur\//);
  });

  await m.row(S, 'Ouvrir le calcul / Détacher du calcul / Annexe du devis (PDF)', async () => {
    // a quote made from a calculation: the Calculateur's "Faire le devis" is Calculateur-tester territory; here only the buttons.
    const c = take('draft');
    await go(c.quoteId);
    const absent = await page!.getByRole('button', { name: /Ouvrir le calcul|Détacher du calcul/ }).count();
    expect(absent).toBe(0); // manual quote: no calculation link
    throw new Skip('needs a quote made from a calculation (Calculateur tester); absence on a manual quote verified');
  });

  await m.row(S, 'Calculer cette offre', async () => {
    const c = take('draft');
    await go(c.quoteId);
    const before = await quote(c.quoteId);
    await btn('Calculer cette offre').click();
    await ready(page!);
    await expect(page!).toHaveURL(/\/a\/calculateur\//);
    const after = await quote(c.quoteId);
    expect(after.ttcCentimes).toBe(before.ttcCentimes); // quote unchanged
  });

  await m.row(S, 'Imprimer (gear)', async () => {
    const c = await takeBy('sent', async (x) => (await quote(x.quoteId)).status === 'sent');
    await go(c.quoteId);
    const q = await quote(c.quoteId);
    const pdf = await clickForPdf(page!, () => openMenu(page!, 'Imprimer'));
    const text = pdfText(pdf);
    expect(text).toContain(q.displayNumber);
    expect(text).toContain(q.customerName.slice(0, 12));
    expect(text).toContain(fmt(q.ttcCentimes));
  });

  await m.row(S, 'Marquer le devis comme Envoyé (gear)', async () => {
    const c = take('draft');
    await go(c.quoteId);
    await openMenu(page!, 'Marquer le devis comme Envoyé');
    await ready(page!);
    const q = await quote(c.quoteId);
    expect(q.status).toBe('sent');
    expect(q.displayNumber).toMatch(/^DV-2026-/);
  });

  await m.row(S, 'Marquer comme refusé (gear)', async () => {
    const c = await takeBy('sent', async (x) => (await quote(x.quoteId)).status === 'sent');
    await go(c.quoteId);
    const items = await gearItems(page!);
    if (!items.includes('Marquer comme refusé')) throw new Error(`gear has ${JSON.stringify(items)} on a quote that is ${(await quote(c.quoteId)).status}`);
    await openMenu(page!, 'Marquer comme refusé');
    await ready(page!);
    expect((await quote(c.quoteId)).status).toBe('refused');
  });

  await m.row(S, 'Dupliquer / Supprimer / Partager (gear)', async () => {
    const c = await takeBy('draft', async (x) => (await quote(x.quoteId)).status === 'draft');
    await go(c.quoteId);
    const before = await quote(c.quoteId);
    await btn('Actions').click();
    const copyAction = page!.getByRole('menuitem', { name: 'Dupliquer', exact: true });
    await expect(copyAction).toBeVisible();
    expect((await copyAction.boundingBox())!.height).toBeGreaterThanOrEqual((page!.viewportSize()?.width ?? 1280) < 768 ? 48 : 44);
    await page!.keyboard.press('Escape');
    await openMenu(page!, 'Partager');
    await expect(page!.getByLabel('Lien interne')).toHaveValue(page!.url());
    await page!.keyboard.press('Escape');
    await openMenu(page!, 'Dupliquer');
    await page!.getByRole('dialog').getByRole('button', { name: 'Nouveau devis' }).click();
    await expect(page!).not.toHaveURL(new RegExp(c.quoteId));
    await expect(page!).toHaveURL(/\/a\/ventes\/devis\/[0-9a-f-]{36}$/);
    const id = page!.url().split('/').pop()!;
    expect(await quote(id)).toMatchObject({ status: 'draft', customerId: before.customerId, ttcCentimes: before.ttcCentimes });
    await openMenu(page!, 'Supprimer');
    await page!.getByRole('dialog').getByRole('button', { name: 'Supprimer' }).click();
    await expect.poll(async () => (await quote(id)).status).toBe('cancelled');
    await go(id);
    expect(await gearItems(page!)).not.toContain('Supprimer');
    expect((await quote(c.quoteId)).status).toBe('draft');
  });

  void seed; void w;
});
