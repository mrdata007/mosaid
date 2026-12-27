// One catalogue from an import line's code (+ parameters) to a French sentence (plan D8), used by the
// screen and by the report file. Codes are the engine's own (below) or any API / database error code a
// line's op answered (the same code the form would show). Parameters are plain values already masked
// by the API (a personal value never reaches a message in full). Unknown code -> a generic sentence
// naming the code, never an exception.

import { IMPORT_TARGET_METAS } from './fields.js';

export type ImportMessageParams = Readonly<Record<string, string | number | null>>;

/** Codes made by the import engine itself (not by an op). */
export const IMPORT_ENGINE_CODES = [
  // a required column is empty on this line ({field})
  'required_missing',
  'due_before_invoice',
  'unknown_product_type',
  // a value that cannot be read for its column ({field}, {value}?)
  'invalid_value',
  // the same key twice in the file ({field}, {firstLine})
  'duplicate_in_file',
  // already imported by an earlier file (import_refs)
  'already_imported',
  // already in the ERP (typed by hand or from Odoo): linked, never changed
  'exists',
  // several records match the name ({count})
  'ambiguous_match',
  // a value that refers to nothing in the company ({field})
  'not_found_ref',
  // a masked value (••) sent back
  'masked_value',
  // an all-or-nothing file: another line was refused, so nothing was written
  'blocked_by_other_line',
  // a total / footer line under the data ("Total clients exportés", "TOTAL", "Sous-total"): not a record ({value}?)
  'footer_skipped',
  // a cell that holds a formula with no saved value (the file was never saved by Excel) ({field}?, {column}?)
  'formula_no_value',
  // a hidden column of the sheet, left out of the import ({column})
  'hidden_column_ignored',
  // an empty line inside the data (BUG-7): skipped without a word, never a refusal
  'blank_line',
  // S2-2 (whole file, opening invoices): "Reste à payer" read from a TTC column while a paid column is
  // left out ({column}, {paid})
  'open_amount_is_ttc',
  // Odoo 18 export rules (items): a « Biens » row with no stockable flag ({value}, {field}); a serial-number
  // article kept as lot tracking ({field}, {value})
  'goods_type_unknown',
  'serial_tracking_as_lot',
  // partners: a 15-digit number found in the RC / IF column was taken as the ICE ({field}, {value})
  'ice_from_other_column',
  // opening invoices (Odoo account.move rows): why a row is not an open MAD invoice ({value}?, {field}?)
  'currency_not_mad',
  'open_item_not_posted',
  'open_item_not_open',
  'open_item_in_payment',
  'open_item_wrong_type',
  'credit_note_refused',
  // whole file (opening invoices): no currency, state or document-type column
  'open_file_unchecked',
  // opening invoices, Odoo columns mapped: neither the type nor the signed residual is there / the two residuals differ
  'open_file_needs_type',
  'amount_mismatch',
] as const;
export type ImportEngineCode = (typeof IMPORT_ENGINE_CODES)[number];

/**
 * Machine reasons a value parser answers (contract values.ts: parseMoney, parseDate…) -> French. A
 * target may pass them as {reason}; the user never sees the raw word ("not_a_number").
 */
const REASONS = {
  not_a_number: "ce n'est pas un nombre",
  ambiguous_amount: 'montant ambigu (1,234) : écrivez 1234 pour mille deux cent trente-quatre, ou arrondissez à deux décimales, par exemple 1,23',
  more_than_2_decimals: 'plus de 2 décimales : arrondissez le montant à deux décimales, par exemple 12,35',
  too_large: 'nombre trop grand',
  not_a_date: 'date illisible (JJ/MM/AAAA ou AAAA-MM-JJ)',
  ice_format: '15 chiffres',
  too_long: 'trop long',
  negative: 'ne peut pas être négatif',
  email_format: 'adresse e-mail incorrecte (exemple : contact@example.com)',
  email_several: 'une seule adresse e-mail par client',
};

