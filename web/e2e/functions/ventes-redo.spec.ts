// Second pass for the rows whose first run depended on pooled seed records: each row here builds its OWN fresh records through the API.
import { test, type Page } from '@playwright/test';
import { roleContext } from './ui.js';
import { apiFor, expect, fmt, module_, openMenu, Partial, ready, Skip, watch } from './kit.js';

let page: Page | undefined;
const m = module_('ventes', () => page);
const O = 'Devis et commandes — Commandes — Record Bon de commande';
const I = 'Factures clients — Record Facture client';

test('ventes: redo', async ({ browser }) => {
  const ctx = await roleContext(browser, 'owner');
  const checker = apiFor(await roleContext(browser, 'checker'));
  page = await ctx.newPage();
  watch(page);
  const api = apiFor(ctx);
  const go = async (p: string) => { await page!.goto(p); await ready(page!); await page!.waitForTimeout(1200); };
  const btn = (name: string) => page!.getByRole('button', { name, exact: true });
  const order = (id: string) => api.op<any>('orders.get', { orderId: id });
  const inv = (id: string) => api.op<any>('invoices.get', { invoiceId: id });

  const freshCustomer = async () => {
    const n = Math.floor(Math.random() * 1e6);
    const c = await api.op<{ id: string }>('customers.create', { name: `Client redo ${n}`, legal: { isCompany: true, legalName: `Client redo ${n} SARL`, ice: `9${String(n).padStart(14, '0')}`, address: '1 Rue Test', city: 'Settat', paymentTermsDays: 30 } });
    for (let i = 0; i < 5; i++) {
      const w = await checker.op<any[]>('checks.waiting', {});
      const mine = w.filter((x) => x.subjectType === 'customer' && x.subjectId === c.id);
      for (const x of mine) await checker.op('checks.decide', { checkId: x.id, approve: true, note: null });
      if (mine.length) break;
    }
    return c.id;
  };
  const freshOrder = async (customerId?: string) => {
    const cust = customerId ?? (await freshCustomer());
    const q = await api.op<{ id: string }>('quotes.create', { customerId: cust, lines: [{ description: 'Pose et montage', qty: 3, unitPriceCentimes: 30000, vatRateBp: 2000 }, { description: 'Étude', qty: 1, unitPriceCentimes: 150000, vatRateBp: 2000 }], clientEventId: crypto.randomUUID() });
    const { orderId } = await api.op<{ orderId: string }>('quotes.confirm', { quoteId: q.id });
    return { cust, orderId, quoteId: q.id };
  };
  const draftInvoice = async (o: { cust: string; orderId: string }) => {
    const ord = await order(o.orderId);
    const lines = ord.lines.map((l: any) => ({ itemId: l.itemId ?? undefined, description: l.description, unitId: l.unitId ?? undefined, qty: Number(l.toInvoiceLineQty), unitPriceCentimes: l.unitPriceCentimes, vatRateBp: l.vatRateBp, salesOrderLineId: l.orderLineId }));
    return (await api.op<{ id: string }>('invoices.create', { clientEventId: crypto.randomUUID(), customerId: o.cust, lines, salesOrderId: o.orderId })).id;
  };
  const approveFirstInvoice = async (invoiceId: string) => {
    await expect.poll(async () => (await checker.op<any[]>('checks.waiting', {})).some((x) => x.subjectType === 'invoice' && x.subjectId === invoiceId), { timeout: 12000 }).toBe(true);
    for (const x of (await checker.op<any[]>('checks.waiting', {})).filter((y) => y.subjectType === 'invoice' && y.subjectId === invoiceId)) await checker.op('checks.decide', { checkId: x.id, approve: true, note: null });
  };

  await m.row(O, 'Créer une livraison', async () => {
    const o = await freshOrder();
    // a stockable line so there is something to deliver
    const items = await api.op<any[]>('items.list', {});
    const it = items.find((x) => x.code === 'CH180');
    const q = await api.op<{ id: string }>('quotes.create', { customerId: o.cust, lines: [{ itemId: it.id, description: it.name, qty: 2, unitPriceCentimes: 450000, vatRateBp: 2000 }], clientEventId: crypto.randomUUID() });
    const { orderId } = await api.op<{ orderId: string }>('quotes.confirm', { quoteId: q.id });
    const stockBefore = Number((await api.op<any[]>('items.list', {})).find((x) => x.code === 'CH180').qtyBase);
    await go(`/a/ventes/commandes/${orderId}`);
    await btn('Créer une livraison').click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Créer une livraison/);
    const whSel = await dlg.getByText(/Emplacement d.origine/).count();
    await dlg.getByRole('button', { name: /Créer le bon de livraison/ }).click();
    await expect.poll(async () => (await order(orderId)).deliveries.length, { timeout: 10000 }).toBe(1);
    const o2 = await order(orderId);
    expect(o2.deliveries[0].status).toBe('draft');
    expect(Number((await api.op<any[]>('items.list', {})).find((x) => x.code === 'CH180').qtyBase)).toBe(stockBefore); // stock moves only when validated
    await expect(page!).toHaveURL(/\/a\/inventaire\//);
    if (!whSel) throw new Partial('works; the dialog shows only the line quantities: no « Emplacement d\'origine » selector as the map says (default warehouse is used)');
  });

  await m.row(O, 'Créer une facture', async () => {
    const o = await freshOrder();
    await go(`/a/ventes/commandes/${o.orderId}`);
    await btn('Créer une facture').click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Facture normale/);
    await dlg.getByRole('button', { name: /Créer une facture en brouillon/ }).click();
    await expect.poll(async () => (await order(o.orderId)).invoices.length, { timeout: 10000 }).toBe(1);
    const i = await inv((await order(o.orderId)).invoices[0].id);
    expect(i.status).toBe('draft');
    expect(i.ttcCentimes).toBe((await order(o.orderId)).ttcCentimes);
  });

  await m.row(O, 'Annuler', async () => {
    const o = await freshOrder();
    await go(`/a/ventes/commandes/${o.orderId}`);
    const n = (await order(o.orderId)).displayNumber;
    await openMenu(page!, 'Annuler');
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(new RegExp(`Annuler la commande ${n}`));
    await dlg.getByRole('button').last().click();
    await expect.poll(async () => (await order(o.orderId)).status, { timeout: 10000 }).toBe('cancelled');
  });

  await m.row(O, 'Déverrouiller', async () => {
    await api.op('company.set_lock_confirmed_orders', { on: true });
    const o = await freshOrder(); // born locked while the setting is on
    expect((await order(o.orderId)).locked).toBe(true);
    await go(`/a/ventes/commandes/${o.orderId}`);
    const bt = page!.getByRole('button', { name: 'Déverrouiller', exact: true }).or(page!.getByRole('menuitem', { name: 'Déverrouiller', exact: true }));
    if (!(await bt.count())) await page!.getByRole('button', { name: 'Actions' }).first().click();
    await bt.first().click();
    await expect.poll(async () => (await order(o.orderId)).locked, { timeout: 10000 }).toBe(false);
    await api.op('company.set_lock_confirmed_orders', { on: false });
  });

  let creditSource: { id: string; orderId: string } | undefined;
  await m.row(I, 'Confirmer', async () => {
    const o = await freshOrder();
    const id = await draftInvoice(o);
    await go(`/a/ventes/factures/${id}`);
    const before = await inv(id);
    const confirmSheet = async () => {
      await btn('Confirmer').click();
      const d = page!.getByRole('dialog');
      await expect(d).toContainText(/Confirmer cette facture|Vérification requise/);
      return d;
    };
    let dlg = await confirmSheet();
    if (/Confirmer cette facture/.test(await dlg.innerText())) {
      await expect(dlg).toContainText(fmt(before.ttcCentimes));
      await dlg.getByRole('button', { name: /^Confirmer la facture/ }).click();
      await page!.waitForTimeout(1500);
      dlg = page!.getByRole('dialog');
    }
    if (await dlg.count() && /Vérification requise/.test(await dlg.innerText())) {
      await dlg.getByRole('button', { name: /Demander la vérification/ }).click();
      await approveFirstInvoice(id);
      await go(`/a/ventes/factures/${id}`);
      dlg = await confirmSheet();
      await dlg.getByRole('button', { name: /^Confirmer la facture/ }).click();
    }
    await expect.poll(async () => (await inv(id)).status, { timeout: 12000 }).toBe('posted');
    expect((await inv(id)).displayNumber).toMatch(/^FA-2026-/);
    await expect(page!.getByText('Fait — et ensuite ?')).toBeVisible();
    creditSource = { id, orderId: o.orderId };
  });

  await m.row(I, 'Annuler', async () => {
    const o = await freshOrder();
    const id = await draftInvoice(o);
    await go(`/a/ventes/factures/${id}`);
    await openMenu(page!, 'Annuler');
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Annuler la facture en brouillon/);
    await dlg.getByRole('button').last().click();
    await expect.poll(async () => (await inv(id)).status, { timeout: 10000 }).toBe('cancelled');
    expect((await order(o.orderId)).lines.every((l: any) => Number(l.toInvoiceQty) > 0)).toBe(true);
  });

  await m.row(I, 'Avoir', async () => {
    if (!creditSource) throw new Skip('no posted invoice (Confirmer failed)');
    await go(`/a/ventes/factures/${creditSource.id}`);
    await btn('Avoir').click();
    const dlg = page!.getByRole('dialog');
    const boxes = dlg.getByRole('textbox');
    const nb = await boxes.count();
    await boxes.first().fill('1');
    for (let i = 1; i < nb; i++) await boxes.nth(i).fill('');
    await dlg.getByRole('button', { name: /^Créer l'avoir$/ }).click();
    await expect.poll(async () => (await order(creditSource!.orderId)).invoices.filter((x: any) => x.kind === 'credit_note').length, { timeout: 10000 }).toBe(1);
    const cn = (await order(creditSource.orderId)).invoices.find((x: any) => x.kind === 'credit_note');
    expect(cn.status).toBe('draft');
    (globalThis as any).__cn = cn.id;
  });

  await m.row(I, 'Confirmer (credit note)', async () => {
    const id = (globalThis as any).__cn as string | undefined;
    if (!id) throw new Skip('no draft credit note (Avoir failed)');
    await go(`/a/ventes/factures/${id}`);
    await btn('Confirmer').click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Confirmer cet avoir|Vérification|Confirmer/);
    const txt = await dlg.innerText();
    if (/Vérification requise/.test(txt)) throw new Error(`credit note refused: ${txt.slice(0, 200)}`);
    await dlg.getByRole('button', { name: /^Confirmer/ }).last().click();
    await expect.poll(async () => (await inv(id)).status, { timeout: 12000 }).toBe('posted');
  });

  await m.row(I, 'Facture corrigée (smart)', async () => {
    const id = (globalThis as any).__cn as string | undefined;
    if (!id || !creditSource) throw new Skip('no credit note');
    await go(`/a/ventes/factures/${id}`);
    await page!.getByRole('link', { name: /Facture corrigée/ }).or(page!.getByRole('button', { name: /Facture corrigée/ })).first().click();
    await ready(page!);
    await expect(page!).toHaveURL(new RegExp(`/a/ventes/factures/${creditSource.id}`));
  });

  await m.row(I, 'Justifier la TVA à 0 % (gear)', async () => {
    const cust = await freshCustomer();
    const created = await api.op<{ id: string }>('invoices.create', { clientEventId: crypto.randomUUID(), customerId: cust, lines: [{ description: 'Export — vente exonérée', qty: 1, unitPriceCentimes: 100000, vatRateBp: 0 }] });
    await go(`/a/ventes/factures/${created.id}`);
    await openMenu(page!, 'Renseigner les justificatifs');
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/9[124]|justif/i);
    throw new Partial('works, but the gear label in the live app is « Renseigner les justificatifs » (the map said « Justifier la TVA à 0 % »)');
  });
});
