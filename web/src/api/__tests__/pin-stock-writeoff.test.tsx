// 1594 (Ali 2026-12-21): stock.post asks the PIN in the database for a write-off above 5 000 DH at cost (pinGate
// amount). No screen posts stock.post today (the Inventaire writes are counts, scraps, transfers; stock.post is the
// API / import op), so this checks the shared path every caller of the op goes through: a 401 pin_required opens the
// normal PIN dialog (FR and AR), never a raw error, and once the PIN is accepted the SAME request (same clientEventId)
// is sent again; cancelling sends nothing more.
import { stockPost } from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionGate } from '../../auth/SessionGate';
import { setLanguage } from '../../i18n';
import { createQueryClient, useOpMutation } from '../query';
import { failure, fixture, fixtureTransport } from '../transport';

const ITEM = '00000000-0000-4000-8000-0000000000a1';
const STORE = '00000000-0000-4000-8000-0000000000b2';
const EVENT = '00000000-0000-4000-8000-0000000000c3';
const MOVE = '00000000-0000-4000-8000-0000000000d4';

const ROUTES = {
  'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  'POST /v1/auth/step-up': { status: 200, body: { ok: true } },
};

/** A write-off of 600 planks, as any caller of stock.post would send it. */
function WriteOff() {
  const post = useOpMutation(stockPost);
  return (
    <div>
      <button type="button" onClick={() => post.mutate({ clientEventId: EVENT, itemId: ITEM, locationId: STORE, type: 'adjustment', qtyBase: -600 })}>
        Sortir du stock
      </button>
      {post.isSuccess && <p>Mouvement {post.data.id}</p>}
      {post.isError && <p>Refusé {post.error.code}</p>}
    </div>
  );
}

function mount() {
  const transport = fixtureTransport([failure(stockPost, 401, 'pin_required'), fixture(stockPost, { id: MOVE })], ROUTES);
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <WriteOff />
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

afterEach(async () => {
  await setLanguage('fr');
});

describe('stock.post refused with pin_required: the PIN dialog, then the same event again', () => {
  it('FR: the PIN dialog (no raw error) -> Valider -> the write-off is sent again with the same clientEventId', async () => {
    const { user, calls } = mount();
    await user.click(await screen.findByRole('button', { name: 'Sortir du stock' }, { timeout: 15_000 }));
    expect(await screen.findByText('Confirmez avec votre code PIN')).toBeInTheDocument();
    expect(screen.getByText('Cette opération demande votre code PIN.')).toBeInTheDocument();
    expect(screen.queryByText(/pin_required/)).toBeNull();
    await user.type(screen.getByLabelText(/^Code PIN/), '482913');
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByText(`Mouvement ${MOVE}`)).toBeInTheDocument();
    const sent = calls('stock.post').map((c) => c.input as { clientEventId: string; qtyBase: number });
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0]).toMatchObject({ clientEventId: EVENT, qtyBase: -600 });
    expect(calls('POST /v1/auth/step-up').map((c) => c.input)).toEqual([{ pin: '482913' }]);
  }, 60_000);

  it('AR: the same PIN dialog reads in Arabic and its confirm retries with the same event', async () => {
    const { user, calls } = mount();
    await user.click(await screen.findByRole('button', { name: 'Sortir du stock' }, { timeout: 15_000 }));
    await screen.findByText('Confirmez avec votre code PIN');
    await setLanguage('ar');
    expect(await screen.findByText('أكّد باستخدام رمز PIN')).toBeInTheDocument();
    expect(screen.getByText('تتطلب هذه العملية إدخال رمز PIN الخاص بك.')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^رمز PIN/), '482913');
    await user.click(screen.getByRole('button', { name: 'تأكيد' }));
    await waitFor(() => expect(calls('stock.post')).toHaveLength(2));
    const sent = calls('stock.post').map((c) => c.input as { clientEventId: string });
    expect(sent[1]).toEqual(sent[0]);
  }, 60_000);
});
