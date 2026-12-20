// Marchés › Recommandés (plan 2026-11-19 marches-recommendations §3.5, §4 Web; reshaped "like LinkedIn jobs"): a French
// sentence for every reason code of the contract (built in the web from code + data), the inconnu wording by cause,
// the quick actions by right (nothing that writes without tenders.manage), the feed state in the address, the set-up
// card when there is no profile, the feed (match badge, Nouveau, "n critères sur m"), marches_reco.seen once, the
// split detail ("Pourquoi cet avis vous est recommandé", "Avis similaires"), a phone opening one card, Masquer with an
// optional reason then under Masqués, Suivre then under Suivis, Créer l'appel d'offres, tabs / sort / filters, saved
// searches (Mes alertes) with their new counts, the completeness meter, Profil de recherche (M-MP-91), the notice
// sheet's Recommandation tab, the menu badge, and no date maths in the new files (no `new Date(`).
import { mePermissions, RecoReason, RecoReasonCode } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import '../../../i18n/ns/marches';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS, firstAction } from '../../registry';
import { MARCHES } from '../app';
import { AlertsBadge } from '../alerts-badge';
import { buyerText } from '../logic';
import { tenderCode } from '../events';
import { marchesServer, ROLE_CODES } from '../fixtures';
import { noticesServer } from '../notice-fixtures';
import { alertFixtureId, checkSamples, motsData, RECO_REFS, recoNoticeId, recoServer, SAMPLE_REASONS, type RecoOptions } from '../reco-fixtures';
import {
  addWords,
  alertDraft,
  alertInput,
  completenessText,
  DEFAULT_WEIGHTS,
  draftOf,
  feedOf,
  feedParams,
  footText,
  listInput,
  matchLine,
  matchWord,
  nextParams,
  pointsText,
  profileInput,
  reasonSentence,
  recoButtons,
  regionTerm,
  setAsideShort,
  setupSteps,
  tradeLine,
  type ProfileDraft,
  type Reason,
  type RecoRow,
} from '../reco-logic';

