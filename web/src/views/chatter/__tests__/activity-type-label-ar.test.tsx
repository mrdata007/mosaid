// Issue #369: in Arabic the six built-in activity types read in Arabic (display only: the stored names stay the French
// seeded ones, the ids sent are unchanged); a type the company renamed or added keeps its own spelling.
import { activityTypesList, mePermissions, type OpOutput } from '@erp/contract';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { chatterServer, DEMO_ACTIVITY_TYPES } from '../../../apps/chatter-fixtures';
import { ActivityTypesBox } from '../../../apps/parametres/activity-types';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import arCommon from '../../../i18n/ar/common.json';
import arParametres from '../../../i18n/ar/parametres.json';
import arViews from '../../../i18n/ar/views.json';
import { PermissionsProvider } from '../../../shell/context';
import { ActivityDialog } from '../ActivityDialog';
import { activityTypeLabel } from '../activity-type-label';

type Types = OpOutput<typeof activityTypesList>;

const AR: Record<string, string> = {
  todo: 'مهمة',
  call: 'اتصال هاتفي',
  meeting: 'اجتماع',
  email: 'بريد إلكتروني',
  reminder: 'تذكير',
  upload: 'رفع وثيقة',
};
const FR: Record<string, string> = {
  todo: 'À faire',
  call: 'Appeler',
  meeting: 'Réunion',
  email: 'Email',
  reminder: 'Rappel',
  upload: 'Télécharger un document',
};
const SESSION = { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } };
// the company renamed « Appeler » and added its own type
const COMPANY_TYPES: Types = [
  ...DEMO_ACTIVITY_TYPES.map((x) => (x.key === 'call' ? { ...x, name: 'Prospection téléphonique' } : { ...x })),
  { id: '00000000-0000-4000-8000-000000003199', key: 'visite_chantier', name: 'Visite de chantier', icon: null, defaultDays: 1, sort: 70, active: true },
];

beforeEach(async () => {
  i18n.addResourceBundle('ar', 'common', arCommon, true, true);
  i18n.addResourceBundle('ar', 'parametres', arParametres, true, true);
  i18n.addResourceBundle('ar', 'views', arViews, true, true);
  await i18n.changeLanguage('ar');
});
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('fr');
});

function renderBox(types: Types) {
  const transport = fixtureTransport([fixture(mePermissions, ['company.edit']), fixture(activityTypesList, types)], SESSION);
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <PermissionsProvider>
        <ActivityTypesBox />
      </PermissionsProvider>
    </SessionGate>,
  );
}

function renderDialog(types: Types) {
  const s = chatterServer();
  const entries: FixtureEntry[] = [fixture(activityTypesList, types), ...s.entries.filter((e) => e.op !== activityTypesList)];
  const transport = fixtureTransport(entries, SESSION);
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ActivityDialog record={{ recordType: 'quote', recordId: '00000000-0000-4000-8000-000000000952' }} me="Samir Démo" now={new Date('2026-11-17T16:00:00Z')} onClose={() => {}} onSaved={() => {}} />
    </SessionGate>,
  );
}

describe('Arabic labels of the built-in activity types (#369)', () => {
  it('Settings > Activities lists the six built-in types in Arabic; the renamed and the added type keep their own names', async () => {
    renderBox(COMPANY_TYPES);
    const table = await screen.findByRole('table', { name: arParametres.activityTypes.title });
    for (const [key, ar] of Object.entries(AR)) {
      if (key === 'call') continue;
      expect(within(table).getByText(ar)).toBeInTheDocument();
      expect(within(table).queryByText(FR[key]!)).toBeNull();
    }
    expect(within(table).queryByText(AR.call!)).toBeNull();
    expect(within(table).getByText('Prospection téléphonique')).toBeInTheDocument();
    expect(within(table).getByText('Visite de chantier')).toBeInTheDocument();
  });

  it('the planning dialog offers the types in Arabic; a renamed or added type is shown as typed', async () => {
    renderDialog(COMPANY_TYPES);
    // the dialog is drawn again once the types and the members are loaded: look the select up on the screen
    const select = await screen.findByRole('combobox', { name: arViews.chatter.plan.type });
    const labels = within(select).getAllByRole('option').map((o) => o.textContent);
    expect(labels).toEqual([AR.email, 'Prospection téléphonique', AR.meeting, AR.todo, AR.reminder, AR.upload, 'Visite de chantier']);
  });

  it('the label rule: key and exact seeded name together; a renamed or foreign type is untouched; French unchanged', async () => {
    for (const key of Object.keys(AR)) {
      expect(activityTypeLabel(FR[key]!, key)).toBe(AR[key]);
      expect(activityTypeLabel(FR[key]!)).toBe(AR[key]);
    }
    expect(activityTypeLabel('Prospection téléphonique', 'call')).toBe('Prospection téléphonique');
    expect(activityTypeLabel('Rappel', 'visite_chantier')).toBe('Rappel');
    expect(activityTypeLabel('Rappel', 'todo')).toBe('Rappel');
    expect(activityTypeLabel('rappel', 'reminder')).toBe('rappel');
    await i18n.changeLanguage('fr');
    for (const key of Object.keys(FR)) expect(activityTypeLabel(FR[key]!, key)).toBe(FR[key]);
  });
});
