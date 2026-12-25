// T5 (visual audit 2026-12-18): screenshot baselines of the deposit-invoice screens (1568-1571), FR and AR, desktop
// and phone. Invented round figures a person can check by eye:
//   bon de commande BC-2026-0087 = 12 000,00 TTC (line 1: 4 500,00 HT at 20 %, line 2: 6 000,00 HT at 10 %)
//   facture d'acompte FA-2026-0013 = 30 % = 3 600,00 TTC (10 %: 1 800,00 HT + 180,00 TVA; 20 %: 1 350,00 HT + 270,00 TVA)
//   facture finale FA-2026-0014 = 12 000,00 TTC - 3 600,00 (Acomptes déduits) = Net à payer 8 400,00
//   avoir AV-2026-0001 on the deposit (Net à rembourser 3 600,00); avoir AV-2026-0002 on the final (Acomptes rétablis,
//   Net à rembourser 8 400,00)
// Every key text and amount is asserted BEFORE its picture (a wrong amount fails as a wrong amount, not as a pixel
// diff), with the audit's geometry checks: nothing sideways, nothing beyond its container, no word cut over two lines.
// The baselines are made on GitHub (Actions -> Screenshots), never on a PC.
import { expect, test, type Locator, type Page } from './settled';
import { invoicesGet, invoicesList, type OpOutput } from '@erp/contract';
import { demoOrder, FORM_ORDERS } from '../src/apps/ventes/commandes.fixtures';
import { DEMO_PERMISSIONS } from '../src/apps/fixtures';
import type { FixtureEntry } from '../src/api/transport';
import { defaultOps, mockApi, signedIn } from './mock-api';
import { fullForm } from './full-form';

type Invoice = NonNullable<OpOutput<typeof invoicesGet>>;
type Line = Invoice['lines'][number];
type Row = OpOutput<typeof invoicesList>['rows'][number];
type Lang = 'fr' | 'ar';

const LANGS: Lang[] = ['fr', 'ar'];
const WITH_PAYMENTS = [...DEMO_PERMISSIONS, 'payments.view'];
const ORDER_ID = FORM_ORDERS.open;
const DEP = '00000000-0000-4000-8002-00000000d013';
const FIN = '00000000-0000-4000-8002-00000000d014';
const AV_DEP = '00000000-0000-4000-8002-00000000d021';
const AV_FIN = '00000000-0000-4000-8002-00000000d022';
const lineId = (inv: string, n: number) => `00000000-0000-4000-8007-${inv.slice(-8)}00${String(n).padStart(2, '0')}`;

// ---- the bon de commande: 12 000,00 TTC, nothing delivered (a deposit is asked before delivery) ----------------------
function order12k(withDeposit = false) {
  const base = demoOrder('open');
  const [l1, l2] = base.lines;
  const lines = [
    { ...l1!, qty: '1.000', orderedQty: '1.000', unitPriceCentimes: 450000, vatRateBp: 2000, htCentimes: 450000, vatCentimes: 90000, ttcCentimes: 540000 },
    { ...l2!, qty: '1.000', orderedQty: '1.000', unitPriceCentimes: 600000, vatRateBp: 1000, htCentimes: 600000, vatCentimes: 60000, ttcCentimes: 660000 },
  ];
  return {
    ...base,
    lines,
    htCentimes: 1050000,
    vatCentimes: 150000,
    ttcCentimes: 1200000,
    invoices: withDeposit ? [{ id: DEP, kind: 'invoice' as const, displayNumber: 'FA-2026-0013', status: 'posted' as const, isDeposit: true }] : [],
    depositsLiveCentimes: withDeposit ? 360000 : 0,
    depositsAvailableCentimes: withDeposit ? 360000 : 0,
    // the room is strictly under the order's TTC (orders.get depositRoomCentimes)
    depositRoomCentimes: 1200000 - 1 - (withDeposit ? 360000 : 0),
  };
}

// ---- the invoices (invoices.get answers, parsed by the contract below) -----------------------------------------------
const ORDER = demoOrder('open');
const common = {
  openingRef: null,
  customerId: ORDER.customerId,
  customerName: ORDER.customerName,
  salesOrderId: ORDER_ID,
  overdueDays: null,
  payments: [],
};
const line = (inv: string, n: number, x: Partial<Line> & Pick<Line, 'description' | 'vatRateBp' | 'htCentimes' | 'vatCentimes' | 'ttcCentimes'>): Line => ({
  lineId: lineId(inv, n),
  position: n,
  itemId: null,
  unitId: null,
  qty: '1.000',
  unitPriceCentimes: x.ttcCentimes,
  deliveryNoteLineId: null,
  salesOrderLineId: null,
  deductsInvoiceId: null,
  ...x,
});

