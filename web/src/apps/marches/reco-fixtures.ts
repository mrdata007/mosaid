// Invented "server" of Marchés › Recommandés (plan 2026-11-19 marches-recommendations, reshaped "like LinkedIn jobs";
// no real notice, no real company): eight notices added to the Avis publiés fixture server (so "Créer l'appel
// d'offres" goes through its tenders.create_from_notice and the tender opens in the Marchés fixture server), each with
// a fixed score and its reasons as codes + data. The ranking itself is the database's (0180): here the rows are only
// sorted by the given score / deadline / read time. marches_reco.list answers by scope, sort and filters (alertId
// with a small matcher), profile_save keeps a rev (409 stale on an old one, same content = same rev), mark / unmark
// move a notice between Pour vous / Suivis / Masqués, alerts keep a "new" count until opened, similar = shared words
// of the object. Every answer goes through the op's output schema, so it cannot drift from the contract.
// Rights: tenders.manage for the marks and the profile; alerts are personal (tenders.view).
import {
  marchesRecoAlertDelete,
  marchesRecoAlertOpen,
  marchesRecoAlertSave,
  marchesRecoAlertsList,
  marchesRecoCapacity,
  marchesRecoDigest,
  marchesRecoGet,
  marchesRecoList,
  marchesRecoMark,
  marchesRecoPaperAlerts,
  marchesRecoProfileGet,
  marchesRecoProfileSave,
  marchesRecoSeen,
  marchesRecoSimilar,
  marchesRecoUnmark,
  RECO_REGIONS,
  RecoReason,
  RecoReasonCode,
  type OpDef,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import type { Answer, FixtureEntry } from '../../api/transport';
import { tenderId } from './fixtures';
import { buyerText } from './logic';
import { noticeId, noticesServer, rowOf, type NoticesServer } from './notice-fixtures';
import type { Reason, RecoDetail } from './reco-logic';

type Notice = NoticesServer['notices'][number];
type Profile = NonNullable<OpOutput<typeof marchesRecoProfileGet>['profile']>;
type Term = OpOutput<typeof marchesRecoProfileGet>['terms'][number];
type Mark = NonNullable<RecoDetail['mark']>;
type Alert = OpOutput<typeof marchesRecoAlertsList>['alerts'][number];
type Code = (typeof RecoReasonCode.options)[number];

const W = { weight: 1 as const };
const known = { unknownBecause: null };
/** 0505: the mots data (families and words derived from the matches per family). */
export function motsData(
  matches: { family: string; words: string[] }[],
  support: 'domaines_portail' | 'plusieurs_mots' | 'expression' | 'seul_mot' | 'contexte' | 'ia_metier' | null,
  contextWords: string[] = [],
  capsTier: 'a_etudier' | 'faible' | null = null,
) {
  const base = { families: matches.map((m) => m.family), words: matches.flatMap((m) => m.words), matches, support, contextWords, capsTier };
  // tender agent V1: an ia_metier reason names the AI trades (a lot named)
  return support === 'ia_metier' ? { ...base, aiTrades: [{ code: 'gros_oeuvre' as const, lotNo: null }, { code: 'voirie' as const, lotNo: 2 }] } : base;
}
const SET_ASIDE = { criterion: null, state: 'contre' as const, points: null, max: null, weight: null, unknownBecause: null };

/** One sample reason per code (the sentence test walks the contract enum through this table). */
export const SAMPLE_REASONS: { readonly [K in Code]: Reason } = {
  avis_illisible: { code: 'avis_illisible', ...SET_ASIDE, data: {} },
  delai_trop_court: { code: 'delai_trop_court', ...SET_ASIDE, data: { daysLeft: 3, minDays: 5, deadlineLocal: '2026-11-22T10:00' } },
  nature_hors_profil: { code: 'nature_hors_profil', ...SET_ASIDE, data: { nature: 'services' } },
  mot_exclu: { code: 'mot_exclu', ...SET_ASIDE, data: { words: ['gardiennage'] } },
  hors_taille: { code: 'hors_taille', ...SET_ASIDE, data: { estimateCentimes: 3_000_000_000, minCentimes: 50_000_000, maxCentimes: 300_000_000 } },
  mots: { code: 'mots', criterion: 'mots', state: 'pour', points: 20, max: 20, ...W, ...known, data: motsData([{ family: 'Voirie', words: ['voirie', 'trottoirs'] }], 'plusieurs_mots') },
  qualification: {
    code: 'qualification',
    criterion: 'qualification',
    state: 'pour',
    points: 15,
    max: 15,
    ...W,
    ...known,
    data: { match: 'secteur_et_code', sectorCode: 'A', qualificationCode: 'A2', ourClass: '3', askedClass: '3', classSame: true, askedText: 'Secteur A, qualification A2, classe 3', certificateExpiresOn: '2027-06-30' },
  },
  certificat_expire_avant: {
    code: 'certificat_expire_avant',
    criterion: 'qualification',
    state: 'a_verifier',
    points: 7.5,
    max: 15,
    ...W,
    ...known,
    data: { match: 'secteur_et_code', sectorCode: 'A', qualificationCode: 'A2', ourClass: '3', askedClass: '3', classSame: true, askedText: 'Secteur A, classe 3', certificateExpiresOn: '2026-12-01' },
  },
  zone: { code: 'zone', criterion: 'zone', state: 'pour', points: 20, max: 20, ...W, ...known, data: { zones: ['Rabat-Salé-Kénitra'], words: ['Rabat'], place: 'Rabat' } },
  taille: { code: 'taille', criterion: 'taille', state: 'pour', points: 15, max: 15, ...W, ...known, data: { estimateCentimes: 140_400_000, minCentimes: 50_000_000, maxCentimes: 300_000_000, fit: 'dans' } },
  charge: { code: 'charge', criterion: 'charge', state: 'pour', points: 5, max: 10, ...W, ...known, data: { sameWeek: 1, maxSameWeek: 2 } },
  caution: {
    code: 'caution',
    criterion: 'caution',
    state: 'pour',
    points: 5,
    max: 5,
    ...W,
    ...known,
    data: { cautionCentimes: 1_500_000, ceilingCentimes: 20_000_000, blockedCentimes: 12_000_000, toSetUpCentimes: 1_500_000, headroomCentimes: 6_500_000 },
  },
  papiers: { code: 'papiers', criterion: 'papiers', state: 'contre', points: 2.5, max: 5, ...W, ...known, data: { valid: 3, total: 6, missing: ['attestation_fiscale'] } },
  historique: { code: 'historique', criterion: 'historique', state: 'pour', points: 3, max: 10, ...W, ...known, data: { segment: 'nature_bande', band: 'b1', won: 3, decided: 10, needed: 5 } },
  retours: { code: 'retours', criterion: 'retours', state: 'pour', points: 8, max: 10, ...W, ...known, data: { liked: 3, hidden: 0, hiddenReasons: [], example: 'Aménagement de la voirie du centre' } },
};

const unknown = (r: Reason, because: 'avis' | 'profil' | 'historique'): Reason => ({ ...r, state: 'inconnu', points: null, unknownBecause: because }) as Reason;
const S = SAMPLE_REASONS;
const HIST_FEW: Reason = unknown({ ...S.historique, data: { segment: null, band: null, won: 1, decided: 3, needed: 5 } } as Reason, 'historique');
const NO_RETOURS: Reason = unknown({ ...S.retours, data: { liked: 0, hidden: 0, hiddenReasons: [], example: null } } as Reason, 'historique');
const HIDDEN_RETOURS: Reason = { ...S.retours, state: 'contre', points: 2.5, data: { liked: 0, hidden: 2, hiddenReasons: ['trop_loin'], example: 'Étanchéité des terrasses du lycée' } } as Reason;

interface Seed {
  k: number;
  notice: Partial<Notice>;
  /** First read within the last 7 days (scope semaine). */
  week: boolean;
  isNew: boolean;
  status: 'classe' | 'ecarte_auto' | 'profil_incomplet';
  score: number | null;
  tier: 'tres_bon' | 'a_etudier' | 'faible' | null;
  confidence: 'elevee' | 'moyenne' | 'faible' | null;
  knownPct: number;
  reasons: Reason[];
  /** The three strongest (the server's choice). */
  top: number[];
  setAside?: Reason[];
}

const due = (local: string, daysLeft: number, deadlineChip: Notice['deadlineChip']) => ({ submissionDeadline: `${local}:00.000Z`, submissionDeadlineLocal: local, daysLeft, deadlineChip });
const read = (local: string) => ({ readAt: `${local}:00.000Z`, readAtLocal: local });

const SEEDS: Seed[] = [
  {
    k: 11,
    notice: {
      reference: 'AO 52/2026',
      object: 'Réfection de la voirie et des trottoirs du quartier Hay Riad',
      buyerName: 'Commune de Rabat',
      place: 'Rabat',
      estimateCentimes: 140_400_000,
      cautionCentimes: 1_500_000,
      qualificationText: 'Secteur A, qualification A2, classe 3',
      ...due('2026-12-02T10:00', 13, 'neutral'),
      ...read('2026-11-19T03:14'),
    },
    week: true,
    isNew: true,
    status: 'classe',
    score: 92,
    tier: 'tres_bon',
    confidence: 'elevee',
    knownPct: 90,
    reasons: [S.mots, S.qualification, S.zone, S.taille, S.charge, S.caution, S.papiers, HIST_FEW, S.retours],
    top: [0, 2, 8],
  },
  {
    k: 12,
    notice: {
      reference: 'AO 61/2026',
      object: 'Aménagement d’un espace vert et éclairage public',
      buyerName: 'Préfecture de Skhirate-Témara',
      place: 'Témara',
      estimateCentimes: 360_000_000,
      cautionCentimes: 4_000_000,
      ...due('2026-12-05T11:00', 16, 'green'),
      ...read('2026-11-18T03:14'),
    },
    week: true,
    isNew: true,
    status: 'classe',
    score: 70,
    tier: 'a_etudier',
    confidence: 'elevee',
    knownPct: 75,
    reasons: [
      { ...S.mots, data: motsData([{ family: 'Espaces verts', words: ['espace vert', 'éclairage public'] }], 'expression') } as Reason,
      unknown(S.qualification, 'avis'),
      { ...S.zone, data: { zones: ['Rabat-Salé-Kénitra'], words: ['Témara'], place: 'Témara' } } as Reason,
      { ...S.taille, state: 'pour', points: 7.5, data: { estimateCentimes: 360_000_000, minCentimes: 50_000_000, maxCentimes: 300_000_000, fit: 'proche' } } as Reason,
      { ...S.charge, state: 'contre', points: 0, data: { sameWeek: 2, maxSameWeek: 2 } } as Reason,
      { ...S.caution, state: 'contre', points: 0, data: { ...(S.caution.data as object), cautionCentimes: 4_000_000 } } as Reason,
      { ...S.papiers, state: 'pour', points: 5, data: { valid: 6, total: 6, missing: [] } } as Reason,
      HIST_FEW,
      NO_RETOURS,
    ],
    top: [0, 2, 4],
  },
  {
    k: 13,
    notice: {
      reference: 'AO 09/2026/DPE',
      object: 'Fourniture et pose de bordures et pavés',
      buyerName: 'Direction provinciale de l’équipement',
      place: 'Larache',
      ...due('2026-11-25T10:00', 6, 'orange'),
      ...read('2026-11-14T03:14'),
    },
    week: true,
    isNew: false,
    status: 'classe',
    score: 64,
    tier: 'a_etudier',
    confidence: 'moyenne',
    knownPct: 55,
    reasons: [
      { ...S.mots, data: motsData([{ family: 'Voirie', words: ['bordures', 'pavés'] }], 'plusieurs_mots') } as Reason,
      unknown(S.qualification, 'avis'),
      { ...S.zone, state: 'contre', points: 0, data: { zones: [], words: [], place: 'Larache' } } as Reason,
      unknown(S.taille, 'avis'),
      { ...S.charge, points: 10, data: { sameWeek: 0, maxSameWeek: 2 } } as Reason,
      unknown(S.caution, 'avis'),
      { ...S.papiers, state: 'pour', points: 5, data: { valid: 6, total: 6, missing: [] } } as Reason,
      HIST_FEW,
      NO_RETOURS,
    ],
    top: [0, 2, 4],
  },
  {
    k: 18,
    notice: {
      reference: 'AO 90/2026',
      object: 'Réfection de la voirie du centre de Salé',
      buyerName: 'Commune de Salé',
      place: 'Salé',
      estimateCentimes: 210_000_000,
      cautionCentimes: 2_500_000,
      ...due('2026-12-18T10:00', 29, 'green'),
      ...read('2026-11-10T03:14'),
    },
    week: false,
    isNew: false,
    status: 'classe',
    score: 62,
    tier: 'a_etudier',
    confidence: 'elevee',
    knownPct: 80,
    reasons: [
      { ...S.mots, points: 10, data: motsData([{ family: 'Voirie', words: ['voirie'] }], 'seul_mot', [], 'a_etudier') } as Reason,
      unknown(S.qualification, 'avis'),
      { ...S.zone, data: { zones: ['Rabat-Salé-Kénitra'], words: ['Salé'], place: 'Salé' } } as Reason,
      { ...S.taille, data: { estimateCentimes: 210_000_000, minCentimes: 50_000_000, maxCentimes: 300_000_000, fit: 'dans' } } as Reason,
      { ...S.charge, state: 'contre', points: 0, data: { sameWeek: 3, maxSameWeek: 2 } } as Reason,
      { ...S.caution, state: 'contre', points: 0, data: { ...(S.caution.data as object), cautionCentimes: 2_500_000, headroomCentimes: 1_000_000 } } as Reason,
      { ...S.papiers, state: 'contre', points: 0, data: { valid: 2, total: 6, missing: ['attestation_fiscale', 'assurance'] } } as Reason,
      HIST_FEW,
      HIDDEN_RETOURS,
    ],
    // the mots reason is not among the three shown: the card's trade line comes from matchedWords
    top: [2, 3, 4],
  },
  {
    k: 14,
    notice: { nature: 'services', reference: 'AO 77/2026', object: 'Entretien des bâtiments administratifs', buyerName: 'Province de Salé', place: 'Salé', estimateCentimes: 60_000_000, ...due('2026-12-04T10:00', 15, 'green'), ...read('2026-11-17T03:14') },
    week: true,
    isNew: true,
    status: 'ecarte_auto',
    score: null,
    tier: null,
    confidence: null,
    knownPct: 0,
    reasons: [],
    top: [],
    setAside: [S.nature_hors_profil],
  },
  {
    k: 15,
    notice: { reference: 'AO 80/2026', object: 'Construction d’un château d’eau', buyerName: 'ONEE / ONEE-BE - ONEE Branche Eau', place: 'Rabat', estimateCentimes: 3_000_000_000, cautionCentimes: 30_000_000, ...due('2026-12-15T10:00', 26, 'green'), ...read('2026-11-16T03:14') },
    week: true,
    isNew: false,
    status: 'ecarte_auto',
    score: null,
    tier: null,
    confidence: null,
    knownPct: 0,
    reasons: [],
    top: [],
    setAside: [S.hors_taille],
  },
  {
    k: 16,
    notice: { reference: 'AO 81/2026', object: 'Réfection de la chaussée de la route provinciale 4010', buyerName: 'Province de Kénitra', place: 'Kénitra', estimateCentimes: 90_000_000, ...due('2026-11-22T10:00', 3, 'red'), ...read('2026-11-15T03:14') },
    week: true,
    isNew: false,
    status: 'ecarte_auto',
    score: null,
    tier: null,
    confidence: null,
    knownPct: 0,
    reasons: [],
    top: [],
    setAside: [S.delai_trop_court],
  },
  {
    k: 17,
    notice: { reference: 'AO 83/2026', object: 'Travaux d’étanchéité des terrasses', buyerName: 'Université Démo', place: 'Oujda', estimateCentimes: 25_000_000, ...due('2026-12-12T10:00', 23, 'green'), ...read('2026-11-05T03:14') },
    week: false,
    isNew: false,
    status: 'classe',
    score: 38,
    tier: 'faible',
    confidence: 'moyenne',
    knownPct: 60,
    reasons: [
      { ...S.mots, state: 'contre', points: 0, data: motsData([], null, [], 'faible') } as Reason,
      unknown(S.qualification, 'avis'),
      { ...S.zone, state: 'contre', points: 0, data: { zones: [], words: [], place: 'Oujda' } } as Reason,
      { ...S.taille, state: 'pour', points: 7.5, data: { estimateCentimes: 25_000_000, minCentimes: 50_000_000, maxCentimes: 300_000_000, fit: 'proche' } } as Reason,
      { ...S.charge, points: 10, data: { sameWeek: 0, maxSameWeek: 2 } } as Reason,
      { ...S.caution, data: { ...(S.caution.data as object), cautionCentimes: 250_000 } } as Reason,
      unknown(S.papiers, 'profil'),
      HIST_FEW,
      HIDDEN_RETOURS,
    ],
    top: [0, 2, 8],
  },
];

export const recoNoticeId = (k: number) => noticeId(k);
/** Pour vous, by pertinence: 52 très bon, 61 / 09 / 90 bon match, 83 match faible. */
export const RECO_REFS = { top: 'AO 52/2026', second: 'AO 61/2026', third: 'AO 09/2026/DPE', fourth: 'AO 90/2026', weak: 'AO 83/2026' } as const;
export const alertFixtureId = (n: number) => `00000000-0000-4000-86b1-${String(n).padStart(12, '0')}`;

export const SAVED_PROFILE: Profile = {
  natures: ['travaux'],
  estimateMinCentimes: 50_000_000,
  estimateMaxCentimes: 300_000_000,
  cautionCeilingCentimes: 20_000_000,
  minDays: 5,
  maxSameWeek: 2,
  weights: { mots: 1, qualification: 1, zone: 1, taille: 1, charge: 1, caution: 1, papiers: 1, historique: 1, retours: 1 },
  rev: 3,
  updatedAtLocal: '2026-11-17T16:20',
};
export const SAVED_TERMS: Term[] = [
  { kind: 'domaine', label: 'Voirie', words: ['voirie', 'chaussée', 'route', 'trottoir', 'pavé', 'bordure'], regionCode: null },
  { kind: 'domaine', label: 'Espaces verts', words: ['espace vert', 'jardin', 'éclairage public'], regionCode: null },
  { kind: 'exclusion', label: 'Mots à éviter', words: ['gardiennage', 'nettoyage'], regionCode: null },
  { kind: 'zone', label: 'Rabat-Salé-Kénitra', words: ['Rabat', 'Salé', 'Skhirate-Témara', 'Témara', 'Kénitra'], regionCode: 'rabat_sale_kenitra' },
];

export interface RecoOptions {
  codes?: readonly string[];
  /** No profile yet (the set-up card); the first save makes one. */
  noProfile?: boolean;
  /** profile_save answers 409 stale once (someone saved in between). */
  staleOnce?: boolean;
  /** The notices fixture server the reco notices join (else a new one). */
  ns?: NoticesServer;
  /** paper_alerts / capacity answer nothing to watch. */
  quiet?: boolean;
  /** No saved search to start with. */
  noAlerts?: boolean;
  /**
   * Tender agent V1: the company's switch marches_veille is on: every row carries aiRead, the first ranked notice
   * is lifted by an AI trade (support ia_metier, chip IA), aiOnly keeps the AI-read rows. Off (default): no aiRead key.
   */
  ai?: boolean;
  /** "Vos métiers" saved (profile_get.trades). */
  trades?: string[];
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
const STOP = new Set(['dans', 'pour', 'avec', 'travaux', 'fourniture', 'pose']);
const significant = (s: string | null) => new Set(fold(s ?? '').split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w)));
const hasWord = (text: string | null, word: string) => new RegExp(`(^|[^a-z0-9])${fold(word).replace(/[^a-z0-9 ]/g, '.')}[sx]?([^a-z0-9]|$)`).test(fold(text ?? ''));

