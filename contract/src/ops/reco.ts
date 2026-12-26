// Marchés recommendations (plan docs/superpowers/plans/2026-11-19-marches-recommendations.md; database
// 0180 + 0181). Company-level advice on the shared public notices (tender_notices, no company column):
// a live score out of 100 per open notice, computed in SQL on each read from the company's own search
// profile, papers, cautions, open tenders and past results. Nothing is stored per notice: the company
// stores only what it decides (profile, words, marks on notices, old results typed in).
//
// Rights (checked in the database): tenders.view reads, tenders.manage writes. No new permission code.
// Every op is in the construction pack (prefix `marches_reco.` in pack.ts): 403 pack_off while it is off.
// A read-only company (trial ended) reads; every write fails in the API's read-only transaction.
//
// Reasons are codes + data, never server-written sentences: the web builds the French sentence from its
// catalogue. Dates are Casablanca text from the server (`…Local` 'YYYY-MM-DDTHH:MM', dates 'YYYY-MM-DD');
// daysLeft is computed by the server. Never a cost or a margin anywhere in these outputs. Amounts are
// TTC (Q4): the notice's estimate and caution are TTC; old results carry their own basis.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, listPage, listQuery, Ok } from './common.js';
import { NoticeRow } from './notices.js';
import { TradeCode } from './notice-ai.js';
import { BuyerType, DeadlineChip, TenderNature, TenderProcedure } from './tenders.js';

const Amount = z.number().int().min(0).max(100_000_000_000_000);
/** A calendar day as the server prints it, 'YYYY-MM-DD' (Casablanca). */
const DayText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// ---- profile ------------------------------------------------------------------------------------------

/**
 * The criteria of the score (plan §3.2, step B), in display order: the plan's eight plus `retours` (Ali
 * 2026-11-19, "like LinkedIn jobs"): the company's own feedback, notices similar to ones it followed or
 * created a tender from count for, similar to ones it hid count against (max 10 points, explained by a
 * reason line "Vous avez suivi des avis similaires").
 */
export const RecoCriterion = z.enum(['mots', 'qualification', 'zone', 'taille', 'charge', 'caution', 'papiers', 'historique', 'retours']);
/** Importance of a criterion: 0 Ignorer · 1 Normal · 2 Important. */
export const RecoWeight = z.union([z.literal(0), z.literal(1), z.literal(2)]);
export const RecoWeights = z.strictObject({
  mots: RecoWeight,
  qualification: RecoWeight,
  zone: RecoWeight,
  taille: RecoWeight,
  charge: RecoWeight,
  caution: RecoWeight,
  papiers: RecoWeight,
  historique: RecoWeight,
  retours: RecoWeight,
});

/** domaine = a trade family (named list of words) · exclusion = words to avoid · zone = place words. */
export const RecoTermKind = z.enum(['domaine', 'exclusion', 'zone']);
/** A word or phrase as typed (matched whole-word, accents and case folded, final s / x tolerated). */
export const RecoWord = z.string().trim().min(3).max(60);
export const RecoTerm = z.strictObject({
  kind: RecoTermKind,
  label: z.string().trim().min(1).max(80),
  words: z.array(RecoWord).min(1).max(40),
  /** Zones only: the region (reco-geo.ts code) the words were dropped in from; null = own words. */
  regionCode: z.string().max(60).nullable(),
});

export const RecoProfileFields = z.strictObject({
  natures: z.array(TenderNature).min(1).max(3),
  estimateMinCentimes: Amount.nullable(),
  estimateMaxCentimes: Amount.nullable(),
  /** "Plafond de vos cautions à la banque". */
  cautionCeilingCentimes: Amount.nullable(),
  minDays: z.number().int().min(0).max(60),
  maxSameWeek: z.number().int().min(1).max(20),
  weights: RecoWeights,
});

export const RecoProfile = RecoProfileFields.extend({
  rev: z.number().int(),
  updatedAtLocal: z.string(),
});

/**
 * tenders.view. The company's search profile and words. profile null = never set (the set-up card);
 * suggestions pre-fill it (natures from the company's sectors; size p10–p90 of its own tenders' estimates
 * when it has 5 or more, else null). complete = natures set and enough criteria known to rank (the set-up
 * card's last step). canManage = the caller holds tenders.manage.
 */
export const marchesRecoProfileGet = defineOp({
  name: 'marches_reco.profile_get',
  input: z.strictObject({}),
  output: z.strictObject({
    profile: RecoProfile.nullable(),
    terms: z.array(RecoTerm),
    suggestions: z.strictObject({
      natures: z.array(TenderNature),
      estimateMinCentimes: Amount.nullable(),
      estimateMaxCentimes: Amount.nullable(),
    }),
    complete: z.boolean(),
    /** "Profil complété à 60 %" (natures 20, size 20, zones 15, domaines 20, certificates 10, caution ceiling 10, exclusions 5). */
    completenessPct: z.number().int().min(0).max(100),
    /** The next thing to fill, in that order (null = everything filled). */
    nextStep: z.enum(['natures', 'taille', 'domaines', 'zones', 'qualifications', 'caution', 'exclusions']).nullable(),
    canManage: z.boolean(),
    /** Tender agent V1: "Vos métiers" (trade codes of knowledge/commun/notice-tags.yaml); [] = none chosen. */
    trades: z.array(TradeCode),
  }),
});

