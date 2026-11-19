// Boîte de réception (slice S1, upload path): the tile by right, the pure rules (panel filters, buttons by right and
// state, steps, page checks, refusal codes, local times never converted), the list with its counters and filters,
// a sender with inbox.submit only ("Mes envois", no amounts, no action button), the office (buttons), the upload
// (POST /v1/files then inbox.upload, in order, one clientEventId kept across "Réessayer"), the item form and its
// writes (create draft with a supplier, reclassify, retry, reject with confirmation), not_ready in French.
import { inboxList, inboxReclassify, inboxUpload, mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { APPS, visibleApps } from '../../registry';
import { INBOX } from '../app';
import { resetPending, UploadEvent } from '../events';
import { IB, IB_SUPPLIERS, inboxServer, OFFICE, SENDER, VIEWER, type InboxOptions } from '../fixtures';
import { countOf, fileProblem, inboxCode, itemActions, linkedPath, listInput, localText, parsePanel, reasonKey, stepOf, tooManyPages } from '../logic';

const VIEWS: ViewRenderers = {};
const BASE = '/a/inbox/boite';

function renderAt(path: string, opts: { permissions?: readonly string[]; first?: FixtureEntry[]; server?: InboxOptions; applyAccept?: boolean } = {}) {
  const permissions = opts.permissions ?? OFFICE;
  const s = inboxServer({ permissions, ...opts.server });
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, [...permissions]), ...companyServer({ isOwner: false }), ...s.entries], {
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
  return { router, s, transport, user: userEvent.setup({ applyAccept: opts.applyAccept ?? true }), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const png = (name: string, size = 2000) => new File([new Uint8Array(size)], name, { type: 'image/png', lastModified: 1_700_000_000_000 });
const rowsOf = async () => within(await screen.findByRole('table')).getAllByRole('row').slice(1);
const rowOf = (id: string) => document.querySelector<HTMLElement>(`tr[data-item="${id}"]`);

beforeEach(() => resetPending());

describe('Boîte de réception app by right', () => {
  it('the tile shows with inbox.submit or inbox.view, not without', () => {
    expect(visibleApps([INBOX], new Set(['sales.view', 'purchases.view']))).toEqual([]);
    expect(visibleApps([INBOX], new Set(['inbox.submit']))).toHaveLength(1);
    expect(visibleApps([INBOX], new Set(['inbox.view']))).toHaveLength(1);
  });

  it('the home grid shows the tile to a sender; the list opens as "Mes envois"', async () => {
    renderAt('/', { permissions: SENDER });
    // the click itself is covered by e2e/inbox.spec.ts (the lazy chunk under a router transition)
    expect(await screen.findByRole('link', { name: 'Boîte de réception' })).toHaveAttribute('href', BASE);
  });

  it('a sender opening the app lands on "Mes envois"', async () => {
    renderAt(BASE, { permissions: SENDER });
    expect(await screen.findByText('Mes envois', { selector: '[aria-current="page"]' })).toBeInTheDocument();
  });
});

describe('rules', () => {
  it('panel filters -> inbox.list input', () => {
    expect(parsePanel('nope')).toBe('all');
    expect(listInput('all', false)).toEqual({ mine: false, offset: 0, limit: 80, status: null, class: null });
    expect(listInput('needs_check', true, 2)).toEqual({ mine: true, offset: 80, limit: 80, status: 'needs_check', class: null });
    expect(listInput('unread', false).class).toBe('unread');
    expect(listInput('delivery_slip', false).class).toBe('delivery_slip');
    expect(countOf([{ bucket: 'unread', n: 3 }], 'unread')).toBe(3);
    expect(countOf([{ bucket: 'unread', n: 3 }], 'other')).toBe(0);
    expect(countOf([{ bucket: 'unread', n: 3 }], 'all')).toBeNull();
  });

  it('times are the server text, re-ordered, never converted', () => {
    expect(localText('2026-11-18T23:30')).toBe('18/11/2026 23:30');
    expect(localText('odd')).toBe('odd');
  });

  it('steps, reasons, page checks, refusal codes', () => {
    expect(stepOf('reading')).toBe('received');
    expect(stepOf('proposed')).toBe('read');
    expect(stepOf('needs_check')).toBe('check');
    expect(stepOf('drafted')).toBe('draft');
    expect(stepOf('rejected')).toBeNull();
    expect(reasonKey('low_confidence')).toBe('low_confidence');
    expect(reasonKey('brand_new_code')).toBe('unknown');
    expect(fileProblem({ type: 'image/gif', size: 10 })).toBe('invalid_file');
    expect(fileProblem({ type: 'application/pdf', size: 5 * 1024 * 1024 + 1 })).toBe('too_large');
    expect(fileProblem({ type: 'image/webp', size: 10 })).toBeNull();
    expect(tooManyPages(10)).toBe(false);
    expect(tooManyPages(11)).toBe(true);
    expect(inboxCode(new ApiFailure(409, 'not_ready'))).toBe('not_ready');
    expect(inboxCode(new ApiFailure(413, 'too_large'))).toBe('too_large');
    expect(inboxCode(new ApiFailure(409, 'quota_exceeded'))).toBe('quota_exceeded');
    expect(inboxCode(new ApiFailure(0, 'network'))).toBe('network');
    expect(inboxCode(new ApiFailure(403, 'forbidden_role'))).toBe('forbidden');
    expect(linkedPath('bill', 'x')).toBe('/a/comptabilite/factures-fournisseurs/x');
    expect(linkedPath('receipt', 'y')).toBe('/a/achats/receptions/y');
  });

  it('the event id is kept after an unknown outcome, renewed after a sure refusal', () => {
    let n = 0;
    const e = new UploadEvent(() => `id-${++n}`);
    e.afterFailure('network');
    e.afterFailure('invalid_event');
    expect(e.current).toBe('id-1');
    e.afterFailure('quota_exceeded');
    expect(e.current).toBe('id-2');
  });

  it('buttons by right and state', () => {
    const base = { full: true, status: 'needs_check' as const, class: 'supplier_invoice' as const, linkedId: null, linkedType: null, duplicateOf: null };
    const office = new Set(OFFICE);
    expect(itemActions(base, office)).toEqual({ createDraft: true, openLinked: null, reclassify: true, retry: true, reject: true });
    // no purchases.draft: no draft button, the rest stays
    expect(itemActions(base, new Set(OFFICE.filter((c) => c !== 'purchases.draft'))).createDraft).toBe(false);
    // a sender or a viewer: nothing
    expect(itemActions({ ...base, full: false }, office)).toEqual({ createDraft: false, openLinked: null, reclassify: false, retry: false, reject: false });
    expect(itemActions(base, new Set(VIEWER))).toEqual({ createDraft: false, openLinked: null, reclassify: false, retry: false, reject: false });
    // while reading: nothing; once drafted: open the bill only
    expect(itemActions({ ...base, status: 'reading' }, office)).toEqual({ createDraft: false, openLinked: null, reclassify: false, retry: false, reject: false });
    expect(itemActions({ ...base, status: 'drafted', linkedId: 'b', linkedType: 'supplier_invoice' }, office)).toEqual({ createDraft: false, openLinked: 'bill', reclassify: false, retry: false, reject: false });
    expect(itemActions({ ...base, class: 'payment_proof' }, office).createDraft).toBe(false);
    expect(itemActions({ ...base, duplicateOf: 'x' }, office).retry).toBe(false);
  });
});

describe('list', () => {
  it('office: all items newest first, counters, amounts, filters', async () => {
    const { user, calls } = renderAt(BASE);
    const rows = await rowsOf();
    expect(rows).toHaveLength(10);
    expect(rows[0]).toHaveTextContent('18/11/2026 09:12');
    expect(rows[0]).toHaveTextContent('Pas encore lu');
    expect(rowOf(IB.invoice)).toHaveTextContent('Quincaillerie Atlas');
    expect(rowOf(IB.invoice)).toHaveTextContent('FA-2026-0412');
    expect(rowOf(IB.invoice)).toHaveTextContent(/12\s?840,00/);
    expect(rowOf(IB.invoice)).toHaveTextContent('À vérifier');
    const panel = screen.getByRole('navigation', { name: 'Classement' });
    await waitFor(() => expect(within(panel).getByRole('button', { name: /Factures fournisseurs/ })).toHaveTextContent('3'));
    expect(within(panel).getByRole('button', { name: /À vérifier/ })).toHaveTextContent('3');
    await user.click(within(panel).getByRole('button', { name: /Bons de livraison/ }));
    await waitFor(() => expect(document.querySelectorAll('tr[data-item]')).toHaveLength(1));
    expect(calls('inbox.list').at(-1)?.input).toMatchObject({ class: 'delivery_slip', mine: false });
    await user.click(within(panel).getByRole('button', { name: /À vérifier/ }));
    await waitFor(() => expect(document.querySelectorAll('tr[data-item]')).toHaveLength(3));
    expect(calls('inbox.list').at(-1)?.input).toMatchObject({ status: 'needs_check', class: null });
  });

  it('sender with inbox.submit only: "Mes envois", own items, no amounts, no action button', async () => {
    const { user, calls } = renderAt(BASE, { permissions: SENDER });
    const rows = await rowsOf();
    expect(rows).toHaveLength(3);
    expect(calls('inbox.list')[0]?.input).toMatchObject({ mine: true });
    expect(rowOf(IB.slip)).not.toHaveTextContent('Matériaux du Souss');
    expect(rowOf(IB.slip)).toHaveTextContent('—');
    expect(document.querySelector('.mo-money')).toBeNull();
    await user.click(rowOf(IB.slip)!);
    expect(await screen.findByText(/le contenu lu et les montants sont réservés au bureau/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Créer le brouillon' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reclasser' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Relire' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rejeter' })).toBeNull();
    expect(screen.queryByText('BL 7781')).toBeNull();
  });

  it('empty and error states', async () => {
    renderAt(BASE, { server: { items: [] } });
    expect(await screen.findByText('Aucun document ici.')).toBeInTheDocument();
  });

  it('a list failure shows the error with Réessayer', async () => {
    renderAt(BASE, { first: [failure(inboxList, 403, 'forbidden_role')] });
    expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
  });
});

describe('upload', () => {
  it('sends each page then inbox.upload, in order; one clientEventId kept across Réessayer', async () => {
    const { user, transport } = renderAt(BASE, { first: [failure(inboxUpload, 503, 'internal')] });
    await rowsOf();
    await user.click(screen.getByRole('button', { name: 'Téléverser' }));
    const dialog = await screen.findByRole('dialog');
    await user.upload(within(dialog).getByLabelText('Choisir les fichiers'), [png('page1.png'), png('page2.png', 3000)]);
    await user.type(within(dialog).getByLabelText('Note (facultative)'), 'Facture gasoil');
    await user.click(within(dialog).getByRole('button', { name: 'Envoyer' }));
    expect(await within(dialog).findByText("Pas de connexion : rien n'est perdu, réessayez.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const seq = transport.calls.filter((c) => c.name === 'POST /v1/files' || c.name === 'inbox.upload');
    expect(seq.map((c) => c.name)).toEqual(['POST /v1/files', 'POST /v1/files', 'inbox.upload', 'POST /v1/files', 'POST /v1/files', 'inbox.upload']);
    const q = (i: number) => new URLSearchParams((seq[i]!.input as { query: string }).query);
    expect(q(0).get('kind')).toBe('inbox');
    // the same file ids on the retry (same bytes = the same file on the server)
    expect(q(3).get('id')).toBe(q(0).get('id'));
    expect(q(4).get('id')).toBe(q(1).get('id'));
    const ups = seq.filter((c) => c.name === 'inbox.upload').map((c) => c.input as { clientEventId: string; fileIds: string[]; note: string | null });
    expect(ups[0]!.clientEventId).toBe(ups[1]!.clientEventId);
    expect(ups[1]).toEqual({ clientEventId: ups[0]!.clientEventId, fileIds: [q(0).get('id'), q(1).get('id')], note: 'Facture gasoil' });
    // the new item is on top of the list
    await waitFor(() => expect(document.querySelectorAll('tr[data-item]')).toHaveLength(11));
    expect((await rowsOf())[0]).toHaveTextContent('Reçu');
  });

  it('type and size are refused before any byte leaves; quota said in French', async () => {
    const { user, calls } = renderAt(BASE, { applyAccept: false, server: { quotaLeft: 0 } });
    await rowsOf();
    await user.click(screen.getByRole('button', { name: 'Téléverser' }));
    const dialog = await screen.findByRole('dialog');
    const big = new File([new Uint8Array(10)], 'gros.pdf', { type: 'application/pdf' });
    Object.defineProperty(big, 'size', { value: 6 * 1024 * 1024 });
    await user.upload(within(dialog).getByLabelText('Choisir les fichiers'), [new File(['x'], 'photo.gif', { type: 'image/gif' }), big]);
    expect(within(dialog).getByText('Type non accepté (photo JPEG, PNG, WebP ou PDF).')).toBeInTheDocument();
    expect(within(dialog).getByText('Trop lourd (plus de 5 Mo).')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Retirer photo.gif' }));
    await user.click(within(dialog).getByRole('button', { name: 'Retirer gros.pdf' }));
    await user.click(within(dialog).getByRole('button', { name: /Envoyer|Réessayer/ }));
    expect(within(dialog).getByText('Choisissez au moins un fichier.')).toBeInTheDocument();
    expect(calls('POST /v1/files')).toHaveLength(0);
    await user.upload(within(dialog).getByLabelText('Choisir les fichiers'), png('ok.png'));
    await user.click(within(dialog).getByRole('button', { name: /Envoyer|Réessayer/ }));
    expect(await within(dialog).findByText(/Limite d'envoi du jour atteinte/)).toBeInTheDocument();
    expect(calls('inbox.upload')).toHaveLength(0);
  });
});

describe('item form', () => {
  it('pages left, read fields right, low confidence outlined, reason, buttons for the office', async () => {
    renderAt(`${BASE}?item=${IB.invoice}`);
    expect(await screen.findByRole('heading', { name: 'FA-2026-0412' })).toBeInTheDocument();
    expect(screen.getByText('QUINCAILLERIE ATLAS SARL')).toBeInTheDocument();
    expect(screen.getByText('001525874000023')).toBeInTheDocument();
    expect(screen.getByText('15/11/2026')).toBeInTheDocument();
    expect(screen.getByText('Chevilles nylon 8 mm (boîte de 100)')).toBeInTheDocument();
    expect(screen.getByText('Certains champs sont incertains (encadrés en orange).')).toBeInTheDocument();
    expect(document.querySelectorAll('.o-inbox-item__field[data-low]')).toHaveLength(1);
    expect(screen.getByText('Page 1 / 2')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Page 1 du document' })).toHaveAttribute('src', expect.stringContaining('/v1/files/'));
    await userEvent.click(screen.getByRole('button', { name: 'Page suivante' }));
    expect(screen.getByTitle('Page 2 (PDF)')).toBeInTheDocument();
    for (const name of ['Créer le brouillon', 'Reclasser', 'Relire', 'Rejeter']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
    expect(document.querySelector('.o-statusbar__step[aria-current="step"]')).toHaveTextContent('À vérifier');
  });

  it('a viewer without inbox.process sees the fields but no button', async () => {
    renderAt(`${BASE}?item=${IB.invoice}`, { permissions: VIEWER });
    expect(await screen.findByRole('heading', { name: 'FA-2026-0412' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Créer le brouillon' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rejeter' })).toBeNull();
  });

  it('Créer le brouillon with a chosen supplier; then "Ouvrir la facture"', async () => {
    const { user, calls, router } = renderAt(`${BASE}?item=${IB.newSupplier}`);
    expect(await screen.findByText('Nouveau fournisseur ?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Créer le brouillon' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Créer le brouillon' }));
    expect(within(dialog).getByText('Choisissez le fournisseur.')).toBeInTheDocument();
    expect(calls('inbox.create_draft')).toHaveLength(0);
    await user.selectOptions(await within(dialog).findByLabelText('Fournisseur'), 'Bois du Rif');
    await user.click(within(dialog).getByRole('button', { name: 'Créer le brouillon' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('inbox.create_draft')[0]?.input).toEqual({ id: IB.newSupplier, supplierId: IB_SUPPLIERS.rif });
    const open = await screen.findByRole('button', { name: 'Ouvrir la facture' });
    expect(document.querySelector('.o-statusbar__step[aria-current="step"]')).toHaveTextContent('Brouillon');
    expect(screen.queryByRole('button', { name: 'Rejeter' })).toBeNull();
    await user.click(open);
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/comptabilite\/factures-fournisseurs\//));
  });

  it('reclassify, retry, reject (confirmed)', async () => {
    const { user, calls } = renderAt(`${BASE}?item=${IB.other}`);
    await user.click(await screen.findByRole('button', { name: 'Reclasser' }));
    let dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('Type de document'), 'Bon de livraison');
    await user.click(within(dialog).getByRole('button', { name: 'Reclasser' }));
    await waitFor(() => expect(calls('inbox.reclassify')[0]?.input).toEqual({ id: IB.other, class: 'delivery_slip' }));
    expect(await screen.findByText('Type changé à la main : vérifiez avant le brouillon.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Rejeter' }));
    dialog = await screen.findByRole('dialog');
    expect(calls('inbox.reject')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Rejeter' }));
    await waitFor(() => expect(calls('inbox.reject')).toHaveLength(1));
    expect(await screen.findByText('Rejeté', { selector: '.o-badge' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Relire' })).toBeNull();
  });

  it('Relire sends inbox.retry; not_ready is said in French', async () => {
    const { user, calls } = renderAt(`${BASE}?item=${IB.failed}`, { first: [failure(inboxReclassify, 409, 'not_ready')] });
    expect(await screen.findByText('La lecture a échoué : relancez-la.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reclasser' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('Type de document'), 'Paiement');
    await user.click(within(dialog).getByRole('button', { name: 'Reclasser' }));
    expect(await screen.findByText('En cours de lecture, réessayez dans un instant.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Relire' }));
    await waitFor(() => expect(calls('inbox.retry')).toHaveLength(1));
  });

  it('an item that is gone says so', async () => {
    renderAt(`${BASE}?item=00000000-0000-4000-8000-0000000e9999`);
    expect(await screen.findByText("Ce document n'existe plus ou ne vous est pas visible.")).toBeInTheDocument();
  });
});