const AR_REASONS: Record<keyof typeof REASONS, string> = {
  not_a_number: 'أدخل رقماً.',
  ambiguous_amount: 'الفاصل في 1,234 ملتبس. إذا كنت تقصد ألفاً ومئتين وأربعة وثلاثين فاكتب 1234. إذا كنت تقصد مبلغاً عشرياً فقرّبه إلى منزلتين واكتب مثلاً 1,23.',
  more_than_2_decimals: 'قرّب المبلغ إلى منزلتين عشريتين على الأكثر، مثلاً 12,35.',
  too_large: 'العدد أكبر من الحد المقبول. تحقّق من القيمة المدخلة.',
  not_a_date: 'أدخل تاريخاً بصيغة يوم/شهر/سنة أو سنة-شهر-يوم.',
  ice_format: 'يجب أن يتكوّن المعرّف الموحد للمقاولة من 15 رقماً.',
  too_long: 'القيمة طويلة جداً. اختصرها.',
  negative: 'أدخل صفراً أو عدداً موجباً.',
  email_format: 'عنوان بريد إلكتروني غير صالح (مثال: contact@example.com).',
  email_several: 'أدخل عنواناً واحداً فقط لكل زبون.',
};

function arabicReason(p: ImportMessageParams): string {
  const reason = String(p.reason ?? '');
  return Object.hasOwn(AR_REASONS, reason) ? ` ${AR_REASONS[reason as keyof typeof AR_REASONS]}` : '';
}

/** A {reason} as shown: a known machine word translated; any other snake_case word never shown raw. */
export function importReason(reason: string | number | null | undefined): string | null {
  if (reason === undefined || reason === null || reason === '') return null;
  const r = String(reason);
  if (Object.prototype.hasOwnProperty.call(REASONS, r)) return REASONS[r as keyof typeof REASONS];
  return /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(r) ? null : r;
}

const val = (p: ImportMessageParams): string => (p.value !== undefined && p.value !== null && p.value !== '' ? ` (${p.value})` : '');
const why = (p: ImportMessageParams): string => {
  const r = importReason(p.reason);
  return r ? ` — ${r}` : '';
};