/**
 * tenders.manage. Saves the whole profile and the whole word list (replace-all, terms in display order).
 * expectedRev = the rev read (0 when no profile yet). Same content as stored -> nothing written, the
 * current rev answered (a retry after a lost answer is harmless). Other content with an old rev -> 409
 * stale ("Le profil a changé — rechargez"). 400 invalid_event: min > max, a duplicate (kind, label).
 */
export const marchesRecoProfileSave = defineOp({
  name: 'marches_reco.profile_save',
  input: RecoProfileFields.extend({
    expectedRev: z.number().int().min(0),
    terms: z.array(RecoTerm).max(80),
    /** Tender agent V1: "Vos métiers"; absent = keep the stored list. */
    trades: z.array(TradeCode).max(20).optional(),
  }),
  output: z.strictObject({ rev: z.number().int() }),
});

// ---- reasons ------------------------------------------------------------------------------------------

/** pour ✓ · contre ✗ · a_verifier ? (e.g. the class, never compared) · inconnu (grey, out of the score). */
export const RecoReasonState = z.enum(['pour', 'contre', 'a_verifier', 'inconnu']);
/** Why a criterion is inconnu: not read on the notice · profile not set · too few past results. */
export const RecoUnknownBecause = z.enum(['avis', 'profil', 'historique']);

/** Codes that set a notice aside automatically (never ranked; shown under "Écartés" with the reason). */
export const RecoSetAsideCode = z.enum(['avis_illisible', 'delai_trop_court', 'nature_hors_profil', 'mot_exclu', 'hors_taille']);
/** Codes of the eight criteria (certificat_expire_avant replaces qualification when the points are halved). */
export const RecoCriterionCode = z.enum([
  'mots',
  'qualification',
  'certificat_expire_avant',
  'zone',
  'taille',
  'charge',
  'caution',
  'papiers',
  'historique',
  'retours',
]);
export const RecoReasonCode = z.enum([...RecoSetAsideCode.options, ...RecoCriterionCode.options]);

const SetAsideBase = { criterion: z.null(), state: z.literal('contre'), points: z.null(), max: z.null(), weight: z.null(), unknownBecause: z.null() };
const CriterionBase = {
  state: RecoReasonState,
  /** value × max, one decimal (null when inconnu). */
  points: z.number().nullable(),
  /** The criterion's base points (20, 15, …), before the importance. */
  max: z.number().int(),
  /** The company's importance for this criterion (0 = ignored: shown, not counted). */
  weight: RecoWeight,
  unknownBecause: RecoUnknownBecause.nullable(),
};
const Band = z.enum(['b0', 'b1', 'b2', 'b3', 'b4']);
/** History segment the historique criterion used: nature × amount band, nature alone, all results. */
const HistorySegment = z.enum(['nature_bande', 'nature', 'tout']);

/**
 * One reason: a code, its criterion, its state and points, and the data the web's sentence needs (a strict
 * object per code). Set-aside reasons carry criterion / points null.
 */
