// Display only: the defaults the database itself creates in French (units, loss reasons, tender paper templates,
// drive sub-folders, task stages, ledger journals) read in Arabic when the interface is Arabic. A value is matched on
// its exact seeded spelling, so a name a person typed or renamed is shown as typed. The stored value never changes:
// inputs, search filters and ops keep it. Kept out of the i18n catalogues (and the first load): the key is the stored
// French name. Loaded with the screens that show these values.
import { i18n } from './index';

function seeded(map: Record<string, string>, value: string): string {
  return i18n.language === 'ar' && Object.hasOwn(map, value) ? map[value]! : value;
}

/** db/migrations/1587 units, plus the spellings quotes already read in Arabic (unité, piece, heure). */
const UNITS: Record<string, string> = {
  'pièce': 'قطعة', piece: 'قطعة', 'unité': 'وحدة', unite: 'وحدة', kg: 'كلغ', m: 'م', 'm²': 'م²', 'm³': 'م³', ml: 'م.ط',
  h: 'ساعة', heure: 'ساعة', jour: 'يوم', lot: 'دفعة', forfait: 'جزافي',
};
/** The French plurals of the units the database creates; a symbol (kg, m²) or a typed unit is never changed. */
const SEEDED_PLURALS: Record<string, string> = {
  'pièce': 'pièces', piece: 'pièces', 'unité': 'unités', unite: 'unités', jour: 'jours', heure: 'heures', lot: 'lots', forfait: 'forfaits',
};
/** A French unit after a quantity: plural from 2 on (« 60 pièces », « 1,5 pièce »), its capital kept. */
export function pluralUnit(unit: string, qty: string | number | null | undefined, plurals: Record<string, string> = SEEDED_PLURALS): string {
  if (!(Math.abs(Number(qty ?? 0)) >= 2)) return unit;
  const plural = plurals[unit.toLowerCase()];
  if (plural === undefined) return unit;
  return unit[0] === unit[0]!.toLowerCase() ? plural : plural[0]!.toUpperCase() + plural.slice(1);
}

/**
 * A unit is matched whatever its capital, as quotes did before; anything not in the list is the company's own.
 * `qty`: the quantity it follows, as the server sends it ("60.000"), for the French plural. Arabic keeps the singular.
 */
export function unitLabel(code: string, qty?: string | number | null): string {
  const key = code.trim().toLowerCase();
  if (i18n.language !== 'ar') return pluralUnit(code, qty);
  return Object.hasOwn(UNITS, key) ? UNITS[key]! : code;
}

/** db/migrations/0145 crm_lost_reasons. */
const LOST_REASONS: Record<string, string> = {
  'Trop cher': 'الثمن مرتفع',
  'Nous ne disposons pas de personnes/compétences': 'لا نتوفر على الأشخاص أو الكفاءات',
  'Pas assez de stock': 'المخزون غير كافٍ',
};
export const lostReasonLabel = (name: string): string => seeded(LOST_REASONS, name);

/** db/migrations/0068 and 0216 tender_requirement_templates (the dossier's papers are copied from them). */
const TENDER_PAPERS: Record<string, string> = {
  "Déclaration sur l'honneur": 'تصريح بالشرف',
  'Pièces justifiant les pouvoirs du signataire': 'الوثائق المثبتة لصلاحيات الموقِّع',
  'Récépissé de la caution provisoire': 'وصل الضمانة المؤقتة',
  'Certificat de qualification et de classification': 'شهادة التأهيل والتصنيف',
  'Attestation de situation fiscale': 'الشهادة الجبائية',
  'Attestation CNSS': 'شهادة CNSS',
  "Certificat d'immatriculation au registre de commerce": 'شهادة التقييد في السجل التجاري',
  'Note sur les moyens humains et techniques': 'مذكرة حول الوسائل البشرية والتقنية',
  'Attestations de références': 'شهادات المراجع',
  "Acte d'engagement": 'عقد الالتزام',
  'Bordereau des prix — détail estimatif': 'جدول الأثمان — البيان التقديري',
  'Dossier technique (fiches techniques, prospectus, échantillons)': 'الملف التقني (بطاقات تقنية، منشورات، عينات)',
  'Note méthodologique': 'مذكرة منهجية',
  'Moyens humains et références du personnel': 'الوسائل البشرية ومراجع المستخدمين',
};
export const tenderPaperLabel = (label: string): string => seeded(TENDER_PAPERS, label);

/** The numbered sub-folders of a tender (0068), a contract (0130) and a site (0079). */
const SUB_FOLDERS: Record<string, string> = {
  "1 Dossier d'appel d'offres": '1 ملف طلب العروض', '2 Soumission': '2 العرض المقدَّم', '3 Marché notifié': '3 الصفقة المبلَّغة',
  '4 Ordres de service': '4 أوامر الخدمة', '5 Attachements et décomptes': '5 كشوف الأشغال والحسابات', '6 Cautions': '6 الكفالات',
  '7 Avenants': '7 الملحقات', '8 Réceptions': '8 التسلّمات', '9 Courriers': '9 المراسلات',
  '1 Marché notifié': '1 الصفقة المبلَّغة', '2 Ordres de service': '2 أوامر الخدمة',
  '3 Attachements et décomptes': '3 كشوف الأشغال والحسابات', '4 Cautions': '4 الكفالات', '5 Avenants': '5 الملحقات',
  '6 Réceptions': '6 التسلّمات', '7 Courriers': '7 المراسلات',
  '1 Contrat': '1 العقد', '2 Plans': '2 التصاميم', '3 Situations': '3 كشوف الوضعية', '4 Sous-traitants': '4 المقاولون من الباطن',
  '5 Journal et photos': '5 اليومية والصور', '6 Réception': '6 التسلّم',
};
export const subFolderLabel = (name: string): string => seeded(SUB_FOLDERS, name);

/** db/migrations/0066 project_task_stages. */
const TASK_STAGES: Record<string, string> = { 'À faire': 'للإنجاز', 'En cours': 'قيد الإنجاز', 'Terminé': 'منتهية' };
export const taskStageLabel = (name: string): string => seeded(TASK_STAGES, name);

/** db/migrations/0300 ledger_journals. */
const JOURNALS: Record<string, string> = {
  Ventes: 'المبيعات', Achats: 'المشتريات', Banque: 'البنك', Caisse: 'الصندوق', Stock: 'المخزون',
  'Opérations diverses': 'العمليات المتنوعة', 'À-nouveaux': 'الأرصدة المنقولة',
};
export const journalLabel = (name: string): string => seeded(JOURNALS, name);
