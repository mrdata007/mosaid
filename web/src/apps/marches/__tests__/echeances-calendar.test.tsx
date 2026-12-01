// G9 (UI review 2026-11-30): Échéances as a month calendar. Pure: the grid's weeks (Monday first) across month and
// year edges, leap years, a month starting on Sunday; urgency from whole Casablanca days (server thresholds); the
// arrow keys (mirrored in RTL). Screen: List stays the default, the choice is kept in this browser, the calendar
// reads the SAME tenders.calendar input as the list, "+N" and Enter open the day's list, a deadline opens the same
// page as the list, Arabic RTL, the phone agenda, the error state.
import { mePermissions, tendersCalendar, type OpOutput } from '@erp/contract';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { weekday } from '../../../views/calendar/dates';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { eventLink, focusStart, monthWeeks, moveDay, urgency, VIEW_PREF_KEY } from '../echeances-calendar';
import { guaranteeId, marchesServer, ROLE_CODES, tenderId } from '../fixtures';
import { monthRange } from '../logic';

type Row = OpOutput<typeof tendersCalendar>[number];

const flat = (rows: { day: string; inMonth: boolean }[][]) => rows.flat();

describe('G9 month grid (pure)', () => {
  it('December 2026 (starts on a Tuesday): 5 weeks from Monday 30 November to Sunday 3 January, edges outside the month', () => {
    const w = monthWeeks(2026, 12);
    expect(w).toHaveLength(5);
    expect(w[0]![0]).toEqual({ day: '2026-11-30', inMonth: false });
    expect(w[0]![1]).toEqual({ day: '2026-12-01', inMonth: true });
    expect(w[4]![3]).toEqual({ day: '2026-12-31', inMonth: true });
    expect(w[4]![6]).toEqual({ day: '2027-01-03', inMonth: false });
  });

  it('a month starting on a Sunday (November 2026): the 1st is the last cell of the first row, 6 weeks', () => {
    const w = monthWeeks(2026, 11);
    expect(w).toHaveLength(6);
    expect(w[0]!.map((d) => d.inMonth)).toEqual([false, false, false, false, false, false, true]);
    expect(w[0]![0]!.day).toBe('2026-10-26');
    expect(w[0]![6]!.day).toBe('2026-11-01');
    expect(w[5]![0]).toEqual({ day: '2026-11-30', inMonth: true });
    expect(w[5]![6]!.day).toBe('2026-12-06');
  });

  it('across the year edge: January 2027 starts on Monday 28 December 2026', () => {
    const w = monthWeeks(2027, 1);
    expect(w[0]![0]).toEqual({ day: '2026-12-28', inMonth: false });
    expect(w[0]![4]).toEqual({ day: '2027-01-01', inMonth: true });
  });

  it('February: 4 exact weeks in 2027 (Monday 1st, 28 days); 29 days in the leap years 2028 and 2000, 28 in 2100', () => {
    const feb27 = monthWeeks(2027, 2);
    expect(feb27).toHaveLength(4);
    expect(flat(feb27).every((d) => d.inMonth)).toBe(true);
    expect(feb27[0]![0]!.day).toBe('2027-02-01');
    expect(feb27[3]![6]!.day).toBe('2027-02-28');
    const days = (y: number) => flat(monthWeeks(y, 2)).filter((d) => d.inMonth).map((d) => d.day);
    expect(days(2028)).toHaveLength(29);
    expect(days(2028).at(-1)).toBe('2028-02-29');
    expect(days(2000)).toHaveLength(29);
    expect(days(2100)).toHaveLength(28);
    expect(flat(monthWeeks(2028, 2)).map((d) => d.day)).toContain('2028-03-01'); // Feb 29 2028 is a Tuesday
  });

  it('every month 2020-2035: 4 to 6 rows of 7 days, each row from Monday, every day of the month once and in order', () => {
    for (let y = 2020; y <= 2035; y++)
      for (let m = 1; m <= 12; m++) {
        const w = monthWeeks(y, m);
        expect(w.length).toBeGreaterThanOrEqual(4);
        expect(w.length).toBeLessThanOrEqual(6);
        for (const row of w) {
          expect(row).toHaveLength(7);
          expect(weekday(row[0]!.day)).toBe(0);
        }
        const inMonth = flat(w).filter((d) => d.inMonth).map((d) => d.day);
        const { from, to } = monthRange(y, m);
        expect(inMonth[0]).toBe(from);
        expect(inMonth.at(-1)).toBe(to);
        expect(inMonth).toHaveLength(Number(to.slice(8)));
      }
  });

  it("urgency is the server's daysLeft and chip, only put into words (grey = passed, also earlier today)", () => {
    expect(urgency({ daysLeft: -1, chip: 'grey' })).toEqual({ tone: 'grey', key: 'passed', n: 1 });
    expect(urgency({ daysLeft: 0, chip: 'grey' })).toEqual({ tone: 'grey', key: 'passed', n: 0 });
    expect(urgency({ daysLeft: 0, chip: 'red' })).toEqual({ tone: 'red', key: 'today', n: 0 });
    expect(urgency({ daysLeft: 2, chip: 'red' })).toEqual({ tone: 'red', key: 'days', n: 2 });
    expect(urgency({ daysLeft: 6, chip: 'orange' })).toEqual({ tone: 'orange', key: 'days', n: 6 });
    expect(urgency({ daysLeft: 9, chip: 'neutral' })).toEqual({ tone: 'neutral', key: 'days', n: 9 });
    expect(urgency({ daysLeft: 15, chip: 'green' })).toEqual({ tone: 'green', key: 'days', n: 15 });
  });

  it('arrow keys: right / left one day (mirrored in RTL), up / down one week, Home / End the week, PageUp / PageDown a month (kept in the month)', () => {
    expect(moveDay('2026-12-31', 'ArrowRight', false)).toBe('2027-01-01');
    expect(moveDay('2026-12-31', 'ArrowLeft', false)).toBe('2026-12-30');
    expect(moveDay('2026-12-31', 'ArrowRight', true)).toBe('2026-12-30');
    expect(moveDay('2026-12-31', 'ArrowLeft', true)).toBe('2027-01-01');
    expect(moveDay('2028-02-27', 'ArrowDown', false)).toBe('2028-03-05');
    expect(moveDay('2026-12-03', 'ArrowUp', true)).toBe('2026-11-26');
    expect(moveDay('2026-12-16', 'Home', false)).toBe('2026-12-14');
    expect(moveDay('2026-12-16', 'End', true)).toBe('2026-12-20');
    expect(moveDay('2028-03-31', 'PageUp', false)).toBe('2028-02-29');
    expect(moveDay('2027-01-31', 'PageDown', false)).toBe('2027-02-28');
    expect(moveDay('2026-12-15', 'PageDown', false)).toBe('2027-01-15');
    expect(moveDay('2026-12-15', 'Tab', false)).toBeNull();
  });

  it('the first focused day is today in its month, else the 1st; a deadline opens the tender, a release its caution', () => {
    expect(focusStart(2026, 12, '2026-12-10')).toBe('2026-12-10');
    expect(focusStart(2027, 1, '2026-12-10')).toBe('2027-01-01');
    expect(eventLink({ kind: 'opening', tenderId: 't1', guaranteeId: null })).toBe('/a/marches/appels-offres/t1');
    expect(eventLink({ kind: 'guarantee_release', tenderId: 't1', guaranteeId: 'g1' })).toBe('/a/marches/cautions/g1');
  });
});

