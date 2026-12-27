import {
  cashRegisters, expensesCategories, expensesConfirm, expensesCreateCategory, expensesList, ledgerAccounts, ledgerRuleSave,
  moneyCashThirteenWeeks, moneyDirectorAccess, moneyInstrumentExposure, moneyReceivables,
  moneyFinanceWeekly, moneyWeeklyEmail, moneyFinanceWeeklyRows, type CashProjection, type CashProjectionLine, type WeeklyMoneyRow,
} from '@erp/contract';
import { fixture } from '../src/api/transport';
import { accueilServer, OWNER } from '../src/apps/accueil/fixtures';
import { defaultOps, mockApi } from './mock-api';
import { openFinancePage } from './finance-menu';
import { expect, test, type Locator } from './settled';

const today = '2026-12-16';
const day = (n: number) => new Date(Date.UTC(2026, 11, 16 + n)).toISOString().slice(0, 10);
const customer = 'Résidences Atlas et Aménagement du Littoral SARL';
const invoice: WeeklyMoneyRow = {
  id: '00000000-0000-4000-8000-000000000001', source: 'invoice', party: customer, reference: 'FA-21',
  dueDate: '2026-10-29', status: 'posted', centimes: '59996',
};
const cheque: WeeklyMoneyRow = {
  id: '00000000-0000-4000-8000-000000000002', source: 'payment', party: customer, reference: 'CH-35',
  dueDate: day(1), status: 'recorded', centimes: '30003',
};
const bill: WeeklyMoneyRow = {
  id: '00000000-0000-4000-8000-000000000003', source: 'bill', party: 'شركة الأطلس', reference: 'FR-25',
  dueDate: day(2), status: 'confirmed', centimes: '40004',
};
const issued: WeeklyMoneyRow = {
  id: '00000000-0000-4000-8000-000000000004', source: 'issued', party: 'Badr', reference: 'LCN-82',
  dueDate: day(3), status: 'given', centimes: '51505',
};

function projection(): CashProjection {
  const line = (r: WeeklyMoneyRow, kind: CashProjectionLine['kind']): CashProjectionLine => ({
    id: r.id, kind, label: r.party, reference: r.reference, direction: r === bill || r === issued ? 'out' : 'in',
    due: r.dueDate, centimes: r.centimes, estimate: false,
  });
  // Opening 100,00 DH. A cheque arrives tomorrow, then the bill puts both closes below zero.
  const balances = (n: number) => ({
    with: n < 1 ? '10000' : n < 2 ? '40003' : n === 2 ? '-1' : '-51506',
    without: n < 2 ? '10000' : n === 2 ? '-30004' : '-81509',
  });
  return {
    state: 'ready', basis: 'ready', bankDay: today, payroll: false, vat: false,
    opening: { centimes: '10000', rows: [{ kind: 'bank', date: today, label: 'Atlas', centimes: '10000' }] },
    firstWith: day(2), firstWithout: day(2), excluded: [line(invoice, 'customer_invoice_late')],
    weeks: Array.from({ length: 13 }, (_, i) => ({
      from: day(i * 7), to: day(i * 7 + 6), ...balances(i * 7 + 6),
      in: i === 0 ? cheque.centimes : null, out: i === 0 ? '91509' : null,
      days: Array.from({ length: 7 }, (_, j) => {
        const n = i * 7 + j;
        return { day: day(n), ...balances(n), rows: n === 1 ? [line(cheque, 'cheque_in')] : n === 2
          ? [line(bill, 'supplier_bill')] : n === 3 ? [line(issued, 'lcn_out')] : [] };
      }),
    })),
  };
}

