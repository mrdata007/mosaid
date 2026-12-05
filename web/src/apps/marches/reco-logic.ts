// Marchés › Recommandés (plan 2026-11-19 marches-recommendations §3.5: M-MP-07, M-MP-08, M-MP-91): the pure part.
// The server sends reasons as codes + data; the French sentence is built here from the catalogue (marches:reco.*), so
// another language costs nothing. Every number is the server's (score, points, daysLeft, …Local text): nothing is
// computed from a clock in this file. Amounts are TTC (Q4), said so on screen.
import {
  RECO_REGIONS,
  TRADES,
  type TradeCode,
  RecoCriterion,
  type marchesRecoAlertSave,
  type marchesRecoAlertsList,
  type marchesRecoGet,
  type marchesRecoList,
  type marchesRecoProfileGet,
  type marchesRecoProfileSave,
  type OpInput,
  type OpOutput,
  type RecoReason,
} from '@erp/contract';
import { formatMoney, formatNumber2 } from '../../i18n/format';
import { dateText, parseMoney, normalizeNumberText } from '../../views/form/parse';
import { localText } from './logic';
import { mt } from './ui';

export type Criterion = (typeof RecoCriterion.options)[number];
export const CRITERIA: readonly Criterion[] = RecoCriterion.options;
export type ProfileGet = OpOutput<typeof marchesRecoProfileGet>;
export type ProfileInput = OpInput<typeof marchesRecoProfileSave>;
export type RecoRow = OpOutput<typeof marchesRecoList>['rows'][number];
export type RecoDetail = OpOutput<typeof marchesRecoGet>['reco'];
export type Reason = RecoReason;
export type ListInput = OpInput<typeof marchesRecoList>;
export type Alert = OpOutput<typeof marchesRecoAlertsList>['alerts'][number];
export type AlertFields = OpInput<typeof marchesRecoAlertSave>['fields'];
/** The tabs of the feed (the API's scope semaine is the Accueil digest's, not a tab). */
export type Scope = 'pour_vous' | 'suivis' | 'masques' | 'ecartes';
export type Sort = 'pertinence' | 'date_limite' | 'recent';
export type Nature = 'travaux' | 'fournitures' | 'services';
export type Weight = 0 | 1 | 2;
export const NATURES: readonly Nature[] = ['travaux', 'fournitures', 'services'];
export const WEIGHTS: readonly Weight[] = [0, 1, 2];
export const RECO_BASE = '/a/marches/recommandes';
export const PROFILE_URL = '/a/marches/configuration';

/** The tabs, "Pour vous" first (the default). */
export const SCOPES: readonly Scope[] = ['pour_vous', 'suivis', 'masques', 'ecartes'];
export const SORTS: readonly Sort[] = ['pertinence', 'date_limite', 'recent'];

