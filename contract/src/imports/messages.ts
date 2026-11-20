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
] as const;
export type ImportEngineCode = (typeof IMPORT_ENGINE_CODES)[number];

const SENTENCES: Readonly<Record<string, (p: ImportMessageParams) => string>> = {
  required_missing: (p) => `${label(p.field)} est obligatoire`,
  invalid_value: (p) => `${label(p.field)} : valeur illisible${p.value !== undefined && p.value !== null ? ` (${p.value})` : ''}${p.reason ? ` — ${p.reason}` : ''}`,
  duplicate_in_file: (p) => `${label(p.field)} déjà présent à la ligne ${p.firstLine ?? '?'} du fichier`,
  already_imported: () => 'déjà importé par un fichier précédent',
  exists: () => 'existe déjà dans Mosaid : laissé tel quel',
  ambiguous_match: (p) => `plusieurs fiches portent ce nom${p.count ? ` (${p.count})` : ''}`,
  not_found_ref: (p) => `${label(p.field)} introuvable`,
  masked_value: (p) => `${label(p.field)} : valeur masquée (••), saisissez la vraie valeur`,
  blocked_by_other_line: () => "non importée : une autre ligne du fichier est refusée (import en bloc)",
  // the same codes as the screens (a selection; any other code falls back to the generic sentence)
  forbidden_role: () => "vous n'avez pas le droit de créer cet élément",
  not_found: () => 'élément introuvable',
  invalid_input: () => 'valeur refusée',
  invalid_ice: () => 'ICE invalide (15 chiffres)',
  duplicate_partner: () => 'un client ou fournisseur avec cet ICE existe déjà',
  duplicate_document: () => 'ce numéro de document existe déjà',
  duplicate_unit: () => 'cette unité existe déjà',
  duplicate_rule: () => 'cette règle de prix existe déjà',
  duplicate_id_number: () => 'ce numéro de CIN est déjà utilisé',
  code_taken: () => 'ce code est déjà utilisé',
  invalid_amount: () => 'montant invalide',
  invalid_date: () => 'date invalide',
  invalid_quantity: () => 'quantité invalide',
  invalid_rate: () => 'taux de TVA invalide',
  already_decided: () => 'déjà décidé (solde d’ouverture global existant)',
  totals_mismatch: (p) =>
    `le total du fichier ne correspond pas au total attendu${p.fileTotal !== undefined && p.expected !== undefined ? ` (fichier : ${p.fileTotal}, attendu : ${p.expected})` : ''}`,
  pin_required: () => 'code PIN à confirmer',
  pack_off: () => 'module Chantiers et Marchés désactivé',
  account_read_only: () => 'compte en lecture seule',
  account_blocked: () => 'compte bloqué',
  project_closed: () => 'projet clôturé',
  batch_required: () => 'article suivi par lot : non importé dans cette version',
  // T1 / T5 warnings and refusals (params field / reason are already French)
  ice_padded: (p) => `${label(p.field)} : zéros de tête remis${p.value ? ` (${p.value})` : ''}, vérifiez`,
  phone_padded: (p) => `${label(p.field)} : le 0 du début a été remis${p.value ? ` (${p.value})` : ''}`,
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

/** French sentence of one line's result. */
export function importMessage(code: string, params: ImportMessageParams = {}): string {
  const f = Object.prototype.hasOwnProperty.call(SENTENCES, code) ? SENTENCES[code] : undefined;
  return f ? f(params) : `refusé (${code})`;
}

/** "ligne 14 : ICE invalide (15 chiffres)" */
export function importLineMessage(line: number, code: string, params: ImportMessageParams = {}): string {
  return `ligne ${line} : ${importMessage(code, params)}`;
}
