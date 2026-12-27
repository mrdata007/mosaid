// W9 Vérification (Checker): the tile by right, the waiting list (oldest first, filters type / age / requester,
// unknown subject types kept), the review of each subject (bill without a file asked vs now, worker identity,
// customer / supplier ICE, first invoice, company legal, unknown type), Approuver / Refuser with a reason, the
// server's self-approval refusal said in French, the owner's own approval flagged, network retry = same decision,
// already_decided, the session history and the systray counter.
import { checksDecide, checksDecideMany, checksPage, checksWaiting, mePermissions, invoicesGet } from '@erp/contract';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { PermissionsProvider, ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { APPS, firstAction, visibleApps, visibleMenu } from '../../registry';
import { pageInput } from '../QueueFilters';
import { VERIFICATION } from '../app';
import { nextStepOf } from '../review';
import { CheckerBadge } from '../CheckerBadge';
import { CK, FACE_FILE, PEOPLE, VERIF_NOW, verificationServer, type VerificationOptions } from '../fixtures';
import {
  ageDays,
  checksGetAny,
  checksWaitingAny,
  decidable,
  decideRefusalOf,
  revisionChanged,
  iceState,
  reasonError,
  subjectOf,
  subjectPath,
  type WaitingRow,
} from '../logic';

const CHECKER = ['text.check', 'partners.view', 'sales.view', 'employees.view'];
const apps = [...APPS.filter((a) => a.id !== VERIFICATION.id), VERIFICATION];
const VIEWS: ViewRenderers = {};
const NOW = new Date(VERIF_NOW);

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[]; server?: VerificationOptions; extra?: React.ReactNode } = {}) {
  const v = verificationServer(opts.server);
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? CHECKER), ...companyServer({ isOwner: opts.server?.isOwner ?? false }), ...v.entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={apps} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, v, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

