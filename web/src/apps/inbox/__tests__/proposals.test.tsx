// 1310: « Propositions de Mosaid IA »: the menu by right, the pure helpers, the page states (empty, error), a transfer
// validated (ai_drafts.accept_transfer, one clientEventId), a partner accepted, a refusal said in French; FR and AR
// carry the same keys.
import { aiDraftsAccept, aiDraftsAcceptTransfer, aiDraftsList, aiDraftsReject, mePermissions, type AiDraftRow, type z } from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import arInbox from '../../../i18n/ar/inbox.json';
import frInbox from '../../../i18n/fr/inbox.json';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { APPS, visibleApps } from '../../registry';
import { INBOX } from '../app';
import { decideCode, proposalCode, proposalQuantity } from '../proposals';

type Draft = z.infer<typeof AiDraftRow>;
const BASE = '/a/inbox/propositions-ia';
const ID_T = '11111111-1111-4111-8111-111111111111';
const ID_P = '22222222-2222-4222-8222-222222222222';
const head = { status: 'proposed' as const, note: null, createdAtLocal: '2026-12-04T10:15', createdByName: 'Samir', decidedAtLocal: null, decidedByName: null, resultId: null, rejectReason: null };
const TRANSFER: Draft = {
  ...head,
  id: ID_T,
  kind: 'transfer',
  transfer: {
    fromLocationId: '33333333-3333-4333-8333-333333333333',
    fromLocationName: 'Dépôt',
    toLocationId: '44444444-4444-4444-8444-444444444444',
    toLocationName: 'Camion',
    lines: [{ itemId: '55555555-5555-4555-8555-555555555555', itemName: 'Planche', unitCode: 'pièce', batchId: null, batchNumber: null, qtyBase: '3' }],
  },
  partner: null,
  filing: null,
};
const PARTNER: Draft = {
  ...head,
  id: ID_P,
  kind: 'partner',
  transfer: null,
  partner: { partnerKind: 'customer', name: 'Atlas Bois', ice: '001234567000089', legalName: null, city: 'Rabat', address: null, phone: null, isCompany: true },
  filing: null,
};

