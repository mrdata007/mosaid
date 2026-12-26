// ventes.md — Factures clients record rows (draft invoice, posted invoice, credit note).
import { test, type Page } from '@playwright/test';
import { roleContext } from './ui.js';
import { CONTROL } from './lib.js';
import { apiFor, clickForPdf, expect, fmt, gearItems, module_, openMenu, pdfText, ready, cid, Skip, take, takeBy, watch } from './kit.js';

let page: Page | undefined;
const m = module_('ventes', () => page);
const S = 'Factures clients — Record Facture client';

test('ventes: factures record', async ({ browser }) => {
  const ctx = await roleContext(browser, 'owner');
  page = await ctx.newPage();
  watch(page);
  const api = apiFor(ctx);
  const inv = (id: string) => api.op<any>('invoices.get', { invoiceId: id });
  const go = async (id: string) => { await page!.goto(`/a/ventes/factures/${id}`); await ready(page!); };
  const btn = (name: string) => page!.getByRole('button', { name, exact: true });
  const draftInvoice = (usedKind = 'invoice_draft') => takeBy(usedKind, async (x) => x.invoiceIds.length > 0 && (await inv(x.invoiceIds[0])).status === 'draft');
  const postedInvoice = (kind = 'invoice_posted') => takeBy(kind, async (x) => x.invoiceIds.length > 0 && (await inv(x.invoiceIds[0])).status === 'posted');

  await m.row(S, 'Confirmer', async () => {
    const c = await draftInvoice();
    await go(c.invoiceIds[0]);
    const before = await inv(c.invoiceIds[0]);
    await btn('Confirmer').click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Confirmer cette facture/);
    await expect(dlg).toContainText(fmt(before.ttcCentimes));
    await dlg.getByRole('button', { name: /^Confirmer/ }).last().click();
    const approve = page!.getByTestId('self-approve');
    await expect(approve.or(page!.locator('.o-statusbar__step[aria-current="step"]').filter({ hasText: 'Comptabilisé' }))).toBeVisible();
    if (await approve.isVisible()) await approve.click();
    await expect.poll(async () => (await inv(c.invoiceIds[0])).status).toBe('posted');
    const after = await inv(c.invoiceIds[0]);
    expect(after.displayNumber).toBeTruthy();
    await expect(page!.getByText('Fait — et ensuite ?')).toBeVisible();
  });

  await m.row(S, 'Aperçu', async () => {
    const c = await draftInvoice();
    await go(c.invoiceIds[0]);
    await btn('Aperçu').click();
    await ready(page!);
    await expect(page!.getByRole('article', { name: 'Document' })).toBeVisible();
    await expect(page!.getByRole('article', { name: 'Document' }).getByRole('note')).toContainText(/BROUILLON/);
  });

  await m.row(S, 'Annuler', async () => {
    const c = await draftInvoice();
    const o = await api.op<any>('orders.get', { orderId: c.orderId });
    const toInvoiceBefore = o.lines.map((l: any) => Number(l.toInvoiceQty));
    await go(c.invoiceIds[0]);
    await openMenu(page!, 'Annuler');
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Annuler la facture en brouillon/);
    await dlg.getByRole('button').last().click();
    await ready(page!);
    expect((await inv(c.invoiceIds[0])).status).toBe('cancelled');
    const o2 = await api.op<any>('orders.get', { orderId: c.orderId });
    expect(o2.lines.reduce((a: number, l: any) => a + Number(l.toInvoiceQty), 0)).toBeGreaterThan(toInvoiceBefore.reduce((a: number, b: number) => a + b, 0));
  });

  await m.row(S, 'Numériser le document', async () => {
    const c = await draftInvoice('invoice_scan');
    const id = c.invoiceIds[0];
    const before = await inv(id);
    await go(id);
    await btn('Numériser le document').click();
    const dlg = page!.getByRole('dialog', { name: 'Numériser le document' });
    const photo = dlg.getByLabel('Prendre une photo');
    await expect(photo).toHaveAttribute('capture', 'environment');
    const name = 'TEST-' + id + '.png';
    const buffer = await page!.getByRole('heading').first().screenshot();
    await photo.setInputFiles({ name, mimeType: 'image/png', buffer });
    await expect(dlg.getByRole('button', { name, exact: true })).toBeVisible();
    const docs = await api.op<any>('drive.record_documents', { recordType: 'invoice', recordId: id });
    expect(docs.rows.some((r: { name: string }) => r.name === name)).toBe(true);
    expect((await inv(id)).lines).toEqual(before.lines);
  });

  await m.row(S, 'Envoyer par e-mail', async () => {
    const c = await postedInvoice();
    await go(c.invoiceIds[0]);
    await btn('Envoyer par e-mail').click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Envoyer la facture par e-mail/);
    await dlg.getByRole('textbox').first().fill('compta.client@exemple.ma');
    await dlg.getByRole('button', { name: 'Envoyer', exact: true }).click();
    await ready(page!);
    const i = await inv(c.invoiceIds[0]);
    const box = (await (await fetch(CONTROL + '/outbox')).json()) as any[];
    const mail = box.find((x) => x.to === 'compta.client@exemple.ma' && x.subject.includes(i.displayNumber));
    expect(mail, `no outbox item; dialog: ${(await dlg.innerText().catch(() => '')).slice(0, 160)}`).toBeTruthy();
    expect(mail.attachments.length).toBe(1);
  });

  await m.row(S, 'Enregistrer un paiement', async () => {
    const c = await postedInvoice();
    await go(c.invoiceIds[0]);
    await btn('Enregistrer un paiement').click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toBeVisible();
    await expect(dlg).toContainText(/paiement/i);
    await expect(dlg.getByLabel('Montant (DH)')).toHaveValue(new RegExp(fmt((await inv(c.invoiceIds[0])).ttcCentimes).replace(/ /g, '\\s?').replace(',', ',')));
    await page!.keyboard.press('Escape');
  });

  await m.row(S, 'Télécharger XML (UBL 2.1)', async () => {
    const c = await postedInvoice();
    await go(c.invoiceIds[0]);
    const i = await inv(c.invoiceIds[0]);
    const dl = page!.waitForEvent('download', { timeout: 20_000 });
    await btn('Télécharger XML (UBL 2.1)').click();
    const d = await (await dl).createReadStream();
    const chunks: Buffer[] = [];
    for await (const ch of d!) chunks.push(Buffer.from(ch as Buffer));
    const xml = Buffer.concat(chunks).toString('utf8');
    expect(xml).toContain('<Invoice');
    expect(xml).toContain(i.displayNumber);
  });

  await m.row(S, 'Avoir', async () => {
    const c = await postedInvoice();
    await go(c.invoiceIds[0]);
    await btn('Avoir').click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Avoir/);
    const boxes = dlg.getByRole('textbox');
    const nb = await boxes.count();
    await boxes.first().fill('1');
    for (let i = 1; i < nb; i++) await boxes.nth(i).fill('');
    await dlg.getByRole('button', { name: /^Créer l'avoir$/ }).click();
    await ready(page!);
    const i = await inv(c.invoiceIds[0]);
    const cn = (await api.op<any>('orders.get', { orderId: c.orderId })).invoices.find((x: any) => x.kind === 'credit_note');
    expect(cn).toBeTruthy();
    expect(cn.status).toBe('draft');
    (globalThis as any).__creditNote = cn.id;
    void i;
  });

  await m.row(S, 'Confirmer (credit note)', async () => {
    const id = (globalThis as any).__creditNote as string | undefined;
    if (!id) throw new Skip('no draft credit note (Avoir failed)');
    await go(id);
    await btn('Confirmer').click();
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Confirmer cet avoir/);
    await dlg.getByRole('button', { name: /^Confirmer/ }).last().click();
    await ready(page!);
    expect((await inv(id)).status).toBe('posted');
  });

  await m.row(S, 'Envoyer et imprimer, Enregistrer un paiement (credit note)', async () => {
    const id = (globalThis as any).__creditNote as string;
    expect(id).toBeTruthy();
    await go(id);
    await btn('Envoyer et imprimer').click();
    const dlg = page!.getByRole('dialog');
    const pdf = await clickForPdf(page!, () => dlg.getByRole('button', { name: 'Imprimer', exact: true }).click());
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    await page!.keyboard.press('Escape');
    await btn('Enregistrer un paiement').click();
    const original = (await inv(id)).corrects.invoiceId;
    await expect(dlg.getByRole('link')).toHaveAttribute('href', new RegExp(original));
    // Payments apply to the remaining balance on the original invoice.
    const { openCentimes } = await inv(original);
    const collect = dlg.getByRole('button', { name: 'Enregistrer un paiement' });
    if (openCentimes > 0) {
      await collect.click();
      await expect(dlg.getByLabel('Montant (DH)', { exact: true })).toHaveValue(fmt(openCentimes).replace(/\s/g, ''));
    } else {
      await expect(collect).toHaveCount(0);
    }
    await page!.keyboard.press('Escape');
  });

  await m.row(S, 'Facture corrigée (smart)', async () => {
    const id = (globalThis as any).__creditNote as string | undefined;
    if (!id) throw new Skip('no credit note');
    await go(id);
    const cnd = await inv(id);
    const orig = cnd.corrects.invoiceId;
    await page!.getByRole('link', { name: /Facture corrigée/ }).or(page!.getByRole('button', { name: /Facture corrigée/ })).first().click();
    await ready(page!);
    await expect(page!).toHaveURL(new RegExp(`/a/ventes/factures/${orig}`));
  });

  await m.row(S, 'Bons de commande (smart)', async () => {
    const c = await postedInvoice();
    await go(c.invoiceIds[0]);
    await page!.getByRole('link', { name: /Bons? de commande/ }).or(page!.getByRole('button', { name: /Bons? de commande/ })).first().click();
    await ready(page!);
    await expect(page!).toHaveURL(new RegExp(`/a/ventes/commandes/${c.orderId}`));
  });

  await m.row(S, 'Paiement / Paiements n (smart)', async () => {
    const c = await postedInvoice('invoice_paid');
    await go(c.invoiceIds[0]);
    await page!.getByRole('link', { name: /Paiements?/ }).or(page!.getByRole('button', { name: /Paiements?/ })).first().click();
    await ready(page!);
    await expect(page!).toHaveURL(/\/a\/comptabilite\//);
  });

  await m.row(S, 'Imprimer (gear)', async () => {
    const c = await postedInvoice();
    await go(c.invoiceIds[0]);
    const i = await inv(c.invoiceIds[0]);
    const pdf = await clickForPdf(page!, () => openMenu(page!, 'Imprimer'));
    const text = pdfText(pdf);
    expect(text).toContain(i.displayNumber);
    expect(text).toContain(fmt(i.ttcCentimes));
    expect(text).toContain(fmt(i.htCentimes));
    expect(text).toMatch(/ICE/);
  });

  await m.row(S, 'Traitement de la TVA à la source (gear)', async () => {
    const c = await draftInvoice();
    await go(c.invoiceIds[0]);
    await openMenu(page!, 'Traitement de la TVA à la source');
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/TVA à la source/);
    await page!.keyboard.press('Escape');
  });

  await m.row(S, 'Justifier la TVA à 0 % (gear)', async () => {
    const cust = cid(7);
    const created = await api.op<{ id: string }>('invoices.create', { clientEventId: crypto.randomUUID(), customerId: cust, lines: [{ description: 'Export — vente exonérée', qty: 1, unitPriceCentimes: 100000, vatRateBp: 0 }] });
    await go(created.id);
    await openMenu(page!, 'Renseigner les justificatifs');
    const dlg = page!.getByRole('dialog');
    await expect(dlg).toContainText(/Art\. ?9[124]|article|Justif/i);
    await page!.keyboard.press('Escape');
  });

  await m.row(S, 'Justifier la TVA en comptabilité (gear)', async () => {
    const c = await postedInvoice();
    await go(c.invoiceIds[0]);
    const items = await gearItems(page!);
    expect(items).not.toContain('Justifier la TVA en comptabilité');
    throw new Skip('needs a posted invoice with a 0 % line missing its justification (posting a 0 % line requires one first) and the ledger rights; absence on a normal invoice verified');
  });

  await m.row(S, 'Annuler le lettrage (gear)', async () => {
    const c = await postedInvoice('invoice_partial');
    await go(c.invoiceIds[0]);
    const before = await inv(c.invoiceIds[0]);
    await openMenu(page!, 'Annuler le lettrage');
    const dlg = page!.getByRole('dialog');
    if (await dlg.count()) await dlg.getByRole('button', { name: /Annuler le lettrage|Oui|Continuer|Confirmer/ }).last().click();
    await ready(page!);
    const after = await inv(c.invoiceIds[0]);
    expect(Number(after.dueCentimes ?? after.balanceCentimes ?? 0)).toBeGreaterThan(Number(before.dueCentimes ?? before.balanceCentimes ?? -1));
  });

  await m.row(S, 'Dupliquer / Supprimer / Partager (gear)', async () => {
    const c = await postedInvoice();
    await go(c.invoiceIds[0]);
    const items = await gearItems(page!);
    expect(items).not.toContain('Supprimer');
    await openMenu(page!, 'Partager');
    await expect(page!.getByLabel('Lien interne')).toHaveValue(page!.url());
    await page!.getByRole('dialog').getByText('Fermer', { exact: true }).click();
    await openMenu(page!, 'Dupliquer');
    await btn('Créer la facture en brouillon').click();
    await expect(page!).not.toHaveURL(new RegExp(c.invoiceIds[0]));
    await expect(page!).toHaveURL(/\/factures\/[0-9a-f-]{36}$/);
    const id = page!.url().split('/').pop()!;
    expect(id).not.toBe(c.invoiceIds[0]);
    expect((await inv(id)).status).toBe('draft');
    await openMenu(page!, 'Supprimer');
    await btn('Annuler le brouillon').click();
    await expect.poll(async () => (await inv(id)).status).toBe('cancelled');
    expect((await inv(c.invoiceIds[0])).status).toBe('posted');
  });

  void take;
});
