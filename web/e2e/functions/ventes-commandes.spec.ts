// ventes.md — Commandes (bons de commande) record rows.
import { test, type Page } from '@playwright/test';
import { roleContext } from './ui.js';
import { checkSalesMail } from './sales-mail.js';
import { apiFor, clickForPdf, expect, fmt, gearItems, module_, openMenu, pdfText, ready, Skip, take, takeBy, watch } from './kit.js';

let page: Page | undefined;
const m = module_('ventes', () => page);
const S = 'Devis et commandes — Commandes — Record Bon de commande';

test('ventes: commandes record', async ({ browser }) => {
  const ctx = await roleContext(browser, 'owner');
  page = await ctx.newPage();
  watch(page);
  const api = apiFor(ctx);
  const order = (id: string) => api.op<any>('orders.get', { orderId: id });
  const go = async (id: string) => { await page!.goto(`/a/ventes/commandes/${id}`); await ready(page!); };
  const btn = (name: string) => page!.getByRole('button', { name, exact: true });

  await m.row(S, 'Créer une livraison', async () => {
    const c = await takeBy('order', async (x) => (await order(x.orderId)).lines.some((l: any) => l.deliveredQty !== null && l.itemId && Number(l.deliveredLineQty ?? 0) === 0));
    await go(c.orderId);
    await btn('Créer une livraison').click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Créer une livraison/);
    await expect(dlg).toContainText(/Emplacement d.origine/);
    await dlg.getByRole('button', { name: /^Créer/ }).last().click();
    await ready(page!);
    const o = await order(c.orderId);
    expect(o.deliveries.length).toBe(1);
    expect(o.deliveries[0].status).toBe('draft');
    await expect(page!).toHaveURL(/\/a\/inventaire\//);
  });

  await m.row(S, 'Créer une facture', async () => {
    const c = await takeBy('order', async (x) => (await order(x.orderId)).invoices.length === 0 && (await order(x.orderId)).invoiceStatus === 'to_invoice');
    await go(c.orderId);
    await btn('Créer une facture').click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Créer les factures/);
    await expect(dlg).toContainText(/Facture normale/);
    await dlg.getByRole('button', { name: /Créer une facture en brouillon/ }).click();
    await ready(page!);
    const o = await order(c.orderId);
    expect(o.invoices.length).toBe(1);
    expect(o.invoices[0].status).toBe('draft');
    const inv = await api.op<any>('invoices.get', { invoiceId: o.invoices[0].id });
    expect(inv.ttcCentimes).toBeGreaterThan(0);
  });

  for (const kind of ['order_proforma', 'order'] as const) {
    await m.row(S, kind === 'order' ? 'Envoyer par e-mail' : 'Envoyer la facture pro forma', async () => {
      const { orderId } = await takeBy('order', async (x) => (await order(x.orderId)).status === 'open');
      await go(orderId);
      const before = await order(orderId);
      await checkSalesMail(page!, kind, orderId, before.displayNumber);
      const after = await order(orderId);
      expect(after.invoices).toEqual(before.invoices);
      expect(after.status).toBe('open');
    });
  }

  await m.row(S, 'Aperçu', async () => {
    const c = take('order');
    await go(c.quoteId ? c.orderId : c.orderId);
    await btn('Aperçu').click();
    await ready(page!);
    await expect(page!.getByRole('article', { name: 'Document' })).toBeVisible();
    await expect(page!.getByRole('article', { name: 'Document' }).getByRole('heading', { level: 1 })).toContainText(/Commande client/);
  });

  await m.row(S, 'Annuler', async () => {
    const c = await takeBy('order', async (x) => { const o = await order(x.orderId); return o.status === 'open' && o.deliveries.length === 0 && o.invoices.length === 0 && !o.locked; });
    await go(c.orderId);
    const o0 = await order(c.orderId);
    await openMenu(page!, 'Annuler');
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(new RegExp(`Annuler la commande ${o0.displayNumber}`));
    await dlg.getByRole('button', { name: 'Annuler la commande', exact: true }).click();
    await ready(page!);
    expect((await order(c.orderId)).status).toBe('cancelled');
    // refusal when a posted delivery exists
    const d = await takeBy('delivered', async (x) => (await order(x.orderId)).deliveries.some((y: any) => y.status === 'posted') && (await order(x.orderId)).status === 'open');
    const r = await api.raw('orders.cancel', { orderId: d.orderId });
    expect(r.status).not.toBe(200);
  });

  await m.row(S, 'Verrouiller', async () => {
    await api.op('company.set_lock_confirmed_orders', { on: true });
    const c = await takeBy('order', async (x) => { const q = await order(x.orderId); return q.status === 'open' && !q.locked; });
    await go(c.orderId);
    const bt = page!.getByRole('button', { name: 'Verrouiller', exact: true }).or(page!.getByRole('menuitem', { name: 'Verrouiller', exact: true }));
    if (!(await bt.count())) await page!.getByRole('button', { name: 'Actions' }).first().click();
    await bt.first().click();
    await ready(page!);
    expect((await order(c.orderId)).locked).toBe(true);
    await expect(page!.getByText('Verrouillé').first()).toBeVisible();
    (globalThis as any).__lockedOrder = c.orderId;
  });

  await m.row(S, 'Déverrouiller', async () => {
    const id = (globalThis as any).__lockedOrder as string | undefined;
    if (!id) throw new Skip('no locked order (Verrouiller failed)');
    await go(id);
    const bt = page!.getByRole('button', { name: 'Déverrouiller', exact: true }).or(page!.getByRole('menuitem', { name: 'Déverrouiller', exact: true }));
    if (!(await bt.count())) await page!.getByRole('button', { name: 'Actions' }).first().click();
    await bt.first().click();
    await ready(page!);
    expect((await order(id)).locked).toBe(false);
  });

  await m.row(S, 'Mettre en devis', async () => {
    const c = await takeBy('cancelled_order', async (x) => (await order(x.orderId)).status === 'cancelled');
    await go(c.orderId);
    await openMenu(page!, 'Dupliquer');
    await page!.getByRole('button', { name: 'Mettre en devis', exact: true }).click();
    await expect(page!).toHaveURL(/\/a\/ventes\/devis\/[0-9a-f-]{36}$/);
    expect((await order(c.orderId)).status).toBe('cancelled');
    expect((await api.op<any>('quotes.get', { quoteId: page!.url().split('/').pop()! })).status).toBe('draft');
  });

  await m.row(S, 'Devis (smart button)', async () => {
    const c = take('order');
    await go(c.orderId);
    await page!.getByRole('link', { name: /Devis/ }).or(page!.getByRole('button', { name: /^Devis/ })).first().click();
    await ready(page!);
    await expect(page!).toHaveURL(new RegExp(`/a/ventes/devis/${c.quoteId}`));
  });

  await m.row(S, 'Livraison / Livraison n (smart)', async () => {
    const c = await takeBy('delivered', async (x) => (await order(x.orderId)).deliveries.length >= 1);
    await go(c.orderId);
    await page!.getByRole('link', { name: /Livraison/ }).or(page!.getByRole('button', { name: /Livraison/ })).first().click();
    await ready(page!);
    await expect(page!).toHaveURL(/\/a\/inventaire\//);
  });

  await m.row(S, 'Factures n (smart)', async () => {
    const c = await takeBy('invoice_posted', async (x) => (await order(x.orderId)).invoices.length >= 1);
    await go(c.orderId);
    const o = await order(c.orderId);
    await page!.getByRole('link', { name: /Factures?\b/ }).or(page!.getByRole('button', { name: /Factures?\b/ })).first().click();
    await ready(page!);
    await expect(page!).toHaveURL(o.invoices.length === 1 ? new RegExp(`/a/ventes/factures/${o.invoices[0].id}`) : /\/a\/ventes\/factures/);
  });

  await m.row(S, 'Imprimer (gear)', async () => {
    const c = take('order');
    await go(c.orderId);
    const o = await order(c.orderId);
    const pdf = await clickForPdf(page!, () => openMenu(page!, 'Imprimer'));
    const text = pdfText(pdf);
    expect(text).toContain(o.displayNumber);
    expect(text).toContain(fmt(o.ttcCentimes));
    expect(text).toContain(o.customerName.slice(0, 12));
    // a cancelled order prints the ANNULÉ mark
    const cn = await takeBy('cancelled_order', async (x) => (await order(x.orderId)).status === 'cancelled');
    await go(cn.orderId);
    const pdf2 = await clickForPdf(page!, () => openMenu(page!, 'Imprimer'));
    expect(pdfText(pdf2)).toMatch(/ANNUL/);
  });

  await m.row(S, 'Dupliquer / Supprimer / Partager (gear)', async () => {
    const c = take('order');
    await go(c.orderId);
    const items = await gearItems(page!);
    expect(items).not.toContain('Supprimer');
    expect(items).toContain('Dupliquer');
    expect(items).toContain('Partager');
    await openMenu(page!, 'Partager');
    await expect(page!.getByLabel('Lien interne')).toHaveValue(page!.url());
    await page!.keyboard.press('Escape');
    await openMenu(page!, 'Dupliquer');
    await page!.getByRole('button', { name: 'Mettre en devis' }).click();
    await expect(page!).toHaveURL(/\/a\/ventes\/devis\/[0-9a-f-]{36}$/);
    const q = await api.op<any>('quotes.get', { quoteId: page!.url().split('/').pop()! });
    expect(q.status).toBe('draft');
    expect(q.customerId).toBe((await order(c.orderId)).customerId);
  });
});