const VIEWS: ViewRenderers = {
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
type Role = keyof typeof ROLE_CODES;
const flat = (s: string | null | undefined) => (s ?? '').replace(/\s/g, ' ');

function renderAt(path: string, opts: { role?: Role; reco?: Omit<RecoOptions, 'codes' | 'ns'>; prepare?: (rs: ReturnType<typeof recoServer>) => void } = {}) {
  const codes = ROLE_CODES[opts.role ?? 'owner'];
  const mp = marchesServer({ codes });
  const ns = noticesServer({ codes, mp });
  const rs = recoServer({ codes, ns, ...opts.reco });
  opts.prepare?.(rs);
  const transport = fixtureTransport([fixture(mePermissions, [...codes]), ...companyServer(), ...rs.entries, ...ns.entries, ...mp.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, rs, mp, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}
const tab = (name: string) => within(screen.getByRole('group', { name: 'Listes d’avis' })).getByRole('button', { name });
const filter = (name: string) => within(screen.getByRole('group', { name: 'Filtres' })).getByRole('button', { name });
const cardRefs = () => screen.queryAllByRole('article').map((a) => a.getAttribute('aria-label'));
const card = (ref: string) => screen.getByRole('article', { name: ref });
const noRawKeys = () => expect(document.body.textContent ?? '').not.toMatch(/marches:|reco\.[a-z]/);
afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-19T10:00:00Z'));
});
afterEach(() => { vi.useRealTimers(); });

describe('reasons -> French sentences (pure)', () => {
  it('every RecoReasonCode of the contract has a sentence and no raw key', () => {
    checkSamples();
    for (const code of RecoReasonCode.options) {
      const r = SAMPLE_REASONS[code];
      expect(r.code).toBe(code);
      const s = reasonSentence(r);
      expect(s.length, code).toBeGreaterThan(10);
      expect(s, code).not.toMatch(/reco\.|\{\{|undefined|null|NaN/);
    }
  });

  it('the sentences carry their data: amounts TTC, words, the class side by side, counts', () => {
    expect(flat(reasonSentence(SAMPLE_REASONS.taille))).toBe('Estimation 1 404 000,00 DH TTC — dans votre taille habituelle (500 000,00 DH à 3 000 000,00 DH TTC).');
    expect(reasonSentence(SAMPLE_REASONS.mots)).toBe('Mots de votre métier dans l’objet : Voirie : voirie, trottoirs. Plusieurs mots d’un même métier.');
    expect(reasonSentence(SAMPLE_REASONS.qualification)).toContain('Classe demandée 3 · la vôtre 3 — même classe.');
    expect(reasonSentence(SAMPLE_REASONS.certificat_expire_avant)).toContain('expire le 01/12/2026, avant la date limite');
    expect(reasonSentence(SAMPLE_REASONS.delai_trop_court)).toBe('Il reste 3 jours (22/11/2026 10:00) : moins que vos 5 jours de préparation.');
    expect(reasonSentence({ ...SAMPLE_REASONS.delai_trop_court, data: { daysLeft: -1, minDays: 5, deadlineLocal: null } } as Reason)).toBe('La date limite est passée.');
    expect(reasonSentence(SAMPLE_REASONS.papiers)).toBe('3 pièces sur 6 valides à la date limite. Manquent : Attestation fiscale.');
    expect(flat(reasonSentence(SAMPLE_REASONS.historique))).toBe('Vous avez gagné 3 sur 10 (même nature, 500 000 à 2 M DH).');
    expect(reasonSentence({ ...SAMPLE_REASONS.charge, data: { sameWeek: 0, maxSameWeek: 2 } } as Reason)).toBe('Aucune autre date limite à 3 jours près.');
    expect(flat(reasonSentence(SAMPLE_REASONS.caution))).toContain('reste 65 000,00 DH sous votre plafond de 200 000,00 DH');
  });

  it('retours: followed / hidden similar notices, inconnu when there is no feedback yet', () => {
    expect(reasonSentence(SAMPLE_REASONS.retours)).toBe('Vous avez suivi des avis similaires (3) — par exemple « Aménagement de la voirie du centre ».');
    const hidden = { ...SAMPLE_REASONS.retours, state: 'contre', data: { liked: 0, hidden: 2, hiddenReasons: ['trop_loin'], example: null } } as Reason;
    expect(reasonSentence(hidden)).toBe('Vous avez masqué des avis similaires (2), motif : Trop loin.');
    expect(reasonSentence({ ...SAMPLE_REASONS.retours, data: { liked: 1, hidden: 0, hiddenReasons: [], example: null } } as Reason)).toBe('Vous avez suivi un avis similaire (1).');
    expect(reasonSentence({ ...SAMPLE_REASONS.retours, state: 'inconnu', points: null, unknownBecause: 'historique', data: { liked: 0, hidden: 0, hiddenReasons: [], example: null } } as Reason)).toBe(
      'Pas encore de retours sur des avis similaires',
    );
  });

  it('inconnu: grey wording by cause (notice, profile, history), never a penalty sentence', () => {
    const un = (r: Reason, because: 'avis' | 'profil' | 'historique') => reasonSentence({ ...r, state: 'inconnu', points: null, unknownBecause: because } as Reason);
    expect(un(SAMPLE_REASONS.taille, 'avis')).toBe('Non lu sur l’avis — à vérifier sur le portail');
    expect(un(SAMPLE_REASONS.zone, 'profil')).toBe('Non défini dans votre profil — à compléter');
    expect(un({ ...SAMPLE_REASONS.historique, data: { segment: null, band: null, won: 1, decided: 3, needed: 5 } } as Reason, 'historique')).toBe('Pas assez de résultats (3 sur 5)');
    expect(pointsText({ ...SAMPLE_REASONS.taille, state: 'inconnu', points: null, unknownBecause: 'avis' } as Reason)).toBeNull();
  });

  it('points "15 / 20" with a French comma; the foot; match words and line; completeness', () => {
    expect(pointsText(SAMPLE_REASONS.mots)).toBe('20 / 20');
    expect(pointsText(SAMPLE_REASONS.papiers)).toBe('2,5 / 5');
    expect(pointsText(SAMPLE_REASONS.hors_taille)).toBeNull();
    expect(footText({ score: 78, confidence: 'moyenne', status: 'classe', unknownCount: 2 })).toBe('Score 78 / 100 · confiance moyenne · 2 critères inconnus');
    expect(footText({ score: null, confidence: null, status: 'profil_incomplet', unknownCount: 6 })).toBe('Pas de score · Profil à compléter · 6 critères inconnus');
    expect([matchWord('tres_bon'), matchWord('a_etudier'), matchWord('faible'), matchWord(null)]).toEqual(['Très bonne correspondance', 'Bonne correspondance', 'Correspondance faible', null]);
    expect(matchLine({ matchCount: 6, criteriaCount: 8 })).toBe('6 critères sur 8 correspondent');
    expect(matchLine({ matchCount: 0, criteriaCount: 0 })).toBeNull();
    expect(completenessText({ completenessPct: 60, nextStep: 'zones' })).toEqual({ label: 'Profil complété à 60\u00a0%', next: 'Prochaine étape : choisissez vos zones' });
    expect(completenessText({ completenessPct: 100, nextStep: null }).next).toBeNull();
  });

  it('quick actions: nothing that writes without canManage; Suivre / Masquer toggle; Créer until a tender exists', () => {
    const base = { followedTenderId: null, reco: { status: 'classe', mark: null } } as unknown as RecoRow;
    const marked = (mark: 'suivi' | 'masque') => ({ ...base, reco: { ...base.reco, mark: { mark, reason: null, note: null, markedAtLocal: '2026-11-19T10:05' } } }) as RecoRow;
    expect(recoButtons(base, true)).toEqual(['follow', 'hide', 'create']);
    expect(recoButtons(base, false)).toEqual([]);
    expect(recoButtons(marked('suivi'), true)).toEqual(['unfollow', 'create']);
    expect(recoButtons(marked('masque'), true)).toEqual(['unhide', 'create']);
    expect(recoButtons(marked('suivi'), false)).toEqual([]);
    expect(recoButtons({ ...base, reco: { ...base.reco, status: 'ecarte_auto' } } as RecoRow, true)).toEqual(['follow', 'create']);
    const tender = { ...base, followedTenderId: '00000000-0000-4000-8000-000000000001', reco: { ...base.reco, status: 'suivi' } } as RecoRow;
    expect(recoButtons(tender, true)).toEqual(['follow', 'hide', 'openTender']);
    expect(recoButtons(tender, false)).toEqual(['openTender']);
  });

  it('the feed state lives in the address (defaults left out) and becomes the list input', () => {
    const a = alertFixtureId(1);
    const s = feedOf(new URLSearchParams(`scope=suivis&sort=date_limite&nat=services,travaux,nope&new=1&week=1&alert=${a}&n=bad`));
    expect(s).toEqual({ scope: 'suivis', sort: 'date_limite', natures: ['travaux', 'services'], newOnly: true, dueWeek: true, alertId: a, aiOnly: false, noticeId: null });
    expect(feedParams(s).toString()).toBe(`scope=suivis&sort=date_limite&nat=travaux%2Cservices&new=1&week=1&alert=${a}`);
    expect(feedParams(feedOf(new URLSearchParams('scope=nope'))).toString()).toBe('');
    expect(listInput(s, 0, 50)).toEqual({ scope: 'suivis', sort: 'date_limite', natures: ['travaux', 'services'], newOnly: true, dueWeek: true, alertId: a, aiOnly: false, offset: 0, limit: 50 });
  });

  it('the page (?p=) survives opening a card or Retour; a new tab, sort, filter or alert goes back to page 1', () => {
    const s = feedOf(new URLSearchParams('sort=recent'));
    const id = recoNoticeId(12);
    expect(nextParams(s, 3, { noticeId: id }).toString()).toBe(`sort=recent&n=${id}&p=3`);
    expect(nextParams({ ...s, noticeId: id }, 3, { noticeId: null }).toString()).toBe('sort=recent&p=3');
    expect(nextParams(s, 3, { scope: 'suivis', noticeId: null }).toString()).toBe('scope=suivis&sort=recent');
    expect(nextParams(s, 3, { sort: 'pertinence' }).toString()).toBe('');
    expect(nextParams(s, 3, { newOnly: true }).toString()).toBe('sort=recent&new=1');
    expect(nextParams(s, 1, { noticeId: id }).toString()).toBe(`sort=recent&n=${id}`);
  });

  it('an alert refused past 20 is said in plain words (too_many)', () => {
    expect(tenderCode(new ApiFailure(409, 'too_many'))).toBe('too_many');
    expect(i18n.t('errors.too_many' as never, { ns: 'marches' })).toBe('20 alertes maximum : supprimez-en une.');
  });

  it('set-up steps use the server suggestions', () => {
    const steps = setupSteps({ natures: ['travaux'], estimateMinCentimes: 50_000_000, estimateMaxCentimes: 300_000_000 });
    expect(steps.map((s) => s.n)).toEqual([1, 2, 3, 4]);
    expect(steps[0]!.hint).toBe('Proposé : Travaux');
    expect(flat(steps[1]!.hint)).toBe('Proposé d’après vos appels d’offres : 500 000,00 DH à 3 000 000,00 DH TTC');
  });

  it('profile draft -> the whole profile to save (retours importance too); errors said; region words', () => {
    const empty = draftOf({ profile: null, terms: [], suggestions: { natures: ['travaux'], estimateMinCentimes: 50_000_000, estimateMaxCentimes: null }, complete: false, completenessPct: 0, nextStep: 'natures', canManage: true, trades: [] });
    expect(empty.natures).toEqual(['travaux']);
    expect(empty.weights).toEqual(DEFAULT_WEIGHTS);
    expect(empty.weights.retours).toBe(1);
    const rsk = regionTerm('rabat_sale_kenitra')!;
    expect(rsk.words).toEqual(['Rabat', 'Salé', 'Skhirate-Témara', 'Kénitra', 'Khémisset', 'Sidi Kacem', 'Sidi Slimane']);
    expect(regionTerm('atlantide')).toBeNull();
    const d: ProfileDraft = { ...empty, estMin: '500 000', estMax: '3 000 000', domaines: [{ label: 'Voirie', words: ['voirie', 'route'], regionCode: null }], exclusion: ['gardiennage'], zones: [rsk] };
    const r = profileInput(d, 3);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.input).toMatchObject({ natures: ['travaux'], estimateMinCentimes: 50_000_000, estimateMaxCentimes: 300_000_000, cautionCeilingCentimes: null, minDays: 5, maxSameWeek: 2, expectedRev: 3 });
    expect(r.input.terms.map((t) => [t.kind, t.label, t.regionCode])).toEqual([
      ['domaine', 'Voirie', null],
      ['exclusion', 'Mots à éviter', null],
      ['zone', 'Rabat-Salé-Kénitra', 'rabat_sale_kenitra'],
    ]);
    const bad = profileInput({ ...d, natures: [], estMin: '9 000 000', minDays: '90', domaines: [{ label: '', words: [], regionCode: null }, { label: 'x', words: ['abc'], regionCode: null }, { label: 'X', words: ['abd'], regionCode: null }] }, 0);
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.errors).toEqual(['natures', 'range', 'minDays', 'label', 'words', 'duplicate']);
  });

  it('alerts: at least one criterion, words 3–60, amounts TTC, min <= max', () => {
    expect(alertInput(alertDraft(null))).toEqual({ ok: false, errors: ['label', 'empty'], refused: [] });
    expect(alertInput({ ...alertDraft(null), label: ' Voirie ', words: 'voirie, ab', natures: ['travaux'] })).toEqual({ ok: false, errors: ['words'], refused: ['ab'] });
    const good = alertInput({ label: 'Voirie', words: 'voirie, trottoir', regionCode: 'oriental', natures: ['travaux'], min: '100 000', max: '2 000 000' });
    expect(good).toEqual({ ok: true, refused: [], fields: { label: 'Voirie', words: ['voirie', 'trottoir'], regionCode: 'oriental', natures: ['travaux'], estimateMinCentimes: 10_000_000, estimateMaxCentimes: 200_000_000 } });
    expect(alertInput({ label: 'X', words: '', regionCode: '', natures: [], min: '5', max: '1' })).toMatchObject({ ok: false, errors: ['range'] });
  });

  it('words: commas split, 3–60 characters, no double whatever the case', () => {
    expect(addWords(['Route'], 'route, chaussée; ab,  trottoir ')).toEqual({ words: ['Route', 'chaussée', 'trottoir'], refused: ['ab'] });
  });

  it('no date maths in the new files (no `new Date(`: dates are the server text)', () => {
    for (const f of ['reco.tsx', 'reco-logic.ts', 'reco-fixtures.ts', 'reco.css', 'alerts-badge.tsx', 'alerts-counter.tsx']) {
      const src = readFileSync(join(process.cwd(), 'src/apps/marches', f), 'utf8');
      expect(src, f).not.toMatch(/new Date\(|Date\.now\(/);
    }
  });
});

describe('test report 2026-11-21 §5: card words and buyer names (pure)', () => {
  it('R4 setAsideShort: each set-aside rule in short words', () => {
    const S = SAMPLE_REASONS;
    expect(setAsideShort({ ...S.delai_trop_court, data: { daysLeft: 2, minDays: 10, deadlineLocal: '2026-11-23T10:00' } } as Reason)).toBe('Délai trop court : 2 jours (vous voulez 10)');
    expect(setAsideShort({ ...S.delai_trop_court, data: { daysLeft: 1, minDays: 10, deadlineLocal: null } } as Reason)).toBe('Délai trop court : 1 jour (vous voulez 10)');
    expect(setAsideShort({ ...S.delai_trop_court, data: { daysLeft: null, minDays: 10, deadlineLocal: null } } as Reason)).toBe('Date limite passée');
    expect(setAsideShort({ ...S.mot_exclu, data: { words: ['nettoyage'] } } as Reason)).toBe('Mot à éviter : nettoyage');
    expect(setAsideShort({ ...S.mot_exclu, data: { words: ['nettoyage', 'gardiennage'] } } as Reason)).toBe('Mots à éviter : nettoyage, gardiennage');
    expect(setAsideShort(S.nature_hors_profil)).toBe('Nature hors profil : Services');
    expect(flat(setAsideShort(S.hors_taille))).toBe('Hors de votre taille : 30 000 000,00 DH TTC');
    expect(setAsideShort(S.avis_illisible)).toBe('Avis illisible');
    // a criterion reason (never a set-aside) falls back to its sentence
    expect(setAsideShort(S.mots)).toBe(reasonSentence(S.mots));
  });

  it('R2 tradeLine: the words per family with the sign of the mots reason; matchedWords when mots is not shown; nothing without a word', () => {
    const S = SAMPLE_REASONS;
    const mots = (matches: { family: string; words: string[] }[], state: 'pour' | 'contre' | 'a_verifier' = 'pour') => ({ ...S.mots, state, data: motsData(matches, matches.length ? 'plusieurs_mots' : null) }) as Reason;
    const t = (topReasons: Reason[], matchedWords: string[] = []) => tradeLine({ topReasons, matchedWords });
    expect(t([S.zone, mots([{ family: 'Bâtiment', words: ['construction', 'extension'] }])])).toBe('✓ Bâtiment : construction, extension');
    expect(t([mots([{ family: 'Bâtiment', words: ['construction'] }, { family: 'Voirie', words: ['voirie'] }])])).toBe('✓ Bâtiment : construction · Voirie : voirie');
    expect(t([mots([{ family: 'Bâtiment', words: ['extension'] }], 'a_verifier')])).toBe('? Bâtiment : extension');
    // an older server without matches: the flat lists
    expect(t([{ ...S.mots, data: { ...motsData([], null), families: ['Voirie'], words: ['voirie'] } } as Reason])).toBe('✓ Voirie : voirie');
    expect(t([mots([], 'contre')])).toBeNull();
    expect(t([{ ...mots([{ family: 'Voirie', words: ['voirie'] }]), state: 'inconnu', points: null, unknownBecause: 'profil' } as Reason])).toBeNull();
    // mots not among the three reasons shown: the row's matchedWords
    expect(t([S.zone, S.taille], ['voirie', 'chaussée'])).toBe('Mots du métier : voirie, chaussée');
    expect(t([S.zone, S.taille])).toBeNull();
    expect(t([])).toBeNull();
  });

  it('0505 mots sentence: words per family, why they count, the tier cap; qualification class same / different', () => {
    const S = SAMPLE_REASONS;
    const m = (data: ReturnType<typeof motsData>, points = 20, state: Reason['state'] = 'pour') => reasonSentence({ ...S.mots, state, points, data } as Reason);
    expect(reasonSentence(S.mots)).toBe('Mots de votre métier dans l’objet : Voirie : voirie, trottoirs. Plusieurs mots d’un même métier.');
    expect(m(motsData([{ family: 'Bâtiment', words: ['construction'] }], 'domaines_portail'))).toBe('Mots de votre métier dans l’objet : Bâtiment : construction. Le métier figure aussi dans les domaines d’activité du portail.');
    expect(m(motsData([{ family: 'Espaces verts', words: ['espace vert'] }], 'expression'))).toContain('Expression complète trouvée.');
    expect(m(motsData([{ family: 'Bâtiment', words: ['extension'] }], 'seul_mot', [], 'a_etudier'), 10, 'a_verifier')).toBe(
      'Mots de votre métier dans l’objet : Bâtiment : extension. Un seul mot — compté à moitié. Classement plafonné à « Bonne correspondance » : un seul mot métier.',
    );
    expect(m(motsData([{ family: 'Bâtiment', words: ['extension'] }], 'contexte', ['licence'], 'a_etudier'), 0, 'contre')).toBe(
      'Mots de votre métier dans l’objet : Bâtiment : extension. Mot de contexte : licence — non compté. Classement plafonné à « Bonne correspondance » : mot de contexte.',
    );
    expect(m(motsData([{ family: 'Bâtiment', words: ['extension', 'construction'] }], 'contexte', ['licence', 'logiciel']), 10, 'a_verifier')).toContain('Mots de contexte : licence, logiciel — comptés à moitié.');
    expect(m(motsData([], null, [], 'faible'), 0, 'contre')).toBe('Aucun mot de vos domaines dans l’objet. Classement plafonné à « Correspondance faible » : aucun mot de votre métier.');
    // the class: same or different, never higher / lower
    const q = (askedClass: string | null, ourClass: string | null, classSame: boolean | null) => reasonSentence({ ...S.qualification, data: { ...(S.qualification.data as object), askedClass, ourClass, classSame } } as Reason);
    expect(q('4', '4', true)).toContain('Classe demandée 4 · la vôtre 4 — même classe.');
    expect(q('5', '3', false)).toContain('Classe demandée 5 · la vôtre 3 — classe différente, à vérifier.');
    expect(q(null, '3', null)).toContain('Demandée : « Secteur A, qualification A2, classe 3 » · la vôtre : classe 3 — à vérifier.');
    for (const s of [q('4', '4', true), q('5', '3', false)]) expect(s).not.toMatch(/supérieure|inférieure/);
    // every support × cap of the contract has words (no raw key, no empty placeholder)
    // (a Record over the contract's types: a new support or tier value fails the typecheck until listed here)
    type MotsData = Extract<Reason, { code: 'mots' }>['data'];
    const SUPPORTS: Record<NonNullable<MotsData['support']>, true> = { domaines_portail: true, plusieurs_mots: true, expression: true, seul_mot: true, contexte: true, ia_metier: true };
    const CAPS: Record<NonNullable<MotsData['capsTier']>, true> = { a_etudier: true, faible: true };
    for (const support of [...(Object.keys(SUPPORTS) as MotsData['support'][]), null])
      for (const capsTier of [...(Object.keys(CAPS) as MotsData['capsTier'][]), null])
        for (const points of [0, 10]) {
          const data = motsData(support ? [{ family: 'Bâtiment', words: ['extension'] }] : [], support, support === 'contexte' ? ['licence'] : [], capsTier);
          expect(RecoReason.safeParse({ ...S.mots, points, data }).success).toBe(true);
          expect(m(data, points), `${support} ${capsTier}`).not.toMatch(/reco\.|\{\{|undefined|null|NaN/);
        }
  });

  it('R5 buyerText: the readable part of the portal form "CODE / SUB - NAME"; a display field wins; other text as it is', () => {
    expect(buyerText({ buyerName: 'MENESFC / DPMENSS - DIRECTION PROVINCIALE DE SIDI SLIMANE' })).toBe('DIRECTION PROVINCIALE DE SIDI SLIMANE');
    expect(buyerText({ buyerName: 'M6 / SRMFM - SOCIETE REGIONALE MULTISERVICES FES-MEKNES' })).toBe('SOCIETE REGIONALE MULTISERVICES FES-MEKNES');
    expect(buyerText({ buyerName: 'ONEE / ONEE-BE - ONEE Branche Eau' })).toBe('ONEE Branche Eau');
    expect(buyerText({ buyerName: 'A / B / C - Nom - avec tiret' })).toBe('Nom - avec tiret');
    // not the portal form: kept whole
    expect(buyerText({ buyerName: 'Commune de Rabat' })).toBe('Commune de Rabat');
    expect(buyerText({ buyerName: 'ONEE - Branche Eau' })).toBe('ONEE - Branche Eau');
    expect(buyerText({ buyerName: 'Commune / Rabat' })).toBe('Commune / Rabat');
    expect(buyerText({ buyerName: null })).toBeNull();
    // the server's own display name, when it sends one
    expect(buyerText({ buyerName: 'MENESFC / DPMENSS - DIRECTION', buyerDisplayName: 'Direction provinciale de Sidi Slimane' })).toBe('Direction provinciale de Sidi Slimane');
    expect(buyerText({ buyerName: 'Commune de Rabat', buyerDisplayName: '  ' })).toBe('Commune de Rabat');
    expect(buyerText({ buyerName: null, buyerDisplayName: null })).toBeNull();
  });
});

describe('M-MP-07 Recommandés pour vous', () => {
  it('R7: Recommandés (with its alerts badge) and Avis publiés are top-level menu entries; the board stays the opening screen', () => {
    expect(MARCHES.menu.slice(0, 3).map((n) => [n.id, n.action ?? null, n.children ?? null])).toEqual([
      ['appels-offres', 'appels-offres', null],
      ['recommandes', 'recommandes', null],
      ['avis', 'avis', null],
    ]);
    expect(MARCHES.menu[1]!.badge).toBe(AlertsBadge);
    expect(MARCHES.menu.some((n) => n.id === 'ao-menu')).toBe(false);
    expect(firstAction(MARCHES, new Set(ROLE_CODES.owner))).toBe('appels-offres');
    expect(MARCHES.actions.recommandes!.needs).toEqual([]);
  });

  it('the menu badge: new matches of the saved searches next to Recommandés', async () => {
    renderAt('/a/marches/recommandes');
    await screen.findByRole('article', { name: RECO_REFS.top });
    const nav = screen.getByRole('navigation', { name: 'Applications' });
    expect(within(nav).getByRole('link', { name: 'Avis publiés' })).toHaveAttribute('href', '/a/marches/avis');
    const entry = within(nav).getByRole('link', { name: /^Recommandés/ });
    expect(entry).toHaveAttribute('href', '/a/marches/recommandes');
    expect(await within(entry).findByRole('status', { name: '1 nouvel avis dans vos alertes' })).toHaveTextContent('1');
  });

  it('no profile: the 4-step set-up card with the suggestions and a link to the profile', async () => {
    renderAt('/a/marches/recommandes', { reco: { noProfile: true } });
    const setup = await screen.findByRole('region', { name: 'Configurez votre profil de recherche' });
    expect(within(setup).getAllByRole('listitem')).toHaveLength(4);
    expect(within(setup).getByText('Proposé : Travaux')).toBeInTheDocument();
    // 2026-12-18 info sweep: what the ranking is opens from the "i" of the card's title
    const why = within(setup).getByText(/Mosaid classe les avis publiés pour votre entreprise/);
    expect(why).not.toBeVisible();
    await userEvent.setup().click(within(setup).getByRole('button', { name: 'Information : Configurez votre profil de recherche' }));
    expect(why).toBeVisible();
    expect(within(setup).getByRole('link', { name: 'Configurer mon profil' })).toHaveAttribute('href', '/a/marches/configuration');
    expect(screen.queryByRole('article')).toBeNull();
    noRawKeys();
  });

  it('no profile and no tenders.manage: the card asks a manager, no link', async () => {
    renderAt('/a/marches/recommandes', { role: 'checker', reco: { noProfile: true } });
    const setup = await screen.findByRole('region', { name: 'Configurez votre profil de recherche' });
    expect(within(setup).queryByRole('link')).toBeNull();
    expect(within(setup).getByText(/Demandez à un responsable/)).toBeInTheDocument();
  });

  it('the feed: cards by pertinence, match badge, Nouveau, "n critères sur m", TTC amounts; seen called once; completeness', async () => {
    const { calls } = renderAt('/a/marches/recommandes');
    const first = await screen.findByRole('article', { name: RECO_REFS.top });
    // 0505: Pour vous = très bon and à étudier only (the weak notice stays in Avis publiés)
    expect(cardRefs()).toEqual([RECO_REFS.top, RECO_REFS.second, RECO_REFS.third, RECO_REFS.fourth]);
    expect(within(first).getByText('Très bonne correspondance')).toHaveAttribute('data-tone', 'green');
    expect(within(first).getByText('Nouveau')).toBeInTheDocument();
    expect(within(first).getByText('7 critères sur 8 correspondent')).toBeInTheDocument();
    expect(within(first).getByText('Commune de Rabat')).toBeInTheDocument();
    expect(within(first).getByText('Dans 13 jours')).toBeInTheDocument();
    expect(flat(first.textContent)).toContain('1 404 000,00 DH TTC');
    expect(within(card(RECO_REFS.second)).getByText('Bonne correspondance')).toHaveAttribute('data-tone', 'orange');
    expect(within(card(RECO_REFS.third)).queryByText('Nouveau')).toBeNull();
    // R2: the trade words that matched, per family, on the card; matchedWords when mots is not among the reasons shown
    expect(within(first).getByText('✓ Voirie : voirie, trottoirs')).toHaveAttribute('title', 'Mots de votre métier trouvés dans l’objet');
    expect(within(card(RECO_REFS.second)).getByText('✓ Espaces verts : espace vert, éclairage public')).toBeInTheDocument();
    expect(within(card(RECO_REFS.fourth)).getByText('Mots du métier : voirie')).toBeInTheDocument();
    expect(within(within(first).getByRole('group', { name: `Actions sur ${RECO_REFS.top}` })).getAllByRole('button').map((b) => b.textContent)).toEqual(['Suivre', 'Masquer', 'Créer l’appel d’offres']);
    expect(tab('Pour vous')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('region', { name: 'Profil complété à 90\u00a0%' })).toHaveTextContent('Prochaine étape : ajoutez vos qualifications');
    await waitFor(() => expect(calls('marches_reco.seen')).toHaveLength(1));
    noRawKeys();
  });

  it('desktop: the detail of the first card beside the list, "Pourquoi cet avis vous est recommandé" and "Avis similaires"', async () => {
    const { user, router } = renderAt('/a/marches/recommandes');
    const why = await screen.findByRole('region', { name: 'Pourquoi cet avis vous est recommandé' });
    expect(card(RECO_REFS.top)).toHaveAttribute('aria-current', 'true');
    const detail = screen.getByRole('region', { name: RECO_REFS.top });
    expect(within(detail).getByText('7 critères sur 8 correspondent')).toBeInTheDocument();
    expect(within(detail).getByText('Nouveau')).toBeInTheDocument();
    await within(why).findByText('Score 92 / 100 · confiance élevée · 1 critère inconnu');
    const rows = why.querySelectorAll('.o-mp-reco__row');
    expect(rows).toHaveLength(9);
    expect(rows[0]).toHaveAttribute('data-state', 'pour');
    expect(flat(rows[3]!.textContent)).toContain('15 / 15');
    expect(rows[7]).toHaveAttribute('data-state', 'inconnu');
    expect(rows[7]!.textContent).toContain('Pas assez de résultats (3 sur 5)');
    expect(rows[8]!.textContent).toContain('Vous avez suivi des avis similaires (3)');
    // D42: the sentence opens on tap; a criterion against is already open
    for (const row of rows) {
      expect(row.querySelector('details')!.open).toBe(['contre', 'a_verifier'].includes(row.getAttribute('data-state')!));
    }
    await user.click(rows[0]!.querySelector('summary')!);
    expect(rows[0]!.querySelector('details')!.open).toBe(true);
    expect(within(why).getByText('Indication calculée par Mosaid. La décision reste la vôtre.')).toBeInTheDocument();
    const similar = screen.getByRole('region', { name: 'Avis similaires' });
    const item = await within(similar).findByRole('button', { name: `Voir le détail de ${RECO_REFS.fourth}` });
    expect(item).toHaveTextContent('Mots en commun : refection, voirie');
    await user.click(item);
    await waitFor(() => expect(router.state.location.search).toBe(`?n=${recoNoticeId(18)}`));
    expect(await screen.findByRole('heading', { name: 'Réfection de la voirie du centre de Salé' })).toBeInTheDocument();
    expect(card(RECO_REFS.fourth)).toHaveAttribute('aria-current', 'true');
    const other = screen.getByRole('region', { name: RECO_REFS.fourth });
    expect(within(other).queryByText('Nouveau')).toBeNull();
    expect(within(other).getByText('3 critères sur 7 correspondent')).toBeInTheDocument();
    noRawKeys();
  });

  it('phone: the list alone; tapping a card opens its detail with "Retour à la liste"', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));
    const { user } = renderAt('/a/marches/recommandes');
    await screen.findByRole('article', { name: RECO_REFS.top });
    expect(screen.queryByRole('region', { name: 'Pourquoi cet avis vous est recommandé' })).toBeNull();
    await user.click(screen.getByRole('button', { name: `Voir le détail de ${RECO_REFS.second}` }));
    expect(await screen.findByRole('region', { name: 'Pourquoi cet avis vous est recommandé' })).toBeInTheDocument();
    expect(screen.queryByRole('article')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Retour à la liste' }));
    expect(await screen.findByRole('article', { name: RECO_REFS.second })).toBeInTheDocument();
  });

  it('without tenders.manage: no Suivre, Masquer or Créer anywhere', async () => {
    renderAt('/a/marches/recommandes', { role: 'checker' });
    await screen.findByRole('article', { name: RECO_REFS.top });
    await screen.findByRole('region', { name: 'Pourquoi cet avis vous est recommandé' });
    expect(screen.queryByRole('button', { name: 'Suivre' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Masquer' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Créer l’appel d’offres' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Modifier mon profil' })).toBeNull();
  });

  it('Masquer (reason optional) moves it under Masqués; "Afficher à nouveau" brings it back', async () => {
    const { user, calls } = renderAt('/a/marches/recommandes');
    await user.click(within(await screen.findByRole('article', { name: RECO_REFS.second })).getByRole('button', { name: 'Masquer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Masquer cet avis ?' });
    // 2026-12-18 info sweep: the consequence stays written, what the reason is used for is behind the "i"
    expect(within(dialog).getByText('L’avis passe sous « Masqués ».')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Information : Motif (facultatif)' }));
    expect(within(dialog).getByText('Mosaid tient compte du motif pour les avis similaires.')).toBeVisible();
    await user.selectOptions(within(dialog).getByLabelText('Motif (facultatif)'), 'trop_loin');
    await user.click(within(dialog).getByRole('button', { name: 'Masquer' }));
    await waitFor(() => expect(cardRefs()).not.toContain(RECO_REFS.second));
    expect(calls('marches_reco.mark')[0]!.input).toEqual({ noticeId: recoNoticeId(12), mark: 'masque', reason: 'trop_loin', note: null });
    await user.click(tab('Masqués'));
    const hidden = await screen.findByRole('article', { name: RECO_REFS.second });
    expect(flat(hidden.textContent)).toContain('Masqué le 19/11/2026 10:05 · Trop loin');
    await user.click(within(hidden).getByRole('button', { name: 'Afficher à nouveau' }));
    expect(await screen.findByText('Aucun avis masqué.')).toBeInTheDocument();
    expect(calls('marches_reco.unmark')[0]!.input).toEqual({ noticeId: recoNoticeId(12) });
  });

  it('Masquer without a reason sends none', async () => {
    const { user, calls } = renderAt('/a/marches/recommandes');
    await user.click(within(await screen.findByRole('article', { name: RECO_REFS.third })).getByRole('button', { name: 'Masquer' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Masquer' }));
    await waitFor(() => expect(calls('marches_reco.mark')).toHaveLength(1));
    expect(calls('marches_reco.mark')[0]!.input).toMatchObject({ mark: 'masque', reason: null });
  });

  it('Suivre puts it under Suivis ("Ne plus suivre" undoes it); Créer l’appel d’offres opens the new tender', async () => {
    const { user, calls, router } = renderAt('/a/marches/recommandes');
    await user.click(within(await screen.findByRole('article', { name: RECO_REFS.third })).getByRole('button', { name: 'Suivre' }));
    await waitFor(() => expect(cardRefs()).not.toContain(RECO_REFS.third));
    expect(calls('marches_reco.mark')[0]!.input).toEqual({ noticeId: recoNoticeId(13), mark: 'suivi', reason: null, note: null });
    await user.click(tab('Suivis'));
    const followed = await screen.findByRole('article', { name: RECO_REFS.third });
    const unfollow = within(followed).getByRole('button', { name: 'Ne plus suivre' });
    expect(unfollow).not.toHaveAttribute('aria-pressed');
    expect(unfollow).toHaveClass('o-mp-reco__following');
    await user.click(tab('Pour vous'));
    const first = await screen.findByRole('article', { name: RECO_REFS.top });
    await user.click(within(first).getByRole('button', { name: 'Créer l’appel d’offres' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/marches\/appels-offres\/[0-9a-f-]{36}$/));
    expect(calls('tenders.create_from_notice')[0]!.input).toMatchObject({ noticeId: recoNoticeId(11), nature: null });
  });

  it('sort and filters go to marches_reco.list; Écartés lists the automatic set-asides with their rule', async () => {
    const { user, calls } = renderAt('/a/marches/recommandes');
    await screen.findByRole('article', { name: RECO_REFS.top });
    await user.selectOptions(screen.getByLabelText('Trier par'), 'date_limite');
    await waitFor(() => expect(cardRefs()).toEqual([RECO_REFS.third, RECO_REFS.top, RECO_REFS.second, RECO_REFS.fourth]));
    await user.click(filter('Nouveaux'));
    await waitFor(() => expect(cardRefs()).toEqual([RECO_REFS.top, RECO_REFS.second]));
    await user.click(filter('Nouveaux'));
    await user.click(filter('Cette semaine'));
    await waitFor(() => expect(cardRefs()).toEqual([RECO_REFS.third]));
    await user.click(filter('Services'));
    expect(await screen.findByText('Aucun avis avec ces filtres.')).toBeInTheDocument();
    expect(calls('marches_reco.list').at(-1)!.input).toMatchObject({ scope: 'pour_vous', sort: 'date_limite', natures: ['services'], newOnly: false, dueWeek: true, alertId: null });
    await user.click(filter('Services'));
    await user.click(filter('Cette semaine'));
    await user.click(tab('Écartés'));
    const auto = await screen.findByRole('article', { name: 'AO 77/2026' });
    // R4: the rule in short words on the card, the whole sentence as its title (and in the detail)
    const why = auto.querySelector('.o-mp-reco__card-aside')!;
    expect(why).toHaveTextContent('✗ Nature hors profil : Services');
    expect(why.getAttribute('title')).toBe('Nature « Services » : hors des natures de votre profil.');
    expect(auto.querySelector('.o-mp-reco__card-trade')).toBeNull();
    expect(screen.getByRole('article', { name: 'AO 81/2026' })).toHaveTextContent('✗ Délai trop court : 3 jours (vous voulez 5)');
    // R5: the portal buyer code is not shown, only the readable name
    const onee = screen.getByRole('article', { name: 'AO 80/2026' });
    expect(onee).toHaveTextContent('ONEE Branche Eau');
    expect(onee).not.toHaveTextContent('ONEE / ONEE-BE');
  });

  it('Mes alertes: the count of new matches, opening one filters the feed (alert_open), a new alert is saved, one deleted', async () => {
    const { user, calls } = renderAt('/a/marches/recommandes');
    const block = await screen.findByRole('region', { name: 'Mes alertes' });
    const open = await within(block).findByRole('button', { name: 'Ouvrir l’alerte Voirie Rabat-Salé' });
    expect(open).toHaveTextContent('2 avis');
    expect(open).toHaveTextContent('1 nouveau');
    await user.click(open);
    await waitFor(() => expect(cardRefs()).toEqual([RECO_REFS.top, RECO_REFS.fourth]));
    expect(calls('marches_reco.alert_open')[0]!.input).toEqual({ alertId: alertFixtureId(1) });
    expect(calls('marches_reco.list').at(-1)!.input).toMatchObject({ alertId: alertFixtureId(1) });
    expect(await screen.findByText('Alerte : Voirie Rabat-Salé')).toBeInTheDocument();
    await waitFor(() => expect(within(block).getByRole('button', { name: 'Ouvrir l’alerte Voirie Rabat-Salé' })).not.toHaveTextContent('nouveau'));
    await user.click(screen.getByRole('button', { name: 'Voir tous les avis' }));
    await waitFor(() => expect(cardRefs()).toHaveLength(4));
    // a new alert
    await user.click(within(block).getByRole('button', { name: 'Créer une alerte' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouvelle alerte' });
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer l’alerte' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Choisissez au moins un critère');
    await user.type(within(dialog).getByLabelText('Nom de l’alerte'), 'Espaces verts');
    await user.type(within(dialog).getByLabelText('Mots (séparés par des virgules)'), 'espace vert, éclairage');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Travaux' }));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer l’alerte' }));
    const created = await within(block).findByRole('button', { name: 'Ouvrir l’alerte Espaces verts' });
    expect(created).toHaveTextContent('1 avis');
    expect(created).toHaveTextContent('1 nouveau');
    expect((calls('marches_reco.alert_save')[0]!.input as { fields: unknown }).fields).toEqual({ label: 'Espaces verts', words: ['espace vert', 'éclairage'], regionCode: null, natures: ['travaux'], estimateMinCentimes: null, estimateMaxCentimes: null });
    await user.click(within(block).getByRole('button', { name: 'Options pour Espaces verts' }));
    await user.click(within(block).getByRole('menuitem', { name: 'Supprimer l’alerte Espaces verts' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Supprimer cette alerte ?' })).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(within(block).queryByRole('button', { name: 'Ouvrir l’alerte Espaces verts' })).toBeNull());
    noRawKeys();
  });
});

describe('M-MP-08 in the notice sheet', () => {
  it('the tab "Recommandation" shows the match and the reasons of the notice opened', async () => {
    const { user } = renderAt(`/a/marches/avis/${recoNoticeId(12)}`);
    await user.click(await screen.findByRole('tab', { name: 'Recommandation' }));
    expect(await screen.findByText('Score 70 / 100 · confiance élevée · 3 critères inconnus')).toBeInTheDocument();
    expect(screen.getByText('Bonne correspondance')).toBeInTheDocument();
    expect(screen.getAllByText('Non lu sur l’avis — à vérifier sur le portail').length).toBeGreaterThan(0);
    noRawKeys();
  });
  it('R5: the notice sheet shows the readable buyer, not the portal code', async () => {
    renderAt(`/a/marches/avis/${recoNoticeId(15)}`);
    expect(await screen.findAllByText('ONEE Branche Eau')).not.toHaveLength(0);
    expect(document.body.textContent).not.toContain('ONEE / ONEE-BE');
  });
});

describe('M-MP-91 Profil de recherche', () => {
  it('no profile: the suggestions pre-filled; a region adds its words; the whole profile saved with rev 0', async () => {
    const { user, calls, rs } = renderAt('/a/marches/configuration', { reco: { noProfile: true } });
    const section = await screen.findByRole('region', { name: 'Profil de recherche' });
    expect(await within(section).findByText(/Valeurs proposées/)).toBeInTheDocument();
    expect(within(section).getByRole('checkbox', { name: 'Travaux' })).toBeChecked();
    expect(flat((within(section).getByLabelText('Minimum (DH)') as HTMLInputElement).value)).toBe('500 000,00');
    expect(within(section).getByRole('rowheader', { name: 'Vos retours' })).toBeInTheDocument();
    await user.click(within(section).getByRole('button', { name: 'Ajouter un domaine' }));
    await user.type(within(section).getByLabelText('Nom du domaine'), 'Voirie');
    await user.type(within(section).getByLabelText('Ajouter des mots à Voirie (séparés par des virgules)'), 'voirie, route, ab{Enter}');
    expect(within(section).getByRole('alert')).toHaveTextContent('Mot refusé (3 à 60 lettres) : ab');
    await user.selectOptions(within(section).getByLabelText('Région'), 'casablanca_settat');
    await user.click(within(section).getByRole('button', { name: 'Ajouter la région' }));
    expect(within(within(section).getByRole('list', { name: 'Casablanca-Settat' })).getByText('Mohammedia')).toBeInTheDocument();
    await user.click(within(section).getByRole('button', { name: 'Retirer Mohammedia' }));
    // R8: every nature checkbox and weight radio has its own name
    for (const n of ['Travaux', 'Fournitures', 'Services']) expect(within(section).getByRole('checkbox', { name: n })).toHaveAttribute('aria-label', n);
    await user.click(within(section).getByRole('radio', { name: 'Métier : Important' }));
    await user.click(within(section).getByRole('radio', { name: 'Vos retours : Ignorer' }));
    await user.click(within(section).getByRole('button', { name: 'Enregistrer le profil' }));
    await waitFor(() => expect(calls('marches_reco.profile_save')).toHaveLength(1));
    const sent = calls('marches_reco.profile_save')[0]!.input as { expectedRev: number; terms: { kind: string; label: string; words: string[] }[]; weights: Record<string, number> };
    expect(sent.expectedRev).toBe(0);
    expect(sent.weights.mots).toBe(2);
    expect(sent.weights.retours).toBe(0);
    expect(sent.terms[0]).toMatchObject({ kind: 'domaine', label: 'Voirie', words: ['voirie', 'route'] });
    expect(sent.terms[1]!.label).toBe('Casablanca-Settat');
    expect(sent.terms[1]!.words).not.toContain('Mohammedia');
    await waitFor(() => expect(rs.profile()?.rev).toBe(1));
    noRawKeys();
  });

  it('409 stale: "Le profil a changé — rechargez", the draft kept, Recharger reads it again', async () => {
    const { user, calls } = renderAt('/a/marches/configuration', { reco: { staleOnce: true } });
    const section = await screen.findByRole('region', { name: 'Profil de recherche' });
    const days = await within(section).findByLabelText('Préparation (jours)');
    await user.clear(days);
    await user.type(days, '7');
    await user.click(within(section).getByRole('button', { name: 'Enregistrer le profil' }));
    expect(await within(section).findByText('Le profil a été modifié : rechargez la page.')).toBeInTheDocument();
    expect((within(section).getByLabelText('Préparation (jours)') as HTMLInputElement).value).toBe('7');
    expect((calls('marches_reco.profile_save')[0]!.input as { expectedRev: number }).expectedRev).toBe(3);
    await user.click(within(section).getByRole('button', { name: 'Recharger' }));
    await waitFor(() => expect((within(section).getByLabelText('Préparation (jours)') as HTMLInputElement).value).toBe('5'));
    expect(within(section).queryByText('Le profil a été modifié : rechargez la page.')).toBeNull();
  });

  it('strips portal HTML tags from recommended notice cards and detail headings (BUG-043)', async () => {
    const { user } = renderAt('/a/marches/recommandes', {
      prepare: (rs) => {
        const target = rs.ns.notices.find((n) => n.reference === RECO_REFS.top)!;
        target.object = 'Travaux <br>de <b>voirie</b> < 50 000 DH';
      },
    });
    const c = await screen.findByRole('article', { name: RECO_REFS.top });
    expect(c.textContent).toContain('Travaux de voirie < 50 000 DH');
    expect(c.textContent).not.toContain('<b>');
    await user.click(within(c).getByRole('button', { name: new RegExp(RECO_REFS.top) }));
    const detail = await screen.findByRole('heading', { level: 2, name: 'Travaux de voirie < 50 000 DH' });
    expect(detail).toBeInTheDocument();
  });
});
