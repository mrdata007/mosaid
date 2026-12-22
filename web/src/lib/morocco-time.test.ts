// Morocco's day and hour on a device whose zone data is older than 2026-09-20 (it still says UTC+1). From 23:00 to
// midnight it takes tomorrow for today, and the server refuses the date (payments.record: 400 invalid_date).
// So the screens read the day and the hour from @erp/contract (moroccoDay, moroccoFormat), never from the device.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { oldMoroccoZoneData } from '../../../contract/test/old-zone-data';

const LATE = '2026-11-30T23:30:00Z'; // still 30 November in Morocco
const now = () => new Date(LATE);

describe('an old device on 30 November 2026 at 23:30', () => {
  const zone = process.env.TZ;
  let restore = () => {};
  beforeAll(() => {
    process.env.TZ = 'Etc/GMT-1'; // UTC+1: the clock the device shows
    restore = oldMoroccoZoneData();
    vi.useFakeTimers({ toFake: ['Date'], now: now() });
  });
  afterAll(() => {
    vi.useRealTimers();
    restore();
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it('the device itself says 1 December', () => {
    expect(new Date().getDate()).toBe(1);
    expect(new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Casablanca' }).format(new Date())).toBe('01/12/2026');
  });

  // Each screen file is loaded here, after the device is set up: some of them make their formatters on load.
  it.each<[string, () => Promise<unknown>, unknown]>([
    ['payments, cheques, bills, reports', async () => (await import('../apps/comptabilite/money')).todayIso(), '2026-11-30'],
    ['attendance sheet', async () => (await import('../apps/pointage/logic')).todayIso(), '2026-11-30'],
    ['timesheets', async () => (await import('../apps/projets/logic')).todayCasablanca(), '2026-11-30'],
    ['CNSS and occasional workers', async () => (await import('../apps/paie/occasional-logic')).casablancaToday(), '2026-11-30'],
    ['employee pay terms', async () => (await import('../apps/employes/pay')).todayIso(), '2026-11-30'],
    ['VAT rates', async () => (await import('../apps/vat-rates-2026')).todayMorocco(), '2026-11-30'],
    ['staff: company activation', async () => (await import('../admin/tenants/ActivationForm')).todayIso(), '2026-11-30'],
    ['staff: demo export', async () => (await import('../admin/demo/DemoPage')).csvFileName(), 'demandes-demo-2026-11-30.csv'],
    ['trial strip', async () => (await import('../plan/PlanShell')).todayKey(), '2026-11-30'],
    ['import options', async () => (await import('../views/import/logic')).startingOptions('calc_price_list'), { listDate: '2026-11-30' }],
    ['deadlines', async () => (await import('./calendarDay')).daysFromToday('2026-11-30'), 0],
    ['a lot that expires today', async () => (await import('../apps/fabrication/ordres')).expiryPast('2026-11-30'), false],
    ['chatter: tomorrow', async () => (await import('../views/chatter/time')).isoDatePlus(now(), 1), '2026-12-01'],
    ['analysis: last 365 days', async () => (await import('../views/analysis/query')).periodOf('365d', now()), { dateFrom: '2025-11-30', dateTo: '2026-11-30' }],
    ['date filters', async () => (await import('../views/search/model')).dateOptions(now(), String, String).slice(0, 3).map((o) => o.id), ['2026-11', '2026-10', '2026-09']],
    ['payroll month', async () => (await import('../apps/paie/logic')).suggestedMonth([], now()), { year: 2026, month: 11 }],
    ['payroll year on 31 December', async () => (await import('../apps/paie/opening-logic')).openingYearOf(null, new Date('2026-12-31T23:30:00Z')), 2026],
    ['Mosaid IA quota reset', async () => (await import('../assistant/usage')).nextMonthStart(), '2026-12-01'],
  ])('the right day: %s', async (_screen, read, day) => {
    expect(await read()).toEqual(day);
  });

  it.each<[string, () => Promise<unknown>, string]>([
    ['lists and forms', async () => (await import('../views/list/widgets')).formatDateValue(LATE), '30/11/2026 23:30'],
    ['long dates', async () => (await import('../i18n/format')).formatLongDate(now(), 'fr'), '30 novembre 2026'],
    ['chatter day', async () => (await import('../views/chatter/time')).dayLabel(LATE), '30 novembre 2026'],
    ['stock counts', async () => (await import('../apps/inventaire/comptages')).when(LATE), '30/11/2026 23:30'],
    ['access sheet', async () => (await import('../auth/AccessSheetDialog')).sheetUntil(LATE), '30/11/2026 23:30'],
    ['staff: access sheet', async () => (await import('../admin/companies/SheetDialog')).sheetUntil(LATE), '30/11/2026 23:30'],
    ['staff: demo request', async () => (await import('../admin/companies/CreateCompany')).demoReason({ createdAt: LATE, companyName: 'Atelier' }), 'Demande de démo du 30/11/2026 (Atelier)'],
    ['staff: dates and hours', async () => (await import('../admin/i18n')).formatDateTime(LATE), '30/11/2026 23:30'],
    ['staff: PIN until', async () => (await import('../admin/security/PinGate')).clock(LATE), '23:30'],
    ['a moment before the change keeps its UTC+1', async () => (await import('../views/list/widgets')).formatDateValue('2026-07-01T23:30:00Z'), '02/07/2026 00:30'],
  ])('the right hour: %s', async (_screen, read, text) => {
    expect(await read()).toBe(text);
  });
});

describe('the screens never ask the device for Morocco', () => {
  const SRC = join(process.cwd(), 'src');
  const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !/__tests__|\.test\./.test(f));
  const using = (pattern: RegExp) => files.filter((f) => pattern.test(readFileSync(join(SRC, f), 'utf8')));

  it('no zone name: moroccoDay or moroccoFormat instead', () => {
    expect(files.length).toBeGreaterThan(300);
    expect(using(/['"`]Africa\/Casablanca['"`]/)).toEqual([]);
  });

  it("no day or hour of the device's own clock: moroccoDay, or the getUTC… form", () => {
    expect(using(/\.get(?:FullYear|Month|Date|Day|Hours|Minutes)\(\)/)).toEqual([]);
  });
});
