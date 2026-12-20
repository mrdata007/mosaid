// Plan Block 2 V9 — Aperçu (journey J12, in the app only), Imprimer and the e-mail composer preview. The
// draft carries the server's mark "BROUILLON — sans valeur" and no number; figures are the record's; a PDF is
// made only on click (a quote PDF is a new file each time); no e-mail is ever sent.
import { CANCELLED_MARK, DRAFT_MARK, mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type RouteFixtures } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { formatMoney } from '../../../i18n/format';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { DocumentPreview } from '../../../views/preview/DocumentPreview';
import { pdfFileName } from '../../../views/preview/pdf';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { FORM_ORDERS, ordersServer } from '../commandes.fixtures';
import { demoQuote, salesServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
  preview: (p) => <DocumentPreview {...p} />,
};
const DRAFT = '00000000-0000-4000-8000-000000000970';
const SENT = '00000000-0000-4000-8000-000000000971';
const CANCELLED = '00000000-0000-4000-8000-000000000972';
const FILE = '00000000-0000-4000-8000-00000000f9a0';

function renderAt(path: string, routes: RouteFixtures = {}, permissions = ['sales.view', 'sales.manage']) {
  const sales = salesServer([demoQuote('draft', DRAFT), demoQuote('sent', SENT), demoQuote('cancelled', CANCELLED)]);
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...companyServer({}), ...ordersServer(), ...sales.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
    ...routes,
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const posts = () => transport.calls.filter((c) => c.name.startsWith('POST /v1/documents/'));
  return { router, user: userEvent.setup(), posts, calls: transport.calls };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const money = (c: number) => formatMoney(c).replace(/\s/g, ' ');

describe('Aperçu (V9, J12)', () => {
  it('Aperçu on a draft opens the preview page: BROUILLON — sans valeur, no number, the record\'s lines and totals; no PDF made', async () => {
    const { user, router, posts } = renderAt(`/a/ventes/devis/${DRAFT}`);
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    await user.click(screen.getByRole('button', { name: 'Aperçu' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/a/ventes/devis/${DRAFT}/apercu`));
    const doc = await screen.findByRole('article', { name: 'Document' });
    expect(within(doc).getByRole('note')).toHaveTextContent(DRAFT_MARK);
    expect(within(doc).getByRole('heading', { level: 1 })).toHaveTextContent(/^Devis$/);
    expect(within(doc).queryByText(/DV-/)).toBeNull();
    const q = demoQuote('draft', DRAFT);
    expect(within(doc).getByText('Table en noyer')).toBeInTheDocument();
    expect(within(doc).getByText('Atelier Démo')).toBeInTheDocument();
    const totals = within(doc).getByTestId('preview-totals');
    expect(totals).toHaveTextContent(money(q.htCentimes));
    expect(totals).toHaveTextContent(money(q.ttcCentimes));
    expect(screen.getByTestId('preview-amount')).toHaveTextContent(money(q.ttcCentimes));
    // the way back, and no public link anywhere
    expect(screen.getByRole('link', { name: 'Retour en mode édition' })).toHaveAttribute('href', `/a/ventes/devis/${DRAFT}`);
    expect(document.querySelector('.o-preview__banner')).toHaveTextContent("il n'a pas de lien public");
    expect(posts()).toHaveLength(0);
    // pilot build: no Accepter / Refuser (no portal)
    expect(screen.queryByRole('button', { name: 'Accepter et signer' })).toBeNull();
  });

  it('a sent quote shows its number and no mark; a cancelled one carries ANNULÉ', async () => {
    renderAt(`/a/ventes/devis/${SENT}/apercu`);
    const doc = await screen.findByRole('article', { name: 'Document' });
    expect(within(doc).getByRole('heading', { level: 1 })).toHaveTextContent('Devis DV-2026-1042');
    expect(within(doc).queryByRole('note')).toBeNull();
    expect(screen.getByRole('link', { name: 'DV-2026-1042' })).toHaveAttribute('href', `/a/ventes/devis/${SENT}`);
  });

  it('cancelled quote: ANNULÉ mark', async () => {
    renderAt(`/a/ventes/devis/${CANCELLED}/apercu`);
    const doc = await screen.findByRole('article', { name: 'Document' });
    expect(within(doc).getByRole('note')).toHaveTextContent(CANCELLED_MARK);
  });

  it('Imprimer makes the PDF on click, in a tab opened inside the click; Télécharger saves it under a readable name', async () => {
    const tab = { opener: {} as unknown, location: { href: '' }, close: vi.fn() };
    vi.spyOn(window, 'open').mockImplementation(() => tab as unknown as Window);
    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(`${this.getAttribute('href')} ${this.download}`);
    });
    const { user, posts } = renderAt(`/a/ventes/devis/${DRAFT}/apercu`, { [`POST /v1/documents/quote/${DRAFT}/pdf`]: { status: 200, body: { fileId: FILE, bytes: 900 } } });
    await screen.findByRole('article', { name: 'Document' });
    await user.click(screen.getByRole('button', { name: 'Imprimer' }));
    await waitFor(() => expect(tab.location.href).toBe(`/v1/files/${FILE}`));
    await user.click(screen.getByRole('button', { name: 'Télécharger' }));
    await waitFor(() => expect(clicked).toEqual([`/v1/files/${FILE} Devis - brouillon.pdf`]));
    expect(posts()).toHaveLength(2);
  });

  it('a PDF refusal is shown, the tab closed', async () => {
    const tab = { opener: null, location: { href: '' }, close: vi.fn() };
    vi.spyOn(window, 'open').mockImplementation(() => tab as unknown as Window);
    const { user } = renderAt(`/a/ventes/devis/${SENT}/apercu`, { [`POST /v1/documents/quote/${SENT}/pdf`]: { status: 500, body: { code: 'internal' } } });
    await screen.findByRole('article', { name: 'Document' });
    await user.click(screen.getByRole('button', { name: 'Imprimer' }));
    await waitFor(() => expect(tab.close).toHaveBeenCalled());
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('an unknown record: the empty state with the way back', async () => {
    renderAt('/a/ventes/devis/00000000-0000-4000-8000-000000009999/apercu');
    expect(await screen.findByRole('link', { name: 'Devis et commandes' })).toHaveAttribute('href', '/a/ventes/devis');
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('order: Bon de commande + its number, the order date; Aperçu stays without sales.manage', async () => {
    const { user, router } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, {}, ['sales.view']);
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    await user.click(screen.getByRole('button', { name: 'Aperçu' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/a/ventes/commandes/${FORM_ORDERS.open}/apercu`));
    const doc = await screen.findByRole('article', { name: 'Document' });
    expect(within(doc).getByRole('heading', { level: 1 })).toHaveTextContent('Bon de commande BC-2026-0087');
    expect(within(doc).getByText('16/11/2026')).toBeInTheDocument();
    expect(within(doc).queryByRole('note')).toBeNull();
    // phone cards: every figure of a line carries its column name
    const [, ...cells] = within(within(doc).getAllByRole('row')[1]!).getAllByRole('cell');
    expect(cells.map((c) => c.getAttribute('data-label'))).toEqual(within(doc).getAllByRole('columnheader').slice(1).map((h) => h.textContent));
  });

  it('cancelled order: ANNULÉ', async () => {
    renderAt(`/a/ventes/commandes/${FORM_ORDERS.cancelled}/apercu`);
    const doc = await screen.findByRole('article', { name: 'Document' });
    expect(within(doc).getByRole('note')).toHaveTextContent(CANCELLED_MARK);
  });
});

describe('e-mail composer preview (V-03-email): nothing is ever sent', () => {
  // Live quote and order actions require an explicit send. The replica order composer stays inert.
  it('quote, pilot build: "Envoyer par e-mail" opens the real send dialog, not the composer; nothing leaves before the click', async () => {
    const { user, calls } = renderAt(`/a/ventes/devis/${SENT}`);
    await screen.findByRole('heading', { level: 1, name: 'DV-2026-1042' });
    await user.click(screen.getByRole('button', { name: 'Envoyer par e-mail' }));
    expect(await screen.findByRole('dialog', { name: 'Envoyer le devis par e-mail' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Mosaid' })).toBeNull();
    expect(screen.queryByTestId('email-subject')).toBeNull();
    expect(calls.some((c) => c.name === 'POST /v1/sales/send-document')).toBe(false);
  });

  it('order, pilot build: the manager can inspect the order and cancel without sending it', async () => {
    const id = FORM_ORDERS.open;
    const { user, calls, posts } = renderAt(`/a/ventes/commandes/${id}`, {
      'POST /v1/sales/send-document/prepare': { status: 200, body: {
        id, kind: 'order', status: 'open', displayNumber: 'BC-2026-0087',
        companyName: 'Atelier Démo', companyEmail: 'demo@example.test', customerId: SENT,
        customerName: 'TEST', customerEmail: 'client@example.test', language: 'fr', lastSentAt: null,
      } },
    });
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    await user.click(screen.getByRole('button', { name: 'Envoyer par e-mail' }));
    const dialog = await screen.findByRole('dialog', { name: 'Envoyer le bon de commande par e-mail' });
    expect(await within(dialog).findByTestId('send-preview')).toHaveTextContent('BC-2026-0087.pdf');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.filter((c) => c.name === 'POST /v1/sales/send-document')).toHaveLength(0);
    expect(posts()).toHaveLength(0);
  });

  it('order, pilot build: a viewer cannot send an order or pro forma', async () => {
    renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, {}, ['sales.view']);
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    expect(screen.queryByRole('button', { name: 'Envoyer par e-mail' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Envoyer la facture pro forma' })).toBeNull();
  });

  it('order, replica build: the composer filled from the record; Envoyer inert; the attachment is the server PDF', async () => {
    vi.stubEnv('VITE_REPLICA', '1');
    const tab = { opener: {} as unknown, location: { href: '' }, close: vi.fn() };
    vi.spyOn(window, 'open').mockImplementation(() => tab as unknown as Window);
    const { user, posts, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, { [`POST /v1/documents/order/${FORM_ORDERS.open}/pdf`]: { status: 200, body: { fileId: FILE, bytes: 900 } } });
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    await user.click(screen.getByRole('button', { name: 'Envoyer par e-mail' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mosaid' });
    await waitFor(() => expect(within(dialog).getByTestId('email-subject')).toHaveTextContent('Atelier Démo Bon de commande (Réf. BC-2026-0087)'));
    expect(within(dialog).getByTestId('email-body')).toHaveTextContent(/Votre commande BC-2026-0087 d'un montant de .+ a été confirmée\./);
    expect(within(dialog).getByTestId('email-body')).toHaveTextContent('Samir Démo');
    const writes = calls.length;
    await user.click(within(dialog).getByRole('button', { name: 'Envoyer' }));
    expect(calls.length).toBe(writes);
    await user.click(within(dialog).getByRole('button', { name: new RegExp(pdfFileName('Bon de commande', 'BC-2026-0087', 'brouillon')) }));
    await waitFor(() => expect(tab.location.href).toBe(`/v1/files/${FILE}`));
    expect(posts()).toHaveLength(1);
    expect(calls.some((c) => /mail|send/i.test(c.name))).toBe(false);
  });
});
