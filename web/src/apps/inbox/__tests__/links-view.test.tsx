// Upload-link form (#366 review): the validity and files-per-day fields keep exactly what is typed; the 1..max rule
// is applied when the field loses focus and when the link is created, never on a keystroke.
import { inboxLinksCreate, inboxLinksList, inboxPublicStatus, type InboxUploadLinkRow, type z } from '@erp/contract';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { limitOf, LinksView } from '../LinksView';

const ROW = {
  id: '11111111-1111-4111-8111-111111111111',
  label: 'Fournisseurs',
  partnerType: null,
  partnerId: null,
  partnerName: null,
  version: 1,
  expiresAt: '2027-01-01T00:00:00Z',
  expiresAtLocal: '2027-01-01T00:00',
  revokedAt: null,
  revokedAtLocal: null,
  maxFilesPerDay: 30,
  maxBytesPerDay: 52_428_800,
  useCount: 0,
  lastUsedAtLocal: null,
  createdAtLocal: '2026-12-05T10:00',
  active: true,
  token: null,
};

function setup(available = true, on = true, rows: z.infer<typeof InboxUploadLinkRow>[] = []) {
  const transport = fixtureTransport([fixture(inboxPublicStatus, { available, on, isOwner: false }), fixture(inboxLinksList, rows), fixture(inboxLinksCreate, ROW)], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <LinksView />
    </SessionGate>,
  );
  return { transport, user: userEvent.setup() };
}

describe('limitOf', () => {
  it('whole number clamped to 1..max, 30 when empty or not a number', () => {
    expect(limitOf('30', 365)).toBe(30);
    expect(limitOf('7', 365)).toBe(7);
    expect(limitOf('400', 365)).toBe(365);
    expect(limitOf('0', 365)).toBe(1);
    expect(limitOf('', 365)).toBe(30);
    expect(limitOf('  ', 365)).toBe(30);
    expect(limitOf('abc', 365)).toBe(30);
    expect(limitOf('12.9', 365)).toBe(12);
  });
});

describe('upload link form', () => {
  it.each([
    [false, true, 'En attente de configuration du serveur'],
    [true, false, "Désactivé par l'entreprise"],
  ] as const)('does not offer inactive links or accept an Enter submit (server %s, company %s)', async (available, on, message) => {
    const { user, transport } = setup(available, on, [{ ...ROW, token: 'TEST' }]);
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText('Actif')).toBeNull();
    expect(screen.queryByText('Copier le lien')).toBeNull();
    expect(screen.queryByText('QR code')).toBeNull();
    expect(screen.getByRole('button', { name: 'Changer le lien' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Révoquer' })).toBeEnabled();
    const input = screen.getByLabelText('Libellé du lien');
    await user.type(input, 'TEST');
    expect(screen.getByRole('button', { name: 'Créer le lien' })).toBeDisabled();
    fireEvent.submit(input.closest('form')!);
    expect(transport.calls.some((c) => c.name === 'inbox_links.create')).toBe(false);
  });

  it('only labels a usable link active', async () => {
    setup(true, true, [ROW, { ...ROW, id: '21111111-1111-4111-8111-111111111111', token: 'TEST' }]);
    expect(await screen.findByText('En attente de configuration du serveur')).toBeInTheDocument();
    expect(screen.getByText('Actif')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copier le lien' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'QR code' })).toBeEnabled();
  });

  it('clearing the field and typing "7" gives 7 (not 307); 400 stays 400 until the field is left, then 365', async () => {
    const { user } = setup();
    const days = (await screen.findByLabelText('Validité (jours)')) as HTMLInputElement;
    expect(days).toHaveValue(30);
    await user.clear(days);
    expect(days.value).toBe(''); // not snapped back to 30
    await user.type(days, '7');
    expect(days.value).toBe('7');
    await user.clear(days);
    await user.type(days, '400');
    expect(days.value).toBe('400'); // not clamped on a keystroke
    fireEvent.blur(days);
    expect(days.value).toBe('365');
    await user.clear(days);
    fireEvent.blur(days);
    expect(days.value).toBe('30');
  });

  it('create sends the clamped numbers even without leaving the fields', async () => {
    const { user, transport } = setup();
    const days = await screen.findByLabelText('Validité (jours)');
    const files = screen.getByLabelText('Fichiers max / jour');
    await user.clear(days);
    await user.type(days, '400');
    await user.clear(files);
    await user.type(files, '9');
    await user.type(screen.getByLabelText('Libellé du lien'), 'Fournisseurs');
    await user.click(screen.getByRole('button', { name: 'Créer le lien' }));
    await waitFor(() => expect(transport.calls.some((c) => c.name === 'inbox_links.create')).toBe(true));
    expect(transport.calls.find((c) => c.name === 'inbox_links.create')?.input).toMatchObject({ expiresDays: 365, maxFilesPerDay: 9 });
  });

  it('renders Mosaid status badges with valid tones and shapes across all link states', async () => {
    const active = { ...ROW, id: '11111111-1111-4111-8111-111111111111', label: 'Actif row', active: true, token: 'TOK' };
    const waiting = { ...ROW, id: '22222222-2222-4222-8222-222222222222', label: 'Attente row', active: true, token: null };
    const expired = { ...ROW, id: '33333333-3333-4333-8333-333333333333', label: 'Expire row', active: false, token: null };
    const revoked = { ...ROW, id: '44444444-4444-4444-8444-444444444444', label: 'Revoque row', active: false, revokedAt: '2026-12-06T10:00:00Z', revokedAtLocal: '2026-12-06T10:00', token: null };
    setup(true, true, [active, waiting, expired, revoked]);
    await screen.findByText('Actif row');
    const expected: [string, string, string][] = [
      [active.id, 'success', 'ok'],
      [waiting.id, 'warning', 'warn'],
      [expired.id, 'primary', 'draft'],
      [revoked.id, 'danger', 'danger'],
    ];
    for (const [id, tone, shape] of expected) {
      const badge = document.querySelector(`tr[data-link="${id}"] .o-badge`)!;
      expect(badge).toHaveAttribute('data-tone', tone);
      expect(badge).toHaveAttribute('data-s', shape);
      expect(badge.querySelector('svg')).not.toBeNull();
    }
  });
});
