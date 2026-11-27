// Tender agent V1 (spec specs/agent-tenders-2026-11-27.md §3a / §3b / §7; database 0696-0699): what the
// shared notice reader read on a public notice, shown to a company ONLY while its switch marches_veille is
// on (null otherwise), and the "Signaler une erreur" report (reason codes only, never free text).
//
// The reading holds codes and source spans: each item's span is the matching part of the notice's own
// cleaned field (never the model's words); the web shows it escaped inside <bdi>. Trade and requirement
// codes are a closed list (knowledge/commun/notice-tags.yaml; the codes and words below are a copy, a test
// keeps the two equal). Requirements never change points; a trade code lifts a notice to "À étudier" at
// most (marches_reco, support ia_metier).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, Ok } from './common.js';

/** A trade (métier) with its key words, French and Arabic (copy of notice-tags.yaml, version 1.0.0). */
export interface TradeDef {
  code: string;
  words_fr: readonly string[];
  words_ar: readonly string[];
}

export const NOTICE_TAGS_VERSION = '1.2.0';

export const TRADES: readonly TradeDef[] = Object.freeze([
  { code: 'gros_oeuvre', words_fr: ['gros oeuvre', 'construction', 'maçonnerie', 'béton', 'bâtiment', 'réhabilitation', 'extension'], words_ar: ['بناء', 'تشييد', 'خرسانة', 'بنايات', 'تأهيل', 'توسيع'] },
  { code: 'voirie', words_fr: ['voirie', 'route', 'routes', 'routier', 'chaussée', 'piste', 'trottoir', 'vrd', 'revêtement routier'], words_ar: ['طريق', 'طرق', 'طرقات', 'مسالك', 'مسلك', 'رصيف', 'أرصفة', 'تعبيد'] },
  { code: 'eau_assainissement', words_fr: ['assainissement', 'eau potable', 'adduction', "réseau d'eau", 'égout', 'épuration', 'canalisation', 'forage', 'puits', 'réservoir', 'pompage', "points d'eau", "production d'eau"], words_ar: ['تطهير', 'ماء صالح للشرب', 'قنوات', 'شبكة الماء', 'تزويد بالماء', 'ثقب', 'بئر', 'آبار', 'خزان'] },
  { code: 'electricite', words_fr: ['électricité', 'électrique', 'éclairage', 'électrification', 'câblage', 'transformateur'], words_ar: ['كهرباء', 'كهربائية', 'إنارة', 'كهربة', 'محول'] },
  { code: 'plomberie', words_fr: ['plomberie', 'sanitaire', 'sanitaires', 'robinetterie'], words_ar: ['ترصيص', 'مرافق صحية', 'صنابير'] },
  { code: 'menuiserie', words_fr: ['menuiserie', 'aluminium', 'ferronnerie', 'portes', 'fenêtres'], words_ar: ['نجارة', 'ألمنيوم', 'حدادة', 'أبواب', 'نوافذ'] },
  { code: 'peinture_revetements', words_fr: ['peinture', 'enduit', 'carrelage', 'faux plafond', 'revêtement de sol', 'revêtements spéciaux', 'revêtement spécial'], words_ar: ['صباغة', 'طلاء', 'تبليط', 'زليج', 'سقف مستعار'] },
  { code: 'etancheite', words_fr: ['étanchéité', 'isolation', 'toiture'], words_ar: ['عزل', 'كتامة', 'سطوح'] },
  { code: 'climatisation', words_fr: ['climatisation', 'chauffage', 'ventilation', 'cvc'], words_ar: ['تكييف', 'تبريد', 'تدفئة', 'تهوية'] },
  { code: 'espaces_verts', words_fr: ['espaces verts', 'jardin', 'jardins', 'plantation', 'arrosage', 'paysager'], words_ar: ['مساحات خضراء', 'حدائق', 'حديقة', 'غرس', 'سقي', 'بستنة'] },
  { code: 'terrassement', words_fr: ['terrassement', 'terrassements', 'déblai', 'remblai', 'nivellement'], words_ar: ['حفر', 'ردم', 'تسوية', 'أشغال ترابية'] },
  { code: 'charpente_metallique', words_fr: ['charpente métallique', 'structure métallique', 'hangar', 'charpente'], words_ar: ['هياكل معدنية', 'هيكل معدني', 'مستودع معدني'] },
  { code: 'nettoyage', words_fr: ['nettoyage', 'propreté', 'entretien des locaux'], words_ar: ['نظافة', 'تنظيف'] },
  { code: 'gardiennage', words_fr: ['gardiennage', 'surveillance', 'sécurité des locaux'], words_ar: ['حراسة', 'مراقبة'] },
  { code: 'fournitures_bureau', words_fr: ['fournitures de bureau', 'papeterie', 'consommables'], words_ar: ['لوازم المكتب', 'أدوات مكتبية', 'ورق'] },
  { code: 'informatique', words_fr: ['informatique', 'ordinateur', 'ordinateurs', 'imprimante', 'logiciel'], words_ar: ['معلوميات', 'حواسيب', 'حاسوب', 'طابعة', 'برنامج معلوماتي'] },
  { code: 'mobilier', words_fr: ['mobilier', 'meubles', 'tables', 'chaises'], words_ar: ['أثاث', 'كراسي', 'طاولات'] },
  { code: 'transport_engins', words_fr: ['transport', 'location de véhicules', "location d'engins", 'camion', 'engins'], words_ar: ['نقل', 'كراء السيارات', 'كراء الآليات', 'شاحنة', 'آليات'] },
  { code: 'etudes_controle', words_fr: ['étude', 'études', "bureau d'études", 'contrôle technique', 'topographique', 'géotechnique', 'suivi des travaux', 'assistance technique', 'essais', 'contrôle de la qualité', 'contrôle des travaux', 'supervision'], words_ar: ['دراسة', 'دراسات', 'مكتب الدراسات', 'مراقبة تقنية', 'طبوغرافية', 'جيوتقنية', 'تتبع الأشغال'] },
  { code: 'restauration', words_fr: ['restauration', 'repas', 'alimentation', 'denrées alimentaires'], words_ar: ['إطعام', 'تغذية', 'وجبات', 'مواد غذائية'] },
] as const);

