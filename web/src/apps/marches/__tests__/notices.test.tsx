// Avis publiés (plan new-apps §6.10, M-MP-05 / M-MP-06): the cards and the list from tender_notices.list, the
// "Mis à jour le …" / "Import arrêté" line, the estimate range sent beside the ListQuery, a missing field said
// "à vérifier sur le portail", imported text shown as text (a literal "<b>"), the server's wall-clock times, and
// "Suivre cet appel d'offres": the nature asked first when the notice has none, created = false = "Déjà suivi", one
// event id kept for the retry of an unknown outcome, the refusals in plain words, no button without tenders.manage.
import { mePermissions, tenderNoticesList, tendersCreateFromNotice, type OpInput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry, type Transport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { formatMoney } from '../../../i18n/format';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { marchesServer, ROLE_CODES, tenderId } from '../fixtures';
import { noticeId, noticesServer, type NoticesOptions } from '../notice-fixtures';
import { followErrorKey, noticeText, rangeCentimes, resetNoticeRange, stripNoticeHtml, type Notice } from '../notices';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

type Role = keyof typeof ROLE_CODES;
const flat = (s: string | null | undefined) => (s ?? '').replace(/\s/g, ' ');
const MISSING = 'à vérifier sur le portail';

function renderAt(path: string, opts: { role?: Role; first?: FixtureEntry[]; notices?: NoticesOptions; upload?: Transport['upload'] } = {}) {
  const codes = ROLE_CODES[opts.role ?? 'owner'];
  const mp = marchesServer({ codes });
  const ns = noticesServer({ codes, mp, ...opts.notices });
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, [...codes]), ...companyServer(), ...ns.entries, ...mp.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  if (opts.upload) transport.upload = opts.upload;
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, mp, ns, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const noRawKeys = () => expect(document.body.textContent ?? '').not.toMatch(/marches:/);
afterEach(() => resetNoticeRange());

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-18T10:00:00Z'));
});
afterEach(() => { vi.useRealTimers(); });

describe('notices (pure)', () => {
  const base = noticesServer().notices;
  it('a field missing (listed or null) has no value; the others are the imported text, times as the server wrote them', () => {
    const [clean, partial] = base as [Notice, Notice];
    expect(noticeText(clean, 'reference')).toBe('AO 31/2026');
    expect(noticeText(clean, 'deadline')).toBe('30/11/2026 10:00');
    expect(noticeText(clean, 'procedure')).toBe("Appel d'offres ouvert");
    expect(noticeText(partial, 'nature')).toBeNull();
    expect(noticeText(partial, 'estimate')).toBeNull();
    expect(noticeText({ ...clean, missingFields: ['place'] }, 'place')).toBeNull();
  });

  it('stripNoticeHtml removes HTML tags without corrupting comparisons or gluing words across breaks (BUG-043)', () => {
    expect(stripNoticeHtml('Lot 1<br>Voirie et <b>assainissement</b>')).toBe('Lot 1 Voirie et assainissement');
    expect(stripNoticeHtml('Lot 1<p>Voirie</p><td>A</td><td>B</td>')).toBe('Lot 1 Voirie A B');
    expect(stripNoticeHtml('Travaux < 50 000 DH et > 10 000 DH')).toBe('Travaux < 50 000 DH et > 10 000 DH');
    expect(stripNoticeHtml('Travaux <span class="x"')).toBe('Travaux');
  });

  it('typed amounts: empty = not sent, French figures to centimes, anything else refused', () => {
    expect(rangeCentimes('')).toBeNull();
    expect(rangeCentimes('1 404 000,00')).toBe(140_400_000);
    expect(rangeCentimes('15000')).toBe(1_500_000);
    expect(rangeCentimes('beaucoup')).toBe('invalid');
  });

  it('refusals of the follow in plain words', () => {
    expect(followErrorKey(new ApiFailure(409, 'notice_unreadable'))).toBe('marches:notices.errors.notice_unreadable');
    expect(followErrorKey(new ApiFailure(409, 'deadline_passed'))).toBe('marches:notices.errors.deadline_passed');
    expect(followErrorKey(new ApiFailure(0, 'network'))).toBe('marches:errors.network');
    expect(followErrorKey(new ApiFailure(409, 'invalid_event'))).toBe('marches:errors.invalid_event');
  });
});

