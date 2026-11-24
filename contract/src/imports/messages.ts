// One catalogue from an import line's code (+ parameters) to a French sentence (plan D8), used by the
// screen and by the report file. Codes are the engine's own (below) or any API / database error code a
// line's op answered (the same code the form would show). Parameters are plain values already masked
// by the API (a personal value never reaches a message in full). Unknown code -> a generic sentence
// naming the code, never an exception.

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
] as const;
export type ImportEngineCode = (typeof IMPORT_ENGINE_CODES)[number];

/**
 * Machine reasons a value parser answers (contract values.ts: parseMoney, parseDate…) -> French. A
 * target may pass them as {reason}; the user never sees the raw word ("not_a_number").
 */
const REASONS: Readonly<Record<string, string>> = {
  not_a_number: "ce n'est pas un nombre",
  ambiguous_amount: 'montant ambigu (1,234 = 1,234 ou 1234 ?) : écrivez 1234 ou 1234,00',
  more_than_2_decimals: 'plus de 2 décimales',
  too_large: 'nombre trop grand',
  not_a_date: 'date illisible (JJ/MM/AAAA ou AAAA-MM-JJ)',
  ice_format: '15 chiffres',
  too_long: 'trop long',
  negative: 'ne peut pas être négatif',
};

/** A {reason} as shown: a known machine word translated; any other snake_case word never shown raw. */
export function importReason(reason: string | number | null | undefined): string | null {
  if (reason === undefined || reason === null || reason === '') return null;
  const r = String(reason);
  if (Object.prototype.hasOwnProperty.call(REASONS, r)) return REASONS[r]!;
  return /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(r) ? null : r;
}

const val = (p: ImportMessageParams): string => (p.value !== undefined && p.value !== null && p.value !== '' ? ` (${p.value})` : '');
const why = (p: ImportMessageParams): string => {
  const r = importReason(p.reason);
  return r ? ` — ${r}` : '';
};

const SENTENCES: Readonly<Record<string, (p: ImportMessageParams) => string>> = {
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
};

/** True when `code` has its own sentence (not the generic one). */
export function hasImportMessage(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(SENTENCES, code);
}

function label(field: string | number | null | undefined): string {
  return field === undefined || field === null || field === '' ? 'Valeur' : String(field);
}

const arabicFields: Readonly<Record<string, string>> = {
  'Désignation': 'التسمية', 'Code': 'الرمز', 'Unité': 'الوحدة', 'Code-barres': 'الباركود',
  'Coût': 'التكلفة', 'N° de facture': 'رقم الفاتورة', 'TVA %': 'نسبة الضريبة', 'Client': 'الزبون',
};
type Sentence = (p: ImportMessageParams) => string;
const arField = (p: ImportMessageParams) => arabicFields[String(p.field)] ?? String(p.field ?? 'القيمة');
const AR_SENTENCES: Readonly<Record<string, Sentence>> = {
  due_before_invoice: () => 'تاريخ الاستحقاق يسبق تاريخ الفاتورة.',
  unknown_product_type: (p) => `نوع المنتج «${p.value ?? ''}» غير معروف. اختر منتجاً قابلاً للتخزين أو خدمة أو منتجاً استهلاكياً.`,
  invalid_input: (p) => p.max == null ? `قيمة غير مقبولة في ${arField(p)}` : `${arField(p)}: ${p.length} حرفاً، والحد الأقصى ${p.max}.`,
  invalid_value: (p) => `قيمة غير صالحة في ${arField(p)}${p.value == null ? '' : ` («${p.value}»)`}.`,
  invalid_rate: (p) => `نسبة الضريبة «${p.value ?? ''}» غير صالحة. اختر نسبة مفعّلة للشركة.`,
  duplicate_in_file: (p) => `${arField(p)} مكرر في الملف. أول ظهور في السطر ${p.firstLine}.`,
  cell_too_long: (p) => `الخلية طويلة جداً في السطر ${p.line}، العمود «${p.column}». الحد الأقصى ${p.max} حرفاً.`,
  not_found_ref: (p) => `${arField(p)} غير موجود${p.value == null ? '' : ` («${p.value}»)`}.${p.hint ? ' فعّل خيار إنشاء الوحدات الناقصة أو أنشئ الوحدة في موساعد.' : ''}`,
  required_missing: (p) => `${arField(p)} مطلوب.`,
  totals_mismatch: (p) => p.fileTotal == null ? 'تعذّر التحقق من المجموع. أعد الاختبار قبل الاستيراد.'
    : `مجموع الأسطر التي ستُستورد (${p.fileTotal}) يختلف عن المجموع المتوقع (${p.expected}).`,
};

export function importMessage(code: string, params: ImportMessageParams = {}, language = 'fr'): string {
  if (language === 'ar' && Object.hasOwn(AR_SENTENCES, code)) return AR_SENTENCES[code]!(params);
  const f = Object.prototype.hasOwnProperty.call(SENTENCES, code) ? SENTENCES[code] : undefined;
  // never the raw code: the user cannot act on it (the log has it)
  return f ? f(params) : 'refusé par Mosaid (valeur non acceptée)';
}

/** "ligne 14 : ICE invalide (15 chiffres)" */
export function importLineMessage(line: number, code: string, params: ImportMessageParams = {}): string {
  return `ligne ${line} : ${importMessage(code, params)}`;
}