export const RecoReason = z.discriminatedUnion('code', [
  z.strictObject({ code: z.literal('avis_illisible'), ...SetAsideBase, data: z.strictObject({}) }),
  z.strictObject({
    code: z.literal('delai_trop_court'),
    ...SetAsideBase,
    data: z.strictObject({ daysLeft: z.number().int().nullable(), minDays: z.number().int(), deadlineLocal: z.string().nullable() }),
  }),
  z.strictObject({ code: z.literal('nature_hors_profil'), ...SetAsideBase, data: z.strictObject({ nature: TenderNature }) }),
  z.strictObject({ code: z.literal('mot_exclu'), ...SetAsideBase, data: z.strictObject({ words: z.array(z.string()) }) }),
  z.strictObject({
    code: z.literal('hors_taille'),
    ...SetAsideBase,
    data: z.strictObject({ estimateCentimes: z.number().int(), minCentimes: z.number().int().nullable(), maxCentimes: z.number().int().nullable() }),
  }),
  z.strictObject({
    code: z.literal('mots'),
    criterion: z.literal('mots'),
    ...CriterionBase,
    /** families = labels of the matching domaines; words = the words found in the object. */
    data: z.strictObject({
      families: z.array(z.string()),
      words: z.array(z.string()),
      /** 0505: the words found per family (family label, words as typed), in profile order. */
      matches: z.array(z.strictObject({ family: z.string(), words: z.array(z.string()) })),
      /**
       * 0505: why the words count. domaines_portail = the portal's "domaines d'activité" hold a family word (1) ·
       * plusieurs_mots = two words of one family (1) · expression = a phrase (1) · seul_mot = one word alone (0,5) ·
       * contexte = discounted by contextWords (0, or 0,5 when the domains are unknown and several words hit).
       * Null when no word is found or the criterion is inconnu.
       */
      support: z.enum(['domaines_portail', 'plusieurs_mots', 'expression', 'seul_mot', 'contexte', 'ia_metier']).nullable(),
      /**
       * Tender agent V1 (support ia_metier, 0,5 like seul_mot, capped at "À étudier"): the AI trade codes of the notice
       * (lotNo null) or of a lot that are among the company's trades. Present only while the switch marches_veille is on.
       */
      aiTrades: z.array(z.strictObject({ code: TradeCode, lotNo: z.number().int().nullable() })).optional(),
      /** 0505: the stop-context words found in the object or the domains (support contexte only; else []). */
      contextWords: z.array(z.string()),
      /** 0505: the tier this criterion capped the notice to (the score lowered under that tier's floor); null = no cap applied. */
      capsTier: z.enum(['a_etudier', 'faible']).nullable(),
    }),
  }),
  ...(['qualification', 'certificat_expire_avant'] as const).map((code) =>
    z.strictObject({
      code: z.literal(code),
      criterion: z.literal('qualification'),
      ...CriterionBase,
      data: z.strictObject({
        /** secteur_et_code → 1 · secteur → 0,5 · aucun → 0 (halved when the certificate expires before the deadline day). */
        match: z.enum(['secteur_et_code', 'secteur', 'aucun']).nullable(),
        sectorCode: z.string().nullable(),
        qualificationCode: z.string().nullable(),
        /** Shown side by side with the notice's text, never ranked ("à vérifier"). */
        ourClass: z.string().nullable(),
        /** 0505: the class the notice asks for the matched qualification ("4", "S"); null when not read or no match. */
        askedClass: z.string().nullable(),
        /** 0505: askedClass equals ourClass (true) or not (false); null when either is unknown. Points never depend on it. */
        classSame: z.boolean().nullable(),
        askedText: z.string().max(300).nullable(),
        certificateExpiresOn: DayText.nullable(),
      }),
    }),
  ),
  z.strictObject({
    code: z.literal('zone'),
    criterion: z.literal('zone'),
    ...CriterionBase,
    data: z.strictObject({ zones: z.array(z.string()), words: z.array(z.string()), place: z.string().nullable() }),
  }),
  z.strictObject({
    code: z.literal('taille'),
    criterion: z.literal('taille'),
    ...CriterionBase,
    data: z.strictObject({
      estimateCentimes: z.number().int().nullable(),
      minCentimes: z.number().int().nullable(),
      maxCentimes: z.number().int().nullable(),
      /** dans [min, max] → 1 · proche (within the 1,5 factor) → 0,5. */
      fit: z.enum(['dans', 'proche']).nullable(),
    }),
  }),
  z.strictObject({
    code: z.literal('charge'),
    criterion: z.literal('charge'),
    ...CriterionBase,
    /** sameWeek = own open tenders with a deadline within ±3 Casablanca days of this one. */
    data: z.strictObject({ sameWeek: z.number().int().nullable(), maxSameWeek: z.number().int() }),
  }),
  z.strictObject({
    code: z.literal('caution'),
    criterion: z.literal('caution'),
    ...CriterionBase,
    data: z.strictObject({
      cautionCentimes: z.number().int().nullable(),
      ceilingCentimes: z.number().int().nullable(),
      blockedCentimes: z.number().int(),
      toSetUpCentimes: z.number().int(),
      headroomCentimes: z.number().int().nullable(),
    }),
  }),
  z.strictObject({
    code: z.literal('papiers'),
    criterion: z.literal('papiers'),
    ...CriterionBase,
    /** Template papers of the nature valid on the deadline day, among those the caller may read; missing = doc types. */
    data: z.strictObject({ valid: z.number().int(), total: z.number().int(), missing: z.array(z.string()) }),
  }),
  z.strictObject({
    code: z.literal('historique'),
    criterion: z.literal('historique'),
    ...CriterionBase,
    /** decided < needed in every fallback → inconnu ("Pas assez de résultats (3 sur 5)"). */
    data: z.strictObject({
      segment: HistorySegment.nullable(),
      band: Band.nullable(),
      won: z.number().int(),
      decided: z.number().int(),
      needed: z.number().int(),
    }),
  }),
  z.strictObject({
    code: z.literal('retours'),
    criterion: z.literal('retours'),
    ...CriterionBase,
    /**
     * liked = similar notices the company followed (mark suivi) or made a tender from; hidden = similar
     * notices it hid (mark masque), with the hide reasons that matched; example = one similar notice's
     * object (≤ 120). value (liked + 1) / (liked + hidden + 2); inconnu when both are 0.
     */
    data: z.strictObject({
      liked: z.number().int(),
      hidden: z.number().int(),
      hiddenReasons: z.array(z.enum(['hors_metier', 'trop_loin', 'trop_grand', 'trop_petit', 'delai_court', 'autre'])),
      example: z.string().max(120).nullable(),
    }),
  }),
]);
export type RecoReason = z.infer<typeof RecoReason>;

// ---- recommendations ----------------------------------------------------------------------------------

/**
 * classe = ranked · ecarte_auto = set aside by a rule (setAside lists why) · profil_incomplet = known
 * weight under 30 % (or no profile) · suivi = the company already follows it.
 */
export const RecoStatus = z.enum(['classe', 'ecarte_auto', 'profil_incomplet', 'suivi']);
/**
 * 0505: ≥ 90 Très bon · 60–89 À étudier · < 60 Faible (app._reco_defaults tiers). Capped by the trade criterion
 * (mots contre -> faible, 0,5 / inconnu -> à étudier) when the company has trade families. Null when not ranked.
 */
export const RecoTier = z.enum(['tres_bon', 'a_etudier', 'faible']);
/** Known weight ÷ total weight: élevée ≥ 70 % · moyenne ≥ 40 % · faible below. */
export const RecoConfidence = z.enum(['elevee', 'moyenne', 'faible']);
/** suivi = "Suivre" (saved, feeds Suivis) · masque = "Masquer / Pas intéressé" (reason optional). */
export const RecoMarkKind = z.enum(['suivi', 'masque']);
/** Why a notice was hidden: wrong trade · too far · too big · too small · deadline too short · other. */
export const RecoDismissReason = z.enum(['hors_metier', 'trop_loin', 'trop_grand', 'trop_petit', 'delai_court', 'autre']);
export const RecoMark = z.strictObject({
  mark: RecoMarkKind,
  reason: RecoDismissReason.nullable(),
  note: z.string().nullable(),
  markedAtLocal: z.string(),
});