// ---- the screen ----------------------------------------------------------------------------------------

function renderAt(path: string, first: FixtureEntry[] = []) {
  const codes = ROLE_CODES.owner;
  const mp = marchesServer({ codes });
  const transport = fixtureTransport([...first, fixture(mePermissions, [...codes]), ...companyServer(), ...mp.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const view = render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={{}}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, view, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

/** A row as the server sends it; daysLeft / chip are the server's (today = Thursday 10 December 2026). */
const row = (n: number, kind: Row['kind'], day: string, local: string | null, daysLeft: number, chip: Row['chip']): Row => ({
  kind,
  tenderId: tenderId(n),
  guaranteeId: kind === 'guarantee_release' ? guaranteeId(1) : null,
  reference: `AO ${n}/2026`,
  buyerName: 'Commune Démo',
  stage: 'etude',
  day,
  at: null,
  local,
  daysLeft,
  chip,
});

/** Five deadlines on Friday 18 December (more than a cell holds), one on the 11th, a past one on the 2nd. */
const BUSY: Row[] = [
  row(1, 'questions_deadline', '2026-12-02', null, -8, 'grey'),
  row(2, 'site_visit', '2026-12-11', '2026-12-11T09:00', 1, 'red'),
  row(3, 'submission_deadline', '2026-12-18', '2026-12-18T10:00', 8, 'neutral'),
  row(4, 'opening', '2026-12-18', '2026-12-18T10:30', 8, 'neutral'),
  row(5, 'site_visit', '2026-12-18', null, 8, 'neutral'),
  row(6, 'questions_deadline', '2026-12-18', null, 8, 'neutral'),
  row(7, 'guarantee_release', '2026-12-18', null, 8, 'neutral'),
  // the server's word wins over the browser clock: closed (grey) although the day is ahead
  row(8, 'opening', '2026-12-22', '2026-12-22T10:00', 12, 'grey'),
];
const busy = () => fixture(tendersCalendar, (q) => BUSY.filter((r) => r.day >= q.from && r.day <= q.to));

/** The Marchés screens load as their own chunk: the first find waits longer than the default second. */
const LOAD = { timeout: 15_000 };

const cell = (day: string) => document.querySelector<HTMLElement>(`[role="gridcell"][data-day="${day}"]`)!;

describe('G9 Échéances screen', () => {
  // the Marchés screens are their own lazy chunk: load (transform) it once here, not inside the first test's time
  beforeAll(async () => {
    await import('../screens');
  }, 120_000);
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T11:00:00Z')); // Thursday 10 December 2026, Casablanca
  });
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it('the list stays the default; Calendrier reads the same op input, is kept in this browser and comes back first', async () => {
    const first = renderAt('/a/marches/echeances?m=2026-12');
    expect(await screen.findByRole('region', { name: '16/12/2026' }, LOAD)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Liste' })).toHaveAttribute('aria-pressed', 'true');
    await first.user.click(screen.getByRole('button', { name: 'Calendrier' }));
    const grid = await screen.findByRole('grid', { name: 'Échéances de décembre 2026' }, LOAD);
    expect(screen.getByRole('button', { name: 'Calendrier' })).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem(`mosaid.v1.${VIEW_PREF_KEY}`)).toBe('"calendar"');
    // the SAME input as the list: one month, no other op
    for (const c of first.calls('tenders.calendar')) expect(c.input).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    // Monday first, French names from the format helper
    const heads = within(grid).getAllByRole('columnheader');
    expect(heads.map((h) => h.getAttribute('aria-label'))).toEqual(['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche']);
    // the fixture's 16 December: a deadline and an opening; the fixture server's today is 18 November, so its
    // daysLeft (28) and chip (green) are drawn, not anything counted from the browser's clock (10 December)
    const d16 = cell('2026-12-16');
    expect(d16).toHaveAttribute('aria-label', 'mercredi 16 décembre 2026, 2 échéances');
    const links = within(d16).getAllByRole('link');
    expect(links[0]).toHaveAttribute('href', `/a/marches/appels-offres/${tenderId(1)}`);
    expect(links[0]).toHaveTextContent('AO 21/2026');
    expect(links[0]).toHaveTextContent('Dépôt');
    expect(links[0]).toHaveTextContent('Dans 28 jours');
    expect(links[0]).toHaveAttribute('data-tone', 'green');
    expect(cell('2026-12-10')).toHaveAttribute('aria-current', 'date');
    first.view.unmount();

    renderAt('/a/marches/echeances?m=2026-12');
    expect(await screen.findByRole('grid', { name: 'Échéances de décembre 2026' }, LOAD)).toBeInTheDocument();
    expect(document.body.textContent ?? '').not.toMatch(/marches:/);
  });

  it('a full day shows two deadlines and "+3"; +N and Enter open the day list; links open the same page as the list', async () => {
    localStorage.setItem(`mosaid.v1.${VIEW_PREF_KEY}`, '"calendar"');
    const { user } = renderAt('/a/marches/echeances?m=2026-12', [busy()]);
    await screen.findByRole('grid', {}, LOAD);
    const d18 = cell('2026-12-18');
    await waitFor(() => expect(within(d18).getAllByRole('link')).toHaveLength(2));
    // one Tab stop in the grid: today (in this month)
    expect(document.querySelectorAll('[role="gridcell"][tabindex="0"]')).toHaveLength(1);
    expect(cell('2026-12-10')).toHaveAttribute('tabindex', '0');
    const more = within(d18).getByRole('button', { name: 'Voir les 5 échéances du vendredi 18 décembre 2026' });
    expect(more).toHaveTextContent('+3');
    // a past deadline is grey with its word, never colour alone
    expect(within(cell('2026-12-02')).getByRole('link')).toHaveAttribute('data-tone', 'grey');
    expect(within(cell('2026-12-02')).getByRole('link')).toHaveTextContent('Passé');
    // the server's grey wins over the day ahead (nothing is counted in the browser)
    expect(within(cell('2026-12-22')).getByRole('link')).toHaveAttribute('data-tone', 'grey');
    expect(within(cell('2026-12-22')).getByRole('link')).toHaveTextContent('Passé');
    await user.click(more);
    let dialog = await screen.findByRole('dialog', { name: 'vendredi 18 décembre 2026' });
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(5);
    expect(within(dialog).getByRole('link', { name: 'AO 7/2026' })).toHaveAttribute('href', `/a/marches/cautions/${guaranteeId(1)}`);
    expect(dialog).toHaveTextContent('Date limite de dépôt');
    expect(dialog).toHaveTextContent('10:00');
    await user.click(within(dialog).getAllByRole('button', { name: 'Fermer' })[0]!);
    expect(screen.queryByRole('dialog')).toBeNull();

    // a click in a day makes it the grid's one Tab stop
    expect(cell('2026-12-18')).toHaveAttribute('tabindex', '0');
    expect(cell('2026-12-10')).toHaveAttribute('tabindex', '-1');
    // keyboard: arrows move, Enter opens, Escape gives the focus back to the day
    const today = cell('2026-12-10');
    act(() => today.focus());
    expect(today).toHaveAttribute('tabindex', '0');
    expect(cell('2026-12-18')).toHaveAttribute('tabindex', '-1');
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(cell('2026-12-11'));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(cell('2026-12-18'));
    expect(cell('2026-12-18')).toHaveAttribute('tabindex', '0');
    await user.keyboard('{Enter}');
    dialog = await screen.findByRole('dialog', { name: 'vendredi 18 décembre 2026' });
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(cell('2026-12-18'));
  });

  it('an arrow past the month edge opens the next month (same op, next range) and keeps the focus on the new day', async () => {
    localStorage.setItem(`mosaid.v1.${VIEW_PREF_KEY}`, '"calendar"');
    const { user, router, calls } = renderAt('/a/marches/echeances?m=2026-12');
    await screen.findByRole('grid', { name: 'Échéances de décembre 2026' }, LOAD);
    act(() => cell('2026-12-10').focus());
    await user.keyboard('{PageDown}');
    await screen.findByRole('grid', { name: 'Échéances de janvier 2027' });
    expect(router.state.location.search).toBe('?m=2027-01');
    expect(calls('tenders.calendar').at(-1)!.input).toEqual({ from: '2027-01-01', to: '2027-01-31' });
    await waitFor(() => expect(document.activeElement).toBe(cell('2027-01-10')));
    await user.keyboard('{ArrowUp}{ArrowUp}');
    await screen.findByRole('grid', { name: 'Échéances de décembre 2026' });
    await waitFor(() => expect(document.activeElement).toBe(cell('2026-12-27')));
    // Aujourd'hui comes back to today's month
    await user.click(screen.getByRole('button', { name: 'Mois suivant' }));
    await screen.findByRole('grid', { name: 'Échéances de janvier 2027' });
    await user.click(screen.getByRole('button', { name: "Aujourd'hui" }));
    await screen.findByRole('grid', { name: 'Échéances de décembre 2026' });
  });

  it('Arabic: RTL, Monday first in Arabic, Moroccan month name; the left arrow goes to the next day', async () => {
    await setLanguage('ar', document, '');
    try {
      localStorage.setItem(`mosaid.v1.${VIEW_PREF_KEY}`, '"calendar"');
      renderAt('/a/marches/echeances?m=2026-12', [busy()]);
      const grid = await screen.findByRole('grid', { name: 'مواعيد دجنبر 2026' }, LOAD);
      expect(document.documentElement.dir).toBe('rtl');
      const monday = new Intl.DateTimeFormat('ar-MA', { weekday: 'long', timeZone: 'UTC' }).format(new Date('2026-12-14T12:00:00Z'));
      expect(within(grid).getAllByRole('columnheader')[0]).toHaveAttribute('aria-label', monday);
      await waitFor(() => expect(cell('2026-12-18').getAttribute('aria-label')).toContain('دجنبر 2026'));
      expect(cell('2026-12-18').getAttribute('aria-label')).toContain('5');
      expect(within(cell('2026-12-11')).getByRole('link')).toHaveTextContent('زيارة');
      act(() => cell('2026-12-10').focus());
      fireEvent.keyDown(cell('2026-12-10'), { key: 'ArrowLeft' });
      await waitFor(() => expect(document.activeElement).toBe(cell('2026-12-11')));
      expect(document.body.textContent ?? '').not.toMatch(/marches:/);
    } finally {
      await setLanguage('fr', document, '');
    }
  });

  it('phone (under 48em): an agenda of the days that have deadlines, no grid', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('48em'), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      localStorage.setItem(`mosaid.v1.${VIEW_PREF_KEY}`, '"calendar"');
      renderAt('/a/marches/echeances?m=2026-12', [busy()]);
      const agenda = await screen.findByRole('list', { name: 'Échéances de décembre 2026' }, LOAD);
      expect(screen.queryByRole('grid')).toBeNull();
      const days = within(agenda).getAllByRole('heading', { level: 2 });
      expect(days.map((h) => h.textContent)).toEqual(['mercredi 2 décembre 2026', 'vendredi 11 décembre 2026', 'vendredi 18 décembre 2026', 'mardi 22 décembre 2026']);
      expect(within(agenda).getByRole('link', { name: 'AO 2/2026' })).toHaveAttribute('href', `/a/marches/appels-offres/${tenderId(2)}`);
      expect(agenda).toHaveTextContent('Dans un jour');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('an error says so with Réessayer; an empty month keeps the grid and says so', async () => {
    localStorage.setItem(`mosaid.v1.${VIEW_PREF_KEY}`, '"calendar"');
    const failed = renderAt('/a/marches/echeances?m=2026-12', [failure(tendersCalendar, 403, 'forbidden')]);
    expect(await screen.findByRole('alert', {}, LOAD)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
    expect(screen.queryByRole('grid')).toBeNull();
    failed.view.unmount();
    renderAt('/a/marches/echeances?m=2027-06');
    expect(await screen.findByRole('grid', { name: 'Échéances de juin 2027' }, LOAD)).toBeInTheDocument();
    expect(screen.getByText('Aucune échéance ce mois-ci')).toBeInTheDocument();
  });
});