/** 1595: one approved receipt, the books on and no category yet: the longest way to confirm it. */
function expenseOps() {
  const expense = {
    id: '00000000-0000-4000-8000-000000000011', status: 'proposed' as const, checkReason: null, number: null, year: null, expenseDate: day(-2),
    totalCentimes: 24000, vatCentimes: 4000, vatRateBp: 2000, paidFrom: null, cashRegisterId: null, categoryId: null, categoryName: null, supplierId: null,
    supplierName: null, projectId: null, photoPath: 'file:00000000-0000-4000-8000-000000000012', cancelReason: null,
  };
  let done = false;
  return [
    fixture(expensesList, ({ status }) => (done || status === 'needs_check' ? [] : [expense])),
    fixture(expensesCategories, { accounting: true, categories: [] }),
    fixture(cashRegisters, [{ id: '00000000-0000-4000-8000-000000000013', name: 'Caisse du magasin', photoPath: null, active: true, isDefault: true, balanceCentimes: 100_000 }]),
    fixture(ledgerAccounts, [{ id: '00000000-0000-4000-8000-000000000014', code: '61431', name: 'Voyages et déplacements', parentId: null, isGroup: false, fromTemplate: true, technical: false, active: true, partnerKind: null, isNonDeductible: false }]),
    fixture(expensesCreateCategory, { id: '00000000-0000-4000-8000-000000000015' }),
    fixture(ledgerRuleSave, { id: '00000000-0000-4000-8000-000000000016' }),
    fixture(expensesConfirm, () => {
      done = true;
      return { id: expense.id };
    }),
  ];
}

function ops() {
  const permissions = [...OWNER, 'collection.view', 'expenses.view', 'expenses.confirm', 'ledger.view', 'ledger.setup'];
  const custom = [
    fixture(moneyDirectorAccess, { enabled: true, weekly: true, receivables: true, exposure: true, cash: true, owner: true }),
    fixture(moneyFinanceWeekly, { state: 'ready', today, monday: '2026-12-14', facts: [
      { key: 'late', count: 1, centimes: invoice.centimes, revision: 'r1' },
      { key: 'bills', count: 1, centimes: bill.centimes, revision: 'r2' },
      { key: 'incoming', count: 1, centimes: cheque.centimes, revision: 'r3' },
      { key: 'outgoing', count: 1, centimes: issued.centimes, revision: 'r4' },
    ] }),
    fixture(moneyWeeklyEmail, { state: 'unavailable' }),
    fixture(moneyFinanceWeeklyRows, ({ key }) => ({ stale: false, nextCursor: null, rows: [{ late: invoice, bills: bill, incoming: cheque, outgoing: issued }[key]] })),
    fixture(moneyReceivables, { state: 'ready', today, count: 1, totalCentimes: invoice.centimes, next: null, rows: [{
      invoiceId: invoice.id, customer, reference: invoice.reference, kind: 'invoice', dueDate: invoice.dueDate,
      daysLate: 48, openCentimes: invoice.centimes, lastContact: null, promiseOn: null,
      pause: null, phone: null, action: 'view', revision: 'a'.repeat(64),
    }] }),
    fixture(moneyInstrumentExposure, { state: 'ready', today, bucket: 'pending', page: 1,
      pendingCount: 1, pendingCentimes: cheque.centimes, bouncedCount: 0, bouncedCentimes: null, items: [{
        id: cheque.id, method: 'cheque', status: 'recorded', reference: cheque.reference, party: customer,
        dueDate: cheque.dueDate, changedOn: day(-2), amountCentimes: cheque.centimes, hasReplacement: false,
        unallocatedCentimes: '0', ifUnpaidCentimes: '89999', invoices: [{ id: invoice.id, reference: invoice.reference,
          appliedCentimes: cheque.centimes, openCentimes: invoice.centimes, ifUnpaidCentimes: '89999' }],
      }],
    }),
    fixture(moneyCashThirteenWeeks, projection()),
    ...expenseOps(),
  ];
  const defaults = defaultOps({ permissions, first: accueilServer(permissions) });
  return [...custom, ...defaults.filter(e => !custom.some(f => f.op === e.op))];
}

