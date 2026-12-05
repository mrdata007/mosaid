// Issue #351: in Arabic the nine default work lots read in Arabic (display only: the stored and sent names stay the
// French seeded ones); a lot the company named or renamed keeps its own spelling.
import { chantiersCreate, mePermissions, projectLotsList, type OpInput } from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import arChantiers from '../../../i18n/ar/chantiers.json';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { chantiersServer, lotId, OWNER_CODES, siteId } from '../fixtures';
import { lotLabel } from '../logic';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const AR_LOTS: Record<string, string> = {
  Terrassement: 'الحفر وأشغال التراب',
  'Gros œuvre': 'الأشغال الكبرى',
  Étanchéité: 'العزل المائي',
  Menuiserie: 'النجارة',
  Électricité: 'الكهرباء',
  Plomberie: 'السباكة',
  Revêtements: 'الكسوة والتبليط',
  Peinture: 'الصباغة',
  VRD: 'الطرق والشبكات المختلفة',
};

function renderAt(path: string, lots?: { id: string; no: number; name: string }[]) {
  const cw = chantiersServer({ codes: OWNER_CODES });
  const own = [fixture(mePermissions, [...OWNER_CODES]), ...companyServer(), ...cw.entries].filter((e) => !(lots && e.op === projectLotsList));
  if (lots) own.unshift(fixture(projectLotsList, lots.map((l) => ({ ...l, position: l.no, plannedAmountCentimes: null, progressBp: null, progressAt: null }))));
  const chatter = chatterServer().entries.filter((e) => !own.some((o) => o.op === e.op));
  const transport = fixtureTransport([...own, ...chatter], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

beforeEach(async () => {
  i18n.addResourceBundle('ar', 'chantiers', arChantiers, true, true);
  await i18n.changeLanguage('ar');
});
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('fr');
});

describe('Arabic labels of the default work lots (#351)', () => {
  it('the new chantier form lists the nine default lots in Arabic; the lots sent stay the French stored names', async () => {
    const { user, calls } = renderAt('/a/chantiers/chantiers?new=1');
    const dialog = await screen.findByRole('dialog');
    for (const ar of Object.values(AR_LOTS)) expect(await within(dialog).findByLabelText(ar)).toBeChecked();
    for (const fr of Object.keys(AR_LOTS)) expect(within(dialog).queryByLabelText(fr)).toBeNull();
    await user.click(within(dialog).getByLabelText(AR_LOTS.VRD!));
    await user.type(within(dialog).getAllByRole('textbox')[0]!, 'Villa');
    await user.click(dialog.querySelector('button.o-btn--primary')!);
    await waitFor(() => expect(calls(chantiersCreate.name)).toHaveLength(1));
    const sent = calls(chantiersCreate.name)[0]!.input as OpInput<typeof chantiersCreate>;
    expect(sent.lots).toHaveLength(8);
    expect(sent.lots).toContain('Gros œuvre');
    expect(sent.lots).not.toContain('VRD');
  });

  it('the chantier lots tab shows default lots in Arabic and a company-named lot as typed', async () => {
    const { user } = renderAt(`/a/chantiers/chantiers/${siteId(1)}`, [
      { id: lotId(1), no: 1, name: 'Gros œuvre' },
      { id: lotId(2), no: 2, name: 'Gros œuvre bloc B' },
      { id: lotId(3), no: 3, name: 'Lot Toiture' },
    ]);
    await user.click(await screen.findByRole('tab', { name: arChantiers.tabs.lots }));
    const table = await screen.findByRole('table', { name: arChantiers.tabs.lots });
    expect(await within(table).findByText('الأشغال الكبرى')).toBeInTheDocument();
    expect(within(table).queryByText('Gros œuvre')).toBeNull();
    expect(within(table).getByText('Gros œuvre bloc B')).toBeInTheDocument();
    expect(within(table).getByText('Lot Toiture')).toBeInTheDocument();
  });

  it('the label rule: only the exact seeded names, French unchanged', async () => {
    for (const [fr, ar] of Object.entries(AR_LOTS)) expect(lotLabel(fr)).toBe(ar);
    expect(lotLabel('Peinture façade')).toBe('Peinture façade');
    expect(lotLabel('plomberie')).toBe('plomberie');
    await i18n.changeLanguage('fr');
    for (const fr of Object.keys(AR_LOTS)) expect(lotLabel(fr)).toBe(fr);
  });
});
