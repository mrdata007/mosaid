// V5 À facturer in the built app (orders.* and invoices.* answered by the invented fixtures): order ->
// "Créer une facture" -> a double click makes ONE draft -> Confirmer -> the order shows Facturé; the
// not_live and check_required answers each get their plain-French dialog; a role without payments.view
// sees no payment figure; Commandes à facturer / Bons de livraison à facturer / Ventes incitatives.
import { expect, test, type Page } from './settled';
import { DEMO_CUSTOMERS } from '../src/apps/ventes/fixtures';
import { demoOrder, demoPolicyOrder, FORM_ORDERS } from '../src/apps/ventes/commandes.fixtures';
import { invoicesCreate, invoicesGet } from '@erp/contract';
import { demoInvoice, FORM_INVOICES } from '../src/apps/ventes/factures.fixtures';
import { DEMO_PERMISSIONS } from '../src/apps/fixtures';
import { defaultOps, mockApi, formAction } from './mock-api';
import { fullForm } from './full-form';

const WITH_PAYMENTS = [...DEMO_PERMISSIONS, 'payments.view'];

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

test('order -> Créer une facture -> double click makes ONE draft -> Confirmer -> the order shows Facturé', async ({ page, isMobile }) => {
  const seen = await mockApi(page, { invoicingLive: true, permissions: WITH_PAYMENTS });
  await page.goto(`/a/ventes/commandes/${FORM_ORDERS.toInvoice}`);
  await expect(page.getByRole('heading', { level: 1, name: 'BC-2026-0087' })).toBeVisible();
  await page.getByRole('button', { name: 'Créer une facture', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Créer les factures' });
  await expect(dialog.getByRole('radio', { name: 'Facture normale' })).toBeChecked();
  // 1568: one open order: the Acompte choices are live, Facture normale stays the default
  await expect(dialog.getByRole('radio', { name: /Acompte \(pourcentage\)/ })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Créer une facture en brouillon' }).dblclick();
  await expect(page).toHaveURL(/\/a\/ventes\/factures\/0{8}-0000-4000-8002-0{11}1$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Brouillon' })).toBeVisible();
  const creates = seen.filter((r) => r.path === '/v1/op/invoices.create').map((r) => r.body as { clientEventId: string });
  expect(creates.length).toBeGreaterThanOrEqual(1);
  expect(new Set(creates.map((c) => c.clientEventId)).size).toBe(1);
  // Confirmer: numbered, Comptabilisée, Montant dû from the server
  await page.getByRole('button', { name: 'Confirmer', exact: true }).click();
  // FW1 (MOS-UX-004): Confirmer asks once first (number, totals, consequence)
  await page.getByRole('dialog', { name: 'Confirmer cette facture ?' }).getByRole('button', { name: 'Confirmer la facture' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'FA-2026-0012' })).toBeVisible();
  await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Comptabilisée');
  await expect(page.locator('.o-totals__row[data-due]')).toContainText('17 040,00');
  // back to the order: Factures 1 (one draft only), Facturé = the delivered quantities
  await page.getByRole('link', { name: /Commandes clients\s*1/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'BC-2026-0087' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Factures\s*1/ })).toBeVisible();
  // the confirmed order is on its reading page on a computer: the lines table is in the full form
  await fullForm(page, isMobile);
  // line 1: Quantité 2 · Livré 2 · Facturé 2 (was 0 before the draft); a quantity has no needless decimals
  await expect(page.locator('.o-lines__row').first().locator('td', { hasText: /^2$/ })).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Créer une facture', exact: true })).toHaveCount(0);
});

test("mixed order (service + 'order' item + 'delivery' item not delivered): one draft of two lines, posts without a location", async ({ page }) => {
  const seen = await mockApi(page, { invoicingLive: true, permissions: WITH_PAYMENTS, orders: [demoPolicyOrder(['service', 'order', 'delivery'])] });
  await page.goto(`/a/ventes/commandes/${FORM_ORDERS.open}`);
  await page.getByRole('button', { name: 'Créer une facture', exact: true }).click();
  await page.getByRole('dialog', { name: 'Créer les factures' }).getByRole('button', { name: 'Créer une facture en brouillon' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Brouillon' })).toBeVisible();
  await expect(page.locator('.o-lines__row')).toHaveCount(2);
  const creates = seen.filter((r) => r.path === '/v1/op/invoices.create').map((r) => r.body as { lines: { qty: number }[] });
  expect(creates.map((c) => c.lines.map((l) => l.qty))).toEqual([[1, 8]]);
  await page.getByRole('button', { name: 'Confirmer', exact: true }).click();
  // FW1 (MOS-UX-004): Confirmer asks once first (number, totals, consequence)
  await page.getByRole('dialog', { name: 'Confirmer cette facture ?' }).getByRole('button', { name: 'Confirmer la facture' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'FA-2026-0012' })).toBeVisible();
  expect(seen.filter((r) => r.path === '/v1/op/invoices.post').map((r) => (r.body as { deliverLocationId: unknown }).deliverLocationId)).toEqual([null]);
});

test('already invoiced or a draft exists (over_invoiced): plain reason and Voir les factures, no draft', async ({ page }) => {
  const over = { op: invoicesCreate, answer: () => ({ status: 400, body: { code: 'over_invoiced' } }) };
  await mockApi(page, { first: [over] });
  await page.goto(`/a/ventes/commandes/${FORM_ORDERS.toInvoice}`);
  await page.getByRole('button', { name: 'Créer une facture', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: 'Créer les factures' });
  await dlg.getByRole('button', { name: 'Créer une facture en brouillon' }).click();
  await expect(dlg.getByRole('alert')).toHaveText('Déjà facturé ou brouillon existant. Fermez et vérifiez la liste des factures.');
  await dlg.getByRole('button', { name: 'Voir les factures' }).click();
  await expect(page).toHaveURL(new RegExp(`/a/ventes/commandes/${FORM_ORDERS.toInvoice}$`));
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Avoir on a posted invoice: the button makes one draft credit note (Avoir client), Confirmer posts it', async ({ page, isMobile }) => {
  const seen = await mockApi(page, { invoicingLive: true, permissions: WITH_PAYMENTS });
  await page.goto(`/a/ventes/factures/${FORM_INVOICES.posted}`);
  await formAction(page, isMobile, 'Avoir');
  const dlg = page.getByRole('dialog', { name: 'Avoir' });
  await dlg.getByRole('button', { name: "Créer l'avoir", exact: true }).dblclick();
  await expect(page.getByRole('heading', { level: 1, name: 'Brouillon' })).toBeVisible();
  await expect(page.getByText('Avoir client')).toBeVisible();
  const creates = seen.filter((r) => r.path === '/v1/op/credit_notes.create').map((r) => r.body as { clientEventId: string; lines: unknown[] });
  expect(new Set(creates.map((c) => c.clientEventId)).size).toBe(1);
  expect(creates[0]!.lines).toHaveLength(2);
  await page.getByRole('button', { name: 'Confirmer', exact: true }).click();
  // FW1 (MOS-UX-004): Confirmer asks once first (number, totals, consequence)
  await page.getByRole('dialog', { name: 'Confirmer cet avoir ?' }).getByRole('button', { name: "Confirmer l'avoir" }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'AV-2026-0001' })).toBeVisible();
});

test('Confirmer while invoicing is not live: banner on the draft, Confirmer disabled, nothing posted', async ({ page }) => {
  const seen = await mockApi(page);
  await page.goto(`/a/ventes/factures/${FORM_INVOICES.draft}`);
  await expect(page.getByText("La facturation n'est pas encore active pour votre société")).toBeVisible();
  // B19: the server would refuse (not_live), so the button is off and says what to do; the dialog is covered by the unit tests
  await expect(page.getByRole('button', { name: 'Confirmer', exact: true })).toBeDisabled();
  await expect(page.getByRole('link', { name: 'Activer la facturation officielle' }).or(page.getByText("Le propriétaire active la facturation officielle d'abord.")).first()).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(seen.filter((r) => r.path === '/v1/op/invoices.post')).toEqual([]);
  await expect(page.getByRole('heading', { level: 1, name: 'Brouillon' })).toBeVisible();
});

test('Confirmer for a customer not checked yet: the check_required dialog asks the Checker', async ({ page }) => {
  const seen = await mockApi(page, { invoicingLive: true, invoicing: { unchecked: [DEMO_CUSTOMERS[0]!.id] } });
  await page.goto(`/a/ventes/factures/${FORM_INVOICES.draft}`);
  await page.getByRole('button', { name: 'Confirmer', exact: true }).click();
  // FW1 (MOS-UX-004): Confirmer asks once first (number, totals, consequence)
  await page.getByRole('dialog', { name: 'Confirmer cette facture ?' }).getByRole('button', { name: 'Confirmer la facture' }).click();
  const dlg = page.getByRole('dialog', { name: 'Vérification requise avant confirmation' });
  await expect(dlg).toContainText('Première facture de ce client : doit être vérifiée');
  await dlg.getByRole('button', { name: 'Demander la vérification' }).click();
  await expect(page.getByText('Demande envoyée au Vérificateur')).toBeVisible();
  expect(seen.filter((r) => r.path === '/v1/op/invoices.request_check').map((r) => r.body)).toEqual([{ invoiceId: FORM_INVOICES.draft }]);
});

test('a role without payments.view: no payment pill, no Montant dû, no payment line (never 0)', async ({ page }) => {
  await mockApi(page, { invoicing: { paymentsView: false } });
  await page.goto(`/a/ventes/factures/${FORM_INVOICES.posted}`);
  await expect(page.getByRole('heading', { level: 1, name: 'FA-2026-0012' })).toBeVisible();
  await expect(page.locator('.o-ribbon')).toHaveCount(0);
  await expect(page.getByText('Montant dû')).toHaveCount(0);
  await expect(page.getByText(/Payé le/)).toHaveCount(0);
  await page.goto('/a/ventes/factures');
  await expect(page.getByText('FA-2026-0012')).toBeVisible();
  await expect(page.locator('td[data-col="payment"] .o-badge')).toHaveCount(0);
});

test('Commandes à facturer: from the menu, no facet, no Nouveau; Créer des factures on two orders', async ({ page, isMobile }) => {
  test.skip(isMobile, 'menus and selection on the desktop frame');
  const seen = await mockApi(page);
  await page.goto('/a/ventes/devis');
  await page.getByRole('button', { name: 'À facturer', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Commandes à facturer' }).click();
  await expect(page).toHaveURL(/\/a\/ventes\/a-facturer$/);
  await settle(page);
  await expect(page.locator('.o-searchview__facet')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Nouveau' })).toHaveCount(0);
  const rows = page.locator('tr.o-list__row');
  await rows.nth(0).locator('.o-check').click();
  await rows.nth(1).locator('.o-check').click();
  await page.getByRole('button', { name: 'Créer des factures' }).click();
  const dlg = page.getByRole('dialog', { name: 'Créer les factures' });
  await dlg.getByRole('button', { name: 'Créer une facture en brouillon' }).click();
  await expect(dlg.getByRole('listitem')).toHaveCount(2);
  const events = seen.filter((r) => r.path === '/v1/op/invoices.create').map((r) => (r.body as { clientEventId: string }).clientEventId);
  expect(new Set(events).size).toBe(2);
});

// 1568 Facture d'acompte: on an open order with nothing delivered, 30 % -> one invoices.create_deposit (double click),
// the draft opens titled Facture d'acompte; nothing sideways at 375 and 894 px, in French and in Arabic.
for (const width of [375, 894]) {
  test(`facture d'acompte from an open order at ${width} px (FR then AR)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const seen = await mockApi(page);
    await page.goto(`/a/ventes/commandes/${FORM_ORDERS.open}`);
    await expect(page.getByRole('heading', { level: 1, name: 'BC-2026-0087' })).toBeVisible();
    await page.getByRole('button', { name: 'Créer une facture', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Créer les factures' });
    // nothing to invoice yet: Facture normale is disabled with its reason, the percentage is chosen
    await expect(dialog.getByRole('radio', { name: 'Facture normale' })).toBeDisabled();
    await expect(dialog.getByText('Facture normale indisponible : aucune ligne à facturer.')).toBeVisible();
    await expect(dialog.getByRole('radio', { name: /Acompte \(pourcentage\)/ })).toBeChecked();
    const field = dialog.getByRole('textbox', { name: 'Pourcentage' });
    await field.fill('150');
    await expect(dialog.getByRole('alert')).toHaveText('Le pourcentage doit être compris entre 1 et 99 %.');
    await field.fill('30');
    await expect(dialog.getByRole('status')).toContainText('5 112,00');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const sideways = await dialog.evaluate((d) => [...d.querySelectorAll('*')].some((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible'));
    expect(sideways).toBe(false);
    await dialog.getByRole('button', { name: "Créer la facture d'acompte" }).dblclick();
    await expect(page).toHaveURL(/\/a\/ventes\/factures\/0{8}-0000-4000-8002-/);
    await expect(page.getByText("Facture d'acompte").first()).toBeVisible();
    const deposits = seen.filter((r) => r.path === '/v1/op/invoices.create_deposit').map((r) => r.body as { clientEventId: string; percentBp: number });
    expect(new Set(deposits.map((d) => d.clientEventId)).size).toBe(1);
    expect(deposits[0]!.percentBp).toBe(3000);
    // Arabic: the same dialog, right to left, Western digits
    await page.goto(`/a/ventes/commandes/${FORM_ORDERS.open}?lang=ar`);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await page.getByRole('button', { name: 'إنشاء فاتورة', exact: true }).click();
    const ar = page.getByRole('dialog', { name: 'إنشاء الفواتير' });
    await ar.getByRole('radio', { name: /تسبيق \(مبلغ ثابت\)/ }).check();
    await ar.getByRole('textbox', { name: 'المبلغ مع الضريبة' }).fill('17040');
    await expect(ar.getByRole('alert')).toHaveText('لا يمكن أن يتجاوز المبلغ مع الضريبة للتسبيق الحد الأقصى.');
    await expect(ar).not.toContainText(/[\u0660-\u0669]/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test.describe('gate 3: V5 screens', () => {
  test('Créer les factures dialog', async ({ page }) => {
    await mockApi(page);
    await page.goto(`/a/ventes/commandes/${FORM_ORDERS.toInvoice}`);
    await settle(page);
    await page.getByRole('button', { name: 'Créer une facture', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page).toHaveScreenshot('creer-factures-dialog.png');
  });

  test('draft invoice (C-11)', async ({ page }) => {
    // The confirmation preview shows today's invoice date and the computed due date.
    await page.clock.setFixedTime(new Date('2026-12-12T10:00:00Z'));
    await mockApi(page);
    await page.goto(`/a/ventes/factures/${FORM_INVOICES.draft}`);
    await expect(page.locator('.o-lines__row').first()).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('invoice-draft.png');
  });

  test('posted invoice, partly paid (C-11)', async ({ page }) => {
    await mockApi(page, { permissions: WITH_PAYMENTS });
    await page.goto(`/a/ventes/factures/${FORM_INVOICES.posted}`);
    await expect(page.locator('.o-ribbon')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('invoice-posted.png');
  });

  test('Commandes à facturer (V-08)', async ({ page }) => {
    await mockApi(page);
    await page.goto('/a/ventes/a-facturer');
    await expect(page.locator('tr.o-list__row').first()).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('a-facturer-list.png');
  });

  test('Bons de livraison à facturer', async ({ page }) => {
    await mockApi(page);
    await page.goto('/a/ventes/livraisons-a-facturer');
    await expect(page.locator('tr.o-list__row').first()).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('livraisons-a-facturer.png');
  });

  test('Ventes incitatives (V-09)', async ({ page }) => {
    await mockApi(page);
    await page.goto('/a/ventes/ventes-incitatives');
    await expect(page.getByText('Aucune vente complémentaire')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('ventes-incitatives.png');
  });

  // N2: "Nouveau" on Factures clients: the free-form draft dialog, one line, nothing sideways on a phone
  test('Nouvelle facture dialog', async ({ page }) => {
    // FW1 (MOS-UX-013): the dialog now shows today's date by default: a fixed day keeps the picture stable
    await page.clock.setFixedTime(new Date('2026-12-01T10:00:00Z'));
    await mockApi(page);
    await page.goto('/a/ventes/factures');
    await settle(page);
    await page.getByRole('button', { name: 'Nouveau' }).click();
    const dialog = page.getByRole('dialog', { name: 'Nouvelle facture' });
    await expect(dialog.getByRole('combobox', { name: 'Produit, ligne 1' })).toBeVisible();
    await settle(page);
    const sideways = await dialog.evaluate((d) => [...d.querySelectorAll('*')].some((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible'));
    expect(sideways).toBe(false);
    // no clipped text in a field: the shown text (value, placeholder or chosen option) fits the box (a select keeps room for its arrow)
    const clipped = await dialog.evaluate((d) => {
      const ctx = document.createElement('canvas').getContext('2d')!;
      return [...d.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')].flatMap((el) => {
        const cs = getComputedStyle(el);
        ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        const text = el instanceof HTMLSelectElement ? (el.selectedOptions[0]?.text ?? '') : el.value || el.placeholder;
        const room = el.clientWidth - parseFloat(cs.paddingInlineStart) - parseFloat(cs.paddingInlineEnd) - (el instanceof HTMLSelectElement ? 20 : 0);
        return el.scrollWidth > el.clientWidth + 1 || ctx.measureText(text).width > room + 1 ? [`${el.getAttribute('aria-label') ?? el.id}: ${text}`] : [];
      });
    });
    expect(clipped).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page).toHaveScreenshot('nouvelle-facture-dialog.png');
  });
});

// 1571 (tryout, phone 375 px): the deductions under a final invoice showed three of four columns and broke
// "FA-2026-0001" over two lines. Each deposit is now a small card: every figure visible, nothing sideways, the number
// on one line, in French and in Arabic.
test('final invoice deductions at 375 px: every amount visible, no sideways scroll, number unbroken (FR then AR)', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const base = demoInvoice('posted', demoOrder('invoiced'));
  const depositId = '00000000-0000-4000-8002-00000000d010';
  const final = {
    ...base,
    htCentimes: base.htCentimes - 2500000,
    vatCentimes: base.vatCentimes - 500000,
    ttcCentimes: base.ttcCentimes - 3000000,
    isDeposit: false,
    depositOf: null,
    deductions: [
      {
        invoiceId: depositId, displayNumber: 'FA-2026-0001', invoiceDate: '2026-12-18', htCentimes: -2500000, vatCentimes: -500000, ttcCentimes: -3000000,
        vatBreakdown: [{ vatRateBp: 1000, htCentimes: -1000000, vatCentimes: -100000 }, { vatRateBp: 2000, htCentimes: -1500000, vatCentimes: -400000 }],
      },
    ],
    lines: [
      ...base.lines.map((l) => ({ ...l, deductsInvoiceId: null })),
      { ...base.lines[0]!, lineId: '00000000-0000-4000-8007-00000000d099', position: 9, itemId: null, unitId: null, description: 'Déduction acompte FA-2026-0001', qty: '1.000', unitPriceCentimes: -3000000, htCentimes: -2500000, vatCentimes: -500000, ttcCentimes: -3000000, salesOrderLineId: null, deductsInvoiceId: depositId },
    ],
  };
  const ops = defaultOps();
  const get = ops.find((e) => e.op === invoicesGet)!;
  const withFinal = [
    ...ops.filter((e) => e.op !== invoicesGet),
    { op: invoicesGet, answer: (i: unknown) => ((i as { invoiceId: string }).invoiceId === FORM_INVOICES.posted ? { status: 200, body: { data: final } } : get.answer(i)) },
  ];
  await mockApi(page, { ops: withFinal });
  for (const [lang, ttc] of [['fr', 'TTC'], ['ar', 'المبلغ مع الضريبة']] as const) {
    await page.goto(`/a/ventes/factures/${FORM_INVOICES.posted}${lang === 'ar' ? '?lang=ar' : ''}`);
    const block = page.getByTestId('deposit-deductions');
    await block.scrollIntoViewIfNeeded();
    await expect(block).toBeVisible();
    // the TTC figure (the one that was cut off) and its label are on screen
    const ttcCell = block.locator(`td[data-label="${ttc}"]`).first();
    await expect(ttcCell).toContainText('30 000,00');
    const box = (await ttcCell.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
    for (const amount of ['25 000,00', '5 000,00', '30 000,00']) await expect(block.getByText(amount, { exact: false }).first()).toBeVisible();
    // nothing scrolls sideways, in the block or on the page
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // (the column headers stay for screen readers in a 1 px clipped box: not a scroll)
    const sideways = await block.evaluate((b) => [b, ...b.querySelectorAll('*')].some((el) => el.clientWidth > 1 && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible'));
    expect(sideways).toBe(false);
    // the number sits on one line
    const number = block.locator('.o-deposit-deductions__number').first();
    await expect(number).toHaveText('FA-2026-0001');
    expect(await number.evaluate((el) => el.getClientRects().length)).toBe(1);
    if (lang === 'ar') await expect(block).not.toContainText(/[\u0660-\u0669]/);
    if (process.env.DEPOSIT_SHOT_DIR) await block.screenshot({ path: `${process.env.DEPOSIT_SHOT_DIR}/deductions-375-${lang}.png` });
  }
});