/** FA-2026-0013: 30 % of the order, one line per VAT rate (creditLeft: what an avoir may still take; null = after the final). */
function depositInvoice(creditLeft: boolean): Invoice {
  return {
    ...common,
    id: DEP, kind: 'invoice', status: 'posted', number: 13, year: 2026, displayNumber: 'FA-2026-0013',
    invoiceDate: '2026-12-01', dueDate: '2026-12-01', createdAt: '2026-12-01T09:00:00Z',
    htCentimes: 315000, vatCentimes: 45000, ttcCentimes: 360000,
    openCentimes: 360000, paymentState: 'not_paid', creditCentimes: 0, pricesIncludeVat: true, isDeposit: true,
    depositOf: { salesOrderId: ORDER_ID, displayNumber: 'BC-2026-0087', orderDate: '2026-11-16', orderTtcCentimes: 1200000, percentBp: null },
    deductions: [],
    vatBreakdown: [{ vatRateBp: 1000, htCentimes: 180000, vatCentimes: 18000 }, { vatRateBp: 2000, htCentimes: 135000, vatCentimes: 27000 }],
    lines: [
      // the database's own wording (1570 _create_deposit_invoice: "Acompte de … % sur le bon de commande … du …"; never bare "commande")
      line(DEP, 1, { description: 'Acompte de 30 % sur le bon de commande BC-2026-0087 du 16/11/2026 (TVA 10 %)', vatRateBp: 1000, htCentimes: 180000, vatCentimes: 18000, ttcCentimes: 198000, creditLeftTtcCentimes: creditLeft ? 198000 : 0 }),
      line(DEP, 2, { description: 'Acompte de 30 % sur le bon de commande BC-2026-0087 du 16/11/2026 (TVA 20 %)', vatRateBp: 2000, htCentimes: 135000, vatCentimes: 27000, ttcCentimes: 162000, creditLeftTtcCentimes: creditLeft ? 162000 : 0 }),
    ],
  };
}

const DEDUCTION = {
  invoiceId: DEP, displayNumber: 'FA-2026-0013', invoiceDate: '2026-12-01', orderDisplayNumber: 'BC-2026-0087',
  htCentimes: -315000, vatCentimes: -45000, ttcCentimes: -360000,
  vatBreakdown: [{ vatRateBp: 1000, htCentimes: -180000, vatCentimes: -18000 }, { vatRateBp: 2000, htCentimes: -135000, vatCentimes: -27000 }],
};

/** The order's lines, then the deposit taken back (one deduction line per rate, negative). */
function finalLines(inv: string): Line[] {
  const [o1, o2] = order12k().lines;
  return [
    line(inv, 1, { itemId: o1!.itemId, unitId: o1!.unitId, description: o1!.description, unitPriceCentimes: 450000, vatRateBp: 2000, htCentimes: 450000, vatCentimes: 90000, ttcCentimes: 540000, salesOrderLineId: o1!.orderLineId }),
    line(inv, 2, { itemId: o2!.itemId, unitId: o2!.unitId, description: o2!.description, unitPriceCentimes: 600000, vatRateBp: 1000, htCentimes: 600000, vatCentimes: 60000, ttcCentimes: 660000, salesOrderLineId: o2!.orderLineId }),
    // the database's deduction wording (1570 _invoice_deposit_plan: "Acompte FA-… du … (TVA … %)")
    line(inv, 3, { description: 'Acompte FA-2026-0013 du 01/12/2026 (TVA 10 %)', vatRateBp: 1000, htCentimes: -180000, vatCentimes: -18000, ttcCentimes: -198000, deductsInvoiceId: DEP }),
    line(inv, 4, { description: 'Acompte FA-2026-0013 du 01/12/2026 (TVA 20 %)', vatRateBp: 2000, htCentimes: -135000, vatCentimes: -27000, ttcCentimes: -162000, deductsInvoiceId: DEP }),
  ];
}

/** FA-2026-0014: the whole order (12 000,00) minus the deposit (3 600,00) = 8 400,00. */
function finalInvoice(): Invoice {
  return {
    ...common,
    id: FIN, kind: 'invoice', status: 'posted', number: 14, year: 2026, displayNumber: 'FA-2026-0014',
    invoiceDate: '2026-12-15', dueDate: '2027-01-14', createdAt: '2026-12-15T09:00:00Z',
    htCentimes: 735000, vatCentimes: 105000, ttcCentimes: 840000,
    openCentimes: 840000, paymentState: 'not_paid', creditCentimes: 0, pricesIncludeVat: false, isDeposit: false,
    depositOf: null,
    deductions: [DEDUCTION],
    lines: finalLines(FIN),
  };
}

/** AV-2026-0001: the deposit refunded whole. */
function creditOnDeposit(): Invoice {
  const dep = depositInvoice(true);
  return {
    ...dep,
    id: AV_DEP, kind: 'credit_note', number: 1, displayNumber: 'AV-2026-0001', invoiceDate: '2026-12-16', dueDate: null, createdAt: '2026-12-16T09:00:00Z',
    openCentimes: null, paymentState: null, creditCentimes: null, isDeposit: false, depositOf: null,
    corrects: { invoiceId: DEP, displayNumber: 'FA-2026-0013', invoiceDate: '2026-12-01', isDeposit: true },
    lines: dep.lines.map((l, n) => ({ ...l, lineId: lineId(AV_DEP, n + 1), creditLeftTtcCentimes: undefined })),
  };
}

