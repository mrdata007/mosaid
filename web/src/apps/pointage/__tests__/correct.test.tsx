// C4: a day of a VALIDATED sheet corrected by the office (attendance.day_correct, attendance.approve + PIN): only on
// a validated sheet, a reason required, "annuler la journée" = state null, one event id per dialog and content (kept
// after a lost answer; another content is another write), the refusals in plain words, corrections marked.
import { attendanceDayCorrect, mePermissions, type OpInput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { POINTAGE } from '../app';
import { correctKey, overtimeChoices } from '../correct';
import { resetPending, withEvent } from '../events';
import { pointageServer, POINTAGE_NOW, SHEETS, SITES, TODAY } from '../fixtures';
import { correctable, correctDraftOf, correctionChanges, dayCorrectContent, officeRows, refusalOf, type DayRow } from '../logic';

const OFFICE = ['attendance.approve', 'employees.view', 'employees.edit', 'sites.view', 'sites.view_all', 'drive.view'];
const apps = [...APPS.filter((a) => a.id !== POINTAGE.id), POINTAGE];
const DAY = '00000000-0000-4000-8000-0000000a1001';
const VALIDATED = `/a/pointage/a-valider?s=${SHEETS.anfaYesterday}&p=${SITES.anfa.id}&d=2026-11-17`;

function renderAt(path: string, first: FixtureEntry[] = []) {
  const s = pointageServer();
  const transport = fixtureTransport([...first, fixture(mePermissions, OFFICE), ...companyServer({ isOwner: false }), ...s.entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={apps}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input as OpInput<typeof attendanceDayCorrect>) };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(POINTAGE_NOW));
  resetPending();
});
afterEach(() => vi.useRealTimers());

const row = (o: Partial<DayRow> = {}): DayRow => ({
  id: DAY,
  employeeId: '00000000-0000-4000-8000-0000000a0101',
  proposalId: null,
  displayName: 'Ahmed',
  facePhotoPath: '',
  proposalStatus: null,
  state: 'present',
  minutes: null,
  overtimeMinutes: 60,
  lotId: null,
  note: '',
  entry: 'roll_call',
  reversesDayId: null,
  reason: null,
  reversed: false,
  createdAt: `${TODAY}T08:00:00Z`,
  ...o,
});

describe('day correction (pure)', () => {
  it('the input: a reason required (trimmed), cancel = state null, absent = no overtime', () => {
    const d = correctDraftOf(row());
    expect(d).toEqual({ state: 'present', overtimeMinutes: 60, reason: '' });
    expect(dayCorrectContent(DAY, d)).toBe('reason');
    expect(dayCorrectContent(DAY, { ...d, reason: '   ' })).toBe('reason');
    expect(dayCorrectContent(DAY, { ...d, reason: 'x'.repeat(501) })).toBe('reason');
    expect(dayCorrectContent(DAY, { ...d, state: 'demi', reason: ' Parti à midi ' })).toEqual({ dayId: DAY, state: 'demi', minutes: null, overtimeMinutes: 60, reason: 'Parti à midi' });
    expect(dayCorrectContent(DAY, { ...d, state: 'absent', reason: 'Absent' })).toEqual({ dayId: DAY, state: 'absent', minutes: null, overtimeMinutes: 0, reason: 'Absent' });
    expect(dayCorrectContent(DAY, { ...d, state: 'cancel', reason: 'Erreur' })).toEqual({ dayId: DAY, state: null, minutes: null, overtimeMinutes: null, reason: 'Erreur' });
    // the contract takes it once the event id is added
    const c = dayCorrectContent(DAY, { ...d, reason: 'ok' });
    expect(attendanceDayCorrect.input.safeParse({ clientEventId: DAY, ...(c as object) }).success).toBe(true);
  });

  it('nothing changed = nothing to correct (absent counts its overtime as 0; cancelling always changes)', () => {
    const r = row();
    expect(correctionChanges(r, correctDraftOf(r))).toBe(false);
    expect(correctionChanges(r, { ...correctDraftOf(r), overtimeMinutes: 90 })).toBe(true);
    expect(correctionChanges(r, { ...correctDraftOf(r), state: 'demi' })).toBe(true);
    expect(correctionChanges(r, { ...correctDraftOf(r), state: 'cancel' })).toBe(true);
    expect(correctionChanges(row({ state: 'absent', overtimeMinutes: 0 }), { state: 'absent', overtimeMinutes: 60, reason: '' })).toBe(false);
  });

  it('which rows may be corrected; the office sees roll call and corrections, never the reversal rows', () => {
    expect(correctable(row())).toBe(true);
    expect(correctable(row({ reversed: true }))).toBe(false);
    expect(correctable(row({ entry: 'reversal' }))).toBe(false);
    expect(correctable(row({ entry: 'correction' }))).toBe(true);
    expect(correctable(row({ proposalStatus: 'propose' }))).toBe(false);
    expect(correctable(row({ proposalStatus: 'refuse' }))).toBe(false);
    expect(officeRows([row(), row({ id: 'b', entry: 'reversal' }), row({ id: 'c', entry: 'correction' })]).map((r) => r.id)).toEqual([DAY, 'c']);
    expect(overtimeChoices(60)).toHaveLength(17);
    expect(overtimeChoices(45)).toContain(45);
  });

  it('one event per dialog and content: kept after a lost answer, dropped after already_reversed (nothing written)', async () => {
    const key = correctKey('dlg', { dayId: DAY, reason: 'r' });
    const ids: string[] = [];
    await expect(withEvent(key, async (id) => (ids.push(id), Promise.reject(new ApiFailure(0, 'network'))))).rejects.toThrow();
    await expect(withEvent(key, async (id) => (ids.push(id), Promise.reject(new ApiFailure(409, 'already_reversed' as never))))).rejects.toThrow();
    await withEvent(key, async (id) => ids.push(id));
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
    expect(refusalOf(new ApiFailure(409, 'already_reversed' as never))).toBe('already_reversed');
  });
});

