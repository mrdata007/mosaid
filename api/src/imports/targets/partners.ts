// T1 "Clients" / "Fournisseurs" (plan 2026-11-19 §3 T1, D6; 0197 legal ids): one rule set for both,
// customers.ts and suppliers.ts only name the table's ops. Pure except lookups(), which reads the
// caller's partners.index (partners.view), one light read of the table.
//
// A line -> customers.create / suppliers.create { name, legal } (partners.edit; the database opens the
// Checker check, as the form; no photoPath: the web placeholder, as the form).
//   ICE      15 digits after spaces / dots / dashes; a number cell that lost its leading zeros is padded
//            back (warning ice_padded); anything else refused (invalid_value, "14 chiffres au lieu de 15").
//   IF, RC,  digits only, the bounds of contract legal-ids.ts: outside them refused (invalid_value with
//   Patente  legalIdError's sentence); an unusual length is a WARNING (legal_id_unusual), never a refusal.
//   RC without its city: warning rc_city_missing. An RC cell with its city ("1001 Rabat", "RC 4567/Rabat",
//   "4567 - Rabat"; legal-ids.ts splitTradeRegister) -> the number, and the city into Ville du RC when
//   that column is not mapped or empty (info rc_city_split). Junk stays refused.
//   Phone    normalised (contract normalizePhone): +212 / 00212 / 212 -> 0XXXXXXXXX; spaces, dots, dashes,
//            brackets dropped; 9 digits get their 0 back (warning phone_padded); junk refused, naming the field.
//   E-mail   customers only (contract normalizeEmail): one address, lower case; a bad one or several refused. Kept by a
//            second step, customers.set_mail (partners.edit too): the « E-mails » tab. Nothing is switched on by it.
// ERP, same ICE under another name: "exists" with the name already in Mosaid (existingNote).
//   Type     Société / Particulier (oui / non…); default Société. Raison sociale empty = the Nom for a société.
//   Adresse, Adresse 2, Code postal joined with ", ".
// Lengths and ranges the schema of the op owns (Nom 120, délai 0-3650…) are left to the op, which
// answers the form's own code (invalid_input).
// Key: ice:<ICE>, else name:<folded name>. File: the same key twice -> duplicate_in_file on the second.
// ERP: same ICE -> exists; no ICE and exactly one partner of that name -> exists; several ->
// ambiguous_match ("plusieurs fiches portent ce nom").
import {
  cellText,
  stripMaPrefix,
  normalizeNumberText,
  fold,
  ICE_DIGITS,
  legalIdError,
  legalIdProblem,
  legalIdWarning,
  LEGAL_ID_RULES,
  normalizeEmail,
  normalizeIce,
  normalizeLegalId,
  normalizePhone,
  parseBool,
  rcCityWarning,
  splitTradeRegister,
  z,
  type ImportCell,
  type ImportTargetMeta,
  type LegalIdKind,
} from '@erp/contract';
import type { FieldCells, ImportIssue, ImportStep, ImportTarget, LookupContext, ParsedLine } from './types.js';

export interface PartnerRecord {
  name: string;
  isCompany: boolean;
  legalName: string | null;
  ice: string | null;
  taxId: string | null;
  tradeRegister: string | null;
  tradeRegisterCity: string | null;
  professionalTax: string | null;
  address: string | null;
  city: string | null;
  phone: string | null;
  paymentTermsDays: number | null;
  email: string | null;
}

export interface PartnerLookups {
  byIce: ReadonlyMap<string, string>;
  /** id -> name as recorded (the "exists" note names the partner already in Mosaid). */
  names?: ReadonlyMap<string, string>;
  /** folded name -> ids of every partner (active or archived) with that name */
  byName: ReadonlyMap<string, readonly string[]>;
}

type PartnerOptions = Record<string, never>;

/** A name as compared: accents off, lower case, inner spaces collapsed. */
export const foldName = (s: string): string => fold(s).replace(/\s+/g, ' ');