describe('M-MP-05 Avis publiés', () => {
  it('cards: procedure, reference, buyer, object, estimate in big digits, caution and qualification always, J-n, place, Suivi', async () => {
    const { calls } = renderAt('/a/marches/avis');
    const card = await screen.findByRole('article', { name: 'AO 31/2026' });
    expect(within(card).getByText("Appel d'offres ouvert")).toBeInTheDocument();
    expect(within(card).getByText('Commune Démo')).toBeInTheDocument();
    expect(flat(card.querySelector('.o-mp-card__amount')?.textContent)).toBe(flat(formatMoney(140_400_000)));
    expect(flat(formatMoney(140_400_000))).toBe('1 404 000,00 DH');
    expect(flat(card.textContent)).toContain(flat(formatMoney(1_500_000)));
    expect(within(card).getByText('Secteur A, classe 3')).toBeInTheDocument();
    expect(within(card).getByText('Dans 12 jours')).toHaveAttribute('data-tone', 'neutral');
    expect(within(card).getByText('Casablanca')).toBeInTheDocument();
    expect(within(card).queryByText('Suivi')).toBeNull();
    // read in part: caution and qualification still on the card, said missing
    const partial = screen.getByRole('article', { name: 'AO 07/2026/CT' });
    expect(within(partial).getAllByText(MISSING).length).toBeGreaterThanOrEqual(3);
    expect(within(partial).getByText('Dans 5 jours')).toHaveAttribute('data-tone', 'orange');
    expect(within(screen.getByRole('article', { name: 'AO 18/2026' })).getByText('Suivi')).toBeInTheDocument();
    // closed notices hidden by the server unless asked
    expect(screen.queryByRole('article', { name: 'AO 02/2026' })).toBeNull();
    expect(screen.getByText('Mis à jour le 18/11/2026 04:30')).toBeInTheDocument();
    expect(calls('tender_notices.list').length).toBeGreaterThan(0);
    noRawKeys();
  });

  it('imported text is stripped of HTML tags and never rendered bold (BUG-043)', async () => {
    renderAt('/a/marches/avis');
    const card = await screen.findByRole('article', { name: 'AO 31/2026' });
    expect(within(card).getByText('Aménagement de la place centrale')).toBeInTheDocument();
    expect(card.textContent).not.toContain('<b>');
    expect(card.querySelector('b')).toBeNull();
  });

  it('the list: columns from the same op, the Suivi badge, the closed ones with the filter', async () => {
    renderAt('/a/marches/avis?view=list&f=show_closed');
    const row = (await screen.findByText('AO 31/2026')).closest('tr')!;
    expect(flat(row.textContent)).toContain('Aménagement de la place centrale');
    expect(row.textContent).not.toContain('<b>');
    expect(flat(row.textContent)).toContain('Commune Démo');
    expect(flat(row.textContent)).toContain('30/11/2026 10:00');
    expect(flat(row.textContent)).toContain('Dans 12 jours');
    expect(within(screen.getByText('AO 18/2026').closest('tr')!).getByText('Suivi')).toBeInTheDocument();
    expect(within(screen.getByText('AO 02/2026').closest('tr')!).getByText('Clos')).toBeInTheDocument();
    noRawKeys();
  });

  it('"Import arrêté" when the last run stopped early (with the reason and the last complete update)', async () => {
    renderAt('/a/marches/avis', { notices: { status: { stopped: true, stoppedReason: 'blocked', lastGoodRunLocal: '2026-11-16T04:10' } } });
    const line = await screen.findByRole('alert');
    expect(flat(line.textContent)).toContain('Import arrêté');
    expect(flat(line.textContent)).toContain('le portail a refusé la lecture');
    expect(flat(line.textContent)).toContain('16/11/2026 04:10');
    expect(screen.queryByText(/Mis à jour le/)).toBeNull();
  });

  it('estimate range and caution ceiling go to tender_notices.list in centimes', async () => {
    const { user, calls } = renderAt('/a/marches/avis');
    await screen.findByRole('article', { name: 'AO 31/2026' });
    await user.type(screen.getByLabelText('Estimation min (DH)'), '1 000 000{Enter}');
    await user.type(screen.getByLabelText('Caution max (DH)'), '20 000,00{Enter}');
    await waitFor(() => expect(screen.queryByRole('article', { name: 'AO 18/2026' })).toBeNull());
    const last = calls('tender_notices.list').at(-1)!.input as OpInput<typeof tenderNoticesList>;
    expect(last).toMatchObject({ estimateMinCentimes: 100_000_000, estimateMaxCentimes: null, cautionMaxCentimes: 2_000_000 });
    expect(screen.getByRole('article', { name: 'AO 31/2026' })).toBeInTheDocument();
  });

  it('empty: a plain help box', async () => {
    renderAt('/a/marches/avis', { notices: { empty: true } });
    expect(await screen.findByText('Aucun avis publié pour ces filtres')).toBeInTheDocument();
  });
});