type Sentence = (p: ImportMessageParams) => string;
const SENTENCES = {
  required_missing: (p) => `${label(p.field)} est obligatoire`,
  invalid_value: (p) => `${label(p.field)} : valeur illisible${val(p)}${why(p)}`,
  duplicate_in_file: (p) => `${label(p.field)} déjà présent à la ligne ${p.firstLine ?? '?'} du fichier`,
  already_imported: () => 'déjà importé par un fichier précédent',
  // {name}: the record already in Mosaid when it is found by another key (same ICE, another name)
  exists: (p) => (p.name ? `existe déjà : ${p.name} (même ${p.by ?? 'ICE'}, laissé tel quel)` : 'existe déjà dans Mosaid : laissé tel quel'),
  ambiguous_match: (p) => `${p.field ? `${label(p.field)} : ` : ''}plusieurs fiches portent ce nom${p.count ? ` (${p.count})` : ''}`,
  // {hint}: what to do (T2: the option that creates missing units)
  not_found_ref: (p) => `${label(p.field)} introuvable${p.value !== undefined && p.value !== null && p.value !== '' ? ` : « ${p.value} »` : ''}${p.hint ? ` — ${p.hint}` : ''}`,
  due_before_invoice: () => 'L’échéance est antérieure à la date de facturation.',
  unknown_product_type: (p) => `Type « ${p.value ?? ''} » inconnu. Choisissez stockable, service ou consommable.`,
  goods_type_unknown: (p) =>
    `Type « ${p.value ?? 'Biens'} » : Le fichier ne dit pas s'il est stockable ou consommable sans la colonne « ${p.field ?? "Suivi de l'inventaire"} ». Ajoutez cette colonne, ou choisissez le type des biens à l'étape Colonnes.`,
  serial_tracking_as_lot: (p) =>
    `${label(p.field)}${val(p)} : Mosaid suit les lots, pas chaque numéro de série. L'article est suivi par lot (un numéro de série = un lot), vérifiez.`,
  ice_from_other_column: (p) => `${label(p.field)} : numéro de 15 chiffres repris comme ICE${p.value ? ` (${p.value})` : ''}, vérifiez`,
  currency_not_mad: (p) => `Devise${val(p)} : Mosaid reprend seulement des montants en MAD. Convertissez la facture en dirhams avant l'import.`,
  open_item_not_posted: (p) => `Statut${val(p)} : seules les factures comptabilisées sont reprises (pas les brouillons ni les annulées).`,
  open_item_not_open: (p) => `Statut de paiement${val(p)} : cette facture n'est plus à payer, elle n'est pas reprise.`,
  open_item_in_payment: () =>
    "Facture « en cours de paiement » (paiement enregistré, pas encore rapproché en banque) : le fichier indique 0 restant dû, donc le montant à reprendre est inconnu. Mettez dans la colonne le montant TTC encore dû, ou retirez la ligne si le paiement est encaissé.",
  open_item_wrong_type: (p) => `Type de pièce${val(p)} : ce fichier ne reprend que des ${p.expected ?? 'factures'}.`,
  credit_note_refused: (p) =>
    `Avoir${val(p)} : non repris. Mosaid ne reprend que des factures impayées, jamais un avoir en positif. Saisissez cet avoir dans Mosaid, ou déduisez-le de la facture concernée avant l'import.`,
  open_file_unchecked: () => "Ce fichier ne dit pas la devise ni l'état des factures : vérifiez qu'elles sont toutes en DH, validées et non payées.",
  open_file_needs_type: () =>
    "Ce fichier n'a ni « Type de pièce » (move_type) ni « Reste dû signé » (amount_residual_signed) : sans l'un des deux, un avoir passerait pour une facture. Ajoutez une de ces colonnes à l'export et rechargez le fichier.",
  amount_mismatch: (p) => `Le reste dû${p.expected ? ` (${p.expected})` : ''} diffère de « ${label(p.field)} »${val(p)} : probablement une facture en devise étrangère. Corrigez-la en dirhams avant l'import.`,
  masked_value: (p) => `${label(p.field)} : valeur masquée (••), saisissez la vraie valeur`,
  blocked_by_other_line: () => "non importée : une autre ligne du fichier est refusée (import en bloc)",
  footer_skipped: (p) => `ligne ignorée : ligne de total ou de bas de tableau${p.value ? ` (« ${p.value} »)` : ''}, pas une fiche`,
  formula_no_value: (p) =>
    `${p.field ? `${label(p.field)} : ` : p.column ? `colonne ${p.column} : ` : ''}la cellule contient une formule sans valeur enregistrée — ouvrez le fichier dans Excel, enregistrez-le, puis envoyez-le à nouveau`,
  // for the file reader (parse.ts): where the too-long cell is ({line}, {column} = its header or letter, {max})
  cell_too_long: (p) =>
    `cellule trop longue${p.line ? ` ligne ${p.line}` : ''}${p.column ? `, colonne « ${p.column} »` : ''}${p.max ? ` (${p.max} caractères au plus)` : ''}`,
  blank_line: () => 'ligne vide ignorée',
  open_amount_is_ttc: (p) =>
    `attention : « Reste à payer » est lu dans la colonne « ${p.column ?? 'Montant TTC'} » alors que le fichier a une colonne « ${p.paid ?? 'Réglé'} » : le montant TTC entier serait repris comme encore dû. Choisissez la colonne du reste dû, ou calculez TTC moins réglé dans le fichier avant l'import`,
  hidden_column_ignored: (p) => `colonne masquée${p.column ? ` « ${p.column} »` : ''} ignorée (affichez-la dans Excel pour l'importer)`,
  // the same codes as the screens (a selection; any other code falls back to the generic sentence)
  forbidden_role: () => "vous n'avez pas le droit de créer cet élément",
  not_found: () => 'élément introuvable',
  // {field} / {value} / {reason}: the column the op refused, when the engine could tell (its input schema)
  invalid_input: (p) => p.max !== undefined && p.length !== undefined ? `${label(p.field)} : valeur refusée — ${p.length} caractères, ${p.max} au plus` : (p.field ? `${label(p.field)} : valeur refusée${val(p)}${why(p)}` : 'valeur refusée'),
  invalid_ice: () => 'ICE invalide (15 chiffres)',
  duplicate_partner: () => 'un client ou fournisseur avec cet ICE existe déjà',
  duplicate_document: () => 'ce numéro de document existe déjà',
  duplicate_unit: () => 'cette unité existe déjà',
  duplicate_rule: () => 'cette règle de prix existe déjà',
  duplicate_id_number: () => 'ce numéro de CIN est déjà utilisé',
  code_taken: () => 'ce code est déjà utilisé',
  invalid_amount: (p) => `${p.field ? `${label(p.field)} : ` : ''}montant invalide${val(p)}${why(p)}`,
  invalid_date: (p) => `${p.field ? `${label(p.field)} : ` : ''}date invalide${val(p)}${why(p)}`,
  invalid_quantity: (p) => `${p.field ? `${label(p.field)} : ` : ''}quantité invalide${val(p)}${why(p)}`,
  invalid_rate: (p) => `${p.field ? `${label(p.field)} : ` : ''}taux de TVA invalide${val(p)}${why(p)}`,
  already_decided: () => 'déjà décidé (solde d’ouverture global existant)',
  totals_mismatch: (p) =>
    `le total du fichier ne correspond pas au total attendu${p.fileTotal !== undefined && p.expected !== undefined ? ` (fichier : ${p.fileTotal}, attendu : ${p.expected})` : ''}`,
  pin_required: () => 'code PIN à confirmer',
  pack_off: () => 'module Chantiers et Marchés désactivé',
  account_read_only: () => 'compte en lecture seule',
  account_blocked: () => 'compte bloqué',
  project_closed: () => 'projet clôturé',
  batch_required: () => 'article suivi par lot : non importé dans cette version',
  phone_taken: () => 'ce numéro de téléphone est déjà utilisé',
  price_required: () => 'prix obligatoire',
  partner_mismatch: () => 'ne correspond pas au client ou fournisseur',
  insufficient_stock: () => 'stock insuffisant',
  no_stock_item: () => "cet article n'est pas suivi en stock",
  immutable_row: () => 'élément verrouillé : non modifiable',
  import_column_pruned: () => "cette colonne n'a pas été gardée après le test : renvoyez le fichier pour l'utiliser",
  import_busy: () => 'un autre import de ce type est en cours : réessayez dans un instant',
  stale: () => 'les données ont changé entre-temps : relancez le test',
  invalid_transition: () => "cette étape n'est plus possible : relancez le test",
  // T1 / T5 warnings and refusals (params field / reason are already French)
  unit_missing: () => 'pas d’unité : ce prix ne pourra servir que sur une ligne sans unité',
  ice_padded: (p) => `${label(p.field)} : zéros de tête remis${p.value ? ` (${p.value})` : ''}, vérifiez`,
  phone_padded: (p) => `${label(p.field)} : le 0 du début a été remis${p.value ? ` (${p.value})` : ''}`,
  // BUG-5: "1001 Rabat" in the RC column -> number + city
  rc_city_split: (p) => `${label(p.field)} : ville « ${p.city ?? '?'} » mise dans Ville du RC`,
  legal_id_unusual: (p) => `${label(p.field)} inhabituel${p.reason ? ` : ${p.reason}` : ''} (importé quand même, vérifiez)`,
  rc_city_missing: (p) => `${label(p.field)} manquante${p.reason ? ` : ${p.reason}` : ''}`,
  add_matricule: (p) => `deux personnes portent ce nom : ajoutez un matricule (ligne ${p.firstLine ?? '?'})`,
  // info notes on ok lines (round 3)
  will_update: () => 'sera mis à jour (valeur différente de celle enregistrée)',
  updated: () => 'mis à jour',
  stock_value: (p) => `valeur du stock : ${p.total ?? '?'}${p.formula ? ` (${p.formula})` : ''}`,
  // T3: an opening already recorded for this article and depot with another quantity
  opening_qty_differs: (p) =>
    `un stock d'ouverture existe déjà pour cet article et ce dépôt${p.qty !== undefined && p.qty !== null ? ` (quantité ${p.qty})` : ''} : corrigez par un comptage`,
} satisfies Record<string, Sentence>;

