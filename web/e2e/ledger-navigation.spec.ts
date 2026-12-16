import {
  ledgerAccounts, ledgerBalanceSheet, ledgerCpc, ledgerPeriods, ledgerSettings, ledgerTrialBalance,
  ledgerVatHistory, ledgerVatReview, moneyDirectorAccess, textChatStatus, voiceChatStatus,
} from '@erp/contract';
import { fixture } from '../src/api/transport';
import { vatTotals } from '../src/apps/comptabilite/ledger/vat';
import { mockApi } from './mock-api';
import { expect, test } from './settled';

const start = '2026-10-01';
const settings = {
  live: true, paused: false, liveAt: start, booksStart: start, fiscalStartMonth: 1, stockPosting: 'monthly',
  vatRegime: 'encaissement', vatPeriod: 'monthly', instrumentVatDate: 'cleared', vatProrataBp: 10000,
  advanceVatRateBp: 2000, defaultExemptionKind: 'out_of_scope', cashDeductionMode: 'off',
  cashDeductionDayLimitCentimes: 0, cashDeductionMonthLimitCentimes: 0, penaltyVatDue: false,
  expenseVatNeedsSupplier: false, defaultItemNature: 'goods',
} as const;

for (const lang of ['fr', 'ar'] as const) {
  test(`ledger navigation reaches VAT without a retry in ${lang}`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.location().url + ' ' + message.text()); });
    await page.clock.setFixedTime(new Date('2026-11-19T10:00:00Z'));
    await mockApi(page, {
      permissions: ['ledger.view', 'vat.view'],
      first: [
        fixture(moneyDirectorAccess, { enabled: false, owner: false, weekly: false, receivables: false, exposure: false, cash: false }),
        fixture(textChatStatus, { available: false, on: false, allowed: false, budgetBlocked: false, inboxReaderAvailable: false }),
        fixture(voiceChatStatus, { available: false, on: false, isOwner: true, monthSecondsLeft: 0, daySecondsLeft: 0, busy: false, budgetBlocked: false }),
        fixture(ledgerSettings, settings), fixture(ledgerAccounts, []), fixture(ledgerTrialBalance, []),
        fixture(ledgerCpc, []), fixture(ledgerBalanceSheet, []), fixture(ledgerPeriods, []), fixture(ledgerVatHistory, []),
        fixture(ledgerVatReview, {
          revision: 'a'.repeat(64), filed: false, deductions: [],
          figures: vatTotals.map(line => ({ side: 'total', line, vatRateBp: 0, baseCentimes: '0', vatCentimes: '0', flag: null })),
        }),
      ],
    });
    const base = '/a/comptabilite/';
    await page.goto(base + 'grand-livre-cgnc?from=2026-10-01&to=2026-10-31&lang=' + lang);
    await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
    const books = page.locator('main .mo-books');
    const nav = books.locator('nav');
    await expect(books.getByRole('searchbox')).toBeVisible();
    for (const report of ['balance-cgnc', 'cpc-cgnc', 'bilan-cgnc', 'declaration-tva']) {
      await nav.locator(`a[href^="${base}${report}?"]`).click();
      await expect(page).toHaveURL(new RegExp(base + report + '\\?'));
      if (report === 'declaration-tva') {
        await expect(books.getByRole('combobox')).toHaveValue(start);
        await expect(books.locator('.o-pf-legal')).toBeVisible();
      } else {
        await expect(nav.locator('[aria-current="page"]')).toHaveAttribute('href', new RegExp(base + report + '\\?'));
        await expect(books.locator('.o-state--empty').first()).toBeVisible();
      }
      await expect(page.locator('main .o-state--error')).toHaveCount(0);
      expect(errors).toEqual([]);
    }
  });
}