describe('M-MP-06 notice sheet', () => {
  it('every field; the missing ones "à vérifier sur le portail"; read time as the server wrote it; the portal link', async () => {
    renderAt(`/a/marches/avis/${noticeId(2)}`);
    expect(await screen.findByText('Lu sur le portail le 18/11/2026 03:14')).toBeInTheDocument();
    const field = (id: string) => document.querySelector(`[data-field="${id}"] dd`)!;
    expect(field('nature').textContent).toBe(MISSING);
    expect(field('estimate').textContent).toBe(MISSING);
    expect(field('reference').textContent).toBe('AO 07/2026/CT');
    expect(field('deadline').textContent).toBe('23/11/2026 11:00');
    expect(screen.getByText(/Certaines informations n’ont pas pu être lues/)).toBeInTheDocument();
    const portal = screen.getByRole('link', { name: 'Ouvrir sur le portail' });
    expect(portal).toHaveAttribute('href', expect.stringContaining('marchespublics.gov.ma'));
    expect(portal).toHaveAttribute('target', '_blank');
    expect(portal).toHaveAttribute('rel', 'noopener noreferrer');
    noRawKeys();
  });

  it('the notice details (0212): only those the page gave, lists as lists, the plans price as money', async () => {
    renderAt(`/a/marches/avis/${noticeId(1)}`);
    const section = await screen.findByRole('region', { name: 'Détails de l’avis' });
    const detail = (id: string) => section.querySelector(`[data-detail="${id}"] dd`);
    expect(detail('published')!.textContent).toBe('04/11/2026 09:15');
    expect(detail('noticeType')!.textContent).toBe('Annonce de consultation');
    expect(within(detail('activityDomains') as HTMLElement).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Travaux / Voirie / Chaussées',
      'Travaux / Espaces verts',
    ]);
    expect(detail('openingPlace')!.textContent).toBe('Salle des réunions, Commune Démo');
    expect(detail('variant')!.textContent).toBe('Non autorisée');
    expect(detail('plansPrice')!.textContent).toMatch(/250,00/);
    // not on the page: not shown at all
    expect(detail('agrements')).toBeNull();
    expect(detail('meeting')).toBeNull();
    noRawKeys();
  });

  it('the lots (0213): one row per lot; an estimate / caution from the lots says "somme des lots"', async () => {
    renderAt(`/a/marches/avis/${noticeId(3)}`);
    const section = await screen.findByRole('region', { name: 'Lots' });
    expect(within(section).getByRole('heading').textContent).toBe('2 lots');
    const row = (n: number) => section.querySelector(`[data-lot="${n}"]`)!;
    expect(row(1).textContent).toMatch(/Bloc sanitaire A/);
    expect(row(1).textContent).toMatch(/300\s000,00/);
    expect(row(2).textContent).toMatch(/D14 ; D15/);
    const field = (id: string) => document.querySelector(`[data-field="${id}"] dd`)!;
    expect(field('estimate').textContent).toMatch(/480\s000,00.*\(somme des lots\)/);
    expect(field('caution').textContent).toMatch(/\(somme des lots\)/);
    noRawKeys();
  });

  it('a notice without lots shows no lots block and no "somme des lots"', async () => {
    renderAt(`/a/marches/avis/${noticeId(1)}`);
    await screen.findByRole('region', { name: 'Détails de l’avis' });
    expect(screen.queryByRole('region', { name: 'Lots' })).toBeNull();
    expect(screen.queryByText(/somme des lots/)).toBeNull();
  });

  it('a notice without details shows no details block', async () => {
    renderAt(`/a/marches/avis/${noticeId(2)}`);
    await screen.findByText('Lu sur le portail le 18/11/2026 03:14');
    expect(screen.queryByRole('region', { name: 'Détails de l’avis' })).toBeNull();
  });

  it('an unreadable page warns; the follow is refused in plain words (notice_unreadable)', async () => {
    const { user } = renderAt(`/a/marches/avis/${noticeId(4)}`);
    expect(await screen.findByText(/n’a pas pu être lue : vérifiez chaque information/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Suivre cet appel d’offres' }));
    expect(await screen.findByText(/créez l’appel d’offres avec « Nouveau »/)).toBeInTheDocument();
    // a refusal that wrote nothing: no "Réessayer"
    expect(screen.getByRole('button', { name: 'Suivre cet appel d’offres' })).toBeInTheDocument();
  });

  it('a closed notice: deadline_passed said in plain words', async () => {
    const { user } = renderAt(`/a/marches/avis/${noticeId(5)}`);
    await user.click(await screen.findByRole('button', { name: 'Suivre cet appel d’offres' }));
    expect(await screen.findByText('La date limite de cet avis est passée : il ne peut plus être suivi.')).toBeInTheDocument();
  });

  it('Suivre: tenders.create_from_notice with an event id, then the new tender form opens', async () => {
    const { user, calls, router } = renderAt(`/a/marches/avis/${noticeId(1)}`);
    await user.click(await screen.findByRole('button', { name: 'Suivre cet appel d’offres' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/marches\/appels-offres\/[0-9a-f-]{36}$/));
    const sent = calls('tenders.create_from_notice');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.input).toMatchObject({ noticeId: noticeId(1), nature: null, clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(await screen.findByText('Appel d’offres créé à l’étape Repéré.')).toBeInTheDocument();
    expect(await screen.findByDisplayValue('Commune Démo')).toBeInTheDocument();
  });

  it('no nature on the notice: asked first (travaux / fournitures / services), then sent', async () => {
    const { user, calls, router } = renderAt(`/a/marches/avis/${noticeId(2)}`);
    await user.click(await screen.findByRole('button', { name: 'Suivre cet appel d’offres' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nature de l’appel d’offres' });
    expect(calls('tenders.create_from_notice')).toHaveLength(0);
    await user.selectOptions(within(dialog).getByLabelText('Nature'), 'services');
    await user.click(within(dialog).getByRole('button', { name: 'Suivre' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/marches\/appels-offres\//));
    expect(calls('tenders.create_from_notice')[0]!.input).toMatchObject({ noticeId: noticeId(2), nature: 'services' });
  });

  it('created = false: "Déjà suivi" and that tender opens', async () => {
    const { user, router } = renderAt(`/a/marches/avis/${noticeId(1)}`, { first: [fixture(tendersCreateFromNotice, { id: tenderId(1), created: false })] });
    await user.click(await screen.findByRole('button', { name: 'Suivre cet appel d’offres' }));
    expect(await screen.findByText('Déjà suivi : voici l’appel d’offres existant.')).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe(`/a/marches/appels-offres/${tenderId(1)}`));
  });

  it('a lost answer (5xx): "Réessayer" sends the same event id again', async () => {
    let first = true;
    const flaky: FixtureEntry = {
      op: tendersCreateFromNotice,
      // first call only: the queue then moves on to the notice server, which receives the same event id
      answer: () => (first ? ((first = false), { status: 503, body: { code: 'unavailable' } }) : { status: 500, body: { code: 'unavailable' } }),
    };
    const { user, calls, router } = renderAt(`/a/marches/avis/${noticeId(1)}`, { first: [flaky] });
    await user.click(await screen.findByRole('button', { name: 'Suivre cet appel d’offres' }));
    await user.click(await screen.findByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/marches\/appels-offres\/[0-9a-f-]{36}$/));
    const ids = calls('tenders.create_from_notice').map((c) => (c.input as OpInput<typeof tendersCreateFromNotice>).clientEventId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it('a followed notice: "Voir l’appel d’offres" instead of Suivre', async () => {
    renderAt(`/a/marches/avis/${noticeId(3)}`);
    const link = await screen.findByRole('link', { name: 'Voir l’appel d’offres' });
    expect(link).toHaveAttribute('href', `/a/marches/appels-offres/${tenderId(2)}`);
    expect(screen.queryByRole('button', { name: 'Suivre cet appel d’offres' })).toBeNull();
  });

  it('uploads the original PV and reuses the event after a lost response', async () => {
    const requests: { url: URL; file: Blob }[] = [];
    const { user } = renderAt('/a/marches/avis/' + noticeId(1), {
      upload: async (path, file) => {
        requests.push({ url: new URL(path, 'https://mosaid.test'), file });
        if (requests.length === 1) return { status: 503, body: { code: 'unavailable' } };
        return { status: 200, body: {
          id: noticeId(1), persistence: 'UNCHANGED',
          publication: { key: { ref_consultation: '1', org_acronyme: 'abc' }, lot: '1',
            award_date: '2026-03-01', pv_sha256: 'b'.repeat(64), verification: { status: 'MATCH', flags: [] } },
        } };
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Importer un extrait de PV' }));
    const send = screen.getByRole('button', { name: 'Vérifier le PV' });
    expect(send).toBeDisabled();
    const file = new File(['<html>PV</html>'], 'extrait.html', { type: 'text/html' });
    const input = screen.getByLabelText('Extrait de PV (PDF, Word ou HTML)');
    expect(input).toHaveAttribute('accept', expect.stringContaining('.docx'));
    await user.upload(input, file);
    await user.type(screen.getByLabelText('Région'), 'Rabat');
    // G2: the award date is typed jj/mm/aaaa (our DateInput, not the browser's mm/dd/yyyy box) and sent ISO
    await user.type(screen.getByLabelText('Date du PV si absente du fichier'), '01/03/2026{Enter}');
    await user.click(send);
    expect(await screen.findByText(/Import indisponible/)).toBeInTheDocument();
    await user.click(send);
    expect(await screen.findByText(/PV enregistré. L’attributaire correspond au calcul/)).toBeInTheDocument();
    expect(requests).toHaveLength(2);
    const first = requests[0]!;
    expect(first.file).toBe(file);
    expect(first.url.pathname).toBe('/tenders/ingest-pv-file');
    expect(first.url.searchParams.get('noticeId')).toBe(noticeId(1));
    expect(first.url.searchParams.get('region')).toBe('Rabat');
    expect(first.url.searchParams.get('award_date')).toBe('2026-03-01');
    expect(first.url.searchParams.get('clientEventId')).toMatch(/^[0-9a-f-]{36}$/);
    expect(requests[1]!.url.search).toBe(first.url.search);
  });

  it('a mistyped date of the PV: the file is not sent; corrected, it goes with that date', async () => {
    const sent: URL[] = [];
    const { user } = renderAt('/a/marches/avis/' + noticeId(1), {
      upload: async (path) => {
        sent.push(new URL(path, 'https://mosaid.test'));
        return { status: 503, body: { code: 'unavailable' } };
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Importer un extrait de PV' }));
    await user.upload(screen.getByLabelText('Extrait de PV (PDF, Word ou HTML)'), new File(['<html>PV</html>'], 'extrait.html', { type: 'text/html' }));
    const day = screen.getByLabelText('Date du PV si absente du fichier');
    await user.type(day, '31/11/2026');
    await user.click(screen.getByRole('button', { name: 'Vérifier le PV' }));
    expect(day).toHaveFocus();
    expect(sent).toHaveLength(0);
    await user.clear(day);
    await user.type(day, '30/11/2026');
    await user.click(screen.getByRole('button', { name: 'Vérifier le PV' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.searchParams.get('award_date')).toBe('2026-11-30');
  });

  it('without tenders.manage (the Checker): no Suivre, the portal link stays', async () => {
    renderAt(`/a/marches/avis/${noticeId(1)}`, { role: 'checker' });
    expect(await screen.findByRole('link', { name: 'Ouvrir sur le portail' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Importer un extrait de PV' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Suivre cet appel d’offres' })).toBeNull();
  });

  it('imported text on the sheet strips HTML tags too (BUG-043)', async () => {
    renderAt(`/a/marches/avis/${noticeId(1)}`);
    const object = await screen.findByText('Aménagement de la place centrale');
    expect(object.closest('dd')!.textContent).not.toContain('<b>');
    expect(object.closest('dd')!.querySelector('b')).toBeNull();
    expect(document.body.textContent).not.toContain('<b>');
  });

  it('an unknown notice: not found, no crash', async () => {
    renderAt(`/a/marches/avis/${noticeId(99)}`, { first: [failure(tendersCreateFromNotice, 404, 'not_found')] });
    await waitFor(() => expect(document.body.textContent).not.toContain('Lu sur le portail'));
  });
});