const RecoCore = {
  status: RecoStatus,
  tier: RecoTier.nullable(),
  score: z.number().int().min(0).max(100).nullable(),
  confidence: RecoConfidence.nullable(),
  /** Known weight ÷ total weight, in % (0 when the total is 0). */
  knownPct: z.number().int().min(0).max(100),
  /** The company's own mark on this notice (null = none). */
  mark: RecoMark.nullable(),
};

/** What the shared notice reader did on this notice (tender agent V1): status and when; ia = an ia_metier lift. */
export const RecoAiRead = z.strictObject({
  status: z.enum(['pas_lu', 'lu', 'tronque', 'ecarte']),
  readAtLocal: z.string().nullable(),
  ia: z.boolean(),
});

/** The list's summary: the set-aside reasons (if any) and the three strongest criterion reasons. */
export const RecoSummary = z.strictObject({
  ...RecoCore,
  topReasons: z.array(RecoReason).max(3),
  setAside: z.array(RecoReason),
  /** "6 critères sur 8 correspondent": criteria counted (weight > 0, known) in state pour / all counted criteria. */
  matchCount: z.number().int(),
  criteriaCount: z.number().int(),
  /** Read for the first time since the caller's previous visit (marches_reco.seen). */
  isNew: z.boolean(),
  /** 0505: the trade words found in the object (the mots reason's words), for the card's trade line. */
  matchedWords: z.array(z.string()),
  /** Tender agent V1: present only while the switch marches_veille is on (the "IA" chip, "lu le …"). */
  aiRead: RecoAiRead.optional(),
});
/** The panel's full view: every criterion's reason (in RecoCriterion order) and the set-aside reasons. */
export const RecoDetail = z.strictObject({
  ...RecoCore,
  reasons: z.array(RecoReason),
  setAside: z.array(RecoReason),
  unknownCount: z.number().int(),
  /** Same meaning as on RecoSummary. */
  matchCount: z.number().int(),
  criteriaCount: z.number().int(),
  isNew: z.boolean(),
});

export const RecoListRow = NoticeRow.extend({ reco: RecoSummary });

/**
 * pour_vous = "Recommandés pour vous": every open ranked notice (status classe, no tender yet, not
 * marked) of tier très bon or à étudier (0505: faible stays in Avis publiés) · semaine = the same, first read within the last 7 Casablanca days (rolling; the Accueil
 * digest) · suivis = marked suivi (open or closed) · masques = marked masque · ecartes = set aside
 * automatically by a rule (status ecarte_auto), open, not marked masque (never in both Masqués and Écartés).
 */
export const RecoScope = z.enum(['pour_vous', 'semaine', 'suivis', 'masques', 'ecartes']);
/** pertinence = score, then confiance, then nearest deadline, then id · date_limite = nearest deadline first · recent = newest read first. */
export const RecoSort = z.enum(['pertinence', 'date_limite', 'recent']);

/**
 * tenders.view. Open notices only, except suivis / masques (which also list closed ones). profil_incomplet
 * notices are left out of pour_vous / semaine. Filters (AND-ed): natures (OR-ed among them), newOnly =
 * isNew, dueWeek = daysLeft <= 7, alertId = only the notices matching that saved search (the caller's
 * own; 404 not_found otherwise). hasProfile false -> rows [] for pour_vous / semaine (the set-up card).
 */
export const marchesRecoList = defineOp({
  name: 'marches_reco.list',
  input: z.strictObject({
    scope: RecoScope.default('pour_vous'),
    sort: RecoSort.default('pertinence'),
    natures: z.array(TenderNature).max(3).default([]),
    newOnly: z.boolean().default(false),
    dueWeek: z.boolean().default(false),
    alertId: Id.nullable().default(null),
    /** Tender agent V1: "Lu par l'IA" = only the notices the shared reader tagged with one of the company's trades; nothing while the switch is off. */
    aiOnly: z.boolean().default(false),
    offset: z.number().int().min(0).max(1_000_000).default(0),
    limit: z.number().int().min(1).max(100).default(50),
  }),
  output: z.strictObject({ rows: z.array(RecoListRow), total: z.number().int(), hasProfile: z.boolean() }),
});

/** tenders.view. One notice and its full reasons (followed or not, open or closed). 404 not_found. */
export const marchesRecoGet = defineOp({
  name: 'marches_reco.get',
  input: z.strictObject({ noticeId: Id }),
  output: z.strictObject({ notice: NoticeRow, reco: RecoDetail, hasProfile: z.boolean() }),
});

/**
 * tenders.manage. The company's mark on a notice (upsert: replay-safe): suivi ("Suivre") or masque
 * ("Masquer / Pas intéressé", reason optional; 400 invalid_event when a reason is given with suivi).
 * Marks feed the `retours` criterion. 404 not_found: unknown notice.
 */
export const marchesRecoMark = defineOp({
  name: 'marches_reco.mark',
  input: z.strictObject({
    noticeId: Id,
    mark: RecoMarkKind,
    reason: RecoDismissReason.nullable().default(null),
    note: z.string().trim().max(300).nullable().default(null),
  }),
  output: Ok,
});