const text = (v: ImportCell | undefined): string | null => (v === undefined ? null : cellText(v));

/** A label of the target's field (the message names the column as the template does). */
function labelOf(meta: ImportTargetMeta, key: string): string {
  return meta.fields.find((f) => f.key === key)?.labelFr ?? key;
}

/** The raw text of a legal id cell: an integer number cell as its digits (an IF typed as a number). */
function legalRaw(v: ImportCell | undefined): string | null {
  if (typeof v === 'number') return Number.isSafeInteger(v) && v >= 0 ? String(v) : null;
  return text(v);
}

const COMPANY_WORDS = new Set(['societe', 'personne morale', 'entreprise', 'sarl', 'sa', 'sarl au', 'شركة']);
const PERSON_WORDS = new Set(['particulier', 'personne physique', 'individu', 'شخص', 'فرد']);

function parseIsCompany(v: ImportCell | undefined): boolean | null | 'bad' {
  const s = text(v);
  if (s === null) return null;
  const f = foldName(s);
  if (COMPANY_WORDS.has(f)) return true;
  if (PERSON_WORDS.has(f)) return false;
  const b = parseBool(s);
  return b === null ? 'bad' : b;
}

function parseInteger(v: ImportCell | undefined): number | null | 'bad' {
  if (v === undefined || v === null) return null;
  if (typeof v === 'number') return Number.isSafeInteger(v) ? v : 'bad';
  if (typeof v === 'boolean') return 'bad';
  const s = cellText(v);
  if (s === null) return null;
  const d = normalizeNumberText(s);
  return /^\d{1,9}$/.test(d) ? Number(d) : 'bad';
}

/** A value of only digits that fits neither the id of its column nor an ICE (11 to 14 digits, or 16+): say so. */
const MOROCCO_WORDS = new Set(['maroc', 'morocco', 'ma', 'mar', 'royaume du maroc', 'kingdom of morocco', 'المغرب', 'المملكة المغربية']);

function neitherReason(kind: Exclude<LegalIdKind, 'ice'>, raw: string): string | null {
  if (kind !== 'tradeRegister' && kind !== 'taxId') return null;
  const d = normalizeLegalId(raw);
  if (!/^\d+$/.test(d) || d.length <= LEGAL_ID_RULES[kind].max || d.length === ICE_DIGITS) return null;
  const r = LEGAL_ID_RULES[kind];
  return `${d.length} chiffres : ni un ${r.label} (${r.min} à ${r.max} chiffres) ni un ICE (${ICE_DIGITS} chiffres), à corriger dans le fichier`;
}

/**
 * Odoo 18 puts the ICE in company_registry / vat. Reads the ICE, RC and IF cells: strips an "MA" prefix, and moves a
 * 15-digit value found in the RC or IF column to the ICE (warning ice_from_other_column). Two different 15-digit
 * values (or one that differs from the ICE column) are refused, never guessed. The cells the caller must read
 * for the IF and RC are returned (a moved one is emptied).
 */
