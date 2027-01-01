// UI Pass 2026-12-10 PR 3 (UI-16..UI-18): Paie localized MonthInput & FilePicker, soft info note, capitalized CNSS month, desktop copy, Pointage ½ journée dot contrast.
import {
  payrollCnssMonth,
  payrollOccasionalList,
  payrollOpeningYtdList,
  payrollRubricsList,
  payrollSettingsList,
} from '@erp/contract';
import { expect, test } from './settled';
import { fixture } from '../src/api/transport';
import { DEMO_PERMISSIONS } from '../src/apps/fixtures';
import { pointageServer, SITES } from '../src/apps/pointage/fixtures';
import { defaultOps, mockApi, signedIn } from './mock-api';

const PAIE_PERMS = [
  ...DEMO_PERMISSIONS,
  'payroll.view',
  'payroll.prepare',
  'payroll.check',
  'payroll.post',
  'attendance.draft',
  'attendance.approve',
];

function paieOps() {
  const pt = pointageServer().entries;
  const override = new Set<unknown>([
    payrollSettingsList,
    payrollRubricsList,
    payrollCnssMonth,
    payrollOccasionalList,
    payrollOpeningYtdList,
    ...pt.map((e) => e.op),
  ]);
  return [
    fixture(payrollSettingsList, [
      {
        id: '00000000-0000-4000-8000-00000000e501',
        validFrom: '2026-01-01',
        monthlyHours: '191.00',
        hoursPerDay: null,
        absenceDivisorDays: 26,
        irRounding: 'centime',
        amoSolidarityOnly: false,
        cimrEmployeeBp: 600,
        cimrEmployerBp: 780,
        workAccidentBp: null,
        salaryBankAccountId: null,
        cnssHoursRounding: null,
        updatedAt: '2026-01-02T09:00:00.000Z',
        cimrProduct: 'al_kamil',
        simtEmitterCode: null,
      },
    ]),
    fixture(payrollRubricsList, [
      {
        id: '00000000-0000-4000-8000-0000000d0101',
        code: 'indemnite_transport',
        labelFr: 'Indemnité de transport',
        labelAr: 'تعويض عن التنقل',
        kind: 'gain',
        inCnssBase: false,
        inIrBase: false,
        inSeniorityBase: false,
        ledgerKey: 'payroll_allowances',
        system: true,
        active: true,
        behaviour: 'exempt_allowance',
        exemptCode: 'transport',
      },
    ]),
    fixture(payrollCnssMonth, {
      year: 2026,
      month: 11,
      companyAffiliate: '2468107',
      preetabli: null,
      people: [],
      postedRuns: 0,
      openRuns: 0,
      posted: { payslips: 0, days: 0, realCentimes: 0, cappedCentimes: 0 },
      ceilingCentimes: 600_000,
    }),
    fixture(payrollOccasionalList, []),
    fixture(payrollOpeningYtdList, [
      {
        employeeId: '00000000-0000-4000-8000-00000000e101',
        displayName: 'Karim Benali',
        idNumber: 'AB123456',
        cnssNumber: '123456789',
        hiredOn: '2025-01-01',
        leftOn: null,
        locked: false,
        state: 'missing',
        opening: null,
      },
    ]),
    ...pt,
    ...defaultOps({ permissions: PAIE_PERMS }).filter((e) => !override.has(e.op)),
  ];
}

test.describe('UI pass PR 3: Paie & Pointage (UI-16..UI-18)', () => {
  test('1280x631 FR & AR: localized month/file pickers, soft info note, no Touchez copy, high-contrast ½ journée dot', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 631 });
    await mockApi(page, { ops: paieOps(), routes: { ...signedIn } });

    // UI-16: Paramètres paie uses MonthInput (never native input[type="month"]) and soft info callout
    await page.goto('/a/paie/reglages');
    await expect(page.locator('#pa-cimr-month')).toBeVisible();
    await expect(page.locator('input[type="month"]')).toHaveCount(0);
    const infoStyle = await page.locator('section[aria-labelledby="pa-cimr"] .o-pa-note[data-tone="info"]').evaluate((el) => {
      const cs = getComputedStyle(el);
      return { bg: cs.backgroundColor, borderStart: cs.borderInlineStartWidth };
    });
    expect(infoStyle.bg).not.toBe('rgb(55, 49, 136)');
    // a pale tint says it: no coloured edge bar (design standard, line 6)
    expect(parseFloat(infoStyle.borderStart)).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // UI-17: CNSS uses localized FilePicker (no raw native file button) + capitalized French month
    await page.goto('/a/paie/cnss?m=2026-11');
    await expect(page.locator('.o-file__button')).toBeVisible();
    await expect(page.locator('.o-file__button')).toHaveText('Choisir un fichier');
    const monthTransform = await page.locator('.o-pa-occ-years__now').evaluate((el) => getComputedStyle(el).textTransform);
    expect(monthTransform).toBe('capitalize');

    // UI-17 sibling: Reprise des cumuls also uses localized FilePicker
    await page.goto('/a/paie/reprise?y=2026');
    await expect(page.locator('.o-file__button')).toBeVisible();

    // UI-17 AR: Arabic CNSS uses Arabic FilePicker text and stays within 1280px
    await page.goto('/a/paie/cnss?m=2026-11&lang=ar');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('.o-file__button')).toBeVisible();
    await expect(page.locator('.o-file__button')).not.toContainText(/Choose File/i);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // UI-18: Paie occasionnels FR has no "Touchez" desktop wording
    await page.goto('/a/paie/occasionnels?y=2026&lang=fr');
    await expect(page.locator('.o-pa-occ-years__now')).toBeVisible();
    expect(await page.evaluate(() => document.body.innerText)).not.toMatch(/\bTouchez\b/i);

    // UI-18: Pointage ½ journée dot has clear dark amber contrast on white card (not pale cream #fdebd8)
    await page.goto(`/a/pointage/appel?site=${SITES.anfa.id}&lang=fr`);
    const demiDot = page.locator('.o-pt-state[data-s="demi"] .o-pt-state__dot').first();
    await expect(demiDot).toBeVisible();
    const dotBg = await demiDot.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(dotBg).not.toBe('rgb(253, 235, 216)');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});