/** tenders.manage. Removes the company's mark (nothing to remove = Ok). */
export const marchesRecoUnmark = defineOp({
  name: 'marches_reco.unmark',
  input: z.strictObject({ noticeId: Id }),
  output: Ok,
});

/** Our open tender in an alert or a busy week. */
const AlertTender = z.strictObject({ tenderId: Id, reference: z.string(), deadlineLocal: z.string().nullable(), daysLeft: z.number().int().nullable() });

export const RecoCautions = z.strictObject({
  /** Guarantees active + à libérer + mainlevée demandée. */
  blockedCentimes: z.number().int(),
  /** Guarantees à constituer. */
  toSetUpCentimes: z.number().int(),
  ceilingCentimes: z.number().int().nullable(),
  /** ceiling − blocked − to set up (null without a ceiling). */
  headroomCentimes: z.number().int().nullable(),
});

/**
 * tenders.view. Papers to renew: for the company's open tenders (not no-go), papers asked from everyone
 * whose state on the tender's deadline day is expire or manquant (caller's Drive rights), grouped by doc
 * type, soonest deadline first; plus certificates expiring before an open tender's deadline.
 */
export const marchesRecoPaperAlerts = defineOp({
  name: 'marches_reco.paper_alerts',
  input: z.strictObject({}),
  output: z.strictObject({
    papers: z.array(
      z.strictObject({
        docType: z.string(),
        state: z.enum(['expire', 'manquant']),
        /** The best paper's expiry (null when none is on file). */
        expiresOn: DayText.nullable(),
        tenders: z.array(AlertTender),
      }),
    ),
    certificates: z.array(
      z.strictObject({
        qualificationId: Id,
        sectorCode: z.string(),
        /** null when the certificate row has no qualification code (company_qualifications allows it). */
        qualificationCode: z.string().nullable(),
        className: z.string().nullable(),
        expiresOn: DayText,
        tenders: z.array(AlertTender),
      }),
    ),
  }),
});

/**
 * tenders.view. Busy weeks: 7-day windows holding ≥ maxSameWeek open deadlines (with the tenders), and
 * the cautions block.
 */
export const marchesRecoCapacity = defineOp({
  name: 'marches_reco.capacity',
  input: z.strictObject({}),
  output: z.strictObject({
    maxSameWeek: z.number().int(),
    busyWeeks: z.array(z.strictObject({ from: DayText, to: DayText, count: z.number().int(), tenders: z.array(AlertTender) })),
    cautions: RecoCautions,
  }),
});

/** tenders.view. The Accueil tile, in one call. */
export const marchesRecoDigest = defineOp({
  name: 'marches_reco.digest',
  input: z.strictObject({}),
  output: z.strictObject({
    hasProfile: z.boolean(),
    profileComplete: z.boolean(),
    /** Top 5 of scope semaine with tier ≥ à étudier. */
    picks: z
      .array(
        z.strictObject({
          noticeId: Id,
          object: z.string().nullable(),
          score: z.number().int(),
          tier: RecoTier,
          daysLeft: z.number().int().nullable(),
          deadlineChip: DeadlineChip.nullable(),
          /** Tender agent V1, only while marches_veille is on: the pick was lifted by an AI trade ("IA" chip). */
          ia: z.boolean().optional(),
          /** Tender agent V1, only while marches_veille is on: "lu le …" (the portal page), and "relu le …" after a J-7 / J-2 re-read. */
          readAtLocal: z.string().optional(),
          rereadAtLocal: z.string().nullable().optional(),
        }),
      )
      .max(5),
    /** Further picks of the week (tier ≥ à étudier) beyond the five. */
    morePicks: z.number().int(),
    paperAlerts: z.number().int(),
    busyWeeks: z.number().int(),
    cautions: RecoCautions,
    /** New matches over the caller's saved searches (sum of alerts' newCount). */
    alertsNew: z.number().int(),
  }),
});

/**
 * tenders.view. The caller's visit to Recommandés: moves the caller's own "last visit" cursor (per user
 * and company). isNew on the list = first read after the PREVIOUS visit (the cursor before this one; a
 * first visit counts the last 7 days as new). Calls within 30 minutes keep the same previous visit.
 * Read-only company: the write fails (the web ignores it).
 */
export const marchesRecoSeen = defineOp({
  name: 'marches_reco.seen',
  input: z.strictObject({}),
  output: z.strictObject({ previousVisitLocal: z.string().nullable() }),
});

/**
 * tenders.view. "Avis similaires" under a notice: up to 5 open notices of the same nature sharing at
 * least 2 significant words of the object (accents / case folded, words of 4+ letters, common words
 * left out), most shared words first, then score. The notice itself is left out. 404 not_found.
 */
export const marchesRecoSimilar = defineOp({
  name: 'marches_reco.similar',
  input: z.strictObject({ noticeId: Id }),
  output: z.strictObject({ rows: z.array(RecoListRow.extend({ sharedWords: z.array(z.string()) })).max(5) }),
});

// ---- Alertes (saved searches, per user) ---------------------------------------------------------------

/** A saved search: every set field must match (words: any of them, whole-word like the profile). */
export const RecoAlertFields = z.strictObject({
  label: z.string().trim().min(1).max(80),
  words: z.array(RecoWord).max(20).default([]),
  /** A reco-geo.ts region: one of its place names must appear in the notice's place. */
  regionCode: z.string().max(60).nullable().default(null),
  natures: z.array(TenderNature).max(3).default([]),
  estimateMinCentimes: Amount.nullable().default(null),
  estimateMaxCentimes: Amount.nullable().default(null),
});