function routeIceFromOtherColumns(
  cells: FieldCells,
  L: (key: string) => string,
):
  | { iceCell: ImportCell | undefined; cells: Record<'taxId' | 'tradeRegister', ImportCell | undefined>; warnings: ImportIssue[] }
  | { refused: ImportIssue } {
  const warnings: ImportIssue[] = [];
  let iceCell: ImportCell | undefined = typeof cells.ice === 'string' ? stripMaPrefix(cells.ice) : cells.ice;
  const out: Record<'taxId' | 'tradeRegister', ImportCell | undefined> = { taxId: cells.taxId, tradeRegister: cells.tradeRegister };
  // an ICE typed as a number lost its leading zeros: padded back before it is compared
  const fromIce =
    iceCell !== undefined && text(iceCell) !== null
      ? (typeof iceCell === 'number' ? normalizeIce(iceCell).ice : null) ?? normalizeLegalId(String(iceCell))
      : null;
  const country = text(cells.country);
  const moroccan = country === null || MOROCCO_WORDS.has(foldName(country));
  let found: { kind: 'taxId' | 'tradeRegister'; ice: string; cell: string } | null = null;
  for (const kind of ['tradeRegister', 'taxId'] as const) {
    const raw = legalRaw(cells[kind]);
    if (raw === null) continue;
    const stripped = stripMaPrefix(raw);
    const digits = normalizeLegalId(stripped);
    // a 15-digit vat is an ICE only for a Moroccan (or unknown) country; abroad it stays a plain vat number
    if (/^\d{15}$/.test(digits) && (kind !== 'taxId' || moroccan)) {
      if (found !== null && found.ice !== digits) {
        return { refused: { code: 'invalid_value', params: { field: L(kind), value: raw, reason: `deux ICE différents (colonnes « ${L(found.kind)} » et « ${L(kind)} ») : gardez le bon` } } };
      }
      found ??= { kind, ice: digits, cell: raw };
      out[kind] = null;
    } else if (kind === 'taxId' && stripped !== raw) {
      out[kind] = stripped; // "MA12345678" -> the IF
    }
  }
  if (found !== null) {
    if (fromIce !== null && fromIce !== found.ice) {
      return { refused: { code: 'invalid_value', params: { field: L(found.kind), value: found.cell, reason: `un ICE de 15 chiffres différent de la colonne « ${L('ice')} » : gardez le bon` } } };
    }
    if (fromIce === null) {
      iceCell = found.ice;
      warnings.push({ code: 'ice_from_other_column', params: { field: L(found.kind), value: found.ice } });
    }
  }
  return { iceCell, cells: out, warnings };
}

