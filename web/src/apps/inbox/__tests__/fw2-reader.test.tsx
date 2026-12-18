// FW2 (UX audit 2026-12-01, MOS-UX-009): the automatic reader's state in words, from the server's own flag
// (text_chat.status.inboxReaderAvailable): the upload dialog says whether the document will be read; an unread item says
// off (with "Saisir la facture à la main"), waiting, or failed. Never a silent "Reçu", never a progress bar.
// Only existing modules and the fixtures are imported, so this file also runs against main (it fails there).
import { mePermissions, textChatStatus } from '@erp/contract';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { resetPending } from '../events';
import { IB, inboxServer, OFFICE } from '../fixtures';

const VIEWS: ViewRenderers = {};
const BASE = '/a/inbox/boite';
const status = (inboxReaderAvailable: boolean) => fixture(textChatStatus, { available: false, on: false, allowed: false, budgetBlocked: false, inboxReaderAvailable });

function renderAt(path: string, reader: boolean | null, opts: { permissions?: readonly string[]; first?: FixtureEntry[] } = {}) {
  const permissions = opts.permissions ?? [...OFFICE, 'purchases.draft'];
  const s = inboxServer({ permissions });
  const flag = reader === null ? [] : [1, 2, 3].map(() => status(reader));
  const transport = fixtureTransport([...flag, ...(opts.first ?? []), fixture(mePermissions, [...permissions]), ...companyServer({ isOwner: false }), ...s.entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
    'POST /v1/files': s.uploadRoute(),
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

beforeEach(() => resetPending());

describe('FW2 MOS-UX-009: the upload dialog says what happens to the document', () => {
  it('reader off (live, by design): the document is kept, not read; type the bill by hand', async () => {
    const { user, calls } = renderAt(BASE, false);
    await user.click(await screen.findByRole('button', { name: 'Envoyer des documents' }));
    const dialog = await screen.findByRole('dialog', { name: 'Envoyer des documents' });
    expect(await within(dialog).findByText(/Lecture automatique désactivée : le document sera gardé/)).toBeInTheDocument();
    expect(calls(textChatStatus.name).length).toBeGreaterThan(0);
    expect(within(dialog).queryByRole('progressbar')).toBeNull();
  });

  it('reader on: each document is read by the server, then proposed here', async () => {
    const { user } = renderAt(BASE, true);
    await user.click(await screen.findByRole('button', { name: 'Envoyer des documents' }));
    const dialog = await screen.findByRole('dialog', { name: 'Envoyer des documents' });
    expect(await within(dialog).findByText(/Lecture automatique activée/)).toBeInTheDocument();
  });
});

describe('FW2 MOS-UX-009: an unread item says the reader state and the next step', () => {
  it('received, reader off: "ne sera pas lu" and "Saisir la facture à la main" (a new bill)', async () => {
    const { user, router } = renderAt(`${BASE}?item=${IB.unread}`, false);
    const banner = await screen.findByText(/Lecture automatique désactivée : ce document ne sera pas lu/);
    const box = banner.closest('[data-reader]') as HTMLElement;
    expect(box).toHaveAttribute('data-reader', 'off');
    await user.click(within(box).getByRole('link', { name: 'Saisir la facture à la main' }));
    expect(router.state.location.pathname).toBe('/a/comptabilite/factures-fournisseurs/new');
    expect(new URLSearchParams(router.state.location.search).get('inboxItem')).toBe(IB.unread);
  });

  it('does not offer manual entry without the right to process the original', async () => {
    renderAt(`${BASE}?item=${IB.unread}`, false, { permissions: OFFICE.filter((p) => p !== 'inbox.process') });
    await screen.findByText(/Lecture automatique désactivée : ce document ne sera pas lu/);
    expect(screen.queryByRole('link', { name: 'Saisir la facture à la main' })).toBeNull();
  });

  it('received, reader on: waiting for its turn (no next step to take yet)', async () => {
    renderAt(`${BASE}?item=${IB.unread}`, true);
    const banner = await screen.findByText(/En attente de lecture/);
    const box = banner.closest('[data-reader]') as HTMLElement;
    expect(box).toHaveAttribute('data-reader', 'waiting');
    expect(within(box).queryByRole('link')).toBeNull();
  });

  it('reading failed: said, with "Relire" in the bar and the bill by hand', async () => {
    renderAt(`${BASE}?item=${IB.failed}`, true);
    const banner = await screen.findByText(/La lecture automatique n'a pas abouti/);
    const box = banner.closest('[data-reader]') as HTMLElement;
    expect(box).toHaveAttribute('data-reader', 'failed');
    expect(within(box).getByRole('link', { name: 'Saisir la facture à la main' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Relire' })).toBeInTheDocument();
  });

  it('a read item says nothing about the reader', async () => {
    renderAt(`${BASE}?item=${IB.invoice}`, false);
    await screen.findByRole('heading', { level: 1 });
    expect(document.querySelector('[data-reader]')).toBeNull();
  });
});
