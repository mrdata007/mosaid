// Boîte de réception (slice S1, upload path): the tile by right, the pure rules (panel filters, buttons by right and
// state, steps, page checks, refusal codes, local times never converted), the list with its counters and filters,
// a sender with inbox.submit only ("Mes envois", no amounts, no action button), the office (buttons), the upload
// (POST /v1/files then inbox.upload, in order, one clientEventId kept across "Réessayer"), the item form and its
// writes (create draft with a supplier, reclassify, retry, reject with confirmation), not_ready in French.
import { INBOX_REASONS, inboxBin, inboxBinList, inboxGet, inboxList, inboxReclassify, inboxRestore, inboxUpload, mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import frInbox from '../../../i18n/fr/inbox.json';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { APPS, visibleApps } from '../../registry';
import { INBOX } from '../app';
import { resetPending, UploadEvent } from '../events';
import { demoInbox, IB, IB_SUPPLIERS, inboxServer, OFFICE, SENDER, VIEWER, type InboxOptions } from '../fixtures';
import { binAllowed, canBin, countOf, fileProblem, inboxCode, itemActions, linkedPath, listInput, localText, parsePanel, purgeDay, reasonKey, stepOf, tooManyPages } from '../logic';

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
    // Every reason code the server may send has a French label (0200 added the paid reader's).
    expect(reasonKey('apply_failed')).toBe('apply_failed');
    // 0422: the plan's monthly AI document quota gets its own label, not "À vérifier (ai_doc_quota)"
    expect(reasonKey('ai_doc_quota')).toBe('ai_doc_quota');
    expect(i18n.t('inbox:reason.ai_doc_quota')).toMatch(/^Quota mensuel de documents IA atteint/);
    for (const c of INBOX_REASONS) expect((frInbox.reason as Record<string, string>)[c], c).toBeTruthy();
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
  it('opens the uploaded supplier document from the dashboard and consumes the shortcut', async () => {
    const { user, router, calls } = renderAt(BASE + '?upload=bill');
    const dialog = within(await screen.findByRole('dialog'));
    await user.upload(dialog.getByLabelText('Choisir les fichiers'), png('facture.png'));
    await user.click(dialog.getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => expect(router.state.location.search).toMatch(/^\?item=[a-f0-9-]+$/));
    expect(calls('inbox.upload')).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('does not offer the supplier shortcut to a sender without processing rights', async () => {
    renderAt(BASE + '?upload=bill', { permissions: SENDER });
    await rowsOf();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Envoyer des documents' })).toBeVisible();
  });

  it('sends each page then inbox.upload, in order; one clientEventId kept across Réessayer', async () => {
    const { user, transport } = renderAt(BASE, { first: [failure(inboxUpload, 503, 'internal')] });
    await rowsOf();
    await user.click(screen.getByRole('button', { name: 'Envoyer des documents' }));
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
    await user.click(screen.getByRole('button', { name: 'Envoyer des documents' }));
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
    expect(await screen.findByText('Type modifié à la main : vérifiez avant de créer le brouillon.')).toBeInTheDocument();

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
    expect(await screen.findByText("Ce document n'existe plus ou vous n'y avez pas accès.")).toBeInTheDocument();
  });
});

describe('the bin (Corbeille)', () => {
  const answer = (s: ReturnType<typeof inboxServer>, op: { name: string }, input: unknown) => s.entries.find((e) => e.op.name === op.name)!.answer(input);
  const NET = "Pas de connexion : rien n'est perdu, réessayez.";

  it('Supprimer shows only where the server cannot refuse for state or right', () => {
    const base = { full: true, mine: false, status: 'needs_check' as const, linkedId: null };
    const office = new Set(OFFICE);
    for (const status of ['received', 'proposed', 'needs_check', 'failed', 'not_read', 'rejected'] as const) expect(canBin({ ...base, status }, office)).toBe(true);
    for (const status of ['reading', 'drafted', 'done'] as const) expect(canBin({ ...base, status }, office)).toBe(false);
    expect(canBin({ ...base, linkedId: 'b' }, office)).toBe(false);
    // a viewer (full, no inbox.process): no button
    expect(canBin(base, new Set(VIEWER))).toBe(false);
    // a sender's own view: the open statuses only, never rejected
    const sender = new Set(SENDER);
    expect(canBin({ ...base, full: false, mine: true }, sender)).toBe(true);
    // the sender on the full view of his own item (inbox.view without inbox.process)
    expect(canBin({ ...base, mine: true }, new Set([...VIEWER, 'inbox.submit']))).toBe(true);
    expect(canBin({ ...base, full: false, mine: true, status: 'rejected' }, sender)).toBe(false);
    expect(canBin({ ...base, full: false, mine: true, status: 'drafted' }, sender)).toBe(false);
    expect(canBin({ ...base, full: false, mine: true }, new Set(['inbox.view']))).toBe(false);
    expect(binAllowed(new Set(['inbox.view']))).toBe(false);
    expect(binAllowed(new Set(SENDER))).toBe(true);
    expect(purgeDay('2026-12-18T10:45')).toBe('18/12/2026');
  });

  it('a sender bins his own open item, sees it in the Corbeille, restores it', async () => {
    const { user, calls } = renderAt(`${BASE}?item=${IB.unread}`, { permissions: SENDER });
    await user.click(await screen.findByRole('button', { name: 'Supprimer' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/dans la corbeille\. Vous pouvez le restaurer pendant 30 jours, puis il est supprimé définitivement/)).toBeInTheDocument();
    expect(calls('inbox.bin')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer' }));
    // back to the list with the notice; the item is gone from the list
    expect(await screen.findByText('Mis à la corbeille')).toBeInTheDocument();
    await waitFor(() => expect(document.querySelectorAll('tr[data-item]')).toHaveLength(2));
    expect(rowOf(IB.unread)).toBeNull();
    expect(calls('inbox.bin')[0]?.input).toMatchObject({ id: IB.unread });

    const panel = screen.getByRole('navigation', { name: 'Classement' });
    await user.click(within(panel).getByRole('button', { name: 'Corbeille' }));
    const row = await waitFor(() => {
      const r = rowOf(IB.unread);
      expect(r).not.toBeNull();
      return r!;
    });
    expect(row).toHaveTextContent('18/11/2026 09:12');
    expect(row).toHaveTextContent('Samir Démo');
    expect(row).toHaveTextContent('18/11/2026 10:45');
    expect(row).toHaveTextContent('18/12/2026');
    await user.click(within(row).getByRole('button', { name: /Restaurer/ }));
    expect(await screen.findByText('La corbeille est vide.')).toBeInTheDocument();
    expect(calls('inbox.restore')[0]?.input).toMatchObject({ id: IB.unread });
    await user.click(within(panel).getByRole('button', { name: 'Mes envois' }));
    await waitFor(() => expect(rowOf(IB.unread)).not.toBeNull());
  });

  it('a sender cannot bin a drafted item: no button, and the server says already_decided', async () => {
    const items = demoInbox();
    const mine = items.find((x) => x.item.id === IB.slip)!;
    mine.item = { ...mine.item, status: 'drafted', linkedId: IB.drafted, linkedType: 'supplier_invoice' };
    const { calls, s } = renderAt(`${BASE}?item=${IB.slip}`, { permissions: SENDER, server: { items } });
    expect(await screen.findByText(/le contenu lu et les montants sont réservés au bureau/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Supprimer' })).toBeNull();
    expect(await answer(s, inboxBin, { clientEventId: '00000000-0000-4000-8000-00000000a001', id: IB.slip })).toMatchObject({ status: 409, body: { code: 'already_decided' } });
    expect(calls('inbox.bin')).toHaveLength(0);
  });

  it('the rules of the fixtures: reading, forbidden, replay, 30 days', async () => {
    const items = demoInbox();
    items.find((x) => x.item.id === IB.order)!.item.status = 'reading';
    items.find((x) => x.item.id === IB.other)!.bin = { atLocal: '2026-10-01T09:00', byName: 'Karim Chauffeur' };
    items.find((x) => x.item.id === IB.failed)!.bin = { atLocal: '2026-11-10T09:00', byName: 'Karim Chauffeur' };
    const office = inboxServer({ items });
    const e = (n: number) => `00000000-0000-4000-8000-00000000b${String(n).padStart(3, '0')}`;
    expect(await answer(office, inboxBin, { clientEventId: e(1), id: IB.order })).toMatchObject({ status: 409, body: { code: 'not_ready' } });
    expect(await answer(office, inboxBin, { clientEventId: e(2), id: IB.drafted })).toMatchObject({ status: 409, body: { code: 'already_decided' } });
    // the replay answers the first item; another content under the same id is invalid_event
    expect(await answer(office, inboxBin, { clientEventId: e(3), id: IB.payment })).toMatchObject({ status: 200 });
    expect(await answer(office, inboxBin, { clientEventId: e(3), id: IB.payment })).toMatchObject({ status: 200, body: { data: { id: IB.payment } } });
    expect(await answer(office, inboxBin, { clientEventId: e(3), id: IB.invoice })).toMatchObject({ status: 409, body: { code: 'invalid_event' } });
    // binned: hidden from get; after 30 days: not listed, not restorable; within 30 days: listed with its purge day
    expect(await answer(office, inboxGet, { id: IB.payment })).toMatchObject({ status: 404 });
    const list = (await answer(office, inboxBinList, {})) as { body: { data: { id: string; purgeOnLocal: string }[] } };
    expect(list.body.data.map((r) => r.id).sort()).toEqual([IB.failed, IB.payment].sort());
    expect(list.body.data.find((r) => r.id === IB.failed)!.purgeOnLocal).toBe('2026-12-10T09:00');
    expect(await answer(office, inboxRestore, { clientEventId: e(4), id: IB.other })).toMatchObject({ status: 404 });
    // a viewer may not bin or list
    const viewer = inboxServer({ permissions: ['inbox.view'] });
    expect(await answer(viewer, inboxBin, { clientEventId: e(5), id: IB.invoice })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await answer(viewer, inboxBinList, {})).toMatchObject({ status: 403 });
    // a sender may not bin somebody else's item
    const sender = inboxServer({ permissions: SENDER });
    expect(await answer(sender, inboxBin, { clientEventId: e(6), id: IB.invoice })).toMatchObject({ status: 404 });
  });

  it('a processor bins a rejected item; it leaves the list', async () => {
    const { user, calls } = renderAt(`${BASE}?item=${IB.rejected}`);
    await user.click(await screen.findByRole('button', { name: 'Supprimer' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Supprimer' }));
    expect(await screen.findByText('Mis à la corbeille')).toBeInTheDocument();
    await waitFor(() => expect(document.querySelectorAll('tr[data-item]')).toHaveLength(9));
    expect(rowOf(IB.rejected)).toBeNull();
    expect(calls('inbox.bin')[0]?.input).toMatchObject({ id: IB.rejected });
    await user.click(within(screen.getByRole('navigation', { name: 'Classement' })).getByRole('button', { name: 'Corbeille' }));
    expect(await waitFor(() => rowOf(IB.rejected)!)).toHaveTextContent('Karim Chauffeur');
  });

  it('a viewer has no Supprimer button', async () => {
    renderAt(`${BASE}?item=${IB.invoice}`, { permissions: ['inbox.view', 'purchases.view'] });
    expect(await screen.findByRole('heading', { name: 'FA-2026-0412' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Supprimer' })).toBeNull();
  });

  it('the same event id goes again after an unknown outcome (Supprimer, Restaurer)', async () => {
    const { user, calls } = renderAt(`${BASE}?item=${IB.unread}`, { first: [failure(inboxBin, 503, 'internal'), failure(inboxRestore, 503, 'internal')] });
    await user.click(await screen.findByRole('button', { name: 'Supprimer' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer' }));
    expect(await within(dialog).findByText(NET)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer' }));
    expect(await screen.findByText('Mis à la corbeille')).toBeInTheDocument();
    const sent = calls('inbox.bin').map((c) => c.input as { clientEventId: string });
    expect(sent).toHaveLength(2);
    expect(sent[1]!.clientEventId).toBe(sent[0]!.clientEventId);

    await user.click(within(await screen.findByRole('navigation', { name: 'Classement' })).getByRole('button', { name: 'Corbeille' }));
    const row = await waitFor(() => rowOf(IB.unread)!);
    await user.click(within(row).getByRole('button', { name: /Restaurer/ }));
    expect(await screen.findByText(NET)).toBeInTheDocument();
    await user.click(within(rowOf(IB.unread)!).getByRole('button', { name: /Restaurer/ }));
    expect(await screen.findByText('La corbeille est vide.')).toBeInTheDocument();
    const back = calls('inbox.restore').map((c) => c.input as { clientEventId: string });
    expect(back).toHaveLength(2);
    expect(back[1]!.clientEventId).toBe(back[0]!.clientEventId);
  });
});

describe('Bureau workspace opt-in (list, bin, item review)', () => {
  it('opts the inbox list into Bureau with phone-card labels and RTL-isolated dates/references', async () => {
    renderAt(BASE);
    await rowsOf();
    const root = document.querySelector('.o-inbox');
    expect(root).toHaveAttribute('data-bureau', 'list');
    expect(root).toHaveAttribute('data-std', '');
    const table = screen.getByRole('table');
    expect(table).toHaveAttribute('data-inbox-cards', '');
    const row = rowOf(IB.invoice)!;
    expect(row.querySelector('td[data-col="receivedAt"]')).toHaveAttribute('data-phone-label', 'Reçu le');
    expect(row.querySelector('td[data-col="partner"]')).toHaveAttribute('data-phone-label', 'Tiers');
    expect(row.querySelector('td[data-col="reference"] bdi[dir="ltr"]')).toHaveTextContent('FA-2026-0412');
  });

  it('keeps Corbeille phone-card cells in source order (receivedAt, sender, labeled class) with data-bin', async () => {
    const { s } = renderAt(`${BASE}?f=bin`);
    s.items.get(IB.failed)!.bin = { atLocal: '2026-11-10T09:00', byName: 'Samir Démo' };
    await waitFor(() => expect(rowOf(IB.failed)).not.toBeNull());
    const row = rowOf(IB.failed)!;
    const table = row.closest('table')!;
    expect(table).toHaveAttribute('data-bin', '');
    expect(table).toHaveAttribute('data-inbox-cards', '');
    const cols = [...row.querySelectorAll('td')].map((td) => td.getAttribute('data-col'));
    expect(cols).toEqual(['receivedAt', 'sender', 'class', 'binnedAt', 'binnedBy', 'purgeOn', 'actions']);
    expect(row.querySelector('td[data-col="class"]')).toHaveAttribute('data-phone-label', 'Type');
  });

  it('opts item review into Bureau form with a scrollable lines wrapper and pager chevrons', async () => {
    renderAt(`${BASE}?item=${IB.invoice}`);
    await screen.findByRole('heading', { name: 'FA-2026-0412' });
    const root = document.querySelector('.o-inbox');
    expect(root).toHaveAttribute('data-bureau', 'form');
    expect(root).toHaveAttribute('data-form', '');
    expect(document.querySelector('.o-inbox-item__lines-wrap > table.o-inbox-item__lines')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Page précédente' }).querySelector('.o-inbox__prev')).not.toBeNull();
  });
});


