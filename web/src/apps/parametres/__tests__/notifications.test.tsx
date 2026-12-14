// Paramètres généraux › E-mails automatiques (design 2026-11-20; plan Task 10): the owner's company switches
// (the master switch asks for a confirmation first), the daily cap, the last sends (never an address); and
// every member's own digests.
import { mailOutboxList, mailPrefsGet, mailPrefsSet, mailSettingsGet, mailSettingsSet, mePermissions, type OpOutput } from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { PermissionsProvider } from '../../../shell/context';
import { MailSection } from '../notifications';

type Settings = OpOutput<typeof mailSettingsGet>;
type Prefs = OpOutput<typeof mailPrefsGet>;
const SESSION = { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } };
const OFF: Settings = { masterOn: false, c1On: false, c2On: false, c3On: false, i1On: false, m1On: false, m2On: false, instrumentsOn: true, dailyCap: 200 };
const ROWS: OpOutput<typeof mailOutboxList> = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    createdAt: '2026-11-16T08:00:00.000Z',
    createdLocal: '2026-11-16T08:00',
    sentAt: '2026-11-16T08:00:05.000Z',
    sentLocal: '2026-11-16T08:00',
    kind: 'c1_reminder',
    recipientKind: 'customer',
    recipientName: 'Client Inventé',
    periodKey: '2026-W47',
    status: 'sent',
    attempts: 1,
    errorCode: null,
  },
];

function mount(o: { isOwner?: boolean; settings?: Settings; prefs?: Prefs; rows?: typeof ROWS } = {}) {
  let settings = o.settings ?? OFF;
  let prefs = o.prefs ?? { marchesDigest: false, ownerSummary: false, canMarches: true, isOwner: o.isOwner ?? true };
  const transport = fixtureTransport(
    [
      fixture(mePermissions, ['users.manage']),
      fixture(mailSettingsGet, () => settings),
      fixture(mailSettingsSet, (i) => {
        settings = { ...settings, ...i.fields };
        return { ok: true as const };
      }),
      fixture(mailPrefsGet, () => prefs),
      fixture(mailPrefsSet, (i) => {
        prefs = { ...prefs, ...i.fields };
        return { ok: true as const };
      }),
      fixture(mailOutboxList, o.rows ?? ROWS),
    ],
    SESSION,
  );
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <PermissionsProvider>
        <MailSection isOwner={o.isOwner ?? true} />
      </PermissionsProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input) };
}

describe('E-mails automatiques (owner)', () => {
  it('shows the switches; one click changes exactly that switch', async () => {
    const { user, calls } = mount();
    const c1 = await screen.findByRole('checkbox', { name: /Rappels de paiement/ });
    expect(c1).not.toBeChecked();
    await user.click(c1);
    await waitFor(() => expect(calls('mail.settings_set')).toEqual([{ fields: { c1On: true } }]));
  });

  it('the cheque / LCN due-date reminders switch is on by default and one click turns exactly it off', async () => {
    const { user, calls } = mount();
    const sw = await screen.findByRole('checkbox', { name: /Échéances des chèques et LCN/ });
    expect(sw).toBeChecked();
    await user.click(sw);
    await waitFor(() => expect(calls('mail.settings_set')).toEqual([{ fields: { instrumentsOn: false } }]));
  });

  it('the master switch asks first; nothing is saved until "Oui, activer"', async () => {
    const { user, calls } = mount();
    await user.click(await screen.findByRole('checkbox', { name: /Envoyer les e-mails automatiques/ }));
    expect(screen.getByText(/partiront automatiquement/)).toBeInTheDocument();
    expect(calls('mail.settings_set')).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(calls('mail.settings_set')).toEqual([]);
    await user.click(screen.getByRole('checkbox', { name: /Envoyer les e-mails automatiques/ }));
    await user.click(screen.getByRole('button', { name: 'Oui, activer' }));
    await waitFor(() => expect(calls('mail.settings_set')).toEqual([{ fields: { masterOn: true } }]));
  });

  it('turning the master switch off needs no confirmation', async () => {
    const { user, calls } = mount({ settings: { ...OFF, masterOn: true } });
    await user.click(await screen.findByRole('checkbox', { name: /Envoyer les e-mails automatiques/ }));
    await waitFor(() => expect(calls('mail.settings_set')).toEqual([{ fields: { masterOn: false } }]));
  });

  it('the daily cap is saved as a number between 1 and 5000', async () => {
    const { user, calls } = mount();
    const cap = await screen.findByLabelText(/Plafond d'envois par jour/);
    await user.clear(cap);
    await user.type(cap, '50');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le plafond' }));
    await waitFor(() => expect(calls('mail.settings_set')).toEqual([{ fields: { dailyCap: 50 } }]));
  });

  it('the last sends: who, what, when (as the server gives it), status; never an address', async () => {
    mount();
    expect(await screen.findByText('Client Inventé')).toBeInTheDocument();
    const sent = screen.getByText('16/11/2026 08:00');
    expect(sent).toBeInTheDocument();
    expect(sent).toHaveAttribute('datetime', '2026-11-16T08:00');
    expect(sent).toHaveAttribute('dir', 'ltr');
    expect(screen.getByText('Envoyé')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('@');
  });

  it('uses the local send time across midnight and the local creation time for an unsent message', async () => {
    const row = { ...ROWS[0]!, createdLocal: '2026-12-31T23:58', sentLocal: '2027-01-01T00:01' };
    mount({ rows: [row, {
      ...row, id: '22222222-2222-4222-8222-222222222222', sentAt: null, sentLocal: null, status: 'queued',
    }] });
    expect(await screen.findByText('01/01/2027 00:01')).toHaveAttribute('datetime', row.sentLocal);
    expect(screen.getByText('31/12/2026 23:58')).toHaveAttribute('datetime', row.createdLocal);
    expect(screen.getByText('En attente')).toBeInTheDocument();
  });
});

describe('my digests (every member)', () => {
  it('a member sees only their own digests, not the company switches', async () => {
    const { user, calls } = mount({ isOwner: false });
    const box = await screen.findByRole('checkbox', { name: /Recevoir le résumé des marchés/ });
    expect(screen.queryByRole('checkbox', { name: /Envoyer les e-mails automatiques/ })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /Recevoir le résumé quotidien/ })).toBeNull();
    await user.click(box);
    await waitFor(() => expect(calls('mail.prefs_set')).toEqual([{ fields: { marchesDigest: true } }]));
    expect(calls('mail.settings_get')).toEqual([]);
  });

  it('the owner may also take the daily summary', async () => {
    const { user, calls } = mount();
    await user.click(await screen.findByRole('checkbox', { name: /Recevoir le résumé quotidien/ }));
    await waitFor(() => expect(calls('mail.prefs_set')).toEqual([{ fields: { ownerSummary: true } }]));
  });
});