async function fits(panel: Locator) {
  await expect(panel).not.toContainText(/[٠-٩۰-۹]/);
  // the "i" (.o-info__btn) is a small circle by design; its 44 px tap area is a ::before, proven in e2e/info-hint.spec.ts
  const sizes = await panel.locator('button:visible:not(.o-info__btn), a:visible, summary:visible, input:visible, select:visible, textarea:visible')
    .evaluateAll(nodes => nodes.map(el => {
      const { width, height } = el.getBoundingClientRect();
      return Math.min(width, height);
    }));
  // 44 px for a finger, 36 px with a mouse; 0.01: a control at a fractional position measures a hair under
  expect(Math.min(...sizes)).toBeGreaterThanOrEqual(panel.page().viewportSize()!.width < 768 ? 43.99 : 35.99);
  const overflow = await panel.evaluate(el => Math.max(
    document.documentElement.scrollWidth - innerWidth, el.scrollWidth - el.clientWidth,
    // the "i" again: its ::before tap area overflows the small circle on purpose (12 px each side)
    ...Array.from(el.querySelectorAll('section, button:not(.o-info__btn), summary, li, fieldset'), node => node.scrollWidth - node.clientWidth),
  ));
  expect(overflow).toBeLessThanOrEqual(1);
}

for (const lang of ['fr', 'ar'] as const) {
  test(`Mosaid Finance · weekly and cash forecast proofs · ${lang}`, async ({ page, isMobile }, testInfo) => {
    if (isMobile) await page.setViewportSize({ width: 360, height: 780 });
    await page.clock.setFixedTime(new Date(today + 'T10:00:00Z'));
    const seen = await mockApi(page, { ops: ops() });
    const activate = (el: Locator) => isMobile ? el.tap() : el.click();
    await page.goto('/apps?lang=' + lang);
    await activate(page.locator('.o-app[href="/a/finance/resume"]'));
    await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
    const panel = page.locator('.o-finance');
    await expect(panel).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const select = (key: string) => openFinancePage(page, isMobile, key);
    await expect(panel.locator('.o-weekly-fact')).toHaveCount(4);
    await activate(panel.locator('.o-weekly-fact').first());
    await expect(panel.locator('.o-weekly-proof')).toContainText(invoice.reference);
    await expect(panel.locator('.o-weekly-proof')).toContainText('599,96 DH');
    await fits(panel);

    expect(seen.some(r => r.path === '/v1/op/' + moneyCashThirteenWeeks.name)).toBe(false);
    await select('tresorerie');
    await expect(panel.locator('.o-weekly')).toHaveCount(0);
    await activate(panel.locator('.cash-weeks-pair button').filter({ hasText: /-0,01\sDH/ }));
    const negative = panel.locator(`[data-day="${day(2)}"]`);
    await expect(negative).toBeVisible();
    await expect(negative).toContainText(bill.reference);
    await expect(negative).toContainText('-0,01 DH');
    await expect(negative).toContainText('-300,04 DH');
    const receipt = panel.locator(`[data-day="${day(1)}"]`);
    await expect(receipt).toContainText(cheque.reference);
    await expect(receipt).toContainText('300,03 DH');
    await fits(panel);
    await page.screenshot({ path: testInfo.outputPath('cash.png'), scale: 'css', animations: 'disabled' });
    expect(seen.some(r => r.path === '/v1/op/' + moneyCashThirteenWeeks.name)).toBe(true);
    await activate(page.locator('a.design-back'));
    await expect(page).toHaveURL(url => url.pathname === '/a/finance/resume' && url.searchParams.get('detail') === 'late');
    await expect(panel.locator('.o-weekly-proof')).toContainText(invoice.reference);
    await expect(panel.locator('.o-weekly-fact')).toHaveCount(4);

    await select('creances');
    await activate(panel.locator('.o-receivables button[aria-expanded]'));
    const doc = panel.locator('.o-receivables li');
    await expect(doc).toContainText(invoice.reference);
    await expect(doc).toContainText('599,96 DH');
    await expect(doc.getByRole('button')).toHaveCount(0);
    await fits(panel);

    await select('instruments');
    await expect(panel.locator('.o-exposure-paper summary')).toContainText(cheque.reference);
    await activate(panel.locator('.o-exposure-paper summary'));
    const proof = panel.locator('.o-exposure-proof');
    await expect(proof).toContainText(invoice.reference);
    await expect(proof).toContainText('300,03 DH');
    await expect(proof).toContainText('599,96 DH');
    await expect(proof).toContainText('899,99 DH');
    await fits(panel);
    await select('tresorerie');
    await expect(panel.locator('.cash-weeks-pair button').filter({ hasText: /-0,01\sDH/ })).toBeVisible();
    await activate(page.locator('a.design-back'));
    await expect(panel.locator('.o-exposure-paper summary')).toContainText(cheque.reference);
  });

  test(`Mosaid Finance · an approved receipt is confirmed · ${lang}`, async ({ page, isMobile }, testInfo) => {
    if (isMobile) await page.setViewportSize({ width: 360, height: 780 });
    await page.clock.setFixedTime(new Date(today + 'T10:00:00Z'));
    const seen = await mockApi(page, { ops: ops() });
    const activate = (el: Locator) => isMobile ? el.tap() : el.click();
    await page.goto('/a/finance/resume?lang=' + lang);
    await openFinancePage(page, isMobile, 'depenses');
    const panel = page.locator('.o-finance');
    const card = panel.locator('.o-expense');
    await expect(card).toContainText('240,00 DH');
    await fits(panel);
    await page.screenshot({ path: testInfo.outputPath('expenses.png'), scale: 'css', animations: 'disabled' });

    await activate(card.locator('.o-btn--primary'));
    const body = page.getByRole('dialog').locator('.o-dialog__body');
    const [paidFrom, category] = [body.locator('select').first(), body.locator('select').last()];
    const confirm = page.getByRole('dialog').locator('.o-btn--primary');
    // a date that does not exist holds it back and takes the cursor: its message must not push the button from under the finger
    const date = body.locator('.o-date__input');
    await date.fill('31/11/2026');
    await activate(confirm);
    await expect(date).toBeFocused();
    await date.fill('10/12/2026');
    // what is missing is said under its field, on the screen, however long the form is
    await activate(confirm);
    await expect(body.getByRole('alert')).toBeInViewport({ ratio: 1 });
    await category.selectOption('new');
    await paidFrom.selectOption('cash');
    await expect(body).toContainText('Caisse du magasin');
    await body.evaluate(el => el.scrollTo(0, 0));
    await activate(confirm);
    await expect(body.getByRole('alert')).toBeInViewport({ ratio: 1 });
    await body.locator('input[maxlength="80"]').fill('Péage');
    await body.locator('input[list]').fill('61431 Voyages et déplacements');
    // the last question: is the VAT of this category recoverable? Nothing is chosen in advance
    const recoverable = body.locator('select').last();
    await expect(recoverable).toHaveValue('');
    await body.evaluate(el => el.scrollTo(0, 0));
    await activate(confirm);
    await expect(body.getByRole('alert')).toBeInViewport({ ratio: 1 });
    await recoverable.selectOption('no');
    await expect(body.getByRole('alert')).toHaveCount(0);
    await fits(body);
    await page.screenshot({ path: testInfo.outputPath('confirm.png'), scale: 'css', animations: 'disabled' });
    await activate(confirm);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(card).toHaveCount(0);
    const writes = ['expenses.create_category', 'ledger.rule_save', 'expenses.confirm'].map(name => '/v1/op/' + name);
    expect(seen.map(r => r.path).filter(path => writes.includes(path))).toEqual(writes);
    expect(seen.find(r => r.path === writes[1])!.body).toMatchObject({ vatDeductible: false });
    expect(seen.find(r => r.path === writes[2])!.body).toMatchObject({ fields: { expenseDate: '2026-12-10' } });
  });
}