export const IMPORT_MESSAGE_CODES = Object.keys(SENTENCES);

/** True when `code` has its own sentence (not the generic one). */
export function hasImportMessage(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(SENTENCES, code);
}

function label(field: string | number | null | undefined): string {
  return field === undefined || field === null || field === '' ? 'Valeur' : String(field);
}

const arabicFields = new Map(Object.values(IMPORT_TARGET_METAS).flatMap(
  (target) => target.fields.map((field) => [field.labelFr, field.labelAr] as const),
));
// a column named only by a sentence of the API, not by a target's field
arabicFields.set('Coût unitaire ou Valeur totale', 'تكلفة الوحدة أو القيمة الإجمالية');
const arField = (p: ImportMessageParams) => arabicFields.get(String(p.field)) ?? String(p.field ?? 'القيمة');
/** A figure or a formula inside Arabic text, read left to right (« 1 234,00 MAD », not « MAD 1 234,00 »). */
const ltr = (v: string | number | null | undefined): string => `\u2066${v ?? '?'}\u2069`;
// what open-items.ts expects the file to hold, in its own French words
const AR_EXPECTED: Record<string, string> = { 'factures clients': 'فواتير الزبناء', 'factures fournisseurs': 'فواتير المورّدين' };
const AR_SENTENCES: Record<keyof typeof SENTENCES, Sentence> = {
  forbidden_role: () => 'ليست لديك صلاحية إنشاء هذا السجل.',
  not_found: () => 'لم يتم العثور على السجل.',
  invalid_ice: () => 'المعرّف الموحد للمقاولة غير صالح. يجب أن يتكون من 15 رقماً.',
  duplicate_partner: () => 'يوجد زبون أو مورد يحمل المعرّف الموحد نفسه.',
  duplicate_document: () => 'رقم الوثيقة مستخدم مسبقاً.',
  duplicate_unit: () => 'هذه الوحدة موجودة مسبقاً.',
  duplicate_rule: () => 'قاعدة التسعير هذه موجودة مسبقاً.',
  duplicate_id_number: () => 'رقم البطاقة الوطنية مستخدم مسبقاً.',
  code_taken: () => 'هذا الرمز مستخدم مسبقاً.',
  already_decided: () => 'تم تسجيل الرصيد الافتتاحي الإجمالي مسبقاً.',
  pin_required: () => 'أكّد الرقم السري.',
  pack_off: () => 'وحدة الأوراش والصفقات غير مفعّلة.',
  account_read_only: () => 'الحساب متاح للقراءة فقط.',
  account_blocked: () => 'الحساب موقوف.',
  project_closed: () => 'المشروع مغلق.',
  batch_required: () => 'يُتتبّع هذا المنتج حسب الدفعة. يتعذّر استيراده في هذا الإصدار.',
  phone_taken: () => 'رقم الهاتف مستخدم مسبقاً.',
  price_required: () => 'الثمن مطلوب.',
  partner_mismatch: () => 'لا تتطابق القيمة مع الزبون أو المورد.',
  insufficient_stock: () => 'المخزون غير كافٍ.',
  no_stock_item: () => 'هذا المنتج غير خاضع لتتبّع المخزون.',
  immutable_row: () => 'السجل مقفل ولا يمكن تعديله.',
  import_column_pruned: () => 'لم يُحفظ هذا العمود بعد الاختبار. أعد إرسال الملف لاستخدامه.',
  import_busy: () => 'يجري استيراد آخر من النوع نفسه. أعد المحاولة بعد قليل.',
  stale: () => 'تغيّرت البيانات منذ الاختبار. أعد تشغيل الاختبار.',
  invalid_transition: () => 'لم تعد هذه الخطوة متاحة. أعد تشغيل الاختبار.',
  will_update: () => 'سيُحدّث السجل لأن القيمة تختلف عن القيمة المحفوظة.',
  updated: () => 'تم التحديث.',
  invalid_quantity: (p) => `${p.field ? `${arField(p)}: ` : ''}كمية غير صالحة${val(p)}.`,
  unit_missing: () => 'لا توجد وحدة: لن يصلح هذا الثمن إلا لسطر بلا وحدة.',
  ice_padded: (p) => `${arField(p)}: أُعيدت الأصفار في البداية${val(p)}. تحقّق من الرقم.`,
  phone_padded: (p) => `${arField(p)}: أُعيد الصفر في بداية الرقم${val(p)}.`,
  rc_city_split: (p) => `نُقلت المدينة «${p.city ?? ''}» إلى خانة مدينة السجل التجاري.`,
  legal_id_unusual: (p) => `${arField(p)} غير معتاد. تم استيراده، فتحقّق منه.`,
  rc_city_missing: (p) => `${arField(p)}: مدينة السجل التجاري مفقودة.`,
  add_matricule: (p) => `يحمل شخصان الاسم نفسه. أضف رقم تسجيل في السطر ${p.firstLine ?? '?'}.`,
  stock_value: (p) => `قيمة المخزون: ${ltr(p.total)}${p.formula ? ` (${ltr(p.formula)})` : ''}.`,
  opening_qty_differs: (p) => `يوجد مخزون افتتاحي لهذا المنتج في هذا المستودع${p.qty == null ? '' : ` (الكمية ${p.qty})`}. صحّح الكمية بإجراء جرد.`,
  masked_value: (p) => `القيمة في ${arField(p)} مخفية. أدخل القيمة الأصلية.`,
  blocked_by_other_line: () => 'تعذّر استيراد الملف بسبب خطأ في سطر آخر.',
  footer_skipped: () => 'تم تجاوز سطر المجموع أو نهاية الجدول.',
  formula_no_value: (p) => `${arField(p)}: لا توجد نتيجة محفوظة للصيغة. افتح الملف في Excel واحفظه ثم أرسله مجدداً.`,
  hidden_column_ignored: (p) => `تم تجاوز العمود المخفي${p.column ? ` «${p.column}»` : ''}. أظهره في Excel لاستيراده.`,
  blank_line: () => 'تم تجاوز السطر الفارغ.',
  open_amount_is_ttc: () => 'تم اختيار المبلغ الإجمالي مع وجود عمود للمبلغ المدفوع. اختر عمود الرصيد المستحق أو اطرح المبلغ المدفوع قبل الاستيراد.',
  ambiguous_match: (p) => `${p.field ? `${arField(p)}: ` : ''}توجد عدة سجلات بهذا الاسم${p.count ? ` (${p.count})` : ''}.`,
  invalid_amount: (p) => `${p.field ? `${arField(p)}: ` : ''}مبلغ غير صالح${val(p)}.`,
  invalid_date: (p) => `${p.field ? `${arField(p)}: ` : ''}تاريخ غير صالح${val(p)}.`,
  exists: (p) => p.name ? `السجل «${p.name}» موجود مسبقاً في موساعد وسيبقى كما هو.` : 'السجل موجود مسبقاً في موساعد وسيبقى كما هو.',
  already_imported: () => 'سبق استيراد هذا السجل من ملف سابق.',
  due_before_invoice: () => 'تاريخ الاستحقاق يسبق تاريخ الفاتورة.',
  unknown_product_type: (p) => `نوع المنتج «${p.value ?? ''}» غير معروف. اختر منتجاً قابلاً للتخزين أو خدمة أو منتجاً استهلاكياً.`,
  goods_type_unknown: (p) => `النوع «${p.value ?? 'Biens'}»: لا يحدّد الملف هل المنتج قابل للتخزين أم استهلاكي من دون عمود «${p.field ?? 'تتبع المخزون'}». أضف هذا العمود، أو اختر نوع السلع في خطوة الأعمدة.`,
  serial_tracking_as_lot: (p) => `${arField(p)}${val(p)}: يتتبّع موساعد الدفعات وليس كل رقم تسلسلي. سيُتتبَّع المنتج حسب الدفعة (رقم تسلسلي = دفعة)، فتحقّق منه.`,
  ice_from_other_column: (p) => `${arField(p)}: رقم من 15 رقماً اعتُمد كمعرّف موحد للمقاولة (ICE)${val(p)}. تحقّق منه.`,
  open_file_unchecked: () => 'لا يحدّد هذا الملف عملة الفواتير ولا حالتها. تحقّق من أنها كلها بالدرهم ومصادَق عليها وغير مؤداة.',
  open_file_needs_type: () => 'لا يحتوي هذا الملف على عمود نوع الوثيقة ولا على عمود المتبقي بإشارته. من دون أحدهما قد يُعتبر الإشعار الدائن فاتورة. أضف أحد العمودين إلى التصدير وأعد تحميل الملف.',
  amount_mismatch: (p) => `المتبقي${p.expected ? ` (${ltr(p.expected)})` : ''} يختلف عن العمود «${arField(p)}»${val(p)}: غالباً فاتورة بعملة أجنبية. حوّلها إلى الدرهم قبل الاستيراد.`,
  currency_not_mad: (p) => `العملة${val(p)}: يستورد موساعد المبالغ بالدرهم فقط. حوّل الفاتورة إلى الدرهم قبل الاستيراد.`,
  open_item_not_posted: (p) => `الحالة${val(p)}: تُستورد الفواتير المرحَّلة فقط (دون المسودات والملغاة).`,
  open_item_not_open: (p) => `حالة الأداء${val(p)}: لم تعد هذه الفاتورة مستحقة الأداء، فلن تُستورد.`,
  open_item_in_payment: () => 'الفاتورة «قيد الأداء» (دُفعة مسجلة لم تُطابَق بعد مع البنك): يُظهر الملف أن المتبقي 0، فالمبلغ المطلوب استيراده مجهول. ضع في العمود المبلغ مع الضريبة الذي لا يزال مستحقاً، أو احذف السطر إذا تم تحصيل الدفعة.',
  open_item_wrong_type: (p) => `نوع الوثيقة${val(p)}: لا يستورد هذا الملف إلا ${AR_EXPECTED[String(p.expected)] ?? 'الفواتير'}.`,
  credit_note_refused: (p) => `إشعار دائن${val(p)}: لا يُستورد. يستورد موساعد الفواتير غير المؤداة فقط، ولا يقبل إشعاراً دائناً بقيمة موجبة. سجّل هذا الإشعار في موساعد، أو اخصمه من الفاتورة المعنية قبل الاستيراد.`,
  invalid_input: (p) => p.max == null ? `قيمة غير مقبولة في ${arField(p)}` : `${arField(p)}: ${p.length} حرفاً، والحد الأقصى ${p.max}.`,
  invalid_value: (p) => `قيمة غير صالحة في ${arField(p)}${p.value == null ? '' : ` («${p.value}»)`}.`,
  invalid_rate: (p) => `نسبة الضريبة «${p.value ?? ''}» غير صالحة. اختر نسبة مفعّلة للشركة.`,
  duplicate_in_file: (p) => `${arField(p)} مكرر في الملف. أول ظهور في السطر ${p.firstLine}.`,
  cell_too_long: (p) => `الخلية طويلة جداً في السطر ${p.line}، العمود «${p.column}». الحد الأقصى ${p.max} حرفاً.`,
  not_found_ref: (p) => `${arField(p)} غير موجود${p.value == null ? '' : ` («${p.value}»)`}.${p.hint ? ' فعّل خيار إنشاء الوحدات الناقصة أو أنشئ الوحدة في موساعد.' : ''}`,
  required_missing: (p) => `${arField(p)} مطلوب.`,
  totals_mismatch: (p) => p.fileTotal == null ? 'تعذّر التحقق من المجموع. أعد الاختبار قبل الاستيراد.'
    : `مجموع الأسطر التي ستُستورد (${ltr(p.fileTotal)}) يختلف عن المجموع المتوقع (${ltr(p.expected)}).`,
};

export function importMessage(code: string, params: ImportMessageParams = {}, language = 'fr'): string {
  const sentences: Readonly<Record<string, Sentence>> = language === 'ar' ? AR_SENTENCES : SENTENCES;
  if (Object.hasOwn(sentences, code)) {
    const message = sentences[code]!(params);
    return language === 'ar' ? message + arabicReason(params) : message;
  }
  return language === 'ar' ? 'رفض موساعد القيمة المدخلة.' : 'refusé par Mosaid (valeur non acceptée)';
}

/** "ligne 14 : ICE invalide (15 chiffres)" */
export function importLineMessage(line: number, code: string, params: ImportMessageParams = {}): string {
  return `ligne ${line} : ${importMessage(code, params)}`;
}