/** AV-2026-0002: the final invoice credited whole, its deduction given back (Acomptes rétablis). */
function creditOnFinal(): Invoice {
  const fin = finalInvoice();
  return {
    ...fin,
    id: AV_FIN, kind: 'credit_note', number: 2, displayNumber: 'AV-2026-0002', invoiceDate: '2026-12-17', dueDate: null, createdAt: '2026-12-17T09:00:00Z',
    openCentimes: null, paymentState: null, creditCentimes: null,
    corrects: { invoiceId: FIN, displayNumber: 'FA-2026-0014', invoiceDate: '2026-12-15', isDeposit: false },
    lines: finalLines(AV_FIN),
  };
}

const rowOf = (inv: Invoice): Row => {
  const { pricesIncludeVat: _p, creditCentimes: _c, payments: _y, lines: _l, depositOf: _d, deductions: _x, corrects: _r, vatBreakdown: _v, ...r } = inv;
  return r;
};

/** The default invented API, with these invoices answered by invoices.get (and listed by invoices.list). */
async function mockWith(page: Page, opts: { invoices?: Invoice[]; withDeposit?: boolean; routes?: Record<string, unknown> } = {}) {
  const invoices = (opts.invoices ?? []).map((x) => invoicesGet.output.parse(x)!);
  const byId = new Map(invoices.map((x) => [x.id, x]));
  const ops = defaultOps({ orders: [order12k(opts.withDeposit)], invoicingLive: true, permissions: WITH_PAYMENTS });
  const get = ops.find((e) => e.op === invoicesGet)!;
  const list = ops.find((e) => e.op === invoicesList)!;
  const rows = invoices.map(rowOf).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const posted = rows.filter((r) => r.status === 'posted');
  const listPage = invoicesList.output.parse({
    rows,
    total: rows.length,
    groups: [],
    totals: { count: rows.length, htCentimes: posted.reduce((n, r) => n + r.htCentimes, 0), ttcCentimes: posted.reduce((n, r) => n + r.ttcCentimes, 0), openCentimes: rows.reduce((n, r) => n + (r.openCentimes ?? 0), 0) },
  });
  const patched: FixtureEntry[] = [
    ...ops.filter((e) => e.op !== invoicesGet && e.op !== invoicesList),
    { op: invoicesGet, answer: (i: unknown) => (byId.has((i as { invoiceId: string }).invoiceId) ? { status: 200, body: { data: byId.get((i as { invoiceId: string }).invoiceId) } } : get.answer(i)) },
    { op: invoicesList, answer: (i: unknown) => (invoices.length ? { status: 200, body: { data: listPage } } : list.answer(i)) },
  ];
  return mockApi(page, { ops: patched, routes: { ...signedIn, ...(opts.routes as typeof signedIn) } });
}

// ---- helpers ---------------------------------------------------------------------------------------------------------
async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

/** B12: a phone's bar keeps the main button and one other; the rest of the actions are in the "Actions" menu. */
async function press(page: Page, name: string) {
  const button = page.getByRole('button', { name, exact: true });
  const menu = page.getByRole('button', { name: /^(Actions|إجراءات)$/ });
  await expect(button.or(menu).first()).toBeVisible();
  if (await button.isVisible()) return button.click();
  await menu.click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

async function open(page: Page, path: string, lang: Lang) {
  await page.goto(`${path}${lang === 'ar' ? '?lang=ar' : ''}`);
  await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
}

/** On a phone the totals are folded under the sticky Total bar: unfold them (nothing to do on a desktop). */
async function openTotals(page: Page) {
  if ((page.viewportSize()?.width ?? 1280) > 600) return;
  const unfold = page.locator('.o-bureau-expand[aria-expanded="false"]:visible');
  if ((await unfold.count()) > 0) await unfold.first().click();
}

/** Fold the phone totals back (they cover the page while open). */
async function foldTotals(page: Page) {
  const fold = page.locator('.o-bureau-expand[aria-expanded="true"]:visible');
  if ((await fold.count()) > 0) await fold.first().click();
}

/**
 * A picture of one part of the page alone: the phone totals folded, the window made tall enough and the part scrolled
 * to the top, so the sticky totals panel does not cover it (what the user sees at the real height is the page picture).
 */
async function shootAlone(page: Page, part: Locator, name: string) {
  await foldTotals(page);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 1100 });
  await part.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expect(part).toHaveScreenshot(name);
  await page.setViewportSize(size);
}