export const RecoAlert = z.strictObject({
  id: Id,
  label: z.string(),
  words: z.array(z.string()),
  regionCode: z.string().nullable(),
  natures: z.array(TenderNature),
  estimateMinCentimes: z.number().int().nullable(),
  estimateMaxCentimes: z.number().int().nullable(),
  /** Open notices matching now. */
  matchCount: z.number().int(),
  /** Of those, read after the alert was last opened (or created). */
  newCount: z.number().int(),
  lastOpenedLocal: z.string().nullable(),
});

/** tenders.view. The caller's own saved searches (never another person's), newest first; <= 20 per person. */
export const marchesRecoAlertsList = defineOp({
  name: 'marches_reco.alerts_list',
  input: z.strictObject({}),
  output: z.strictObject({ alerts: z.array(RecoAlert), newTotal: z.number().int() }),
});

/**
 * tenders.view (a personal search, like a saved filter). Creates (alertId null) or replaces one of the
 * caller's alerts. Same clientEventId -> same id; same event, other content -> 400 invalid_event. 409
 * too_many past 20. 400 invalid_event: no criterion at all, min > max, unknown region.
 */
export const marchesRecoAlertSave = defineOp({
  name: 'marches_reco.alert_save',
  input: z.strictObject({ clientEventId: Id, alertId: Id.nullable().default(null), fields: RecoAlertFields }),
  output: z.strictObject({ id: Id }),
});

/** tenders.view. Deletes one of the caller's alerts. 404 not_found. */
export const marchesRecoAlertDelete = defineOp({
  name: 'marches_reco.alert_delete',
  input: z.strictObject({ alertId: Id }),
  output: Ok,
});

/** tenders.view. Marks one of the caller's alerts as opened now (its newCount drops to 0). 404 not_found. */
export const marchesRecoAlertOpen = defineOp({
  name: 'marches_reco.alert_open',
  input: z.strictObject({ alertId: Id }),
  output: Ok,
});

// ---- Analyse (0181, slice R3) -------------------------------------------------------------------------

/** Amount bands on the estimate TTC: b0 < 500 000 DH · b1 500 000 – 2 M · b2 2 M – 5 M · b3 5 M – 20 M · b4 > 20 M. */
export const RecoBand = Band;
export const HistoryResult = z.enum(['gagne', 'perdu']);
export const AmountsBasis = z.enum(['ht', 'ttc']);

/** An old result typed or pasted (no person's name anywhere). */
export const HistoryFields = z.strictObject({
  decidedOn: DayText,
  nature: TenderNature,
  procedure: TenderProcedure.nullable().default(null),
  reference: z.string().trim().min(1).max(120).nullable().default(null),
  /** The public body. */
  buyerName: z.string().trim().min(1).max(200),
  buyerType: BuyerType.nullable().default(null),
  place: z.string().trim().min(1).max(200).nullable().default(null),
  object: z.string().trim().min(1).max(2000),
  estimateCentimes: Amount.nullable().default(null),
  ourAmountCentimes: Amount.nullable().default(null),
  winningAmountCentimes: Amount.nullable().default(null),
  /** Basis of our amount and the winner's (Q4: TTC unless said). */
  amountsBasis: AmountsBasis.default('ttc'),
  result: HistoryResult,
  /** gagne → null or 1. */
  ourRank: z.number().int().min(1).max(999).nullable().default(null),
  note: z.string().trim().max(500).nullable().default(null),
});

export const HistoryRow = z.strictObject({
  id: Id,
  decidedOn: DayText,
  nature: TenderNature,
  procedure: TenderProcedure.nullable(),
  reference: z.string().nullable(),
  buyerName: z.string(),
  buyerType: BuyerType.nullable(),
  place: z.string().nullable(),
  object: z.string(),
  estimateCentimes: z.number().int().nullable(),
  ourAmountCentimes: z.number().int().nullable(),
  winningAmountCentimes: z.number().int().nullable(),
  amountsBasis: AmountsBasis,
  result: z.enum(['gagne', 'perdu', 'public']),
  ourRank: z.number().int().nullable(),
  note: z.string().nullable(),
  createdAtLocal: z.string(),
});

const HistoryListQuery = listQuery({
  filters: ['gagne', 'perdu', 'travaux', 'fournitures', 'services'],
  groupBys: ['result', 'nature'],
  searchFields: ['words', 'buyer', 'reference'],
  sortFields: ['decided', 'estimate'],
  defaultSort: { field: 'decided', dir: 'desc' },
});

/** tenders.view. Old results typed in (results OR-ed, natures OR-ed). */
export const marchesRecoHistoryList = defineOp({
  name: 'marches_reco.history_list',
  input: HistoryListQuery,
  output: listPage(HistoryRow),
});

/**
 * tenders.manage. Creates (entryId null) or replaces one old result. Same clientEventId -> same id, nothing
 * doubled; same event with other content -> 400 invalid_event. 404 not_found: unknown entryId.
 */
export const marchesRecoHistorySave = defineOp({
  name: 'marches_reco.history_save',
  input: z.strictObject({ clientEventId: Id, entryId: Id.nullable().default(null), fields: HistoryFields }),
  output: z.strictObject({ id: Id }),
});