/** The feed's state, all in the address (?scope=…&sort=…&nat=travaux,services&new=1&week=1&alert=…&n=…). */
export interface FeedState {
  scope: Scope;
  sort: Sort;
  natures: Nature[];
  newOnly: boolean;
  dueWeek: boolean;
  alertId: string | null;
  /** Tender agent V1: "Lu par l'IA" (only while the company's switch is on; ?ia=1). */
  aiOnly: boolean;
  /** The notice open in the detail (split view right side; on a phone, the detail screen). */
  noticeId: string | null;
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function feedOf(p: URLSearchParams): FeedState {
  const pick = <T extends string>(xs: readonly T[], v: string | null, d: T): T => ((xs as readonly string[]).includes(v ?? '') ? (v as T) : d);
  const id = (v: string | null) => (v && ID.test(v) ? v : null);
  return {
    scope: pick(SCOPES, p.get('scope'), 'pour_vous'),
    sort: pick(SORTS, p.get('sort'), 'pertinence'),
    natures: NATURES.filter((n) => (p.get('nat') ?? '').split(',').includes(n)),
    newOnly: p.get('new') === '1',
    dueWeek: p.get('week') === '1',
    alertId: id(p.get('alert')),
    aiOnly: p.get('ia') === '1',
    noticeId: id(p.get('n')),
  };
}

/** The address of a feed state (defaults left out). */
export function feedParams(s: FeedState): URLSearchParams {
  const p = new URLSearchParams();
  if (s.scope !== 'pour_vous') p.set('scope', s.scope);
  if (s.sort !== 'pertinence') p.set('sort', s.sort);
  if (s.natures.length) p.set('nat', s.natures.join(','));
  if (s.newOnly) p.set('new', '1');
  if (s.dueWeek) p.set('week', '1');
  if (s.alertId) p.set('alert', s.alertId);
  if (s.aiOnly) p.set('ia', '1');
  if (s.noticeId) p.set('n', s.noticeId);
  return p;
}

/**
 * The address after a change: the page (?p=) is kept when only the open notice changes (opening a card, the phone's
 * Retour), and goes back to 1 when the list itself changes (tab, sort, filters, alert).
 */
export function nextParams(s: FeedState, page: number, patch: Partial<FeedState>): URLSearchParams {
  const p = feedParams({ ...s, ...patch });
  const listSame = Object.keys(patch).every((k) => k === 'noticeId');
  if (listSame && page > 1) p.set('p', String(page));
  return p;
}

/** marches_reco.list input of a feed state (one page). */
export function listInput(s: FeedState, offset: number, limit: number): ListInput {
  return { scope: s.scope, sort: s.sort, natures: s.natures, newOnly: s.newOnly, dueWeek: s.dueWeek, alertId: s.alertId, aiOnly: s.aiOnly, offset, limit };
}

export const filtered = (s: FeedState) => s.natures.length > 0 || s.newOnly || s.dueWeek || s.alertId !== null || s.aiOnly;

/** "Gros œuvre (lot 2), Voirie": the AI trades of an ia_metier reason, the lot named (tender agent V1). */
export function aiTradesText(ts: readonly { code: string; lotNo: number | null }[]): string {
  return ts.map((t) => (t.lotNo === null ? mt(`noticeAi.trade.${t.code}`) : mt('noticeAi.tradeLot', { trade: mt(`noticeAi.trade.${t.code}`), lot: t.lotNo }))).join(', ');
}

// ---- words of a reason ----------------------------------------------------------------------------------

const money = (c: number) => mt('reco.amountTtc', { amount: formatMoney(c) });
const plain = (c: number) => formatMoney(c);
const words = (xs: readonly string[]) => xs.join(', ');

/** "500 000,00 DH à 3 000 000,00 DH TTC", one side only, or "non réglée". */
export function rangeText(min: number | null, max: number | null): string {
  if (min !== null && max !== null) return mt('reco.amountTtc', { amount: mt('reco.range.both', { min: plain(min), max: plain(max) }) });
  if (min !== null) return mt('reco.amountTtc', { amount: mt('reco.range.min', { min: plain(min) }) });
  if (max !== null) return mt('reco.amountTtc', { amount: mt('reco.range.max', { max: plain(max) }) });
  return mt('reco.range.none');
}

/** Points as the server sent them (one decimal), French comma: 7.5 -> "7,5", 15 -> "15". */
export function pointsNumber(p: number): string {
  return Number.isInteger(p) ? String(p) : String(Math.round(p * 10) / 10).replace('.', ',');
}

/** "15 / 20" (null when the criterion is inconnu or the reason sets the notice aside). */
export function pointsText(r: Reason): string | null {
  if (r.points === null || r.max === null) return null;
  return mt('reco.panel.points', { points: pointsNumber(r.points), max: r.max });
}

/** The words of an inconnu criterion: not read on the notice, not set in the profile, too few results. */
export function unknownSentence(r: Reason): string {
  if (r.code === 'historique' && (r.unknownBecause === 'historique' || r.unknownBecause === null)) return mt('reco.unknown.historique', { decided: r.data.decided, needed: r.data.needed });
  if (r.code === 'retours') return mt('reco.unknown.retours');
  return mt(`reco.unknown.${r.unknownBecause ?? 'avis'}`);
}

/**
 * The French sentence of one reason, from its code and data (never a server sentence). An inconnu criterion says why
 * it is unknown instead. Every RecoReasonCode has one (test walks the contract enum).
 */
export function reasonSentence(r: Reason): string {
  if (r.state === 'inconnu') return unknownSentence(r);
  switch (r.code) {
    case 'avis_illisible':
      return mt('reco.reason.avis_illisible');
    case 'delai_trop_court':
      return r.data.daysLeft === null || r.data.daysLeft < 0
        ? mt('reco.reason.delai_passe')
        : mt('reco.reason.delai_trop_court', { count: r.data.daysLeft, deadline: localText(r.data.deadlineLocal), min: r.data.minDays });
    case 'nature_hors_profil':
      return mt('reco.reason.nature_hors_profil', { nature: mt(`nature.${r.data.nature}`) });
    case 'mot_exclu':
      return mt('reco.reason.mot_exclu', { words: words(r.data.words) });
    case 'hors_taille':
      return mt('reco.reason.hors_taille', { estimate: money(r.data.estimateCentimes), range: rangeText(r.data.minCentimes, r.data.maxCentimes) });
    case 'mots':
      return motsSentence(r);
    case 'qualification':
    case 'certificat_expire_avant': {
      const d = r.data;
      const parts = [
        d.match === 'secteur_et_code'
          ? mt('reco.reason.qualification_secteur_et_code', { sector: d.sectorCode ?? '', qualification: d.qualificationCode ?? '' })
          : d.match === 'secteur'
            ? mt('reco.reason.qualification_secteur', { sector: d.sectorCode ?? '' })
            : mt('reco.reason.qualification_aucun'),
      ];
      if (r.code === 'certificat_expire_avant' && d.certificateExpiresOn) parts.push(mt('reco.reason.certificat_expire_avant', { date: dateText(d.certificateExpiresOn) }));
      // 0505: the class asked and ours, same or different (never "higher / lower": the points never depend on it)
      if (d.askedClass && d.ourClass && d.classSame !== null) parts.push(mt(d.classSame ? 'reco.reason.qualification_class_same' : 'reco.reason.qualification_class_other', { asked: d.askedClass, ours: d.ourClass }));
      else if (d.askedText && d.ourClass) parts.push(mt('reco.reason.qualification_class', { asked: d.askedText, ours: d.ourClass }));
      return parts.join(' ');
    }
    case 'zone':
      return r.data.words.length > 0 ? mt('reco.reason.zone_pour', { place: r.data.place ?? '', zones: words(r.data.zones) }) : mt('reco.reason.zone_contre', { place: r.data.place ?? '' });
    case 'taille': {
      const d = r.data;
      const estimate = d.estimateCentimes === null ? '' : money(d.estimateCentimes);
      const range = rangeText(d.minCentimes, d.maxCentimes);
      return mt(`reco.reason.taille_${d.fit ?? 'loin'}`, { estimate, range });
    }
    case 'charge': {
      const n = r.data.sameWeek ?? 0;
      return n === 0 ? mt('reco.reason.charge_zero') : mt('reco.reason.charge', { count: n, max: r.data.maxSameWeek });
    }
    case 'caution': {
      const d = r.data;
      const v = {
        caution: d.cautionCentimes === null ? '' : money(d.cautionCentimes),
        headroom: d.headroomCentimes === null ? '' : plain(d.headroomCentimes),
        ceiling: d.ceilingCentimes === null ? '' : plain(d.ceilingCentimes),
        blocked: plain(d.blockedCentimes),
        toSetUp: plain(d.toSetUpCentimes),
      };
      return mt(r.state === 'pour' ? 'reco.reason.caution_pour' : 'reco.reason.caution_contre', v);
    }
    case 'papiers': {
      const head = mt('reco.reason.papiers', { valid: r.data.valid, total: r.data.total });
      return r.data.missing.length === 0 ? head : `${head} ${mt('reco.reason.papiers_missing', { missing: words(r.data.missing.map(docTypeText)) })}`;
    }
    case 'historique': {
      const d = r.data;
      const segment = d.segment === 'nature_bande' && d.band ? mt('reco.segment.nature_bande', { band: mt(`reco.band.${d.band}`) }) : d.segment === 'nature' ? mt('reco.segment.nature') : mt('reco.segment.tout');
      return mt('reco.reason.historique', { won: d.won, decided: d.decided, segment });
    }
    case 'retours': {
      // the company's own feedback: similar notices followed (for) or hidden (against)
      const d = r.data;
      const parts: string[] = [];
      if (d.liked > 0) parts.push(mt('reco.reason.retours_liked', { count: d.liked }));
      if (d.hidden > 0) {
        const why = d.hiddenReasons.length ? `, ${mt('reco.reason.retours_reasons', { reasons: words(d.hiddenReasons.map((x) => mt(`reco.dismissReason.${x}`))) })}` : '';
        parts.push(`${mt('reco.reason.retours_hidden', { count: d.hidden })}${why}`);
      }
      if (parts.length === 0) return mt('reco.unknown.retours');
      const example = d.example ? ` — ${mt('reco.reason.retours_example', { example: d.example })}` : '';
      return `${parts.join(' · ')}${example}.`;
    }
  }
}

/**
 * Test report R4: the short words of a set-aside rule, for the card ("Délai trop court : 2 jours (vous voulez 10)",
 * "Mot à éviter : nettoyage", "Nature hors profil : Services"). The whole sentence stays in the detail panel.
 */
export function setAsideShort(r: Reason): string {
  switch (r.code) {
    case 'avis_illisible':
      return mt('reco.setAsideShort.avis_illisible');
    case 'delai_trop_court':
      return r.data.daysLeft === null || r.data.daysLeft < 0 ? mt('reco.setAsideShort.delai_passe') : mt('reco.setAsideShort.delai_trop_court', { count: r.data.daysLeft, min: r.data.minDays });
    case 'nature_hors_profil':
      return mt('reco.setAsideShort.nature_hors_profil', { nature: mt(`nature.${r.data.nature}`) });
    case 'mot_exclu':
      return mt('reco.setAsideShort.mot_exclu', { count: r.data.words.length, words: words(r.data.words) });
    case 'hors_taille':
      return mt('reco.setAsideShort.hors_taille', { estimate: money(r.data.estimateCentimes) });
    default:
      return reasonSentence(r);
  }
}

/**
 * Test report R2: which trade words matched, for the card: "✓ Bâtiment : construction, extension · Voirie : voirie"
 * (the sign of the mots reason, then its words per family); without the mots reason among the top reasons, the row's
 * matchedWords ("Mots du métier : …"). Null when no trade word was found or the criterion is inconnu.
 */
export function tradeLine(reco: { topReasons: readonly Reason[]; matchedWords: readonly string[] }): string | null {
  const m = reco.topReasons.find((r): r is MotsReason => r.code === 'mots');
  if (m && m.state !== 'inconnu' && m.data.words.length > 0) return `${mt(`reco.sign.${m.state}`)} ${familiesText(m.data)}`;
  // 0505: the mots reason is not among the three shown: the words alone (every row carries them)
  return reco.matchedWords.length > 0 ? mt('reco.tradeWords', { words: words(reco.matchedWords) }) : null;
}

type MotsReason = Extract<Reason, { code: 'mots' }>;

/** "Bâtiment : construction, extension · Voirie : voirie" (0505 matches per family; the flat lists when there are none). */
export function familiesText(d: MotsReason['data']): string {
  if (d.matches.length > 0) return d.matches.map((m) => mt('reco.tradeLine', { families: m.family, words: words(m.words) })).join(' · ');
  return d.families.length > 0 ? mt('reco.tradeLine', { families: words(d.families), words: words(d.words) }) : words(d.words);
}

/**
 * The mots sentence: the words found per family, why they count (0505 support: the portal's domains, several words,
 * a phrase, one word alone = half, a context word = not counted / half), and the tier cap the criterion applied.
 */
export function motsSentence(r: MotsReason): string {
  const d = r.data;
  // tender agent V1: no word found, an AI trade of the notice (or a lot) is one of "Vos métiers" (half, capped)
  if (d.support === 'ia_metier') {
    const ia = [mt('reco.reason.mots_ia', { trades: aiTradesText(d.aiTrades ?? []) })];
    if (d.capsTier) ia.push(mt('reco.reason.mots_cap', { tier: mt(`reco.match.${d.capsTier}`), why: mt('reco.reason.mots_capWhy.ia') }));
    return ia.join(' ');
  }
  const parts = [d.words.length > 0 ? mt('reco.reason.mots_found', { found: familiesText(d) }) : mt('reco.reason.mots_contre')];
  if (d.support === 'contexte') parts.push(mt(r.points !== null && r.points > 0 ? 'reco.reason.mots_support.contexte_moitie' : 'reco.reason.mots_support.contexte', { count: d.contextWords.length, words: words(d.contextWords) }));
  else if (d.support) parts.push(mt(`reco.reason.mots_support.${d.support}`));
  if (d.capsTier) {
    const why = d.capsTier === 'faible' ? 'aucun' : d.support === 'seul_mot' ? 'seul_mot' : d.support === 'contexte' ? 'contexte' : 'incertain';
    parts.push(mt('reco.reason.mots_cap', { tier: mt(`reco.match.${d.capsTier}`), why: mt(`reco.reason.mots_capWhy.${why}`) }));
  }
  return parts.join(' ');
}

export function docTypeText(docType: string): string {
  return mt(`docType.${docType}`, { defaultValue: docType });
}

/** The short name of a reason (chip, row title): the criterion's name, or the set-aside rule's. */
export function reasonName(r: Reason): string {
  return r.criterion === null ? mt(`reco.setAsideName.${r.code}`) : mt(`reco.criterion.${r.criterion}`);
}

/** "✓ Métier" — the chip on the card (title = the whole sentence). */
export function reasonChip(r: Reason): string {
  return mt('reco.chip', { sign: mt(`reco.sign.${r.state}`), name: reasonName(r) });
}

/** The colour of the match badge: Très bon match green, Bon match orange, Match faible grey. */
export function tierTone(tier: RecoRow['reco']['tier']): 'green' | 'orange' | 'grey' {
  return tier === 'tres_bon' ? 'green' : tier === 'a_etudier' ? 'orange' : 'grey';
}

/** "Très bon match" / "Bon match" / "Match faible" (null when the notice is not ranked). */
export function matchWord(tier: RecoRow['reco']['tier']): string | null {
  return tier === null ? null : mt(`reco.match.${tier}`);
}

/** "6 critères sur 8 correspondent" (null when no criterion counts, e.g. an automatic set-aside). */
export function matchLine(r: Pick<RecoRow['reco'], 'matchCount' | 'criteriaCount'>): string | null {
  return r.criteriaCount > 0 ? mt('reco.matchLine', { match: r.matchCount, count: r.criteriaCount }) : null;
}

/** "Profil complété à 60 %" and the next field to fill (null when everything is filled). */
export function completenessText(pg: Pick<ProfileGet, 'completenessPct' | 'nextStep'>): { label: string; next: string | null } {
  return { label: mt('reco.completeness.label', { pct: pg.completenessPct }), next: pg.nextStep ? mt('reco.completeness.next', { step: mt(`reco.completeness.step.${pg.nextStep}`) }) : null };
}

/** The panel's foot: "Score 78 / 100 · confiance moyenne · 2 critères inconnus" (or "Pas de score · …"). */
export function footText(d: Pick<RecoDetail, 'score' | 'confidence' | 'status' | 'unknownCount'>): string {
  const unknown = mt('reco.panel.unknown', { count: d.unknownCount });
  if (d.score === null || d.confidence === null) return mt('reco.panel.footNoScore', { status: mt(`reco.status.${d.status === 'classe' ? 'profil_incomplet' : d.status}`), unknown });
  return mt('reco.panel.foot', { score: d.score, confidence: mt(`reco.confidence.${d.confidence}`), unknown });
}

// ---- buttons of a card ----------------------------------------------------------------------------------

export type RecoButton = 'follow' | 'unfollow' | 'hide' | 'unhide' | 'create' | 'openTender';

/**
 * The quick actions of a card / the detail. Suivre (mark suivi, toggles off with unmark) · Masquer (mark masque,
 * "Afficher à nouveau" undoes it) · Créer l'appel d'offres (tenders.create_from_notice), or "Ouvrir l'appel d'offres"
 * once a tender exists. Without tenders.manage (canManage false): nothing that writes, only "Ouvrir".
 */
export function recoButtons(row: Pick<RecoRow, 'followedTenderId' | 'reco'>, canManage: boolean): RecoButton[] {
  const mark = row.reco.mark?.mark ?? null;
  const out: RecoButton[] = [];
  if (canManage) {
    if (mark === 'suivi') out.push('unfollow');
    else if (mark === null) out.push('follow');
    if (mark === 'masque') out.push('unhide');
    else if (mark === null && row.reco.status !== 'ecarte_auto') out.push('hide');
    if (!row.followedTenderId) out.push('create');
  }
  if (row.followedTenderId) out.push('openTender');
  return out;
}

// ---- Alertes (saved searches) ----------------------------------------------------------------------------

export interface AlertDraft {
  label: string;
  words: string;
  regionCode: string;
  natures: Nature[];
  min: string;
  max: string;
}
export type AlertError = 'label' | 'empty' | 'words' | 'min' | 'max' | 'range';

export function alertDraft(a: Alert | null): AlertDraft {
  return {
    label: a?.label ?? '',
    words: (a?.words ?? []).join(', '),
    regionCode: a?.regionCode ?? '',
    natures: [...(a?.natures ?? [])],
    min: amountText(a?.estimateMinCentimes ?? null),
    max: amountText(a?.estimateMaxCentimes ?? null),
  };
}

/** The alert's fields to save, or what is wrong (a saved search needs at least one criterion). */
export function alertInput(d: AlertDraft): { ok: true; fields: AlertFields; refused: string[] } | { ok: false; errors: AlertError[]; refused: string[] } {
  const errors: AlertError[] = [];
  const { words: ws, refused } = addWords([], d.words);
  const min = amountOf(d.min);
  const max = amountOf(d.max);
  if (!d.label.trim()) errors.push('label');
  if (refused.length) errors.push('words');
  if (ws.length > 20) errors.push('words');
  if (min === 'invalid') errors.push('min');
  if (max === 'invalid') errors.push('max');
  if (typeof min === 'number' && typeof max === 'number' && min > max) errors.push('range');
  if (ws.length === 0 && !d.regionCode && d.natures.length === 0 && min === null && max === null) errors.push('empty');
  if (errors.length) return { ok: false, errors: [...new Set(errors)], refused };
  return {
    ok: true,
    refused,
    fields: {
      label: d.label.trim(),
      words: ws,
      regionCode: d.regionCode || null,
      natures: NATURES.filter((n) => d.natures.includes(n)),
      estimateMinCentimes: min as number | null,
      estimateMaxCentimes: max as number | null,
    },
  };
}

// ---- set-up card (no profile) ---------------------------------------------------------------------------

export interface SetupStep {
  n: 1 | 2 | 3 | 4;
  title: string;
  hint: string;
}

/** The four steps of the set-up card, with the server's suggestions (natures from the sectors, size p10–p90). */
export function setupSteps(s: ProfileGet['suggestions']): SetupStep[] {
  const natures = s.natures.map((x) => mt(`nature.${x}`)).join(', ');
  return [
    { n: 1, title: mt('reco.setup.step1'), hint: natures ? mt('reco.setup.step1Hint', { natures }) : mt('reco.setup.step1None') },
    {
      n: 2,
      title: mt('reco.setup.step2'),
      hint: s.estimateMinCentimes !== null && s.estimateMaxCentimes !== null ? mt('reco.setup.step2Hint', { min: plain(s.estimateMinCentimes), max: plain(s.estimateMaxCentimes) }) : mt('reco.setup.step2None'),
    },
    { n: 3, title: mt('reco.setup.step3'), hint: mt('reco.setup.step3Hint') },
    { n: 4, title: mt('reco.setup.step4'), hint: mt('reco.setup.step4Hint') },
  ];
}

// ---- profile form (M-MP-91) ------------------------------------------------------------------------------

export interface TermDraft {
  label: string;
  words: string[];
  regionCode: string | null;
}

export interface ProfileDraft {
  natures: Nature[];
  estMin: string;
  estMax: string;
  ceiling: string;
  minDays: string;
  maxSameWeek: string;
  weights: Record<Criterion, Weight>;
  domaines: TermDraft[];
  exclusion: string[];
  zones: TermDraft[];
  /** Tender agent V1: "Vos métiers" (trade codes); pre-filled from the domaine words when none is saved. */
  trades: TradeCode[];
}

export const DEFAULT_WEIGHTS: Record<Criterion, Weight> = { mots: 1, qualification: 1, zone: 1, taille: 1, charge: 1, caution: 1, papiers: 1, historique: 1, retours: 1 };
const amountText = (c: number | null) => (c === null ? '' : formatNumber2(c / 100));

/** The form's draft from profile_get: the stored profile, else the suggestions (cold start). */
export function draftOf(pg: ProfileGet): ProfileDraft {
  const p = pg.profile;
  const terms = pg.terms;
  return {
    natures: p ? [...p.natures] : [...pg.suggestions.natures],
    estMin: amountText(p ? p.estimateMinCentimes : pg.suggestions.estimateMinCentimes),
    estMax: amountText(p ? p.estimateMaxCentimes : pg.suggestions.estimateMaxCentimes),
    ceiling: amountText(p?.cautionCeilingCentimes ?? null),
    minDays: String(p?.minDays ?? 5),
    maxSameWeek: String(p?.maxSameWeek ?? 2),
    weights: p ? { ...p.weights } : { ...DEFAULT_WEIGHTS },
    domaines: terms.filter((t) => t.kind === 'domaine').map((t) => ({ label: t.label, words: [...t.words], regionCode: null })),
    exclusion: terms.filter((t) => t.kind === 'exclusion').flatMap((t) => t.words),
    zones: terms.filter((t) => t.kind === 'zone').map((t) => ({ label: t.label, words: [...t.words], regionCode: t.regionCode })),
    trades: pg.trades.length > 0 ? [...pg.trades] : suggestTrades(terms.filter((t) => t.kind === 'domaine').flatMap((t) => [t.label, ...t.words])),
  };
}

const foldAll = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('fr').replace(/œ/g, 'oe').trim();

/**
 * "Vos métiers" pre-filled from the company's own trade words (domaine labels and words): a trade is suggested when one
 * of its key words (contract TRADES, = knowledge/commun/notice-tags.yaml) appears in them, accents and case folded.
 */
export function suggestTrades(words: readonly string[]): TradeCode[] {
  const typed = words.map(foldAll).filter((w) => w.length > 0);
  return TRADES.filter((t) => [...t.words_fr, ...t.words_ar].some((k) => typed.some((w) => w === foldAll(k) || ` ${w} `.includes(` ${foldAll(k)} `)))).map(
    (t) => t.code as TradeCode,
  );
}

const MAX_WORDS = 40;
const fold = (s: string) => s.trim().toLocaleLowerCase('fr');

/** Words typed (comma, semicolon or new line between them) added to a list: 3–60 characters, no double. */
export function addWords(list: readonly string[], text: string): { words: string[]; refused: string[] } {
  const out = [...list];
  const refused: string[] = [];
  for (const raw of text.split(/[,;\n]/)) {
    const w = raw.trim().replace(/\s+/g, ' ');
    if (!w) continue;
    if (w.length < 3 || w.length > 60) {
      refused.push(w);
      continue;
    }
    if (!out.some((x) => fold(x) === fold(w))) out.push(w);
  }
  return { words: out, refused };
}

/** A region picked in Zones: its préfectures and provinces as words (reco-geo.ts, the décret of 2015), editable after. */
export function regionTerm(code: string): TermDraft | null {
  const r = RECO_REGIONS.find((x) => x.code === code);
  if (!r) return null;
  const { words } = addWords([], r.places.map((p) => p.name).join(','));
  return { label: r.name, words: words.slice(0, MAX_WORDS), regionCode: r.code };
}

export type ProfileError = 'natures' | 'estMin' | 'estMax' | 'range' | 'ceiling' | 'minDays' | 'maxSameWeek' | 'label' | 'words' | 'duplicate' | 'tooMany';

function amountOf(text: string): number | null | 'invalid' {
  if (!text.trim()) return null;
  const c = parseMoney(text);
  return c === null || c > 100_000_000_000_000 ? 'invalid' : c;
}

function wholeOf(text: string, min: number, max: number): number | null {
  const t = normalizeNumberText(text);
  if (!/^\d{1,3}$/.test(t)) return null;
  const n = Number(t);
  return n >= min && n <= max ? n : null;
}

/** The whole profile to save (replace-all), or what is wrong with the draft. */
export function profileInput(d: ProfileDraft, expectedRev: number): { ok: true; input: ProfileInput } | { ok: false; errors: ProfileError[] } {
  const errors: ProfileError[] = [];
  if (d.natures.length === 0) errors.push('natures');
  const min = amountOf(d.estMin);
  const max = amountOf(d.estMax);
  const ceiling = amountOf(d.ceiling);
  if (min === 'invalid') errors.push('estMin');
  if (max === 'invalid') errors.push('estMax');
  if (typeof min === 'number' && typeof max === 'number' && min > max) errors.push('range');
  if (ceiling === 'invalid') errors.push('ceiling');
  const minDays = wholeOf(d.minDays, 0, 60);
  const maxSameWeek = wholeOf(d.maxSameWeek, 1, 20);
  if (minDays === null) errors.push('minDays');
  if (maxSameWeek === null) errors.push('maxSameWeek');
  const named = [...d.domaines, ...d.zones];
  if (named.some((t) => !t.label.trim())) errors.push('label');
  if (named.some((t) => t.words.length === 0)) errors.push('words');
  if ([...named.map((t) => t.words), d.exclusion].some((w) => w.length > MAX_WORDS)) errors.push('tooMany');
  const dup = (ts: TermDraft[]) => new Set(ts.map((t) => fold(t.label))).size !== ts.length;
  if (dup(d.domaines) || dup(d.zones)) errors.push('duplicate');
  if (errors.length > 0) return { ok: false, errors };
  const term = (kind: 'domaine' | 'zone') => (t: TermDraft) => ({ kind, label: t.label.trim(), words: t.words, regionCode: kind === 'zone' ? t.regionCode : null });
  const terms = [
    ...d.domaines.map(term('domaine')),
    ...(d.exclusion.length > 0 ? [{ kind: 'exclusion' as const, label: mt('reco.profile.exclusionLabel'), words: d.exclusion, regionCode: null }] : []),
    ...d.zones.map(term('zone')),
  ];
  return {
    ok: true,
    input: {
      natures: NATURES.filter((n) => d.natures.includes(n)),
      estimateMinCentimes: min as number | null,
      estimateMaxCentimes: max as number | null,
      cautionCeilingCentimes: ceiling as number | null,
      minDays: minDays!,
      maxSameWeek: maxSameWeek!,
      weights: d.weights,
      expectedRev,
      terms,
      trades: d.trades,
    },
  };
}

// ---- "À surveiller" and small texts ----------------------------------------------------------------------

/** The cautions bar: blocked + to set up against the ceiling, in % (null without a ceiling). */
export function cautionsPct(c: { blockedCentimes: number; toSetUpCentimes: number; ceilingCentimes: number | null }): number | null {
  if (c.ceilingCentimes === null || c.ceilingCentimes <= 0) return null;
  return Math.min(100, Math.round((100 * (c.blockedCentimes + c.toSetUpCentimes)) / c.ceilingCentimes));
}

/** "J-12" / "Aujourd'hui" / "Clos" of a server daysLeft (null = no date). */
export function daysText(daysLeft: number | null): string {
  if (daysLeft === null) return '';
  if (daysLeft < 0) return mt('chip.closed');
  return daysLeft === 0 ? mt('chip.today') : mt('chip.days', { count: daysLeft });
}