/** "Label : 1 234,00" in one visible totals row (spaces of any kind made plain). */
async function expectTotal(page: Page, label: string, amount: string) {
  await openTotals(page);
  const row = page.locator('.o-totals__row:visible').filter({ hasText: label }).first();
  await expect(row).toBeVisible();
  expect((await row.textContent())!.replace(/[\s\u2066-\u2069\u200e\u200f]+/g, ' ')).toContain(amount);
}

const T = {
  fr: {
    invoiceBtn: 'Créer une facture', dialog: 'Créer les factures', percent: /Acompte \(pourcentage\)/, fixed: /Acompte \(montant fixe\)/,
    percentField: 'Pourcentage', amountField: 'Montant TTC', room: 'Acompte maximum :', orderTtc: 'Montant TTC du bon de commande :', depositTtc: "Montant TTC de l'acompte :",
    over: "Le montant TTC de l'acompte ne peut pas dépasser l'acompte maximum.", createDeposit: "Créer la facture d'acompte",
    deposit: "Facture d'acompte", depositsTitle: "Factures d'acompte", available: 'Acomptes à déduire :',
    ht: 'Montant hors taxes :', vat: 'TVA :', ttc: 'Total TTC :', gross: 'Montant TTC :', net: 'Net à payer :', netRefund: 'Net à rembourser :',
    base10: 'Base HT à 10 %', tax10: 'TVA à 10 %', base20: 'Base HT à 20 %', tax20: 'TVA à 20 %',
    deducted: 'Acomptes déduits', restored: 'Acomptes rétablis', deductionOf: 'Acompte FA-2026-0013 du 01/12/2026',
    avoir: 'Avoir', avoirTotal: "Montant de l'avoir : 3 600,00", ubl: 'Télécharger XML (UBL 2.1)',
    ublRefused: "Le format électronique (XML UBL 2.1) n'est pas disponible pour les factures d'acompte, les factures qui déduisent un acompte et leurs avoirs. Utilisez le PDF.",
    typeCol: 'Type',
  },
  ar: {
    invoiceBtn: 'إنشاء فاتورة', dialog: 'إنشاء الفواتير', percent: /دفعة مسبقة \(نسبة مئوية\)/, fixed: /دفعة مسبقة \(مبلغ ثابت\)/,
    percentField: 'النسبة المئوية', amountField: 'المبلغ شامل الضريبة (TTC)', room: 'الحد الأقصى للدفعة المسبقة:', orderTtc: null, depositTtc: 'المبلغ شامل الضريبة للدفعة المسبقة:',
    over: 'لا يمكن أن يتجاوز المبلغ شامل الضريبة للدفعة المسبقة الحد الأقصى.', createDeposit: 'إنشاء فاتورة الدفعة المسبقة',
    deposit: 'فاتورة دفعة مسبقة', depositsTitle: 'فواتير الدفعات المسبقة', available: 'الدفعات المسبقة المتبقية للخصم:',
    ht: null, vat: null, ttc: null, gross: 'المبلغ شامل الضريبة (TTC):', net: 'الصافي للأداء:', netRefund: 'الصافي للاسترداد:',
    base10: null, tax10: null, base20: null, tax20: null,
    deducted: 'الدفعات المسبقة المخصومة', restored: 'الدفعات المسبقة المسترجعة', deductionOf: 'FA-2026-0013',
    avoir: 'إشعار دائن', avoirTotal: '3 600,00', ubl: 'تنزيل XML (UBL 2.1)',
    ublRefused: 'الصيغة الإلكترونية (XML UBL 2.1) غير متاحة لفواتير الدفعة المسبقة وللفواتير التي تخصم دفعة مسبقة ولإشعاراتها الدائنة. استعمل PDF.',
    typeCol: 'النوع',
  },
} as const;

