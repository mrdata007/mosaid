// Paramètres généraux › Types d'activités (audit S5): the company's types from activity_types.list, add one (its key
// made from the name), rename / change the delay / switch off one through activity_types.save; the states.
import { activityTypesList, activityTypesSave, mePermissions, type OpInput, type OpOutput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { PermissionsProvider } from '../../../shell/context';
import { DEMO_ACTIVITY_TYPES } from '../../chatter-fixtures';
import { ActivityTypesBox } from '../activity-types';
import { activityTypeKey, nextSort } from '../logic';

type Types = OpOutput<typeof activityTypesList>;
const SESSION = { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } };
const NEW_ID = '00000000-0000-4000-8000-000000003199';

function mount(first: FixtureEntry[] = []) {
  let types: Types = DEMO_ACTIVITY_TYPES.map((x) => ({ ...x }));
  const saved: OpInput<typeof activityTypesSave>[] = [];
  const transport = fixtureTransport(
    [
      ...first,
      fixture(mePermissions, ['company.edit']),
      fixture(activityTypesList, () => types),
      fixture(activityTypesSave, (i) => {
        saved.push(i);
        if (i.id) {
          types = types.map((x) => (x.id === i.id ? { ...x, name: i.name, defaultDays: i.defaultDays ?? 0, active: i.active ?? true } : x));
          return { id: i.id };
        }
        types = [...types, { id: NEW_ID, key: i.key!, name: i.name, icon: null, defaultDays: i.defaultDays ?? 0, sort: i.sort ?? 0, active: true }];
        return { id: NEW_ID };
      }),
    ],
    SESSION,
  );
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <PermissionsProvider>
        <ActivityTypesBox />
      </PermissionsProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), saved };
}

describe('activity type rules', () => {
  it('the key of a new type: letters and _ only, from the name, never one already taken', () => {
    expect(activityTypeKey('Visite de chantier', [])).toBe('visite_de_chantier');
    expect(activityTypeKey('  Réunion client ! ', [])).toBe('reunion_client');
    expect(activityTypeKey('Réunion', ['reunion'])).toBe('reunion_b');
    expect(activityTypeKey('Réunion', ['reunion', 'reunion_b'])).toBe('reunion_c');
    expect(activityTypeKey('123', [])).toBe('type');
    expect(activityTypeKey('x'.repeat(80), [])).toMatch(/^[a-z_]{1,40}$/);
    expect(nextSort(DEMO_ACTIVITY_TYPES)).toBe(70);
    expect(nextSort([])).toBe(10);
    expect(nextSort([{ sort: 995 }])).toBe(1000);
  });
});

describe("Types d'activités", () => {
  it('lists the types with their delay and state', async () => {
    mount();
    const table = await screen.findByRole('table', { name: "Types d'activités" });
    expect(within(table).getAllByRole('row')).toHaveLength(DEMO_ACTIVITY_TYPES.length + 1);
    const call = within(table).getByRole('row', { name: /Appeler/ });
    expect(call).toHaveTextContent('2 jours');
    expect(call).toHaveTextContent('Actif');
  });

  it('Ajouter un type: name and delay, the key made from the name, put after the others', async () => {
    const { user, saved } = mount();
    await user.click(await screen.findByRole('button', { name: 'Ajouter un type' }));
    const dialog = await screen.findByRole('dialog', { name: "Nouveau type d'activité" });
    const save = within(dialog).getByRole('button', { name: 'Enregistrer' });
    expect(save).toBeDisabled();
    await user.type(within(dialog).getByRole('textbox', { name: 'Nom' }), 'Visite de chantier');
    const days = within(dialog).getByRole('textbox', { name: 'Délai par défaut (jours)' });
    await user.clear(days);
    await user.type(days, '3');
    await user.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(saved).toEqual([{ id: null, key: 'visite_de_chantier', name: 'Visite de chantier', icon: null, defaultDays: 3, sort: 70, active: true }]);
    expect(await screen.findByRole('row', { name: /Visite de chantier/ })).toHaveTextContent('3 jours');
  });

  it('Modifier: rename and switch off; the key is never sent again', async () => {
    const { user, saved } = mount();
    await user.click(await screen.findByRole('button', { name: 'Modifier Rappel' }));
    const dialog = await screen.findByRole('dialog', { name: "Modifier le type d'activité" });
    const name = within(dialog).getByRole('textbox', { name: 'Nom' });
    await user.clear(name);
    await user.type(name, 'Relance');
    await user.click(within(dialog).getByRole('checkbox', { name: /Actif/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const rappel = DEMO_ACTIVITY_TYPES.find((x) => x.key === 'reminder')!;
    expect(saved).toEqual([{ id: rappel.id, key: null, name: 'Relance', icon: null, defaultDays: 0, sort: rappel.sort, active: false }]);
    expect(await screen.findByRole('row', { name: /Relance/ })).toHaveTextContent('Désactivé');
  });

  it('a delay out of range cannot be saved; a refusal shows the error and keeps the dialog', async () => {
    const { user } = mount([failure(activityTypesSave, 403, 'forbidden_role')]);
    await user.click(await screen.findByRole('button', { name: 'Modifier Appeler' }));
    const dialog = await screen.findByRole('dialog');
    const days = within(dialog).getByRole('textbox', { name: 'Délai par défaut (jours)' });
    await user.clear(days);
    await user.type(days, '400');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('de 0 à 365');
    expect(within(dialog).getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
    await user.clear(days);
    await user.type(days, '4');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('a failed list shows the error with Réessayer', async () => {
    mount([failure(activityTypesList, 403, 'forbidden_role')]);
    expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
  });
});
