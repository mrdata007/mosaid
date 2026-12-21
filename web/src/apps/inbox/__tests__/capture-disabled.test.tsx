import { captureStatus, mePermissions } from '@erp/contract';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { IB, inboxServer, OFFICE } from '../fixtures';

const DISABLED_TEXT = 'La lecture automatique des factures est désactivée pour cette société.';
const MANUAL_BILL_CTA = 'Créer la facture fournisseur à la main';

describe('S6: Capture switched off explains clearly instead of "no access"', () => {
  it('shows manual supplier invoice CTA when owner opens /a/capture/capturer with capture off', async () => {
    const transport = fixtureTransport(
      [
        fixture(mePermissions, ['inbox.submit', 'inbox.view', 'purchases.draft']),
        fixture(captureStatus, { on: false, isOwner: true, canSubmit: true, canProcess: true }),
      ],
      { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Nadia' } } },
    );
    const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/capture/capturer'] });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider views={{}}>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    expect(await screen.findByText(DISABLED_TEXT)).toBeInTheDocument();
    expect(screen.queryByText("Vous n'avez pas accès à cet écran.")).toBeNull();
    expect(screen.getByRole('link', { name: MANUAL_BILL_CTA })).toHaveAttribute(
      'href',
      '/a/comptabilite/factures-fournisseurs/new',
    );
  });

  it('shows a read error (not "disabled") when capture.status fails to load', async () => {
    const transport = fixtureTransport(
      [
        fixture(mePermissions, ['inbox.submit', 'inbox.view', 'purchases.draft']),
        failure(captureStatus, 500, 'internal_error'),
      ],
      { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Nadia' } } },
    );
    const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/capture/capturer'] });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider views={{}}>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText(DISABLED_TEXT)).toBeNull();
    expect(screen.queryByRole('link', { name: MANUAL_BILL_CTA })).toBeNull();
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
  });
});

describe('S6: manual supplier invoice CTA in inbox item form', () => {
  function renderItem(itemId: string, permissions: readonly string[] = OFFICE.filter((p) => p !== 'inbox.process')) {
    const s = inboxServer({ permissions });
    const transport = fixtureTransport(
      [
        fixture(mePermissions, [...permissions]),
        fixture(captureStatus, { on: false, isOwner: false, canSubmit: true, canProcess: false }),
        ...companyServer({ isOwner: false }),
        ...s.entries,
      ],
      {
        'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
        'POST /v1/files': s.uploadRoute(),
      },
    );
    const router = createMemoryRouter(appRoutes(), { initialEntries: [`/a/inbox/boite?item=${itemId}`] });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider apps={APPS} views={{}}>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );
  }

  it('shows the manual bill CTA on an open supplier_invoice item without createDraft', async () => {
    renderItem(IB.invoice);
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0412' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: MANUAL_BILL_CTA })).toBeInTheDocument();
  });

  it.each([
    ['payment_proof', IB.payment, 'VIR 552901'],
    ['customer_order', IB.order, 'Café Bab Doukkala'],
    ['other', IB.other, /15\/11\/2026 10:20/],
    ['delivery_slip', IB.slip, 'BL 7781'],
    ['unclassified (null)', IB.unread, /18\/11\/2026 09:12/],
  ])('hides the manual bill CTA on non-bill %s items', async (_label, itemId, title) => {
    renderItem(itemId);
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: MANUAL_BILL_CTA })).toBeNull();
  });
});