/** Nothing scrolls sideways on the page. */
async function expectNoSideways(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

/** T5 wording rule: "bon de commande", never a bare "commande", in a deposit text (French only; the Arabic keeps الطلبية). */
const BARE_COMMANDE = /(?<!bon de )\bcommande\b/i;

/** T5 (4): every line, whatever its VAT rate (10 % included), shows its TVA chip; returns the chips' texts in line order. */
async function vatChips(page: Page): Promise<string[]> {
  const rows = page.locator('.o-lines__row:visible');
  const out: string[] = [];
  for (let i = 0, n = await rows.count(); i < n; i++) {
    const chip = rows.nth(i).locator('.o-tag');
    await expect(chip, `line ${i + 1}: TVA chip`).toHaveCount(1);
    out.push((await chip.textContent())!.replace(/[\s⁦-⁩‎‏]+/g, ' ').trim());
  }
  return out;
}

/**
 * T5 (2): with the block scrolled to the top of the window, the sticky totals panel draws over none of it (the boxes
 * of the block and of the panel do not meet). Returns the overlap in px (0 = none).
 */
async function totalsOverlap(page: Page, block: Locator): Promise<number> {
  return block.evaluate((el) => {
    const b = el.getBoundingClientRect();
    const panel = [...document.querySelectorAll<HTMLElement>('.o-bureau-totals')].find((x) => x.getBoundingClientRect().height > 1);
    if (!panel) return 0;
    const p = panel.getBoundingClientRect();
    const across = Math.min(b.right, p.right) - Math.max(b.left, p.left);
    const down = Math.min(b.bottom, p.bottom, window.innerHeight) - Math.max(b.top, p.top, 0);
    return across > 0 && down > 0 ? Math.round(down) : 0;
  });
}

/**
 * The audit's patterns inside one block: no element drawn beyond the block's box (screen-reader-only 1 px boxes apart),
 * nothing that scrolls sideways, and no word (a run of non-space characters, an amount with its narrow spaces, an
 * invoice number) split over two lines. Returns what is wrong, in words, so a failure says where.
 */
async function geometryProblems(block: Locator, words = true): Promise<string[]> {
  return block.evaluate((root, words) => {
    const out: string[] = [];
    const box = root.getBoundingClientRect();
    for (const el of [root, ...root.querySelectorAll<HTMLElement>('*')]) {
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      if (r.left < box.left - 1 || r.right > box.right + 1) out.push(`beyond the block: <${el.tagName.toLowerCase()} class="${el.className}"> "${(el.textContent ?? '').trim().slice(0, 40)}"`);
      if (el.clientWidth > 1 && el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== 'visible') out.push(`scrolls sideways: <${el.tagName.toLowerCase()} class="${el.className}">`);
    }
    if (!words) return out;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? '';
      const parent = node.parentElement;
      if (!parent || parent.getBoundingClientRect().width <= 1) continue;
      // words are split on ordinary spaces only: an amount with its non-breaking spaces is one word
      const re = /[^ \t\n\r]+/g;
      for (let m = re.exec(text); m; m = re.exec(text)) {
        const range = document.createRange();
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        const tops = new Set([...range.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top / 4)));
        if (tops.size > 1) out.push(`word cut over two lines: "${m[0]}"`);
      }
    }
    return out;
  }, words);
}

test.beforeEach(async ({ page }) => {
  // a fixed day: the dialogs show today's date, the pictures must not move with the calendar
  await page.clock.setFixedTime(new Date('2026-12-18T10:00:00Z'));
});