export const TRADE_CODES = [
  'gros_oeuvre',
  'voirie',
  'eau_assainissement',
  'electricite',
  'plomberie',
  'menuiserie',
  'peinture_revetements',
  'etancheite',
  'climatisation',
  'espaces_verts',
  'terrassement',
  'charpente_metallique',
  'nettoyage',
  'gardiennage',
  'fournitures_bureau',
  'informatique',
  'mobilier',
  'transport_engins',
  'etudes_controle',
  'restauration',
] as const;
export const TradeCode = z.enum(TRADE_CODES);
export type TradeCode = z.infer<typeof TradeCode>;

export const REQUIREMENT_CODES = ['visite_obligatoire', 'echantillons', 'agrement_requis', 'reunion_obligatoire', 'marque_imposee'] as const;
export const RequirementCode = z.enum(REQUIREMENT_CODES);

/** The notice fields a quote may cite (a lot item: the lot's own object / qualification / agréments only). */
export const NOTICE_AI_FIELDS = ['object', 'buyer_name', 'place', 'activity_domains', 'agrements', 'qualification_text', 'meeting'] as const;
export const LOT_AI_FIELDS = ['object', 'qualification_text', 'agrements'] as const;
export const NoticeAiField = z.enum(NOTICE_AI_FIELDS);

/** Report reasons (fixed list, no free text). */
export const NoticeAiReportReason = z.enum(['mauvais_metier', 'exigence_fausse', 'mauvais_lot', 'autre']);

/** 'trade:<code>:<lot|->' or 'req:<code>:<lot|->': one item of a reading. */
export const NoticeAiItemKey = z.string().regex(/^(trade|req):[a-z][a-z_]{1,39}:(-|[0-9]{1,3})$/);

export const NoticeAiItem = z.strictObject({
  key: NoticeAiItemKey,
  kind: z.enum(['trade', 'req']),
  code: z.string(),
  lotNo: z.number().int().nullable(),
  field: NoticeAiField,
  /** The matching span of the cleaned source field (never the model's string). */
  span: z.string().max(300),
});

/**
 * pas_lu = not read yet, failed for good, or not tagged (e.g. Arabic under the quality bar) · lu · tronque = read
 * on a cut text (lots past the cut not tagged) · ecarte = the text seemed to steer the model, nothing kept.
 */
export const NoticeAiStatus = z.enum(['pas_lu', 'lu', 'tronque', 'ecarte']);

export const NoticeAiReading = z.strictObject({
  status: NoticeAiStatus,
  /** When the AI read it ("lu le …"), Casablanca wall clock; null when not read. */
  readAtLocal: z.string().nullable(),
  /** When the importer read the portal page again before the deadline (J-7 / J-2, Ali 2026-11-27); null = never. */
  rereadAtLocal: z.string().nullable(),
  items: z.array(NoticeAiItem),
  /** Item keys the caller already reported. */
  myReports: z.array(z.strictObject({ key: NoticeAiItemKey, reason: NoticeAiReportReason })),
});

/** tenders.view. The AI reading of one notice; null while the company's switch marches_veille is off. 404 unknown notice. */
export const noticeAiGet = defineOp({
  name: 'notice_ai.get',
  input: z.strictObject({ noticeId: Id }),
  output: z.strictObject({ reading: NoticeAiReading.nullable() }),
});

/**
 * tenders.view. "Signaler une erreur" on one item (replay-safe upsert: the caller's last reason wins). 404 when the
 * switch is off or the notice unknown; 400 invalid_event when the item is not in the current reading.
 */
export const noticeAiReport = defineOp({
  name: 'notice_ai.report',
  input: z.strictObject({ noticeId: Id, itemKey: NoticeAiItemKey, reason: NoticeAiReportReason }),
  output: Ok,
});

export const NOTICE_AI_OPS = [noticeAiGet, noticeAiReport] as const;