async function waitingRows(): Promise<HTMLElement[]> {
  const table = await screen.findByRole('table');
  return within(table).getAllByRole('row').slice(1);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('Vérification app by right', () => {
  it('the tile needs text.check; À vérifier first, Historique next', () => {
    expect(visibleApps([VERIFICATION], new Set(['sales.view', 'partners.view', 'purchases.view']))).toEqual([]);
    expect(visibleApps([VERIFICATION], new Set(['text.check']))).toHaveLength(1);
    expect(firstAction(VERIFICATION, new Set(['text.check']))).toBe('attente');
    expect(visibleMenu(VERIFICATION, new Set(['text.check'])).map((n) => n.id)).toEqual(['attente', 'historique']);
    // the Checker never needs purchases.view to read a bill (verdict A3b)
    expect(JSON.stringify(VERIFICATION)).not.toContain('purchases.view');
  });

  it('starts the queue and history screen download during session startup on direct links', () => {
    const loaders = VERIFICATION.screenLoaders;
    expect(loaders?.attente).toBeTypeOf('function');
    expect(loaders?.historique).toBeTypeOf('function');
  });

  it('is in the built apps', () => {
    expect(APPS.map((a) => a.id)).toContain('verification');
  });
});

describe('logic', () => {
  const v = verificationServer();
  const rows = (): WaitingRow[] =>
    [...v.checks.values()]
      .filter((c) => c.detail.status === 'waiting')
      .map(({ detail: d, asked }) => ({ id: d.id, subjectType: d.subjectType, subjectId: d.subjectId, requestedAt: d.requestedAt, requestedBy: d.requestedBy, requestedByName: d.requestedByName, bill: asked }));

  it('an unknown subject breaks the contract read but not ours (future subject types)', () => {
    // tender_bid became a contract subject with MP1 (0100); a truly unknown type still must not break the list
    const row = rows().find((r) => r.id === CK.unknown)!;
    expect(row.subjectType).toBe('future_subject');
    expect(checksWaiting.output.safeParse([row]).success).toBe(false);
    expect(checksWaitingAny.output.safeParse([row]).success).toBe(true);
    // the known ones still parse with the contract's own schema
    expect(checksWaiting.output.safeParse(rows().filter((r) => r.id !== CK.unknown)).success).toBe(true);
    // W10b: the three Marchés subjects have their review form
    expect(subjectOf('tender_bid')).toBe('tender_bid');
    expect(subjectOf('guarantee')).toBe('guarantee');
    expect(subjectOf('company_qualification')).toBe('company_qualification');
    expect(decidable('tender_bid')).toBe(true);
    expect(subjectOf('future_subject')).toBe('unknown');
    expect(subjectOf('worker_identity')).toBe('worker_identity');
  });

  it('a Marchés check changed = another revision than the one asked (none to compare: not changed)', () => {
    expect(revisionChanged(1, 1)).toBe(false);
    expect(revisionChanged(1, 2)).toBe(true);
    expect(revisionChanged(1, null)).toBe(false);
    expect(revisionChanged(1, undefined)).toBe(false);
  });

  it('restores server filters, sorting and pagination from a history link', () => {
    const filters = new URLSearchParams('type=supplier&page=3&decision=rejected&from=2026-01-01&to=2026-11-30&sort=asc&decidedBy=' + PEOPLE.karim.id);
    expect(pageInput(filters, true)).toEqual({ types: ['supplier'], status: 'decided', decision: 'rejected', from: '2026-01-01', to: '2026-11-30',
      sort: 'asc', offset: 100, limit: 50, decidedBy: PEOPLE.karim.id });
  });

  it('age in whole days; ICE = 15 digits; the reason is required, 500 at most', () => {
    expect(ageDays('2026-11-18T08:00:00Z', NOW)).toBe(0);
    expect(ageDays('2026-11-16T08:59:00Z', NOW)).toBe(2);
    expect(ageDays('bad', NOW)).toBe(0);
    expect(iceState('001234567000089')).toBe('ok');
    expect(iceState('001 234 567 000 089')).toBe('ok');
    expect(iceState('00987654300001')).toBe('bad');
    expect(iceState(null)).toBe('missing');
    expect(reasonError('  ')).toBe('required');
    expect(reasonError('x'.repeat(501))).toBe('tooLong');
    expect(reasonError('Montant faux')).toBeNull();
  });

  it('decide refusals in one word', () => {
    expect(decideRefusalOf(new ApiFailure(403, 'forbidden_role'))).toBe('self');
    expect(decideRefusalOf(new ApiFailure(403, 'unknown_code'))).toBe('forbidden');
    expect(decideRefusalOf(new ApiFailure(409, 'already_decided'))).toBe('already_decided');
    expect(decideRefusalOf(new ApiFailure(404, 'not_found'))).toBe('not_found');
    expect(decideRefusalOf(new ApiFailure(409, 'stale'))).toBe('stale');
    expect(decideRefusalOf(new ApiFailure(0, 'network'))).toBe('network');
    expect(decideRefusalOf(new ApiFailure(502, 'unknown_code'))).toBe('network');
    expect(decideRefusalOf(new Error('x'))).toBe('other');
  });

  it('the decide op is the contract one: checkId, approve, note (no event id: one check, one decision)', async () => {
    const t = fixtureTransport(verificationServer().entries);
    await createClient(t).callOp(checksDecide, { checkId: CK.bill, approve: true, note: null });
    expect(t.calls).toEqual([{ name: 'checks.decide', input: { checkId: CK.bill, approve: true, note: null } }]);
  });
});

describe('À vérifier', () => {
  it('lists the waiting checks with company_legal and first invoice first, then newest first; unknown type kept', async () => {
    const { calls } = renderAt('/a/verification/attente');
    const rows = await waitingRows();
    // GA-15: queue loads via checks.page, never duplicate checks.waiting
    expect(calls('checks.waiting')).toHaveLength(0);
    expect(rows).toHaveLength(12);
    expect(rows[0]).toHaveTextContent('Informations légales de la société');
    expect(rows[0]).toHaveTextContent('10 jours');
    expect(rows[1]).toHaveTextContent("Première facture d'un client");
    const bill = rows.find((r) => r.textContent?.includes('QA-1182'))!;
    expect(bill).toHaveTextContent('Facture fournisseur sans pièce');
    expect(bill).toHaveTextContent('Quincaillerie Atlas · QA-1182');
    expect(bill).toHaveTextContent('Karim Saisie');
    expect(bill).toHaveTextContent('2 jours');
    expect(rows.find((r) => r.textContent?.includes('Type non pris en charge'))).toBeTruthy();
    // BTP-010: the "Objet" of a worker identity and of a bid (checks.page subjectLabel)
    expect(rows.find((r) => r.textContent?.includes('Identité'))).toHaveTextContent('Youssef Amrani');
    expect(rows.find((r) => r.textContent?.includes('AO 14/2026 — Aménagement de la voirie'))).toBeTruthy();
    expect(screen.getByText('1-12 / 12')).toBeInTheDocument();
  });

  it('applies the Bureau age shortcut in one click and keeps the other filters', async () => {
    const { user, router } = renderAt('/a/verification/attente?lang=fr&sort=asc');
    await waitingRows();
    const old = screen.getByRole('button', { name: 'Plus de 7 jours' });
    await user.click(old);
    expect(await waitingRows()).toHaveLength(2);
    expect(old).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('combobox', { name: 'Ancienneté' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Ancienneté' })).getByRole('button', { pressed: true })).toBe(old);
    expect(router.state.location.search).toBe('?lang=fr&sort=asc&age=over7');
    await user.click(screen.getByRole('button', { name: 'Toutes' }));
    expect(router.state.location.search).toBe('?lang=fr&sort=asc');
    expect(await waitingRows()).toHaveLength(12);
  });

  it('filters by type, age and requester (kept in the URL)', async () => {
    const { user, router } = renderAt('/a/verification/attente');
    await waitingRows();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'worker_identity');
    expect(await waitingRows()).toHaveLength(1);
    expect(router.state.location.search).toBe('?type=worker_identity');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'all');
    await user.click(screen.getByRole('button', { name: 'Plus de 7 jours' }));
    expect(router.state.location.search).toContain('age=over7');
    expect(await waitingRows()).toHaveLength(2);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Demandé par' }), PEOPLE.hassan.id);
    expect(router.state.location.search).toContain('by=' + PEOPLE.hassan.id);
    await user.type(screen.getByRole('searchbox'), 'Aucun contact L2');
    expect(await screen.findByText('Aucune demande ne correspond à ces filtres.')).toBeInTheDocument();
  });

  it('clears queue filters and their selection in one action, retaining the language', async () => {
    const { user, router } = renderAt('/a/verification/attente?lang=fr&type=customer&sort=asc');
    const rows = await waitingRows();
    await user.click(within(rows[0]!).getByRole('checkbox'));
    expect(screen.getByRole('button', { name: 'Désélectionner' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Effacer les filtres' }));
    expect(router.state.location.search).toBe('?lang=fr');
    expect(await waitingRows()).toHaveLength(12);
    expect(screen.queryByRole('button', { name: 'Désélectionner' })).not.toBeInTheDocument();
  });

  it('empty and error states', async () => {
    renderAt('/a/verification/attente', { first: [fixture(checksPage, { rows: [], total: 0, facets: { types: [], requesters: [], deciders: [] } })] });
    expect(await screen.findByText('Rien à vérifier.')).toBeInTheDocument();
  });

  it('a failed list says so with a retry', async () => {
    renderAt('/a/verification/attente', { first: [failure(checksPage, 403, 'forbidden')] });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
  });

  it('a row opens the review (?c=), the crumb goes back with the filters', async () => {
    const { user, router } = renderAt('/a/verification/attente?type=supplier_invoice');
    const rows = await waitingRows();
    await user.click(rows.find((r) => r.textContent?.includes('QA-1182'))!);
    expect(router.state.location.search).toBe(`?type=supplier_invoice&c=${CK.bill}`);
    expect(await screen.findByRole('heading', { name: 'Quincaillerie Atlas' })).toBeInTheDocument();
    await user.click(within(document.querySelector<HTMLElement>('.o-breadcrumbs')!).getByRole('link', { name: 'À vérifier' }));
    expect(router.state.location.search).toBe('?type=supplier_invoice');
  });
});

describe('review and decide', () => {
  const at = (id: string) => `/a/verification/attente?c=${id}`;

  it.each([
    { page: 'attente', language: 'fr', label: 'Motif de l’avoir', current: 'Remise hors facture', asked: 'Retour', caption: 'Demandé :' },
    { page: 'historique', language: 'fr', label: 'Motif de l’avoir', current: 'Remise hors facture', asked: 'Retour', caption: 'Demandé :' },
    { page: 'attente', language: 'ar', label: 'سبب الإشعار الدائن', current: 'خصم خارج الفاتورة', asked: 'إرجاع', caption: 'المطلوب:' },
    { page: 'historique', language: 'ar', label: 'سبب الإشعار الدائن', current: 'خصم خارج الفاتورة', asked: 'إرجاع', caption: 'المطلوب:' },
  ] as const)('shows the requested and current supplier credit treatment in $page ($language)', async ({ page, language, label, current, asked, caption }) => {
    const { detail } = verificationServer().checks.get(CK.bill)!;
    try {
      if (language === 'ar') await setLanguage(language);
      renderAt(`/a/verification/${page}?c=${CK.bill}`, { first: [fixture(checksGetAny, {
        ...detail,
        status: page === 'historique' ? 'approved' : 'waiting',
        bill: { ...detail.bill!, kind: 'credit_note', creditNoteReason: 'discount', requestedCreditNoteReason: 'return', contentChanged: true },
      })] });
      const field = (await screen.findByText(label)).closest('.o-field') as HTMLElement;
      expect(within(field).getByText(current)).toBeVisible();
      const requested = within(field).getByText(asked);
      expect(requested).toBeVisible();
      expect(requested.parentElement).toHaveTextContent(`${caption} ${asked}`);
    } finally {
      if (language === 'ar') {
        cleanup();
        await setLanguage('fr');
      }
    }
  });

  it('history shows the current credit treatment without inventing a requested one', async () => {
    const { detail } = verificationServer().checks.get(CK.bill)!;
    renderAt(`/a/verification/historique?c=${CK.bill}`, { first: [fixture(checksGetAny, {
      ...detail,
      status: 'approved',
      bill: { ...detail.bill!, kind: 'credit_note', creditNoteReason: 'discount' },
    })] });
    const field = (await screen.findByText('Motif de l’avoir')).closest('.o-field') as HTMLElement;
    expect(within(field).getByText('Remise hors facture')).toBeVisible();
    expect(within(field).queryByText('Demandé :')).toBeNull();
    expect(within(field).queryByText('Retour')).toBeNull();
  });

  it('bill without a file: lines, "Sans pièce", approve -> checks.decide, Approuvée, in the history', async () => {
    const { user, calls } = renderAt(at(CK.bill));
    expect(await screen.findByRole('heading', { name: 'Quincaillerie Atlas' })).toBeInTheDocument();
    expect(screen.getByText('Sans pièce : aucun scan joint, saisie à la main.')).toBeInTheDocument();
    expect(screen.getByText('Vis inox 6 x 40 (boîte de 200)')).toBeInTheDocument();
    expect(screen.getAllByText('Karim Saisie').length).toBeGreaterThan(0);
    expect(screen.queryByText('Lignes au moment de la demande')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Approuver' }));
    // C11: one tap only opens the confirm step (name and amount); Annuler sends nothing
    const confirm = screen.getByRole('dialog', { name: 'Approuver cette vérification ?' });
    expect(confirm).toHaveTextContent('Quincaillerie Atlas');
    expect(confirm.querySelector('.o-verif-dialog__amount .mo-money')).not.toBeNull();
    await user.click(within(confirm).getByRole('button', { name: 'Annuler' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls('checks.decide')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Approuver' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approuver' }));
    await waitFor(() => expect(calls('checks.decide')).toHaveLength(1));
    expect(calls('checks.decide')[0]!.input).toEqual({ checkId: CK.bill, approve: true, note: null });
    expect(await screen.findByText('Approuvée')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approuver' })).toBeNull();
  });

  it('bill changed since asked: warning, asked figures and lines shown, Approuver disabled, Refuser possible', async () => {
    renderAt(at(CK.billChanged));
    expect(await screen.findByText(/La facture a été modifiée depuis la demande de vérification\./)).toBeInTheDocument();
    expect(screen.getByText('Lignes au moment de la demande')).toBeInTheDocument();
    // what was asked under the new total (6 x 320 + 20 % = 2 304,00 DH)
    const total = screen.getByText('Total TTC', { selector: '.o-field *' }).closest('.o-field')!;
    expect(total).toHaveAttribute('data-changed');
    expect(total).toHaveTextContent('Demandé :');
    expect(total.textContent?.replace(/\s/g, '')).toContain('2304,00DH');
    expect(screen.getByRole('button', { name: 'Approuver' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refuser' })).toBeEnabled();
  });

  it('reject: the reason is required, then sent as the note', async () => {
    const { user, calls } = renderAt(at(CK.bill));
    await user.click(await screen.findByRole('button', { name: 'Refuser' }));
    const dialog = screen.getByRole('dialog', { name: 'Refuser la vérification' });
    await user.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Le motif est obligatoire.');
    expect(calls('checks.decide')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText('Motif'), '  La référence ne correspond pas au bon de livraison ');
    await user.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    await waitFor(() => expect(calls('checks.decide')).toHaveLength(1));
    expect(calls('checks.decide')[0]!.input).toEqual({ checkId: CK.bill, approve: false, note: 'La référence ne correspond pas au bon de livraison' });
    expect(await screen.findByText('Refusée')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('own bill, not the owner: the server refuses, said in plain French; still waiting', async () => {
    const { user } = renderAt(at(CK.billMine));
    await user.click(await screen.findByRole('button', { name: 'Approuver' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approuver' }));
    expect(await screen.findByText(/Action refusée : vous avez vous-même demandé cette vérification/)).toBeInTheDocument();
    expect(screen.getByText('En attente')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approuver' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refuser' })).toBeDisabled();
  });

  it('own bill, the owner: allowed and flagged "Auto-approuvé · sans pièce scannée"', async () => {
    const { user } = renderAt(at(CK.billMine), { server: { isOwner: true } });
    await user.click(await screen.findByRole('button', { name: 'Approuver' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approuver' }));
    expect(await screen.findByText(/Auto-approuvée · sans pièce scannée/)).toHaveTextContent('Auto-approuvée · sans pièce scannée (Samir Démo).');
    expect(screen.getByText('Approuvée')).toBeInTheDocument();
  });

  it('network failure: Réessayer sends the SAME decision; no other choice meanwhile', async () => {
    const { user, calls } = renderAt(at(CK.bill), { first: [failure(checksDecide, 503, 'unavailable')] });
    await user.click(await screen.findByRole('button', { name: 'Refuser' }));
    await user.type(screen.getByLabelText('Motif'), 'Montant faux');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Refuser' }));
    expect(await screen.findByText(/Pas de réponse du serveur/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approuver' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(calls('checks.decide')).toHaveLength(2));
    expect(calls('checks.decide')[1]!.input).toEqual(calls('checks.decide')[0]!.input);
    expect(await screen.findByText('Refusée')).toBeInTheDocument();
  });

  it('already decided by someone else: said, state read again, kept in the history', async () => {
    const { user, calls } = renderAt(at(CK.bill), { first: [failure(checksDecide, 409, 'already_decided')] });
    await user.click(await screen.findByRole('button', { name: 'Approuver' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approuver' }));
    expect(await screen.findByText('Cette demande a déjà été traitée. Voici son état actuel.')).toBeInTheDocument();
    await waitFor(() => expect(calls('checks.get').length).toBeGreaterThan(1));
  });

  it('worker identity: name, CIN, CNSS asked vs now, the face; BTP-010: the ID photo through the waiting check', async () => {
    renderAt(at(CK.worker));
    expect(await screen.findByRole('heading', { name: 'Youssef Amrani' })).toBeInTheDocument();
    expect(screen.getAllByText('BK482913')).toHaveLength(2);
    const cnss = screen.getByRole('rowheader', { name: 'N° CNSS' }).closest('tr')!;
    expect(cnss).toHaveAttribute('data-changed');
    expect(cnss).toHaveTextContent('118374620');
    expect(cnss).toHaveTextContent('118374629');
    expect(screen.getByRole('img', { name: 'Photo du visage' })).toHaveAttribute('src', `/v1/files/${FACE_FILE}`);
    expect(screen.getByRole('img', { name: "Photo de la pièce d'identité" })).toHaveAttribute('src', `/v1/check-photos/${CK.worker}/id`);
    expect(screen.getByText("L'identité a été modifiée depuis la demande de vérification.", { exact: false })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approuver' })).toBeDisabled();
  });

  it('customer: legal fields now, ICE 15 digits, RC with its city and patente (0197); approve', async () => {
    const { user, calls } = renderAt(at(CK.customer));
    expect(await screen.findByText('Riad Essaouira SARL')).toBeInTheDocument();
    expect(screen.getByText('001234567000089')).toBeInTheDocument();
    expect(screen.getByText('15 chiffres')).toBeInTheDocument();
    expect(screen.getByText('4567 Essaouira')).toBeInTheDocument();
    expect(screen.getByText('50123456')).toBeInTheDocument();
    expect(screen.getByText('40211876')).toBeInTheDocument();
    expect(screen.getByText('12 rue du Port')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Approuver' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approuver' }));
    await waitFor(() => expect(calls('checks.decide')).toHaveLength(1));
  });

  it('L11 subjectPath: each subject to its record screen; none for company papers or unknown types', () => {
    expect(subjectPath('supplier_invoice', 'b1')).toBe('/a/comptabilite/factures-fournisseurs/b1');
    expect(subjectPath('customer', 'c1')).toBe('/a/ventes/clients/c1');
    expect(subjectPath('supplier', 's1')).toBe('/a/comptabilite/fournisseurs/s1');
    expect(subjectPath('invoice', 'i1')).toBe('/a/comptabilite/factures/i1');
    expect(subjectPath('tender_bid', 't1')).toBe('/a/marches/appels-offres/t1');
    expect(subjectPath('guarantee', 'g1')).toBe('/a/marches/cautions/g1');
    expect(subjectPath('worker_identity', 'e1')).toBe('/a/employes/employes/e1');
    expect(subjectPath('company_legal', 'x')).toBeNull();
    expect(subjectPath('company_qualification', 'x')).toBeNull();
    expect(subjectPath('future_subject', 'x')).toBeNull();
  });

  it('L11: the review links to the customer card the Checker may open', async () => {
    renderAt(at(CK.customer));
    expect(await screen.findByRole('link', { name: 'Ouvrir la fiche' })).toHaveAttribute('href', expect.stringMatching(/^\/a\/ventes\/clients\/.+/));
  });

  it('L11: no link to a bill for the Checker (no purchases.view); the link with purchases.view', async () => {
    renderAt(at(CK.bill));
    await screen.findByRole('button', { name: 'Approuver' });
    expect(screen.queryByRole('link', { name: 'Ouvrir la fiche' })).toBeNull();
    cleanup();
    renderAt(at(CK.bill), { permissions: [...CHECKER, 'purchases.view'] });
    expect(await screen.findByRole('link', { name: 'Ouvrir la fiche' })).toHaveAttribute('href', expect.stringMatching(/^\/a\/comptabilite\/factures-fournisseurs\/.+/));
  });

  // Live test 2026-12-14: after approving there was no way back to the document. Once decided, the next step is said
  // and a clear button opens the record (same rule as the link: only when the person may open it).
  it('after Approuver on a bill: the next step in words and a button back to the bill', async () => {
    const { user } = renderAt(at(CK.bill), { permissions: [...CHECKER, 'purchases.view'] });
    await user.click(await screen.findByRole('button', { name: 'Approuver' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approuver' }));
    expect(await screen.findByText('Vérification faite. Étape suivante : ouvrez la facture et appuyez sur « Confirmer ».')).toBeInTheDocument();
    const back = screen.getByRole('link', { name: 'Ouvrir la facture' });
    expect(back).toHaveAttribute('href', expect.stringMatching(/^\/a\/comptabilite\/factures-fournisseurs\/.+/));
    expect(back).toHaveClass('o-btn', 'o-btn--primary');
    // one way back, not two links
    expect(screen.queryByRole('link', { name: 'Ouvrir la fiche' })).toBeNull();
  });

  it('after Refuser: says who must act and keeps the button back to the record', async () => {
    const { user } = renderAt(at(CK.bill), { permissions: [...CHECKER, 'purchases.view'] });
    await user.click(await screen.findByRole('button', { name: 'Refuser' }));
    const dialog = screen.getByRole('dialog', { name: 'Refuser la vérification' });
    await user.type(within(dialog).getByLabelText('Motif'), 'Référence fausse');
    await user.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    expect(await screen.findByText('Demande refusée. La personne qui a demandé doit corriger la fiche, puis redemander.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ouvrir la facture' })).toBeInTheDocument();
  });

  it('a decided customer check opens the card with a button; no button for a Checker who may not open the bill', async () => {
    renderAt(at(CK.decided));
    expect(await screen.findByText('Vérification faite. Vous pouvez revenir à la fiche.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ouvrir la fiche' })).toHaveClass('o-btn');
    cleanup();
    const { user } = renderAt(at(CK.bill));
    await user.click(await screen.findByRole('button', { name: 'Approuver' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approuver' }));
    expect(await screen.findByText('Approuvée')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Ouvrir la facture' })).toBeNull();
    expect(screen.queryByText(/Étape suivante/)).toBeNull();
  });

  it('nextStepOf: invoices say Confirmer next; nothing while waiting or replaced', () => {
    expect(nextStepOf('invoice', 'approved')).toEqual({ text: 'review.next.approvedInvoice', open: 'review.next.openInvoice' });
    expect(nextStepOf('supplier_invoice', 'approved')).toEqual({ text: 'review.next.approvedInvoice', open: 'review.next.openInvoice' });
    expect(nextStepOf('customer', 'approved')).toEqual({ text: 'review.next.approved', open: 'review.openRecord' });
    expect(nextStepOf('invoice', 'rejected')).toEqual({ text: 'review.next.rejected', open: 'review.next.openInvoice' });
    expect(nextStepOf('invoice', 'waiting')).toBeNull();
    expect(nextStepOf('invoice', 'superseded')).toBeNull();
  });

  it('supplier with a 14-digit ICE: the warning', async () => {
    renderAt(at(CK.supplier));
    expect(await screen.findByText("L'ICE doit comporter 15 chiffres.")).toBeInTheDocument();
  });

  it('first invoice of a customer: the invoice and its customer card', async () => {
    renderAt(at(CK.invoice));
    expect(await screen.findByText('Table basse en cèdre')).toBeInTheDocument();
    expect(await screen.findByText('Ligne 1 — Art. 92 CGI, référence REF-EXPORT-TEST')).toBeInTheDocument();
    expect((await screen.findAllByText('Riad Essaouira SARL')).length).toBeGreaterThan(0);
    expect(screen.getByText('Brouillon')).toBeInTheDocument();
    // VER-01: the title is the customer (subjectLabel), the kind is said once above it, not twice
    expect(screen.getByRole('heading', { level: 1, name: 'Riad Essaouira SARL' })).toBeInTheDocument();
    const sheet = document.querySelector<HTMLElement>('.o-verif__sheet')!;
    expect(within(sheet).getAllByText("Première facture d'un client")).toHaveLength(1);
  });

  it('VER-01: without anything more precise, the kind is the title and is not repeated above it', async () => {
    renderAt(at(CK.invoice), { first: [fixture(checksPage, { rows: [], total: 0, facets: { types: [], requesters: [], deciders: [] } })] });
    expect(await screen.findByRole('heading', { level: 1, name: "Première facture d'un client" })).toBeInTheDocument();
    const sheet = document.querySelector<HTMLElement>('.o-verif__sheet')!;
    expect(within(sheet).getAllByText("Première facture d'un client")).toHaveLength(1);
  });

  it('unknown subject type: said, nothing to decide', async () => {
    renderAt(at(CK.unknown));
    expect(await screen.findByText(/ne sait pas encore traiter cette demande/)).toBeInTheDocument();
    // C24: said once on the sheet, no internal code
    const sheet = document.querySelector<HTMLElement>('.o-verif__sheet')!;
    expect(within(sheet).getAllByText('Type non pris en charge')).toHaveLength(1);
    expect(screen.queryByText(/future_subject/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approuver' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refuser' })).toBeNull();
  });

  it('tender bid (M-MP-12): the file left, the lines and the server totals right, no cost; approve -> the bid approved', async () => {
    const { user, calls, v } = renderAt(at(CK.tender));
    expect(await screen.findByRole('heading', { name: 'AO 14/2026 — Office Démo de Formation' })).toBeInTheDocument();
    expect(await screen.findByText('Prise électrique type 7')).toBeInTheDocument();
    expect(screen.getByText('Version 1 de la demande : c’est la version actuelle.'.replace('’', "'"))).toBeInTheDocument();
    const bpu = screen.getByRole('table', { name: 'Bordereau des prix' });
    // the foot is the server's (TVA on the lot total: 14,17), never a sum made here
    expect(bpu).toHaveTextContent(/14,17\sDH/);
    expect(bpu).toHaveTextContent(/85,01\sDH/);
    expect(screen.queryByText('Coût estimé')).toBeNull();
    // 2026-12-18 info sweep: what to read and "no cost" stay written; how the TVA is computed is behind the "i"
    expect(screen.getByText(/Relisez le dossier et le bordereau\. Aucun coût n'est montré\./)).toBeVisible();
    const vatInfo = screen.getByText(/TVA calculée automatiquement sur le total de chaque lot/);
    expect(vatInfo).not.toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Information : Prix et TVA' }));
    expect(vatInfo).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Information : Prix et TVA' }));
    expect(screen.getByText('Déclaration sur l’honneur')).toBeInTheDocument();
    expect(calls('tenders.get')[0]!.input).toEqual({ tenderId: v.marches.tenders[2]!.id });
    await user.click(screen.getByRole('button', { name: 'Approuver' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approuver' }));
    expect(await screen.findByText('Approuvée')).toBeInTheDocument();
    // MP1b: the revision the page shows goes with the decision (0103 expectedRev)
    expect(calls('checks.decide')[0]!.input).toEqual({ checkId: CK.tender, approve: true, note: null, expectedRev: 1 });
    expect(v.marches.entries.find((e) => e.op.name === 'tenders.get')!.answer({ tenderId: v.marches.tenders[2]!.id }).body).toMatchObject({ data: { checkState: 'approved' } });
  });

  it('tender bid changed since asked (another revision): said, Approuver disabled, Refuser possible', async () => {
    const { v } = renderAt(at(CK.tender));
    v.marches.tenders[2]!.bidRev = 2;
    expect(await screen.findByText('Demandé sur la version 1 ; la version actuelle est la 2.')).toBeInTheDocument();
    expect(screen.getByText(/Le contenu a été modifié depuis la demande de vérification/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approuver' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refuser' })).toBeEnabled();
  });

  it('tender bid changed AFTER the page read it: the server says stale (409), locked, no Réessayer, read again', async () => {
    const { user, calls, v } = renderAt(at(CK.tender));
    expect(await screen.findByText('Version 1 de la demande : c’est la version actuelle.'.replace('’', "'"))).toBeInTheDocument();
    v.marches.tenders[2]!.bidRev = 2;
    await user.click(screen.getByRole('button', { name: 'Approuver' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approuver' }));
    expect(await screen.findByText('Ce dossier a été modifié depuis son ouverture : rechargez la page et vérifiez à nouveau.')).toBeInTheDocument();
    expect(calls('checks.decide')).toHaveLength(1);
    expect(calls('checks.decide')[0]!.input).toMatchObject({ expectedRev: 1 });
    expect(screen.queryByRole('button', { name: 'Approuver' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refuser' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
    // the reads are asked again: the new revision is said
    expect(await screen.findByText('Demandé sur la version 1 ; la version actuelle est la 2.')).toBeInTheDocument();
    expect(screen.getByText('En attente')).toBeInTheDocument();
  });

  it('tender bid: reject with a reason -> the bid is rejected', async () => {
    const { user, calls, v } = renderAt(at(CK.tender));
    await user.click(await screen.findByRole('button', { name: 'Refuser' }));
    const dialog = screen.getByRole('dialog', { name: 'Refuser la vérification' });
    await user.type(within(dialog).getByLabelText('Motif'), 'Prix 104 manquant au bordereau');
    await user.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    expect(await screen.findByText('Refusée')).toBeInTheDocument();
    expect(calls('checks.decide')[0]!.input).toEqual({ checkId: CK.tender, approve: false, note: 'Prix 104 manquant au bordereau', expectedRev: 1 });
    expect(v.marches.entries.find((e) => e.op.name === 'tenders.get')!.answer({ tenderId: v.marches.tenders[2]!.id }).body).toMatchObject({ data: { checkState: 'rejected' } });
  });

  it('caution asked by me (not the owner): bank, reference, amount shown; the server refuses my own approval', async () => {
    const { user } = renderAt(at(CK.guarantee));
    expect(await screen.findByRole('heading', { name: 'AO 14/2026 — Banque Démo' })).toBeInTheDocument();
    expect(screen.getByText('CP-2026-0042')).toBeInTheDocument();
    expect(screen.getByText('Aucun document joint dans Mosaid.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Approuver' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approuver' }));
    expect(await screen.findByText(/Action refusée : vous avez vous-même demandé cette vérification/)).toBeInTheDocument();
    expect(screen.getByText('En attente')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approuver' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refuser' })).toBeDisabled();
  });

  it('caution, the owner: approved, flagged, the caution approved at its revision', async () => {
    const { user, v } = renderAt(at(CK.guarantee), { server: { isOwner: true } });
    await user.click(await screen.findByRole('button', { name: 'Approuver' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approuver' }));
    expect(await screen.findByText(/Auto-approuvé : la personne qui a demandé la vérification/)).toBeInTheDocument();
    const g = v.marches.guarantees.find((x) => x.status === 'active' && x.reference === 'CP-2026-0042')!;
    expect(v.marches.entries.find((e) => e.op.name === 'guarantees.get')!.answer({ guaranteeId: g.id }).body).toMatchObject({ data: { checkState: 'approved' } });
  });

  it('qualification certificate: the row as it is now, its revision; approve with expectedRev', async () => {
    const { user, calls } = renderAt(at(CK.qualification));
    expect(await screen.findByText('QC-2025-1183')).toBeInTheDocument();
    expect(screen.getByText('A.4 — Travaux de bâtiment')).toBeInTheDocument();
    expect(screen.getByText('Version 1 de la demande : c’est la version actuelle.'.replace('’', "'"))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Approuver' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approuver' }));
    await waitFor(() => expect(calls('checks.decide')).toHaveLength(1));
    expect(calls('checks.decide')[0]!.input).toEqual({ checkId: CK.qualification, approve: true, note: null, expectedRev: 1 });
  });

  it('qualification changed since asked (0103 rev): said, Approuver disabled', async () => {
    const { v } = renderAt(at(CK.qualification));
    v.marches.qualifications[0]!.rev = 3;
    expect(await screen.findByText('Demandé sur la version 1 ; la version actuelle est la 3.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approuver' })).toBeDisabled();
  });

  it('MP3 contract terms (real-tenders test: the list crashed, then "Type non pris en charge"): the terms, approve with expectedRev', async () => {
    const { user, calls } = renderAt(at(CK.terms), { server: { mp3: true, only: [CK.terms, CK.decompte] } });
    expect(await screen.findByText('Comparez chaque condition avec le CPS du marché (cahier des prescriptions spéciales).')).toBeInTheDocument();
    expect(screen.getAllByText('M-001').length).toBeGreaterThan(0);
    expect(screen.getByText('Retenue de garantie')).toBeInTheDocument();
    expect(screen.getByText('Version 1 de la demande : c’est la version actuelle.'.replace('’', "'"))).toBeInTheDocument();
    expect(subjectOf('contract_terms')).toBe('contract_terms');
    expect(decidable('contract_terms')).toBe(true);
    expect(subjectPath('contract_terms', CK.terms)).toBe(`/a/marches/contrats/${CK.terms}`);
    await user.click(screen.getByRole('button', { name: 'Approuver' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approuver' }));
    await waitFor(() => expect(calls('checks.decide')).toHaveLength(1));
    expect(calls('checks.decide')[0]!.input).toEqual({ checkId: CK.terms, approve: true, note: null, expectedRev: 1 });
  });

  it('MP3 décompte approved by the buyer: the décompte read, its revision; listed with its French type', async () => {
    const { v } = renderAt(at(CK.decompte), { server: { mp3: true, only: [CK.terms, CK.decompte] } });
    expect(await screen.findByText("Comparez les chiffres saisis avec le décompte approuvé reçu du maître d'ouvrage (document papier).")).toBeInTheDocument();
    expect(screen.getByText('Net cumulé sur le décompte papier')).toBeInTheDocument();
    expect(decidable('decompte_approved')).toBe(true);
    expect(subjectPath('decompte_approved', 'x')).toBe('/a/marches/decomptes/x');
    const d = v.contracts!.decomptes.find((x) => x.id === v.checks.get(CK.decompte)!.detail.subjectId)!;
    expect(screen.getByText(`Version ${d.rev} de la demande : c'est la version actuelle.`)).toBeInTheDocument();
  });

  it('MP3 subjects in the waiting list: named in French, not "Type non pris en charge"', async () => {
    renderAt('/a/verification/attente', { server: { mp3: true, only: [CK.terms, CK.decompte] } });
    const rows = await waitingRows();
    expect(rows).toHaveLength(2);
    expect(screen.getAllByText("Conditions d'un marché").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Décompte approuvé par le maître d'ouvrage").length).toBeGreaterThan(0);
    expect(screen.queryByText('Type non pris en charge')).toBeNull();
  });

  it('BUG-008 & Block B6: company legal details use step-up op checks.decide_company_legal on approval (PIN only for company_legal)', async () => {
    const { user, calls } = renderAt(at(CK.company));
    expect(await screen.findByRole('heading', { level: 1, name: 'Atelier Démo SARL' })).toBeInTheDocument();
    expect(screen.getByText('001234567000089')).toBeInTheDocument();
    expect(screen.getByText('12345 · Casablanca')).toBeInTheDocument();
    expect(screen.getByText('100 000 DH')).toBeInTheDocument();
    expect(screen.getByText('Banque Populaire')).toBeInTheDocument();
    expect(decidable('company_legal')).toBe(true);
    expect(screen.getByRole('button', { name: 'Refuser' })).toBeInTheDocument();
    // one tap only opens the confirm step, as for every other subject: Annuler sends nothing
    await user.click(screen.getByRole('button', { name: 'Approuver' }));
    const confirm = screen.getByRole('dialog', { name: 'Approuver cette vérification ?' });
    expect(confirm).toHaveTextContent('Atelier Démo SARL');
    expect(calls('checks.decide_company_legal')).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Annuler' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Approuver' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approuver' }));
    await waitFor(() => expect(calls('checks.decide_company_legal')).toHaveLength(1));
    expect(calls('checks.decide_company_legal')[0]!.input).toEqual({ checkId: CK.company, approve: true, note: null, expectedRev: 1 });
    expect(calls('checks.decide')).toHaveLength(0);
  });

  it('first invoice: Approuver waits for the invoice read, so the confirm step never lacks the total', async () => {
    const { user } = renderAt(at(CK.invoice), { first: [failure(invoicesGet, 403, 'forbidden')] });
    const approve = await screen.findByRole('button', { name: 'Approuver' });
    expect(approve).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refuser' })).toBeEnabled();
    await user.click(await screen.findByRole('button', { name: 'Réessayer' }, { timeout: 5000 }));
    await waitFor(() => expect(approve).toBeEnabled());
    await user.click(approve);
    expect(screen.getByRole('dialog').querySelector('.o-verif-dialog__amount .mo-money')).not.toBeNull();
  });

  it('an unknown id: not found', async () => {
    renderAt(at('00000000-0000-4000-8000-00000000cfff'));
    expect(await screen.findByText("Cette demande n'existe pas ou vous n'y avez plus accès.")).toBeInTheDocument();
  });
});

describe('Historique and systray', () => {
  it('shows one decision control and keeps the selected sort on desktop', async () => {
    const { user, router } = renderAt('/a/verification/historique?sort=asc');
    await waitingRows();
    const decisions = screen.getByRole('group', { name: 'Statut' });
    expect(screen.queryByRole('combobox', { name: 'Statut' })).not.toBeInTheDocument();
    await user.click(within(decisions).getByRole('button', { name: 'Approuvées' }));
    expect(within(decisions).getByRole('button', { pressed: true })).toHaveTextContent('Approuvées');
    expect(router.state.location.search).toBe('?sort=asc&decision=approved');
    expect(await waitingRows()).toHaveLength(1);
  });

  it('lists server decisions on a fresh mount and opens the read-only detail', async () => {
    const { user, router } = renderAt('/a/verification/historique');
    const rows = await waitingRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('Fiche client');
    expect(rows[0]).toHaveTextContent('Approuvée');
    expect(rows[0]).toHaveTextContent('Samir Démo');
    await user.click(rows[0]!);
    expect(router.state.location.search).toBe(`?c=${CK.decided}`);
    await waitFor(() => expect(document.querySelector('.o-verif__meta')).toHaveTextContent('Décidé par Samir Démo'));
    expect(screen.queryByRole('button', { name: 'Approuver' })).toBeNull();
  });

  it('empty history', async () => {
    renderAt('/a/verification/historique', { first: [fixture(checksPage, { rows: [], total: 0, facets: { types: [], requesters: [], deciders: [] } })] });
    expect(await screen.findByText('Aucune décision pour l’instant.'.replace('’', "'"))).toBeInTheDocument();
  });

  it('the systray counter: the waiting count for text.check, nothing without it', async () => {
    const make = (perms: string[]) => {
      const transport = fixtureTransport([fixture(mePermissions, perms), ...companyServer(), ...verificationServer().entries], {
        'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
      });
      const router = createMemoryRouter([{ path: '/', element: <CheckerBadge /> }]);
      return render(
        <SessionGate transport={transport} queryClient={createQueryClient()}>
          <PermissionsProvider>
            <RouterProvider router={router} />
          </PermissionsProvider>
        </SessionGate>,
      );
    };
    const a = make(['text.check']);
    expect(await screen.findByRole('link', { name: /^12 À vérifier/ })).toHaveAttribute('href', '/a/verification/attente');
    a.unmount();
    make(['sales.view']);
    await waitFor(() => expect(screen.queryByRole('link')).toBeNull());
  });
});

describe('L2 selection', () => {
  it('selects only contact cards, retains them across pages, selects all matching revisions and shows the per-type confirmation', async () => {
    const { user, calls } = renderAt('/a/verification/attente', { server: { contactCount: 103 } });
    expect(await waitingRows()).toHaveLength(50);
    await user.click(screen.getByRole('checkbox', { name: 'Sélectionner cette page' }));
    await user.click(screen.getByRole('button', { name: 'Suivant' }));
    expect(await screen.findByText('50 fiches sélectionnées')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Sélectionner les 103 fiches éligibles sur 103' }));
    expect(calls('checks.bulk_ids').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Refuser la sélection' }));
    const confirm = screen.getByRole('dialog');
    expect(confirm).toHaveTextContent('Fiche client');
    expect(confirm).toHaveTextContent('Fiche fournisseur');
    expect(within(confirm).getByRole('button', { name: 'Refuser la sélection' })).toBeDisabled();
    await user.type(within(confirm).getByRole('textbox'), 'Corriger les fiches');
    await user.click(within(confirm).getByRole('button', { name: 'Refuser la sélection' }));
    expect(await screen.findByText('103 refusées')).toBeVisible();
    expect(calls('checks.decide_many')).toHaveLength(2);
  });

  it('lets the checker select a skipped card again after inspecting it from the batch result', async () => {
    const skipped = fixture(checksDecideMany, {
      batchId: crypto.randomUUID(), counts: { approved: 0, rejected: 0, skipped: 1 },
      results: [{ checkId: CK.customer, outcome: 'stale' }],
    });
    const { user, router } = renderAt('/a/verification/attente', { first: [skipped], server: { only: [CK.customer] } });
    await waitingRows();
    await user.click(screen.getByRole('checkbox', { name: 'Sélectionner cette page' }));
    await user.click(screen.getByRole('button', { name: 'Approuver la sélection' }));
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    const link = await within(screen.getByRole('dialog')).findByRole('link', { name: 'Riad Essaouira' });
    await user.click(link);
    await screen.findByRole('heading', { level: 1, name: 'Riad Essaouira' });
    await act(async () => { await router.navigate(-1); });
    await waitingRows();
    expect(screen.getByRole('checkbox', { name: 'Sélectionner cette page' })).toBeEnabled();
  });

  it('isolates the requester’s name in the review for Arabic and replaces identifier-shaped names', async () => {
    const detail = verificationServer().checks.get(CK.customer)!.detail;
    renderAt('/a/verification/attente?c=' + CK.customer, { first: [fixture(checksGetAny, { ...detail, requestedByName: detail.requestedBy })] });
    await screen.findByRole('heading', { level: 1 });
    expect(document.querySelector('.o-verif__meta bdi')).toHaveTextContent('Utilisateur supprimé');
  });

  it('disables non-contact rows, searches by supplier reference and displays a translated fallback for unknown people', async () => {
    const { user, v, router } = renderAt('/a/verification/attente');
    v.checks.get(CK.bill)!.detail.requestedByName = null;
    await user.type(await screen.findByRole('searchbox'), 'QA-1182');
    const rows = await waitingRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('Utilisateur supprimé');
    expect(within(rows[0]!).getByRole('checkbox')).toBeDisabled();
    expect(router.state.location.search).toContain('q=QA-1182');
  });
});
