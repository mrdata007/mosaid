// One file id per picture (2026-12-22): the server keeps the bytes first sent under an id and refuses others
// (app.register_file), so after a failed save another picture needs its own id; the same picture keeps its id.
import { mePermissions, productsSave, productsSaveSteps } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { ToastProvider } from '../../../views/states/states';
import { companyServer } from '../../fixtures';
import { AddStepDialog, NewProductDialog, type Product } from '../produits';

const PRODUCT = { id: '00000000-0000-4000-8071-000000000001', name: 'Table', steps: [] } as unknown as Product;

const DIALOGS: { name: string; node: ReactNode; title: string; field: string; send: string; op: string }[] = [
  { name: 'Nouveau produit', node: <NewProductDialog onClose={() => {}} />, title: 'Nouveau produit fabriqué', field: 'Nom', send: 'Créer', op: productsSave.name },
  { name: 'Ajouter une étape', node: <AddStepDialog rec={PRODUCT} onClose={() => {}} />, title: 'Ajouter une étape', field: 'Étape', send: 'Ajouter', op: productsSaveSteps.name },
];

describe('Fabrication pictures: another picture after a failed save', () => {
  it.each(DIALOGS)('$name: the same picture is sent under the same id, another one under a new id', async ({ node, title, field, send, op }) => {
    const transport = fixtureTransport(
      [
        fixture(mePermissions, ['catalog.edit']),
        ...companyServer({ isOwner: true }),
        failure(productsSave, 500, 'internal'),
        failure(productsSaveSteps, 500, 'internal'),
      ],
      { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Owner' } } },
    );
    const stored = new Map<string, Blob>();
    const ids: string[] = [];
    const upload = vi.fn(async (path: string, file: Blob) => {
      const id = new URLSearchParams(path.split('?')[1]).get('id')!;
      ids.push(id);
      if (stored.has(id) && stored.get(id) !== file) return { status: 400, body: { code: 'invalid_event' } };
      stored.set(id, file);
      return { status: 200, body: { id, mime: 'image/jpeg', bytes: file.size } };
    });
    const user = userEvent.setup();
    render(
      <SessionGate transport={{ ...transport, upload }} queryClient={createQueryClient()}>
        <MemoryRouter>
          <ToastProvider>{node}</ToastProvider>
        </MemoryRouter>
      </SessionGate>,
    );
    const saves = () => transport.calls.filter((c) => c.name === op);
    const dialog = within(await screen.findByRole('dialog', { name: title }));
    const button = dialog.getByRole('button', { name: send });
    await user.type(dialog.getByLabelText(field), 'Armoire');
    await user.upload(dialog.getByLabelText('Photo'), new File(['a'], 'a.jpg', { type: 'image/jpeg' }));
    await user.click(button);
    await waitFor(() => expect(saves()).toHaveLength(1));
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    await waitFor(() => expect(saves()).toHaveLength(2));
    await waitFor(() => expect(button).toBeEnabled());
    expect(ids[1]).toBe(ids[0]);

    await user.upload(dialog.getByLabelText('Photo'), new File(['bb'], 'b.jpg', { type: 'image/jpeg' }));
    await user.click(button);
    await waitFor(() => expect(ids).toHaveLength(3));
    expect(ids[2]).not.toBe(ids[0]);
    await waitFor(() => expect(saves()).toHaveLength(3));
    expect(JSON.stringify(saves()[2]!.input)).toContain(`file:${ids[2]}`);
  });
});