function renderAt(permissions: readonly string[], entries: FixtureEntry[]) {
  const transport = fixtureTransport([fixture(mePermissions, [...permissions]), ...companyServer({ isOwner: false }), ...entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [BASE] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={{} as ViewRenderers}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

describe('Propositions de Mosaid IA: rules', () => {
  it('the inbox tile shows to whoever may see one kind of proposal', () => {
    expect(visibleApps([INBOX], new Set(['sales.view']))).toEqual([]);
    for (const code of ['stock.view_movements', 'partners.view', 'drive.view']) expect([code, visibleApps([INBOX], new Set([code])).length]).toEqual([code, 1]);
  });

  it('the deciding code per kind, and refusal codes', () => {
    expect([decideCode('transfer'), decideCode('partner'), decideCode('filing')]).toEqual(['stock.post', 'partners.edit', 'drive.upload']);
    expect(proposalCode(new ApiFailure(409, 'already_decided'))).toBe('already_decided');
    expect(proposalCode(new ApiFailure(409, 'insufficient_stock'))).toBe('insufficient_stock');
    expect(proposalCode(new ApiFailure(404, 'not_found'))).toBe('not_found');
    expect(proposalCode(new ApiFailure(403, 'forbidden_role'))).toBe('forbidden');
    expect(proposalCode(new ApiFailure(500, 'internal'))).toBe('network');
    expect(proposalCode(new Error('x'))).toBe('other');
  });

  it('FR and AR carry the same proposal keys', () => {
    const keys = (o: unknown, p = ''): string[] =>
      typeof o === 'object' && o !== null ? Object.entries(o).flatMap(([k, v]) => keys(v, `${p}${k}.`)) : [p];
    expect(keys(arInbox.proposals).sort()).toEqual(keys(frInbox.proposals).sort());
    expect(arInbox.menu.propositions).toBeTruthy();
  });
});

describe('Propositions de Mosaid IA: page', () => {
  it('formats the quantity with Western digits and keeps precision on both sides of the decimal separator', () => {
    expect(proposalQuantity('3', false)).toBe('3,00');
    expect(proposalQuantity('23662312.125', false)).toBe('23\u00a0662\u00a0312,125');
    expect(proposalQuantity('23662312.125', true)).toBe('\u206623\u00a0662\u00a0312,125\u2069');
    expect(proposalQuantity('1200.00015', false)).toBe('1\u00a0200,00015');
  });

  it('shows the proposed quantity, unit and lot together before a transfer is approved', async () => {
    const transfer = TRANSFER.transfer!;
    const lines = [{ ...transfer.lines[0]!, qtyBase: '2.125', batchNumber: 'LOT-TEST' }];
    renderAt(['stock.view_movements'], [fixture(aiDraftsList, [{ ...TRANSFER, transfer: { ...transfer, lines } }])]);
    expect(await screen.findByText('Planche : 2,125 pièces (lot LOT-TEST)')).toBeTruthy();
  });

  it('empty: says so', async () => {
    renderAt(['stock.view_movements'], [fixture(aiDraftsList, [])]);
    expect(await screen.findByText(frInbox.proposals.empty.title)).toBeTruthy();
  });

  it('error: the error state with a retry', async () => {
    renderAt(['stock.view_movements'], [failure(aiDraftsList, 500, 'internal')]);
    expect(await screen.findByRole('button', { name: /réessayer/i })).toBeTruthy();
  });

  it('a transfer: "Valider le transfert" with stock.post sends one accept_transfer; a partner accepted; a refusal said in French', async () => {
    const { user, calls } = renderAt(
      ['stock.view_movements', 'stock.post', 'partners.view', 'partners.edit'],
      [
        fixture(aiDraftsList, [TRANSFER, PARTNER]),
        failure(aiDraftsAcceptTransfer, 409, 'insufficient_stock'),
        fixture(aiDraftsAcceptTransfer, { transferId: '66666666-6666-4666-8666-666666666666' }),
        fixture(aiDraftsAccept, { resultId: '77777777-7777-4777-8777-777777777777' }),
        fixture(aiDraftsReject, { ok: true }),
      ],
    );
    expect(await screen.findByText('De « Dépôt » vers « Camion »')).toBeTruthy();
    expect(screen.getByText('Client « Atlas Bois »')).toBeTruthy();
    const validate = screen.getByRole('button', { name: frInbox.proposals.validateTransfer });
    await user.click(validate);
    expect(await screen.findByText(frInbox.proposals.errors.insufficient_stock)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: frInbox.proposals.validateTransfer }));
    await waitFor(() => expect(calls('ai_drafts.accept_transfer')).toHaveLength(2));
    const [first, second] = calls('ai_drafts.accept_transfer').map((c) => c.input as { clientEventId: string; id: string });
    // insufficient_stock wrote nothing: the second try has its own event.
    expect(first!.id).toBe(ID_T);
    expect(first!.clientEventId).not.toBe(second!.clientEventId);
    await user.click(screen.getByRole('button', { name: frInbox.proposals.accept }));
    await waitFor(() => expect(calls('ai_drafts.accept').map((c) => c.input)).toEqual([{ id: ID_P }]));
  });

  it('without the deciding code: no accept button, refusing stays possible (the server decides)', async () => {
    renderAt(['partners.view'], [fixture(aiDraftsList, [PARTNER])]);
    expect(await screen.findByText('Client « Atlas Bois »')).toBeTruthy();
    expect(screen.queryByRole('button', { name: frInbox.proposals.accept })).toBeNull();
    expect(screen.getByRole('button', { name: frInbox.proposals.reject })).toBeTruthy();
  });
});