export function recoServer(opts: RecoOptions = {}) {
  const codes = new Set(opts.codes ?? ['tenders.view', 'tenders.manage']);
  const ns = opts.ns ?? noticesServer({ codes: [...codes] });
  for (const s of SEEDS) {
    if (ns.notices.some((n) => n.id === noticeId(s.k))) continue;
    ns.notices.push({
      id: noticeId(s.k),
      procedure: 'aoo',
      nature: 'travaux',
      reference: null,
      object: null,
      buyerName: null,
      place: null,
      estimateCentimes: null,
      cautionCentimes: null,
      qualificationText: null,
      submissionDeadline: null,
      submissionDeadlineLocal: null,
      daysLeft: null,
      deadlineChip: null,
      siteVisitLocal: null,
      openingLocal: null,
      portalUrl: `https://www.marchespublics.gov.ma/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation=${920000 + s.k}`,
      readAt: '2026-11-17T02:14:00.000Z',
      readAtLocal: '2026-11-17T03:14',
      rereadAtLocal: null,
      parseStatus: 'ok',
      missingFields: [],
      followedTenderId: null,
      publishedLocal: null,
      noticeType: null,
      activityDomains: null,
      agrements: null,
      meeting: null,
      variant: null,
      plansPriceCentimes: null,
      withdrawalAddress: null,
      submissionAddress: null,
      openingPlace: null,
      estimateFromLots: false,
      cautionFromLots: false,
      lots: [],
      ...s.notice,
      buyerDisplayName: buyerText({ buyerName: s.notice.buyerName ?? null }),
    });
  }
  let profile: Profile | null = opts.noProfile ? null : { ...SAVED_PROFILE };
  let terms: Term[] = opts.noProfile ? [] : SAVED_TERMS.map((t) => ({ ...t, words: [...t.words] }));
  let stale = opts.staleOnce ?? false;
  let trades: string[] = opts.trades ?? [];
  const marks = new Map<string, Mark>();
  const calls: { name: string; input: unknown }[] = [];
  const canManage = codes.has('tenders.manage');
  let alertSeq = 1;
  const alerts: { a: Omit<Alert, 'matchCount' | 'newCount'>; opened: boolean }[] = opts.noAlerts
    ? []
    : [{ a: { id: alertFixtureId(alertSeq++), label: 'Voirie Rabat-Salé', words: ['voirie'], regionCode: 'rabat_sale_kenitra', natures: ['travaux'], estimateMinCentimes: null, estimateMaxCentimes: null, lastOpenedLocal: '2026-11-12T08:00' }, opened: false }];
  const alertEvents = new Map<string, { content: string; id: string }>();

  const ok = (op: OpDef, data: unknown): Answer => ({ status: 200, body: { data: op.output.parse(data) } });
  const fail = (status: number, code: string): Answer => ({ status, body: { code } });
  const entry = <T extends OpDef>(op: T, fn: (input: OpInput<T>) => Answer): FixtureEntry => ({
    op,
    answer: (input) => {
      calls.push({ name: op.name, input });
      return codes.has('tenders.view') ? fn(op.input.parse(input) as OpInput<T>) : fail(403, 'forbidden_role');
    },
  });
  const notice = (s: Seed) => ns.notices.find((n) => n.id === noticeId(s.k))!;
  const statusOf = (s: Seed) => (notice(s).followedTenderId ? ('suivi' as const) : s.status);
  const markOf = (s: Seed) => marks.get(noticeId(s.k)) ?? null;
  const core = (s: Seed) => ({ status: statusOf(s), tier: s.tier, score: s.score, confidence: s.confidence, knownPct: s.knownPct, mark: markOf(s) });
  const counted = (s: Seed) => s.reasons.filter((r) => r.weight !== 0 && r.state !== 'inconnu');
  const summary = (s: Seed) => ({
    ...core(s),
    topReasons: s.top.map((i) => s.reasons[i]!),
    setAside: s.setAside ?? [],
    matchCount: counted(s).filter((r) => r.state === 'pour').length,
    criteriaCount: counted(s).length,
    isNew: s.isNew,
    // 0505: the trade words found (the mots reason's words), on every row
    matchedWords: s.reasons.flatMap((r) => (r.code === 'mots' ? r.data.words : [])),
  });
  // tender agent V1 (switch on): the first ranked seed is the AI-lifted one
  const aiSeed = () => SEEDS.find((x) => x.status === 'classe' && x.tier !== 'faible')!;
  const aiRead = (s: Seed) => ({ status: 'lu' as const, readAtLocal: '2026-11-18T05:00', ia: s === aiSeed() });
  const row = (s: Seed) => ({ ...rowOf(notice(s)), reco: opts.ai ? { ...summary(s), aiRead: aiRead(s) } : summary(s) });
  const ranked = (s: Seed) => statusOf(s) === 'classe' && markOf(s) === null;
  // 0505: Pour vous (and the week's digest) = très bon and à étudier only; faible stays in Avis publiés
  const forYou = (s: Seed) => ranked(s) && s.tier !== 'faible';
  const inScope = (s: Seed, scope: string) => {
    const m = markOf(s)?.mark ?? null;
    if (scope === 'pour_vous') return forYou(s);
    if (scope === 'semaine') return forYou(s) && s.week;
    if (scope === 'suivis') return m === 'suivi';
    if (scope === 'masques') return m === 'masque';
    return s.status === 'ecarte_auto';
  };
  const matchesAlert = (a: Alert | Omit<Alert, 'matchCount' | 'newCount'>, s: Seed) => {
    const n = notice(s);
    if (s.status === 'ecarte_auto') return false;
    if (a.words.length && !a.words.some((w) => hasWord(n.object, w))) return false;
    if (a.regionCode) {
      const region = RECO_REGIONS.find((r) => r.code === a.regionCode);
      if (!region || !region.places.some((p) => hasWord(n.place, p.name) || p.name.split('-').some((x) => x.length >= 3 && hasWord(n.place, x)))) return false;
    }
    if (a.natures.length && !a.natures.includes(n.nature ?? 'travaux')) return false;
    if (a.estimateMinCentimes !== null && !(n.estimateCentimes !== null && n.estimateCentimes >= a.estimateMinCentimes)) return false;
    if (a.estimateMaxCentimes !== null && !(n.estimateCentimes !== null && n.estimateCentimes <= a.estimateMaxCentimes)) return false;
    return true;
  };
  const alertOut = (x: (typeof alerts)[number]): Alert => {
    const hits = SEEDS.filter((s) => matchesAlert(x.a, s));
    return { ...x.a, matchCount: hits.length, newCount: x.opened ? 0 : hits.filter((s) => s.isNew).length };
  };
  const sorters: Record<string, (a: Seed, b: Seed) => number> = {
    pertinence: (a, b) => (b.score ?? -1) - (a.score ?? -1) || a.k - b.k,
    date_limite: (a, b) => (notice(a).daysLeft ?? 9999) - (notice(b).daysLeft ?? 9999) || a.k - b.k,
    recent: (a, b) => (notice(b).readAtLocal < notice(a).readAtLocal ? -1 : notice(b).readAtLocal > notice(a).readAtLocal ? 1 : a.k - b.k),
  };

  const PAPERS = {
    papers: [
      { docType: 'attestation_fiscale', state: 'expire' as const, expiresOn: '2026-11-28', tenders: [{ tenderId: tenderId(2), reference: 'AO 18/2026', deadlineLocal: '2026-12-16T10:00', daysLeft: 27 }] },
      { docType: 'assurance', state: 'manquant' as const, expiresOn: null, tenders: [{ tenderId: tenderId(3), reference: 'AO 14/2026', deadlineLocal: '2026-11-25T10:00', daysLeft: 6 }] },
    ],
    certificates: [{ qualificationId: '00000000-0000-4000-86b0-000000000001', sectorCode: 'A', qualificationCode: 'A2', className: '3', expiresOn: '2026-12-01', tenders: [{ tenderId: tenderId(2), reference: 'AO 18/2026', deadlineLocal: '2026-12-16T10:00', daysLeft: 27 }] }],
  };
  const cautions = () => ({ blockedCentimes: 12_000_000, toSetUpCentimes: 1_500_000, ceilingCentimes: profile?.cautionCeilingCentimes ?? null, headroomCentimes: profile?.cautionCeilingCentimes != null ? profile.cautionCeilingCentimes - 13_500_000 : null });
  const capacity = () => ({
    maxSameWeek: profile?.maxSameWeek ?? 2,
    busyWeeks: opts.quiet
      ? []
      : [
          {
            from: '2026-11-23',
            to: '2026-11-29',
            count: 2,
            tenders: [
              { tenderId: tenderId(3), reference: 'AO 14/2026', deadlineLocal: '2026-11-25T10:00', daysLeft: 6 },
              { tenderId: tenderId(4), reference: 'AO 07/2026', deadlineLocal: '2026-11-27T11:00', daysLeft: 8 },
            ],
          },
        ],
    cautions: cautions(),
  });
  // the completeness meter, in the contract's order and points
  const completeness = () => {
    const has = {
      natures: (profile?.natures.length ?? 0) > 0,
      taille: profile !== null && (profile.estimateMinCentimes !== null || profile.estimateMaxCentimes !== null),
      domaines: terms.some((t) => t.kind === 'domaine'),
      zones: terms.some((t) => t.kind === 'zone'),
      qualifications: false,
      caution: profile?.cautionCeilingCentimes != null,
      exclusions: terms.some((t) => t.kind === 'exclusion'),
    };
    const points = { natures: 20, taille: 20, domaines: 20, zones: 15, qualifications: 10, caution: 10, exclusions: 5 };
    const steps = ['natures', 'taille', 'domaines', 'zones', 'qualifications', 'caution', 'exclusions'] as const;
    return { completenessPct: steps.reduce((n, k) => n + (has[k] ? points[k] : 0), 0), nextStep: steps.find((k) => !has[k]) ?? null };
  };

  const entries: FixtureEntry[] = [
    entry(marchesRecoProfileGet, () =>
      ok(marchesRecoProfileGet, {
        profile,
        terms,
        suggestions: { natures: ['travaux'], estimateMinCentimes: 50_000_000, estimateMaxCentimes: 300_000_000 },
        complete: profile !== null && terms.length > 0,
        ...completeness(),
        canManage,
        trades,
      }),
    ),
    entry(marchesRecoProfileSave, (q) => {
      if (!canManage) return fail(403, 'forbidden_role');
      const { expectedRev, terms: t, trades: tr, ...fields } = q;
      if (tr !== undefined && JSON.stringify(tr) !== JSON.stringify(trades)) {
        trades = [...tr];
        if (profile !== null && JSON.stringify({ ...fields, terms: t }) === JSON.stringify({ ...stripRev(profile), terms })) {
          profile = { ...profile, rev: profile.rev + 1 };
          return ok(marchesRecoProfileSave, { rev: profile.rev });
        }
      }
      const same = profile !== null && JSON.stringify({ ...fields, terms: t }) === JSON.stringify({ ...stripRev(profile), terms });
      if (same) return ok(marchesRecoProfileSave, { rev: profile!.rev });
      if (stale) {
        stale = false;
        profile = { ...(profile ?? { ...SAVED_PROFILE, rev: 0 }), rev: (profile?.rev ?? 0) + 1 };
        return fail(409, 'stale');
      }
      if (expectedRev !== (profile?.rev ?? 0)) return fail(409, 'stale');
      profile = { ...fields, rev: expectedRev + 1, updatedAtLocal: '2026-11-19T10:00' };
      terms = t.map((x) => ({ ...x }));
      return ok(marchesRecoProfileSave, { rev: profile.rev });
    }),
    entry(marchesRecoList, (q) => {
      const scope = q.scope ?? 'pour_vous';
      if (profile === null && (scope === 'pour_vous' || scope === 'semaine')) return ok(marchesRecoList, { rows: [], total: 0, hasProfile: false });
      const alert = q.alertId ? alerts.find((x) => x.a.id === q.alertId) : null;
      if (q.alertId && !alert) return fail(404, 'not_found');
      const all = SEEDS.filter(
        (s) =>
          inScope(s, scope) &&
          (!q.natures?.length || q.natures.includes(notice(s).nature ?? 'travaux')) &&
          (!q.newOnly || s.isNew) &&
          (!q.dueWeek || (notice(s).daysLeft !== null && notice(s).daysLeft! <= 7)) &&
          (!alert || matchesAlert(alert.a, s)) &&
          (!q.aiOnly || (opts.ai === true && s === aiSeed())),
      ).sort(sorters[q.sort ?? 'pertinence']);
      const offset = q.offset ?? 0;
      return ok(marchesRecoList, { rows: all.slice(offset, offset + (q.limit ?? 50)).map(row), total: all.length, hasProfile: profile !== null });
    }),
    entry(marchesRecoGet, (q) => {
      const s = SEEDS.find((x) => noticeId(x.k) === q.noticeId);
      const n = ns.notices.find((x) => x.id === q.noticeId);
      if (!n) return fail(404, 'not_found');
      if (!s || profile === null)
        return ok(marchesRecoGet, { notice: rowOf(n), reco: { status: 'profil_incomplet', tier: null, score: null, confidence: null, knownPct: 0, mark: marks.get(n.id) ?? null, reasons: [], setAside: [], unknownCount: 9, matchCount: 0, criteriaCount: 0, isNew: false }, hasProfile: profile !== null });
      const unknownCount = s.reasons.filter((r) => r.state === 'inconnu').length;
      return ok(marchesRecoGet, { notice: rowOf(n), reco: { ...core(s), reasons: s.reasons, setAside: s.setAside ?? [], unknownCount, matchCount: summary(s).matchCount, criteriaCount: summary(s).criteriaCount, isNew: s.isNew }, hasProfile: true });
    }),
    entry(marchesRecoSimilar, (q) => {
      const me = SEEDS.find((x) => noticeId(x.k) === q.noticeId);
      if (!me) return fail(404, 'not_found');
      const mine = significant(notice(me).object);
      const rows = SEEDS.filter((s) => s !== me && s.status !== 'ecarte_auto' && notice(s).nature === notice(me).nature)
        .map((s) => ({ s, shared: [...significant(notice(s).object)].filter((w) => mine.has(w)) }))
        .filter((x) => x.shared.length >= 2)
        .sort((a, b) => b.shared.length - a.shared.length || (b.s.score ?? 0) - (a.s.score ?? 0))
        .slice(0, 5)
        .map((x) => ({ ...row(x.s), sharedWords: x.shared }));
      return ok(marchesRecoSimilar, { rows });
    }),
    entry(marchesRecoMark, (q) => {
      if (!canManage) return fail(403, 'forbidden_role');
      if (!ns.notices.some((n) => n.id === q.noticeId)) return fail(404, 'not_found');
      if (q.mark === 'suivi' && q.reason) return fail(400, 'invalid_event');
      marks.set(q.noticeId, { mark: q.mark, reason: q.reason ?? null, note: q.note ?? null, markedAtLocal: '2026-11-19T10:05' });
      return ok(marchesRecoMark, { ok: true });
    }),
    entry(marchesRecoUnmark, (q) => {
      if (!canManage) return fail(403, 'forbidden_role');
      marks.delete(q.noticeId);
      return ok(marchesRecoUnmark, { ok: true });
    }),
    entry(marchesRecoSeen, () => ok(marchesRecoSeen, { previousVisitLocal: '2026-11-15T09:12' })),
    entry(marchesRecoAlertsList, () => {
      const out = alerts.map(alertOut);
      return ok(marchesRecoAlertsList, { alerts: out, newTotal: out.reduce((n, a) => n + a.newCount, 0) });
    }),
    entry(marchesRecoAlertSave, (q) => {
      const content = JSON.stringify({ alertId: q.alertId, fields: q.fields });
      const seen = alertEvents.get(q.clientEventId);
      if (seen) return seen.content === content ? ok(marchesRecoAlertSave, { id: seen.id }) : fail(400, 'invalid_event');
      const f = q.fields;
      if (!f.words.length && !f.regionCode && !f.natures.length && f.estimateMinCentimes === null && f.estimateMaxCentimes === null) return fail(400, 'invalid_event');
      let id: string;
      if (q.alertId) {
        const x = alerts.find((y) => y.a.id === q.alertId);
        if (!x) return fail(404, 'not_found');
        x.a = { ...x.a, ...f };
        id = x.a.id;
      } else {
        if (alerts.length >= 20) return fail(409, 'too_many');
        id = alertFixtureId(alertSeq++);
        alerts.unshift({ a: { id, ...f, lastOpenedLocal: null }, opened: false });
      }
      alertEvents.set(q.clientEventId, { content, id });
      return ok(marchesRecoAlertSave, { id });
    }),
    entry(marchesRecoAlertDelete, (q) => {
      const i = alerts.findIndex((x) => x.a.id === q.alertId);
      if (i < 0) return fail(404, 'not_found');
      alerts.splice(i, 1);
      return ok(marchesRecoAlertDelete, { ok: true });
    }),
    entry(marchesRecoAlertOpen, (q) => {
      const x = alerts.find((y) => y.a.id === q.alertId);
      if (!x) return fail(404, 'not_found');
      x.opened = true;
      x.a = { ...x.a, lastOpenedLocal: '2026-11-19T10:00' };
      return ok(marchesRecoAlertOpen, { ok: true });
    }),
    entry(marchesRecoPaperAlerts, () => ok(marchesRecoPaperAlerts, opts.quiet ? { papers: [], certificates: [] } : PAPERS)),
    entry(marchesRecoCapacity, () => ok(marchesRecoCapacity, capacity())),
    entry(marchesRecoDigest, () => {
      const week = SEEDS.filter((s) => inScope(s, 'semaine') && (s.tier === 'tres_bon' || s.tier === 'a_etudier')).sort(sorters.pertinence);
      return ok(marchesRecoDigest, {
        hasProfile: profile !== null,
        profileComplete: profile !== null && terms.length > 0,
        picks:
          profile === null
            ? []
            : week.slice(0, 5).map((s) => ({ noticeId: noticeId(s.k), object: notice(s).object, score: s.score!, tier: s.tier!, daysLeft: notice(s).daysLeft, deadlineChip: notice(s).deadlineChip })),
        morePicks: profile === null ? 0 : Math.max(0, week.length - 5),
        paperAlerts: opts.quiet ? 0 : PAPERS.papers.length + PAPERS.certificates.length,
        busyWeeks: capacity().busyWeeks.length,
        cautions: cautions(),
        alertsNew: alerts.map(alertOut).reduce((n, a) => n + a.newCount, 0),
      });
    }),
  ];
  return { entries, ns, calls, marks, alerts: () => alerts.map(alertOut), profile: () => profile, terms: () => terms };
}

function stripRev(p: Profile) {
  const { rev: _rev, updatedAtLocal: _at, ...fields } = p;
  return fields;
}

export type RecoServer = ReturnType<typeof recoServer>;

/** Every sample reason is valid for the contract (checked once, at first use in a test). */
export function checkSamples(): void {
  for (const r of Object.values(SAMPLE_REASONS)) RecoReason.parse(r);
}
