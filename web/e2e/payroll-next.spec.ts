import { payrollRunGet, payrollRunsList, type OpOutput } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { DEMO_PERMISSIONS } from '../src/apps/fixtures';
import { defaultOps, mockApi } from './mock-api';
import { expect, test } from './settled';

const id = '00000000-0000-4000-8000-00000000a011';
const preparedBy = '00000000-0000-4000-8000-00000000b001';
const computedAt = '2026-11-28T09:00:00.000Z';
const period = { id, year: 2026, month: 11, kind: 'principal', status: 'brouillon', computedAt, checkedAt: null } as const;
const run: OpOutput<typeof payrollRunGet> = {
  ...period, preparedBy, computedBy: preparedBy, checkedBy: null, selfChecked: false,
  staleAt: null, staleReason: null, fresh: true, legal: [], warnings: [],
  people: [{
    id: '00000000-0000-4000-8000-00000000c001', employeeId: '00000000-0000-4000-8000-0000000000e1',
    displayName: 'Amina El Amrani Ben Abdellah Benchekroun', excludedReason: null, typed: {},
    inputs: { pay_basis: 'mois' }, source: {}, warnings: [], lines: [], choices: {}, computedAt, filledAt: null,
    totals: { gross_centimes: 650_000, net_taxable_centimes: 380_930, net_centimes: 608_430,
      net_to_pay_centimes: 608_430, employer_total_centimes: 132_595, days_declared: 26 },
  }],
};
const permissions = [...DEMO_PERMISSIONS, 'employees.view', 'wages.view', 'payroll.view', 'payroll.prepare'];

for (const lang of ['fr', 'ar'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test('Month cards keep figures visible and open the selected run · ' + lang + ' · ' + theme, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      const months = fixture(payrollRunsList, [{ ...period, stale: false, people: 148, included: 146,
        grossCentimes: 13_845_010_404, netToPayCentimes: 12_600_312_450, employerTotalCentimes: 2_745_000_000 }]);
      await mockApi(page, { ops: [
        fixture(payrollRunGet, run), months,
        ...defaultOps({ permissions }).filter(e => e.op !== payrollRunGet && e.op !== payrollRunsList),
      ] });
      await page.goto(`/a/paie/mois?lang=${lang}`);
      const card = page.locator('.o-pa-run');
      await expect(card).toBeInViewport({ ratio: 1 });
      await page.evaluate(() => document.fonts.ready);
      const open = page.locator('.o-pa-months .o-cp .o-btn--primary');
      await expect(open).toBeInViewport({ ratio: 1 });
      expect(await open.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(page.viewportSize()!.width < 768 ? 44 : 36);
      await expect(card.locator('.o-pa-run__fig-main')).toContainText(/126\s*003\s*124,50/);
      const amounts = card.locator('.mo-money');
      await expect(amounts).toHaveCount(3);
      expect(await amounts.evaluateAll(nodes => nodes.every(node => {
        const box = node.getBoundingClientRect();
        const cardBox = node.closest('a')!.getBoundingClientRect();
        return node.scrollWidth <= node.clientWidth + 1 && box.left >= cardBox.left && box.right <= cardBox.right;
      }))).toBe(true);
      await card.click();
      await expect(page).toHaveURL(new RegExp('run=' + id));
      await expect(page.getByText(run.people[0]!.displayName)).toBeVisible();
    });

    test('Review a computed month without running it again · ' + lang + ' · ' + theme, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await mockApi(page, { ops: [
        fixture(payrollRunGet, run),
        fixture(payrollRunsList, [{ ...period, stale: false, people: 1, included: 1,
          grossCentimes: 13_500_000_000, netToPayCentimes: 12_600_000_000, employerTotalCentimes: 2_745_000_000 }]),
        ...defaultOps({ permissions }).filter(e => e.op !== payrollRunGet && e.op !== payrollRunsList),
      ] });
      await page.goto(`/a/paie/mois?run=${id}&step=calcul&lang=${lang}`);
      const review = page.locator('.o-pa-step[data-next]');
      await expect(review).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.evaluate(() => document.fonts.ready);
      await expect(review).toBeInViewport({ ratio: 1 });
      await expect(page.locator('.o-pa-compute .o-btn--secondary')).toBeInViewport({ ratio: 1 });
      await expect(page.locator('.o-pa-totals')).toContainText(/126\s*000\s*000,00/);
      await expect(page.getByText(run.people[0]!.displayName)).toBeVisible();
      const reviewLabel = await review.innerText();
      await review.click();
      await expect(page).toHaveURL(/step=controle/);
      await expect(page.locator('.o-pa-step[aria-current="step"]')).toHaveText(reviewLabel, { useInnerText: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    });
  }
}