/** tenders.manage. Pasted from a spreadsheet: all or nothing (≤ 500 rows). Same event -> same count. */
export const marchesRecoHistoryImport = defineOp({
  name: 'marches_reco.history_import',
  input: z.strictObject({ clientEventId: Id, rows: z.array(HistoryFields).min(1).max(500) }),
  output: z.strictObject({ count: z.number().int() }),
});

/** tenders.manage. Deletes one old result (audited). 404 not_found. */
export const marchesRecoHistoryDelete = defineOp({
  name: 'marches_reco.history_delete',
  input: z.strictObject({ entryId: Id }),
  output: Ok,
});

/** One cut of the win / loss patterns. ratePct null under 5 decided ("trop peu pour un taux"). */
export const PatternCut = z.strictObject({
  key: z.string(),
  decided: z.number().int(),
  won: z.number().int(),
  lost: z.number().int(),
  ratePct: z.number().int().nullable(),
});

/**
 * tenders.view. Win / loss per cut, over decided tenders (gagne / perdu) and old results. Keys:
 * natureBand 'travaux|b1' (band 'inconnue' without an estimate); buyerType a BuyerType or 'inconnu';
 * family a domaine label ('autre' when none matches); zone a zone label ('autre'); procedure a
 * TenderProcedure or 'inconnue'. family and zone count a result once per matching label (a result matching
 * two families counts in both), so their decided sums can exceed total. dismissReasons: counts of the
 * company's "masqué" marks per reason.
 */
export const marchesRecoPatterns = defineOp({
  name: 'marches_reco.patterns',
  input: z.strictObject({}),
  output: z.strictObject({
    total: z.number().int(),
    won: z.number().int(),
    natureBand: z.array(PatternCut),
    buyerType: z.array(PatternCut),
    family: z.array(PatternCut),
    zone: z.array(PatternCut),
    procedure: z.array(PatternCut),
    dismissReasons: z.array(z.strictObject({ reason: RecoDismissReason, count: z.number().int() })),
  }),
});

/** One cut of the price position. Medians null under 3 rows (the rows are listed instead). */
export const PriceCut = z.strictObject({
  key: z.string(),
  n: z.number().int(),
  medianGapPct: z.number().nullable(),
  minGapPct: z.number().nullable(),
  maxGapPct: z.number().nullable(),
});

/**
 * tenders.view. Our price against the winner's on lost results having both amounts (gap = (ours −
 * winner) / winner, in %, one decimal). A win never enters the gap. Tender losses count as TTC (Q4);
 * old results carry their basis: the gap is within one row, so the basis cancels; the % of the estimate
 * (TTC) uses TTC rows only, and HT rows are counted in notComparable for it.
 */
export const marchesRecoPricePosition = defineOp({
  name: 'marches_reco.price_position',
  input: z.strictObject({}),
  output: z.strictObject({
    family: z.array(PriceCut),
    natureBand: z.array(PriceCut),
    buyerType: z.array(PriceCut),
    rows: z
      .array(
        z.strictObject({
          source: z.enum(['tender', 'history']),
          id: Id,
          decidedOn: DayText,
          nature: TenderNature,
          object: z.string(),
          ourAmountCentimes: z.number().int(),
          winningAmountCentimes: z.number().int(),
          amountsBasis: AmountsBasis,
          gapPct: z.number(),
        }),
      )
      .max(200),
    oursPctOfEstimate: z.number().nullable(),
    winnerPctOfEstimate: z.number().nullable(),
    notComparable: z.number().int(),
  }),
});

// ---- Analyse, the full picture (1626) ------------------------------------------------------------------

const Count = z.number().int();
const Centimes = z.number().int();
/** The period in months, the current one included ("12" = this month and the 11 before). */
export const ANALYSE_MONTHS = [3, 6, 12, 24, 36] as const;
const AnalysePeriod = z.strictObject({
  months: z.union([z.literal(3), z.literal(6), z.literal(12), z.literal(24), z.literal(36)]).default(12),
  nature: TenderNature.nullable().default(null),
});
const MonthText = z.string().regex(/^\d{4}-\d{2}$/);
/**
 * unknownAmounts = results of the period without an amount or on an HT basis: never added to wonCentimes / lostCentimes
 * (TTC only). A won tender counts the lots won only. ratePct null under 5 decided.
 */
const OverviewFigures = z.strictObject({
  followed: Count,
  submitted: Count,
  won: Count,
  lost: Count,
  ratePct: Count.nullable(),
  wonCentimes: Centimes,
  lostCentimes: Centimes,
  unknownAmounts: Count,
});
const ActivityCut = PatternCut.extend({ followed: Count, submitted: Count, wonCentimes: Centimes });
const MoneyCut = z.strictObject({ key: z.string(), count: Count, centimes: Centimes });

/**
 * tenders.view. Our tenders and results over a period (from the 1st of the month), against the same length just before.
 * `open`, `weeks` (deadlines of the 8 weeks from this Monday) and `cautions` are today's state, whatever the period;
 * `cautions` ignores the nature. funnel = the tenders added in the period and what became of them. gaps = our lost
 * prices against the winner's ('under' = we were not dearer). rivals = who won what we lost, when the name was typed.
 */