describe('day correction (screen)', { timeout: 60_000 }, () => {
  it('a signed (not validated) sheet has no "Corriger"', async () => {
    renderAt(`/a/pointage/a-valider?s=${SHEETS.riadToday}&p=${SITES.riad.id}&d=${TODAY}`);
    await screen.findByRole('button', { name: 'Valider' }, { timeout: 10_000 });
    expect(screen.queryByRole('button', { name: /^Corriger/ })).toBeNull();
  });

  it('a lost answer: the retry carries the same event; a reason is required first', async () => {
    const { user, calls } = renderAt(VALIDATED, [failure(attendanceDayCorrect, 503, 'unavailable'), fixture(attendanceDayCorrect, { id: '00000000-0000-4000-8000-0000000a9001' })]);
    await user.click(await screen.findByRole('button', { name: 'Corriger : Ahmed Benali' }, { timeout: 10_000 }));
    const d = await screen.findByRole('dialog', { name: 'Corriger la journée de Ahmed Benali' });
    // as it is: nothing to send
    expect(within(d).getByRole('button', { name: 'Corriger' })).toBeDisabled();
    await user.click(within(d).getByRole('radio', { name: '½ journée' }));
    expect(within(d).getByRole('button', { name: 'Corriger' })).toBeEnabled();
    await user.click(within(d).getByRole('button', { name: 'Corriger' }));
    expect(await within(d).findByText('Le motif est obligatoire.')).toBeInTheDocument();
    expect(calls('attendance.day_correct')).toHaveLength(0);
    await user.type(within(d).getByLabelText('Motif de la correction'), 'Parti à midi');
    await user.click(within(d).getByRole('button', { name: 'Corriger' }));
    await waitFor(() => expect(calls('attendance.day_correct')).toHaveLength(1));
    expect(within(d).getByRole('alert')).toBeInTheDocument();
    await user.click(within(d).getByRole('button', { name: 'Corriger' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Corriger la journée de Ahmed Benali' })).toBeNull());
    const [a, b] = calls('attendance.day_correct');
    expect(a).toEqual({ clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/), dayId: DAY, state: 'demi', minutes: null, overtimeMinutes: 60, reason: 'Parti à midi' });
    expect(b).toEqual(a);
  });

  it('the content changed after a lost answer is another write: a new event id', async () => {
    const { user, calls } = renderAt(VALIDATED, [failure(attendanceDayCorrect, 503, 'unavailable'), fixture(attendanceDayCorrect, { id: '00000000-0000-4000-8000-0000000a9002' })]);
    await user.click(await screen.findByRole('button', { name: 'Corriger : Ahmed Benali' }, { timeout: 10_000 }));
    const d = await screen.findByRole('dialog', { name: 'Corriger la journée de Ahmed Benali' });
    await user.click(within(d).getByRole('radio', { name: 'Annuler la journée (ne compte plus)' }));
    await user.type(within(d).getByLabelText('Motif de la correction'), 'Pas venu');
    await user.click(within(d).getByRole('button', { name: 'Corriger' }));
    await waitFor(() => expect(calls('attendance.day_correct')).toHaveLength(1));
    await user.click(within(d).getByRole('radio', { name: 'Absent' }));
    await user.click(within(d).getByRole('button', { name: 'Corriger' }));
    await waitFor(() => expect(calls('attendance.day_correct')).toHaveLength(2));
    const [a, b] = calls('attendance.day_correct');
    expect(a).toMatchObject({ state: null, overtimeMinutes: null });
    expect(b).toMatchObject({ state: 'absent', overtimeMinutes: 0 });
    expect(b!.clientEventId).not.toBe(a!.clientEventId);
  });
});