for (const lang of LANGS) {
  const t = T[lang];

  // (1) the bon de commande, its deposit action and the "Créer les factures" dialog in both deposit modes
  test(`(1) order 12 000,00 TTC: Créer une facture -> deposit dialog, percent, amount, over the maximum (${lang})`, async ({ page, isMobile }) => {
    await mockWith(page);
    await open(page, `/a/ventes/commandes/${ORDER_ID}`, lang);
    await expect(page.getByRole('heading', { level: 1, name: 'BC-2026-0087' })).toBeVisible();
    await fullForm(page, isMobile, lang);
    await expectTotal(page, lang === 'fr' ? 'Total TTC :' : 'TTC', '12 000,00');
    const action = page.getByRole('button', { name: t.invoiceBtn, exact: true });
    await expect(action).toBeVisible();
    await settle(page);
    await expectNoSideways(page);
    await expect(page).toHaveScreenshot(`acompte-order-${lang}.png`);

    await action.click();
    const dialog = page.getByRole('dialog', { name: t.dialog });
    // nothing delivered yet: the percentage is chosen
    await expect(dialog.getByRole('radio', { name: t.percent })).toBeChecked();
    await dialog.getByRole('textbox', { name: t.percentField }).fill('30');
    const hint = dialog.locator('.o-invoice-deposit__hint');
    await expect(hint).toContainText('12 000,00');
    await expect(hint).toContainText(t.room);
    await expect(hint).toContainText('11 999,99');
    if (t.orderTtc) await expect(hint).toContainText(t.orderTtc);
    if (lang === 'fr') await expect(dialog.locator('.o-invoice-deposit')).not.toContainText(BARE_COMMANDE);
    await expect(dialog.getByRole('status')).toContainText(t.depositTtc);
    await expect(dialog.getByRole('status')).toContainText('3 600,00');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: t.createDeposit })).toBeEnabled();
    await expectNoSideways(page);
    expect(await geometryProblems(dialog.locator('.o-invoice-deposit'), false)).toEqual([]);
    await settle(page);
    await expect(page).toHaveScreenshot(`acompte-dialog-percent-${lang}.png`);

    // amount mode: 3 600,00 typed
    await dialog.getByRole('radio', { name: t.fixed }).check();
    const amount = dialog.getByRole('textbox', { name: t.amountField });
    await amount.fill('3600');
    await expect(dialog.getByRole('status')).toContainText('3 600,00');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    expect(await geometryProblems(dialog.locator('.o-invoice-deposit'), false)).toEqual([]);
    await settle(page);
    await expect(page).toHaveScreenshot(`acompte-dialog-amount-${lang}.png`);

    // over the maximum: the whole order (12 000,00) is refused, said under the field
    await amount.fill('12000');
    await expect(dialog.getByRole('alert')).toHaveText(t.over);
    await expectNoSideways(page);
    expect(await geometryProblems(dialog.locator('.o-invoice-deposit'), false)).toEqual([]);
    if (lang === 'ar') await expect(dialog).not.toContainText(/[\u0660-\u0669]/);
    await settle(page);
    await expect(page).toHaveScreenshot(`acompte-dialog-over-${lang}.png`);
  });

  test(`(1) order with its posted deposit: Factures d'acompte, 3 600,00 to deduct (${lang})`, async ({ page }) => {
    await mockWith(page, { withDeposit: true, invoices: [depositInvoice(true)] });
    await open(page, `/a/ventes/commandes/${ORDER_ID}`, lang);
    const panel = page.getByTestId('order-deposits');
    await expect(panel).toContainText(t.depositsTitle);
    await expect(panel.getByRole('link', { name: 'FA-2026-0013' })).toBeVisible();
    await expect(panel).toContainText(t.available);
    await expect(panel).toContainText('3 600,00');
    await expectNoSideways(page);
    expect(await geometryProblems(panel, false)).toEqual([]);
    await settle(page);
    await expect(page).toHaveScreenshot(`acompte-order-with-deposit-${lang}.png`);
  });

  // (2) the posted deposit invoice and its row in the list (Type column)
  test(`(2) posted facture d'acompte FA-2026-0013: tag, HT / TVA / TTC by rate (${lang})`, async ({ page, isMobile }) => {
    await mockWith(page, { withDeposit: true, invoices: [depositInvoice(true)] });
    await open(page, `/a/ventes/factures/${DEP}`, lang);
    await expect(page.getByRole('heading', { level: 1, name: 'FA-2026-0013' })).toBeVisible();
    await fullForm(page, isMobile, lang);
    await expect(page.getByText(t.deposit, { exact: true }).first()).toBeVisible();
    await expect(page.getByText('BC-2026-0087').first()).toBeVisible();
    if (lang === 'ar') {
      await expect(page.locator('.o-field__text').filter({ hasText: 'BC-2026-0087' }).first()).toHaveCSS('direction', 'rtl');
    }
    await expect(page.locator('.o-lines__row')).toHaveCount(2);
    // T5 (1) the lines name the bon de commande; (4) both lines carry their TVA chip, 10 % as 20 %
    await expect(page.locator('.o-lines').first()).toContainText('sur le bon de commande BC-2026-0087');
    await expect(page.locator('.o-lines').first()).not.toContainText(BARE_COMMANDE);
    if (lang === 'fr') await expect(page.locator('main, body').first()).not.toContainText(/sur commande/i);
    expect(await vatChips(page)).toEqual(lang === 'ar' ? ['ض.ق.م 10 %', 'ض.ق.م 20 %'] : ['TVA 10 %', 'TVA 20 %']);
    if (lang === 'fr') {
      await expectTotal(page, t.ht!, '3 150,00');
      await expectTotal(page, t.base10!, '1 800,00');
      await expectTotal(page, t.tax10!, '180,00');
      await expectTotal(page, t.base20!, '1 350,00');
      await expectTotal(page, t.tax20!, '270,00');
      await expectTotal(page, t.vat!, '450,00');
      await expectTotal(page, t.ttc!, '3 600,00');
    } else {
      await openTotals(page);
      const totals = page.locator('.o-totals:visible').first();
      for (const amount of ['3 150,00', '1 800,00', '180,00', '1 350,00', '270,00', '450,00', '3 600,00']) await expect(totals).toContainText(amount);
      await expect(totals).not.toContainText(/[\u0660-\u0669]/);
    }
    await expectNoSideways(page);
    expect(await geometryProblems(page.locator('.o-totals:visible').first())).toEqual([]);
    await settle(page);
    // the top of the invoice (title, tag, order), then its lines, then its totals by rate
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page).toHaveScreenshot(`acompte-invoice-${lang}.png`);
    await shootAlone(page, page.locator('.o-lines').first(), `acompte-invoice-lines-${lang}.png`);
    await openTotals(page);
    await expect(page.locator('.o-totals:visible').first()).toHaveScreenshot(`acompte-invoice-totals-${lang}.png`);
  });

  test(`(2) Factures clients: the deposit row carries the Facture d'acompte tag in the Type column (${lang})`, async ({ page, isMobile }) => {
    await mockWith(page, { withDeposit: true, invoices: [finalInvoice(), depositInvoice(false)] });
    await open(page, '/a/ventes/factures', lang);
    const rows = page.locator(isMobile ? '.o-list__card, tr.o-list__row' : 'tr.o-list__row');
    const depRow = rows.filter({ hasText: 'FA-2026-0013' }).first();
    const finRow = rows.filter({ hasText: 'FA-2026-0014' }).first();
    await expect(depRow).toBeVisible();
    await expect(depRow).toContainText(t.deposit);
    await expect(depRow).toContainText('3 600,00');
    await expect(finRow).toContainText('8 400,00');
    await expect(finRow).not.toContainText(t.deposit);
    if (!isMobile) await expect(page.getByRole('columnheader', { name: t.typeCol })).toBeVisible();
    await expectNoSideways(page);
    await settle(page);
    await expect(page).toHaveScreenshot(`acompte-list-${lang}.png`);
  });

  // (3) the final invoice with its deduction block, at the three audit widths
  for (const width of [1280, 894, 375]) {
    test(`(3) final invoice FA-2026-0014 at ${width} px: Acomptes déduits, Net à payer 8 400,00 (${lang})`, async ({ page, isMobile }) => {
      // 1280 and 894 on the desktop frame, 375 on the phone frame (each picture made once)
      test.skip(isMobile !== (width === 375), 'one frame per width');
      await page.setViewportSize({ width, height: isMobile ? 812 : 631 });
      await mockWith(page, { withDeposit: true, invoices: [finalInvoice(), depositInvoice(false)] });
      await open(page, `/a/ventes/factures/${FIN}`, lang);
      await expect(page.getByRole('heading', { level: 1, name: 'FA-2026-0014' })).toBeVisible();
      await fullForm(page, isMobile, lang);
      const block = page.getByTestId('deposit-deductions');
      await block.scrollIntoViewIfNeeded();
      await expect(block.getByRole('heading', { name: t.deducted })).toBeVisible();
      await expect(block.locator('.o-deposit-deductions__number').first()).toHaveText('FA-2026-0013');
      await expect(block).toContainText(t.deductionOf);
      for (const amount of ['3 150,00', '450,00', '3 600,00', '1 800,00', '180,00', '1 350,00', '270,00']) await expect(block).toContainText(amount);
      // the deposit's own lines are not shown again as invoice lines
      await expect(page.locator('.o-lines__row')).toHaveCount(2);
      // T5 (4): the 20 % line and the 10 % line both carry their TVA chip
      expect(await vatChips(page)).toEqual(lang === 'ar' ? ['ض.ق.م 20 %', 'ض.ق.م 10 %'] : ['TVA 20 %', 'TVA 10 %']);
      if (lang === 'fr') await expect(block).not.toContainText(BARE_COMMANDE);
      if (lang === 'ar') await expect(block).not.toContainText(/[\u0660-\u0669]/);
      await expectNoSideways(page);
      expect(await geometryProblems(block)).toEqual([]);
      await settle(page);
      // the screen as the user sees it with the block scrolled to, then the block alone. T5 (2): at 894 x 631 the
      // sticky totals panel covered "Acomptes déduits"; now it covers nothing of the block, at every width
      await foldTotals(page);
      await block.evaluate((el) => el.scrollIntoView({ block: 'start' }));
      expect(await totalsOverlap(page, block), 'px of the deductions block under the totals panel').toBe(0);
      await expect(page).toHaveScreenshot(`acompte-final-${width}-${lang}.png`);
      await shootAlone(page, block, `acompte-final-deductions-${width}-${lang}.png`);
      await expectTotal(page, t.gross, '12 000,00');
      await expectTotal(page, t.net, '8 400,00');
      if (lang === 'fr') {
        await expectTotal(page, t.ht!, '10 500,00');
        await expectTotal(page, t.vat!, '1 500,00');
        await expectTotal(page, t.deductionOf, '3 600,00');
      }
      await expectNoSideways(page);
      const totals = page.locator('.o-totals:visible').first();
      // the totals: nothing beyond the card, and (T5 (3)) no word cut: the number FA-2026-0013 stays whole, FR and AR
      expect(await geometryProblems(totals)).toEqual([]);
      await expect(totals.locator('.o-totals__keep')).toHaveText('FA-2026-0013');
      if (width === 375) {
        // T5 (3): one column on a phone, read top to bottom as 12 000,00 - 3 600,00 = 8 400,00
        const rows = await totals.locator('.o-totals__row').evaluateAll((els) =>
          els
            .map((e) => ({ text: (e.textContent ?? '').replace(/[\s⁦-⁩‎‏]+/g, ' '), box: e.getBoundingClientRect() }))
            .filter((x) => x.box.height > 1)
            .map((x) => ({ text: x.text, top: x.box.top, bottom: x.box.bottom, width: Math.round(x.box.width) })),
        );
        const at = (amount: string) => rows.find((x) => x.text.includes(amount))!;
        const [gross, deduction, net] = [at('12 000,00'), at('3 600,00'), at('8 400,00')];
        expect(gross.bottom, 'Montant TTC above the deposit').toBeLessThanOrEqual(deduction.top + 1);
        expect(deduction.bottom, 'the deposit above Net à payer').toBeLessThanOrEqual(net.top + 1);
        expect(new Set(rows.map((x) => x.width)).size, 'every totals row as wide as the panel (one column)').toBe(1);
      }
      // the totals alone (unfolded on a phone)
      await expect(totals).toHaveScreenshot(`acompte-final-totals-${width}-${lang}.png`);
    });
  }

  // (4) the Avoir dialog on the deposit, then the two credit notes
  test(`(4) Avoir on FA-2026-0013: the deposit refunded by money, 3 600,00 TTC (${lang})`, async ({ page }) => {
    await mockWith(page, { withDeposit: true, invoices: [depositInvoice(true)] });
    await open(page, `/a/ventes/factures/${DEP}`, lang);
    await expect(page.getByRole('heading', { level: 1, name: 'FA-2026-0013' })).toBeVisible();
    await press(page, t.avoir);
    const dialog = page.getByRole('dialog', { name: t.avoir });
    await expect(dialog).toContainText('FA-2026-0013');
    await expect(dialog).toContainText(t.avoirTotal);
    for (const amount of ['1 980,00', '1 620,00']) await expect(dialog).toContainText(amount);
    // money, not quantities: no quantity field on a deposit
    await expect(dialog.getByRole('spinbutton')).toHaveCount(0);
    await expectNoSideways(page);
    expect(await geometryProblems(dialog, false)).toEqual([]);
    if (lang === 'ar') await expect(dialog).not.toContainText(/[\u0660-\u0669]/);
    await settle(page);
    await expect(page).toHaveScreenshot(`acompte-avoir-dialog-${lang}.png`);
  });

  test(`(4) credit note AV-2026-0001 on the deposit: Net à rembourser 3 600,00 (${lang})`, async ({ page }) => {
    await mockWith(page, { withDeposit: true, invoices: [creditOnDeposit(), depositInvoice(true)] });
    await open(page, `/a/ventes/factures/${AV_DEP}`, lang);
    await expect(page.getByRole('heading', { level: 1, name: 'AV-2026-0001' })).toBeVisible();
    await expect(page.getByText('FA-2026-0013').first()).toBeVisible();
    if (lang === 'ar') {
      await expect(page.locator('.o-field__text').filter({ hasText: 'FA-2026-0013' }).first()).toHaveCSS('direction', 'rtl');
    }
    await expectTotal(page, t.netRefund, '3 600,00');
    await expect(page.getByTestId('deposit-deductions')).toHaveCount(0);
    await expectNoSideways(page);
    await settle(page);
    await expect(page).toHaveScreenshot(`acompte-avoir-deposit-${lang}.png`);
    await expect(page.locator('.o-totals:visible').first()).toHaveScreenshot(`acompte-avoir-deposit-totals-${lang}.png`);
  });

  test(`(4) credit note AV-2026-0002 on the final invoice: Acomptes rétablis, Net à rembourser 8 400,00 (${lang})`, async ({ page }) => {
    await mockWith(page, { withDeposit: true, invoices: [creditOnFinal(), finalInvoice(), depositInvoice(false)] });
    await open(page, `/a/ventes/factures/${AV_FIN}`, lang);
    await expect(page.getByRole('heading', { level: 1, name: 'AV-2026-0002' })).toBeVisible();
    const block = page.getByTestId('deposit-deductions');
    await block.scrollIntoViewIfNeeded();
    await expect(block.getByRole('heading', { name: t.restored })).toBeVisible();
    await expect(block).toContainText('3 600,00');
    await expect(block.locator('.o-deposit-deductions__number').first()).toHaveText('FA-2026-0013');
    await expectNoSideways(page);
    expect(await geometryProblems(block)).toEqual([]);
    await settle(page);
    await block.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await expect(page).toHaveScreenshot(`acompte-avoir-final-${lang}.png`);
    await shootAlone(page, block, `acompte-avoir-final-restored-${lang}.png`);
    await expectTotal(page, t.gross, '12 000,00');
    await expectTotal(page, t.netRefund, '8 400,00');
    await expect(page.locator('.o-totals:visible').first()).toHaveScreenshot(`acompte-avoir-final-totals-${lang}.png`);
  });

  // (5) the electronic-invoice export refuses a deposit invoice, in words
  test(`(5) Télécharger XML (UBL 2.1) on FA-2026-0013: refused in plain words, PDF suggested (${lang})`, async ({ page }) => {
    await mockWith(page, { withDeposit: true, invoices: [depositInvoice(true)], routes: { [`GET /v1/invoices/${DEP}/ubl`]: { status: 422, body: { code: 'einvoice_deposit_unsupported' } } } });
    await open(page, `/a/ventes/factures/${DEP}`, lang);
    await expect(page.getByRole('heading', { level: 1, name: 'FA-2026-0013' })).toBeVisible();
    await press(page, t.ubl);
    const message = page.getByText(t.ublRefused);
    await expect(message).toBeVisible();
    await expect(page.locator('body')).not.toContainText(/einvoice_|Contactez le support/);
    await expectNoSideways(page);
    await settle(page);
    await expect(page).toHaveScreenshot(`acompte-ubl-refused-${lang}.png`);
  });
}