export const marchesRecoOverview = defineOp({
  name: 'marches_reco.overview',
  input: AnalysePeriod,
  output: z.strictObject({
    from: DayText,
    to: DayText,
    current: OverviewFigures,
    previous: OverviewFigures,
    open: z.strictObject({ preparing: Count, preparingEstimateCentimes: Centimes, waiting: Count, waitingBidCentimes: Centimes }),
    funnel: z.strictObject({ followed: Count, go: Count, submitted: Count, won: Count, lost: Count, noGo: Count, cancelled: Count }),
    months: z.array(z.strictObject({ month: MonthText, followed: Count, submitted: Count, won: Count, lost: Count, wonCentimes: Centimes })),
    natures: z.array(ActivityCut),
    buyersTotal: Count,
    buyers: z.array(ActivityCut.extend({ lastOn: DayText })).max(15),
    team: z.array(ActivityCut.extend({ openNow: Count })),
    rivals: z.array(z.strictObject({ name: z.string(), count: Count, totalCentimes: Centimes, lastOn: DayText, medianGapPct: z.number().nullable() })).max(15),
    gaps: z.strictObject({ under: Count, to2: Count, to5: Count, to10: Count, to20: Count, over20: Count }),
    second: Count,
    speed: z.strictObject({ toFileDays: Count.nullable(), beforeDeadlineDays: Count.nullable(), toResultDays: Count.nullable() }),
    weeks: z.array(z.strictObject({ from: DayText, count: Count })),
    cautions: z.strictObject({
      blockedCentimes: Centimes,
      blockedCount: Count,
      toSetUpCentimes: Centimes,
      overdueCentimes: Centimes,
      overdueCount: Count,
      kinds: z.array(MoneyCut),
      banks: z.array(MoneyCut).max(10),
    }),
    results: z
      .array(
        z.strictObject({
          source: z.enum(['tender', 'history', 'contract']),
          id: Id,
          decidedOn: DayText,
          reference: z.string().nullable(),
          object: z.string(),
          buyerName: z.string(),
          result: HistoryResult,
          ourRank: Count.nullable(),
          ourCentimes: Centimes.nullable(),
          winnerCentimes: Centimes.nullable(),
          basis: AmountsBasis,
          gapPct: z.number().nullable(),
          winnerName: z.string().nullable(),
          lostReason: z.string().nullable(),
        }),
      )
      .max(20),
  }),
});

const MarketCut = z.strictObject({ key: z.string(), count: Count, open: Count, followed: Count, estimateCentimes: Centimes });

/**
 * tenders.view. The public notices Mosaid first read in the period. followed = this company made a tender from it.
 * regions: a code of RECO_REGIONS or 'inconnue'; a place naming two regions counts in both. Estimates are TTC;
 * withoutEstimate = notices that print none.
 */
export const marchesRecoMarket = defineOp({
  name: 'marches_reco.market',
  input: AnalysePeriod,
  output: z.strictObject({
    from: DayText,
    to: DayText,
    total: Count,
    open: Count,
    closingWeek: Count,
    followed: Count,
    estimateCentimes: Centimes,
    withoutEstimate: Count,
    medianEstimateCentimes: Centimes.nullable(),
    medianDaysToBid: Count.nullable(),
    months: z.array(z.strictObject({ month: MonthText, count: Count, followed: Count, estimateCentimes: Centimes })),
    natures: z.array(MarketCut),
    bands: z.array(MarketCut),
    procedures: z.array(MarketCut),
    regions: z.array(MarketCut),
    buyersTotal: Count,
    buyers: z.array(MarketCut).max(15),
  }),
});

/** contracts.view. Today's state of the contracts (public and private, as contracts.list). billed = décomptes invoiced, not cancelled, TTC. */
export const marchesRecoContracts = defineOp({
  name: 'marches_reco.contracts',
  input: z.strictObject({}),
  output: z.strictObject({
    total: Count,
    running: Count,
    runningCentimes: Centimes,
    runningBilledCentimes: Centimes,
    amendmentsCentimes: Centimes,
    lateCount: Count,
    worstLateDays: Count,
    payments: z.strictObject({
      waitingCount: Count,
      waitingCentimes: Centimes,
      lateCount: Count,
      lateCentimes: Centimes,
      worstLateDays: Count,
      interestCentimes: Centimes,
      medianDaysToPay: Count.nullable(),
    }),
    statuses: z.array(MoneyCut),
    rows: z
      .array(
        z.strictObject({
          id: Id,
          number: z.string(),
          object: z.string(),
          customerName: z.string(),
          status: z.string(),
          initialCentimes: Centimes,
          currentCentimes: Centimes,
          billedCentimes: Centimes,
          plannedEnd: DayText.nullable(),
          daysLate: Count,
        }),
      )
      .max(20),
  }),
});

/** Slices R1 + R3 (database 0180 – 0182): registered in the API, part of ALL_OPS. */
export const RECO_OPS = [
  marchesRecoProfileGet,
  marchesRecoProfileSave,
  marchesRecoList,
  marchesRecoGet,
  marchesRecoMark,
  marchesRecoUnmark,
  marchesRecoPaperAlerts,
  marchesRecoCapacity,
  marchesRecoDigest,
  marchesRecoSeen,
  marchesRecoSimilar,
  marchesRecoAlertsList,
  marchesRecoAlertSave,
  marchesRecoAlertDelete,
  marchesRecoAlertOpen,
  marchesRecoHistoryList,
  marchesRecoHistorySave,
  marchesRecoHistoryImport,
  marchesRecoHistoryDelete,
  marchesRecoPatterns,
  marchesRecoPricePosition,
  marchesRecoOverview,
  marchesRecoMarket,
  marchesRecoContracts,
] as const;