/** The partner rules for one table (customers.create or suppliers.create). */
export function partnerTarget(cfg: {
  meta: ImportTargetMeta;
  entity: 'customer' | 'supplier';
  /** partners.index kind (partners.view: every partner of the table, active or not, one light read). */
  indexKind: 'customers' | 'suppliers';
  createOp: 'customers.create' | 'suppliers.create';
  /** The op that keeps the E-mail column (customers; suppliers have no such column). */
  mailOp?: 'customers.set_mail';
}): ImportTarget<PartnerRecord, PartnerLookups, PartnerOptions> {
  const { meta } = cfg;
  const L = (key: string) => labelOf(meta, key);

  function parseRow(cells: FieldCells, lookups: PartnerLookups): ParsedLine<PartnerRecord> {
    const warnings: ImportIssue[] = [];
    const refuse = (issue: ImportIssue): ParsedLine<PartnerRecord> => ({ ok: false, issues: [issue] });

    const name = text(cells.name);
    if (name === null) return refuse({ code: 'required_missing', params: { field: L('name') } });
    // Reject here: the folded name becomes a lookup key capped by imports.refs_find (one bad row must not crash the chunk).
    if (name.length > 120) return refuse({ code: 'invalid_input', params: { field: L('name'), length: name.length, max: 120 } });

    const isCompany = parseIsCompany(cells.isCompany);
    if (isCompany === 'bad') return refuse({ code: 'invalid_value', params: { field: L('isCompany'), value: text(cells.isCompany), reason: 'Société ou Particulier' } });
    const company = isCompany ?? true;

    // Odoo 18 (l10n_ma): the ICE sits in company_registry (mapped to the RC column) or vat (mapped to the IF
    // column), often as "MA001234567000089". A 15-digit value in the RC / IF column is the ICE (an RC has at most
    // 10 digits, an IF 10): moved to the ICE, with a warning. Two different 15-digit values -> refused.
    const rerouted = routeIceFromOtherColumns(cells, L);
    if ('refused' in rerouted) return refuse(rerouted.refused);
    warnings.push(...rerouted.warnings);

    // ICE: 15 digits; a number cell padded back with a warning
    let ice: string | null = null;
    const iceCell = rerouted.iceCell;
    if (iceCell !== undefined && iceCell !== null && text(iceCell) !== null) {
      const r = typeof iceCell === 'number' ? normalizeIce(iceCell) : { ice: /^\d{15}$/.test(normalizeLegalId(String(iceCell))) ? normalizeLegalId(String(iceCell)) : null };
      if (r.ice === null) {
        const digits = normalizeLegalId(String(iceCell));
        const reason = /^\d+$/.test(digits) ? `${digits.length} chiffres au lieu de ${ICE_DIGITS}` : `${ICE_DIGITS} chiffres uniquement`;
        return refuse({ code: 'invalid_value', params: { field: L('ice'), value: String(iceCell), reason } });
      }
      ice = r.ice;
      if ('warning' in r && r.warning === 'ice_padded') warnings.push({ code: 'ice_padded', params: { field: L('ice'), value: ice } });
    }

    // IF, RC, Patente: the hard rule refuses, an unusual length warns
    const legal: Partial<Record<Exclude<LegalIdKind, 'ice'>, string | null>> = {};
    let splitCity: string | null = null;
    for (const kind of ['taxId', 'tradeRegister', 'professionalTax'] as const) {
      const cell = kind === 'professionalTax' ? cells[kind] : rerouted.cells[kind];
      let raw = legalRaw(cell);
      if (kind === 'tradeRegister' && raw !== null && legalIdProblem(kind, raw) !== null) {
        // "1001 Rabat", "RC 4567/Rabat": the number, and its court city
        const split = splitTradeRegister(raw);
        if (split && legalIdProblem(kind, split.number) === null) {
          raw = split.number;
          splitCity = split.city;
        }
      }
      if (raw === null) {
        // a negative or decimal number cell is no id
        if (typeof cell === 'number') return refuse({ code: 'invalid_value', params: { field: L(kind), value: String(cell), reason: `${LEGAL_ID_RULES[kind].label} : uniquement des chiffres` } });
        legal[kind] = null;
        continue;
      }
      if (legalIdProblem(kind, raw) !== null) {
        return refuse({ code: 'invalid_value', params: { field: L(kind), value: raw, reason: neitherReason(kind, raw) ?? legalIdError(kind, raw) } });
      }
      const w = legalIdWarning(kind, raw);
      if (w) warnings.push({ code: 'legal_id_unusual', params: { field: L(kind), reason: w } });
      legal[kind] = normalizeLegalId(raw);
    }
    let tradeRegisterCity = text(cells.tradeRegisterCity);
    let info: ImportIssue | undefined;
    if (tradeRegisterCity === null && splitCity !== null) {
      tradeRegisterCity = splitCity;
      info = { code: 'rc_city_split', params: { field: L('tradeRegister'), city: splitCity } };
    }
    const rcCity = rcCityWarning(legal.tradeRegister ?? '', tradeRegisterCity ?? '');
    if (rcCity) warnings.push({ code: 'rc_city_missing', params: { field: L('tradeRegisterCity'), reason: rcCity } });

    // phone: one form (0612345678 / +33…); 9 digits lost their leading 0; junk refused
    const ph = normalizePhone(cells.phone ?? null);
    if (!ph.ok) {
      return refuse({ code: 'invalid_value', params: { field: L('phone'), value: text(cells.phone ?? null), reason: 'numéro de téléphone illisible : 10 chiffres (ex. 0612345678) ou +212…' } });
    }
    const phone = ph.phone;
    if (ph.padded) warnings.push({ code: 'phone_padded', params: { field: L('phone'), value: phone } });

    const mail = normalizeEmail(cells.email ?? null);
    if (!mail.ok) return refuse({ code: 'invalid_value', params: { field: L('email'), value: text(cells.email), reason: mail.reason } });

    const days = parseInteger(cells.paymentTermsDays);
    if (days === 'bad') return refuse({ code: 'invalid_value', params: { field: L('paymentTermsDays'), value: text(cells.paymentTermsDays), reason: 'nombre de jours entier' } });

    const address = [text(cells.address), text(cells.address2), text(cells.postalCode)].filter((s): s is string => s !== null).join(', ') || null;

    // no ICE: the name is the key; several partners already carry it -> which one? refused
    const folded = foldName(name);
    if (ice === null) {
      const same = lookups.byName.get(folded) ?? [];
      if (same.length > 1) return refuse({ code: 'ambiguous_match', params: { count: same.length } });
    }

    const legalName = text(cells.legalName) ?? (company ? name : null);
    const record: PartnerRecord = {
      name,
      isCompany: company,
      legalName,
      ice,
      taxId: legal.taxId ?? null,
      tradeRegister: legal.tradeRegister ?? null,
      tradeRegisterCity,
      professionalTax: legal.professionalTax ?? null,
      address,
      city: text(cells.city),
      phone,
      paymentTermsDays: days,
      email: mail.email,
    };
    return { ok: true, record, key: ice ? `ice:${ice}` : `name:${folded}`, ...(warnings.length ? { warnings } : {}), ...(info ? { info } : {}) };
  }

  return {
    meta,
    entity: cfg.entity,
    options: z.strictObject({}) as unknown as z.ZodType<PartnerOptions>,

    async lookups(ctx: LookupContext): Promise<PartnerLookups> {
      const byIce = new Map<string, string>();
      const byName = new Map<string, string[]>();
      const names = new Map<string, string>();
      // without partners.view the caller sees no partner: every line goes to the op, which refuses it
      // with the form's own code (forbidden_role)
      if (!ctx.permissions.has('partners.view')) return { byIce, byName, names };
      const rows = await ctx.read<{ id: string; name: string; folded: string; ice: string | null; active: boolean }[]>('partners.index', { kind: cfg.indexKind });
      for (const r of rows) {
        if (r.ice) byIce.set(r.ice, r.id);
        names.set(r.id, r.name);
        // folded again our way (inner spaces collapsed too), as the line's key
        const k = foldName(r.name);
        byName.set(k, [...(byName.get(k) ?? []), r.id]);
      }
      return { byIce, byName, names };
    },

    parseRow,

    fileChecks(lines) {
      const first = new Map<string, number>();
      const out: { line: number; issue: ImportIssue }[] = [];
      for (const l of lines) {
        const seen = first.get(l.key);
        if (seen === undefined) first.set(l.key, l.line);
        else out.push({ line: l.line, issue: { code: 'duplicate_in_file', params: { field: l.record.ice ? L('ice') : L('name'), firstLine: seen } } });
      }
      return out;
    },

    existing(record, lookups) {
      if (record.ice) return lookups.byIce.get(record.ice) ?? null;
      const same = lookups.byName.get(foldName(record.name)) ?? [];
      return same.length === 1 ? same[0]! : null;
    },

    // same ICE as a partner recorded under another name: say which one ("existe déjà : <nom>")
    existingNote(record, lookups, id) {
      const name = lookups.names?.get(id);
      if (!record.ice || name === undefined || foldName(name) === foldName(record.name)) return null;
      return { code: 'exists', params: { name, by: 'ICE' } };
    },

    steps(record) {
      const legal: Record<string, string | number | boolean> = { isCompany: record.isCompany };
      for (const k of ['legalName', 'ice', 'taxId', 'tradeRegister', 'tradeRegisterCity', 'professionalTax', 'address', 'city', 'phone', 'paymentTermsDays'] as const) {
        const v = record[k];
        if (v !== null) legal[k] = v;
      }
      const steps: ImportStep[] = [{ op: cfg.createOp, input: { name: record.name, legal } }];
      if (cfg.mailOp && record.email !== null) {
        // the address only: language and refusal are sent as a new customer has them (French, none), and sending
        // automatically stays the owner's own switch (mail.settings_set, off by default)
        steps.push({
          op: cfg.mailOp,
          input: (prev: readonly unknown[]) => ({ customerId: (prev[0] as { id: string }).id, email: record.email, language: 'fr', optedOut: false }),
        });
      }
      return steps;
    },
  };
}
