// Turn an export table into clean records plus issues. Pure: no database, no network, no writes.
import { FIELDS, resolveColumns, type Entity } from './spec.js';
import type { Table } from './table.js';
import { fold, normalizeIce, parseBool, parseDate, parseMoney, text, type Cell } from './values.js';

export type Severity = 'rejected' | 'skipped' | 'warning';

export interface Issue {
  entity: Entity;
  row: number;
  severity: Severity;
  code: string;
  message: string;
  /** Open items: the amount due of the row, when it was read. */
  amountCentimes?: number;
}

export interface PartnerRecord {
  row: number;
  /** Stable key of the Odoo record: odoo:<id>, else ice:<ice>, else name:<folded name>. */
  ref: string;
  name: string;
  ice: string | null;
  taxId: string | null;
  address: string | null;
  city: string | null;
  phone: string | null;
  email: string | null;
  isCompany: boolean;
  /** Values we have no column for, kept in import_refs.data. */
  extra: Record<string, string | number | boolean | null>;
  /**
   * Other rows of the file merged into this partner (same ICE = same legal company; same name with
   * no ICE of its own = a copy). Each gets its own import_ref pointing at this partner, so invoices
   * written to any of these names find it.
   */
  aliases: { row: number; ref: string; name: string }[];
}

export interface ProductRecord {
  row: number;
  ref: string;
  code: string;
  name: string;
  uom: string;
  salePriceCentimes: number | null;
  costCentimes: number | null;
  category: string | null;
}

export interface OpenItemRecord {
  row: number;
  /** The Odoo document number: our reference, and the import ref. */
  number: string;
  date: string;
  dueDate: string | null;
  partnerName: string;
  /** odoo:<partner external id> when the export has partner_id/id. */
  partnerRef: string | null;
  supplierRef: string | null;
  totalCentimes: number | null;
  residualCentimes: number;
}

export interface Validated<R> {
  entity: Entity;
  file: string;
  rows: number;
  records: R[];
  issues: Issue[];
  missingColumns: string[];
  unusedColumns: string[];
}

export interface ValidateOptions {
  /** YYYY-MM-DD; documents dated after it are refused (the database refuses them too). */
  today: string;
}

class Collector {
  issues: Issue[] = [];
  constructor(private entity: Entity) {}
  add(row: number, severity: Severity, code: string, message: string, amountCentimes?: number): void {
    this.issues.push({ entity: this.entity, row, severity, code, message, ...(amountCentimes === undefined ? {} : { amountCentimes }) });
  }
}

function getter(table: Table, entity: Entity) {
  const cols = resolveColumns(table.headers, FIELDS[entity]);
  const get = (r: Cell[], key: string): Cell => {
    const i = cols.index[key];
    return i === undefined ? null : (r[i] ?? null);
  };
  const has = (key: string): boolean => cols.index[key] !== undefined;
  return { cols, get, has };
}

/** The Odoo external id / database id as our ref: odoo:<value>. */
function odooRef(v: Cell): string | null {
  const s = text(v);
  return s === null ? null : `odoo:${s}`;
}

export function foldName(s: string): string {
  return fold(s).replace(/\s+/g, ' ');
}

// ---------------------------------------------------------------------------------------------
// Partners
// ---------------------------------------------------------------------------------------------

export function validatePartners(table: Table, entity: 'customers' | 'suppliers'): Validated<PartnerRecord> {
  const { cols, get, has } = getter(table, entity);
  const c = new Collector(entity);
  const out: PartnerRecord[] = [];
  if (cols.missing.length > 0) {
    return { entity, file: table.file, rows: table.rows.length, records: [], issues: [], missingColumns: cols.missing, unusedColumns: cols.unused };
  }
  const byRef = new Map<string, number>();
  const byIce = new Map<string, PartnerRecord>();
  const byName = new Map<string, PartnerRecord>();

  table.rows.forEach((r, i) => {
    const row = table.rowNumbers[i] ?? i + 2;
    const name = text(get(r, 'name'));
    if (name === null) {
      c.add(row, 'rejected', 'no_name', 'name is empty');
      return;
    }
    const extra: PartnerRecord['extra'] = {};

    // ICE: a dedicated ICE column first, else the VAT field when it holds 15 digits.
    let ice: string | null = null;
    let taxId: string | null = null;
    const iceCell = get(r, 'ice');
    const vatCell = get(r, 'vat');
    const regCell = get(r, 'company_registry');
    const fromIce = normalizeIce(iceCell);
    if (iceCell !== null) {
      ice = fromIce.ice;
      if (fromIce.warning === 'ice_format') {
        c.add(row, 'warning', 'ice_format', `ICE "${text(iceCell)}" is not 15 digits — loaded without ICE [Verify]`);
        extra.odoo_ice_raw = text(iceCell);
      } else if (fromIce.warning === 'ice_padded') {
        c.add(row, 'warning', 'ice_padded', `ICE read from a number cell, leading zeros restored: ${fromIce.ice} [Verify]`);
      }
    }
    if (vatCell !== null) {
      const v = normalizeIce(vatCell);
      const raw = text(vatCell);
      if (ice === null && v.ice !== null) {
        ice = v.ice;
        if (v.warning === 'ice_padded') c.add(row, 'warning', 'ice_padded', `ICE read from a number cell, leading zeros restored: ${v.ice} [Verify]`);
      } else if (raw !== null && /^\d{6,10}$/.test(raw.replace(/[\s.\-]/g, ''))) {
        taxId = raw.replace(/[\s.\-]/g, ''); // identifiant fiscal (IF) [Verify]
      } else if (raw !== null && !(v.ice !== null && v.ice === ice)) {
        // Not the ICE already taken, not an IF: kept aside; warned when no ICE column exists.
        if (iceCell === null && v.ice === null) c.add(row, 'warning', 'ice_format', `VAT / ICE "${raw}" is not 15 digits — loaded without ICE [Verify]`);
        extra.odoo_vat_raw = raw;
      }
    }
    if (regCell !== null) {
      const v = normalizeIce(regCell);
      if (ice === null && v.ice !== null) ice = v.ice;
      else extra.odoo_company_registry = text(regCell);
    }

    let isCompany = true;
    if (has('is_company') && get(r, 'is_company') !== null) {
      const b = parseBool(get(r, 'is_company'));
      if (b === null) c.add(row, 'warning', 'bad_bool', `"is company" value "${text(get(r, 'is_company'))}" not understood — company assumed`);
      else isCompany = b;
    } else if (has('company_type') && get(r, 'company_type') !== null) {
      const b = parseBool(get(r, 'company_type'));
      if (b !== null) isCompany = b;
    }

    const address = [text(get(r, 'street')), text(get(r, 'street2')), text(get(r, 'zip'))].filter((x) => x !== null).join(', ') || null;
    const phone = text(get(r, 'phone')) ?? text(get(r, 'mobile'));
    if (text(get(r, 'phone')) !== null && text(get(r, 'mobile')) !== null) extra.mobile = text(get(r, 'mobile'));
    const email = text(get(r, 'email'));
    if (email !== null) extra.email = email;
    const country = text(get(r, 'country'));
    if (country !== null) extra.country = country;

    const ref = odooRef(get(r, 'odoo_id')) ?? (ice !== null ? `ice:${ice}` : `name:${foldName(name)}`);

    const dupRef = byRef.get(ref);
    if (dupRef !== undefined) {
      c.add(row, 'rejected', 'duplicate', `same record as row ${dupRef} (${ref})`);
      return;
    }
    const fname = foldName(name);
    // Same ICE = the same legal company under another name: merged, its invoices go to the first row.
    if (ice !== null) {
      const dupIce = byIce.get(ice);
      if (dupIce !== undefined) {
        byRef.set(ref, row);
        dupIce.aliases.push({ row, ref, name });
        c.add(row, 'warning', 'merged_same_ice', `ICE ${ice} already on row ${dupIce.row} ("${dupIce.name}"): merged into it [Verify]`);
        return;
      }
    }
    const dupName = byName.get(fname);
    if (dupName !== undefined) {
      if (ice === null) {
        // A copy with no ICE of its own adds nothing: merged into the first row of that name.
        byRef.set(ref, row);
        dupName.aliases.push({ row, ref, name });
        c.add(row, 'warning', 'merged_same_name', `same name as row ${dupName.row}, no ICE of its own: merged into it [Verify]`);
        return;
      }
      c.add(row, 'warning', 'same_name', `same name as row ${dupName.row}: invoices matched by name will be ambiguous`);
    }
    const rec: PartnerRecord = { row, ref, name, ice, taxId, address, city: text(get(r, 'city')), phone, email, isCompany, extra, aliases: [] };
    byRef.set(ref, row);
    if (ice !== null) byIce.set(ice, rec);
    if (dupName === undefined) byName.set(fname, rec);
    out.push(rec);
  });
  return { entity, file: table.file, rows: table.rows.length, records: out, issues: c.issues, missingColumns: [], unusedColumns: cols.unused };
}

// ---------------------------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------------------------

const SERVICE_TYPES = new Set(['service', 'services', 'combo']);
export const DEFAULT_UOM = 'Unités';

/** Short form of an Odoo id for a generated code: digits of "product_template_45_ab12" -> 45. */
function shortId(id: string): string {
  const m = /(?:product_(?:template|product)_)(\d+)/.exec(id) ?? /^(\d+)$/.exec(id);
  return m ? (m[1] as string) : id.replace(/[^A-Za-z0-9]+/g, '-').slice(-24);
}

export function validateProducts(table: Table): Validated<ProductRecord> {
  const entity = 'products' as const;
  const { cols, get } = getter(table, entity);
  const c = new Collector(entity);
  const out: ProductRecord[] = [];
  if (cols.missing.length > 0) {
    return { entity, file: table.file, rows: table.rows.length, records: [], issues: [], missingColumns: cols.missing, unusedColumns: cols.unused };
  }
  const byRef = new Map<string, number>();
  const byCode = new Map<string, number>();

  table.rows.forEach((r, i) => {
    const row = table.rowNumbers[i] ?? i + 2;
    const name = text(get(r, 'name'));
    if (name === null) {
      c.add(row, 'rejected', 'no_name', 'name is empty');
      return;
    }
    const type = text(get(r, 'type'));
    if (type !== null && SERVICE_TYPES.has(fold(type))) {
      c.add(row, 'skipped', 'service', `"${name}" is a service, not a stock item — not imported`);
      return;
    }
    const active = get(r, 'active');
    if (active !== null && parseBool(active) === false) {
      c.add(row, 'skipped', 'archived', `"${name}" is archived in Odoo — not imported`);
      return;
    }
    const odooId = text(get(r, 'odoo_id'));
    let code = text(get(r, 'code'));
    if (code === null) {
      if (odooId === null) {
        c.add(row, 'rejected', 'no_code', 'no internal reference and no Odoo ID: cannot give the item a code');
        return;
      }
      code = `ODOO-${shortId(odooId)}`;
      c.add(row, 'warning', 'code_generated', `no internal reference: code ${code} given`);
    }
    const ref = odooId !== null ? `odoo:${odooId}` : `code:${code}`;
    if (byRef.has(ref) || byCode.has(code.toLowerCase())) {
      c.add(row, 'rejected', 'duplicate', `same ${byRef.has(ref) ? 'record' : 'code'} as row ${byRef.get(ref) ?? byCode.get(code.toLowerCase())} (${code})`);
      return;
    }
    let uom = text(get(r, 'uom'));
    if (uom === null) {
      uom = DEFAULT_UOM;
      c.add(row, 'warning', 'uom_default', `no unit of measure: "${DEFAULT_UOM}" used`);
    }
    const money = (key: 'sale_price' | 'cost', label: string): number | null => {
      const v = get(r, key);
      if (v === null) return null;
      const m = parseMoney(v);
      if (!m.ok || m.centimes < 0) {
        c.add(row, 'warning', 'bad_amount', `${label} "${text(v)}" not understood — left empty`);
        return null;
      }
      return m.centimes;
    };
    const salePriceCentimes = money('sale_price', 'sale price');
    const costCentimes = money('cost', 'cost');
    byRef.set(ref, row);
    byCode.set(code.toLowerCase(), row);
    out.push({ row, ref, code, name, uom, salePriceCentimes, costCentimes, category: text(get(r, 'category')) });
  });
  return { entity, file: table.file, rows: table.rows.length, records: out, issues: c.issues, missingColumns: [], unusedColumns: cols.unused };
}

// ---------------------------------------------------------------------------------------------
// Open customer invoices / supplier bills
// ---------------------------------------------------------------------------------------------

const POSTED = new Set(['posted', 'comptabilise', 'comptabilisee', 'valide', 'validee', 'publie', 'ouvert', 'open']);
const REFUND_TYPES = new Set(['out_refund', 'in_refund', 'avoir', 'avoir client', 'avoir fournisseur', 'note de credit', 'remboursement', 'credit note', 'vendor credit note']);
const INVOICE_TYPES: Record<'customer_invoices' | 'supplier_bills', Set<string>> = {
  customer_invoices: new Set(['out_invoice', 'facture client', 'facture', 'customer invoice']),
  supplier_bills: new Set(['in_invoice', 'facture fournisseur', 'facture', 'vendor bill']),
};
const MAD = new Set(['mad', 'dh', 'dhs', 'dirham', 'dirhams', 'base.mad']);

export function validateOpenItems(table: Table, entity: 'customer_invoices' | 'supplier_bills', opts: ValidateOptions): Validated<OpenItemRecord> {
  const { cols, get, has } = getter(table, entity);
  const c = new Collector(entity);
  const out: OpenItemRecord[] = [];
  const missing = [...cols.missing];
  if (!has('residual') && !has('residual_signed')) missing.push('residual');
  if (missing.length > 0) {
    return { entity, file: table.file, rows: table.rows.length, records: [], issues: [], missingColumns: missing, unusedColumns: cols.unused };
  }
  const byNumber = new Map<string, number>();
  // Odoo's *signed* amounts are negative for supplier bills and for customer credit notes.
  const billSign = entity === 'supplier_bills' ? -1 : 1;

  table.rows.forEach((r, i) => {
    const row = table.rowNumbers[i] ?? i + 2;
    const number = text(get(r, 'number'));
    if (number === null || number === '/') {
      c.add(row, 'rejected', 'no_number', 'no document number');
      return;
    }
    const state = text(get(r, 'state'));
    if (state !== null && !POSTED.has(fold(state))) {
      c.add(row, 'skipped', 'not_posted', `${number}: status "${state}" — only posted documents are imported`);
      return;
    }
    const currency = text(get(r, 'currency'));
    if (currency !== null && !MAD.has(fold(currency))) {
      c.add(row, 'rejected', 'currency', `${number}: currency ${currency} — only MAD`);
      return;
    }
    const moveType = text(get(r, 'move_type'));
    let refund = false;
    if (moveType !== null) {
      const t = fold(moveType);
      if (REFUND_TYPES.has(t)) refund = true;
      else if (!INVOICE_TYPES[entity].has(t)) {
        c.add(row, 'rejected', 'wrong_type', `${number}: type "${moveType}" is not ${entity === 'customer_invoices' ? 'a customer invoice' : 'a supplier bill'}`);
        return;
      }
    }

    // Residual: the unsigned "Montant dû" when present; else the signed one, sign turned to "owed".
    let residual: number;
    if (has('residual') && get(r, 'residual') !== null) {
      const m = parseMoney(get(r, 'residual'));
      if (!m.ok) {
        c.add(row, 'rejected', 'bad_amount', `${number}: amount due "${text(get(r, 'residual'))}" not understood`);
        return;
      }
      residual = m.centimes;
    } else {
      const m = parseMoney(get(r, 'residual_signed'));
      if (!m.ok) {
        c.add(row, 'rejected', 'bad_amount', `${number}: amount due "${text(get(r, 'residual_signed'))}" not understood`);
        return;
      }
      residual = m.centimes * billSign;
      if (residual < 0) {
        refund = true;
        residual = -residual;
      }
    }
    let total: number | null = null;
    const totalCell = has('total') && get(r, 'total') !== null ? get(r, 'total') : get(r, 'total_signed');
    if (totalCell !== null) {
      const m = parseMoney(totalCell);
      if (!m.ok) {
        c.add(row, 'rejected', 'bad_amount', `${number}: total "${text(totalCell)}" not understood`, residual);
        return;
      }
      total = Math.abs(m.centimes);
    }

    if (refund) {
      c.add(row, 'rejected', 'credit_note', `${number}: credit note (${fmt(residual)} open) — not imported; enter it by hand`, residual);
      return;
    }
    if (residual < 0) {
      c.add(row, 'rejected', 'negative_amount', `${number}: amount due is negative`, residual);
      return;
    }
    if (residual === 0) {
      c.add(row, 'skipped', 'paid', `${number}: fully paid — not imported`, residual);
      return;
    }
    if (total !== null && residual > total) {
      c.add(row, 'rejected', 'residual_over_total', `${number}: amount due ${fmt(residual)} is more than the total ${fmt(total)}`, residual);
      return;
    }
    const d = parseDate(get(r, 'date'));
    if (!d.ok) {
      c.add(row, 'rejected', 'bad_date', `${number}: invoice date "${text(get(r, 'date'))}" not understood`, residual);
      return;
    }
    if (d.date > opts.today) {
      c.add(row, 'rejected', 'future_date', `${number}: invoice date ${d.date} is in the future`, residual);
      return;
    }
    let dueDate: string | null = null;
    if (get(r, 'due_date') !== null) {
      const dd = parseDate(get(r, 'due_date'));
      if (!dd.ok) {
        c.add(row, 'rejected', 'bad_date', `${number}: due date "${text(get(r, 'due_date'))}" not understood`, residual);
        return;
      }
      if (dd.date < d.date) {
        // An Odoo typo; the invoice is treated as due on its invoice date (already overdue either way).
        c.add(row, 'warning', 'due_before_date', `${number}: due date ${dd.date} is before the invoice date ${d.date} — due date set to ${d.date} [Verify]`, residual);
        dueDate = d.date;
      } else {
        dueDate = dd.date;
      }
    }
    const partnerName = text(get(r, 'partner'));
    const partnerRef = odooRef(get(r, 'partner_ref'));
    if (partnerName === null && partnerRef === null) {
      c.add(row, 'rejected', 'no_partner', `${number}: no partner`, residual);
      return;
    }
    const dup = byNumber.get(number.toLowerCase());
    if (dup !== undefined) {
      c.add(row, 'rejected', 'duplicate', `${number}: same number as row ${dup}`, residual);
      return;
    }
    byNumber.set(number.toLowerCase(), row);
    out.push({
      row,
      number,
      date: d.date,
      dueDate,
      partnerName: partnerName ?? '',
      partnerRef,
      supplierRef: entity === 'supplier_bills' ? text(get(r, 'supplier_ref')) : null,
      totalCentimes: total,
      residualCentimes: residual,
    });
  });
  return { entity, file: table.file, rows: table.rows.length, records: out, issues: c.issues, missingColumns: [], unusedColumns: cols.unused };
}

// ---------------------------------------------------------------------------------------------
// Partner lookup for open items (file side; the database side is in load.ts)
// ---------------------------------------------------------------------------------------------

export interface PartnerIndex {
  byRef: Map<string, PartnerRecord>;
  byName: Map<string, PartnerRecord[]>;
}

export function partnerIndex(records: readonly PartnerRecord[]): PartnerIndex {
  const byRef = new Map<string, PartnerRecord>();
  const byName = new Map<string, PartnerRecord[]>();
  for (const p of records) {
    byRef.set(p.ref, p);
    for (const a of p.aliases) byRef.set(a.ref, p);
    for (const n of new Set([p.name, ...p.aliases.map((a) => a.name)].map(foldName))) {
      byName.set(n, [...(byName.get(n) ?? []), p]);
    }
  }
  return { byRef, byName };
}

/**
 * Names to try for an Odoo partner label: the label itself, then the company part of
 * "Company, Contact person" (Odoo's display name of a contact).
 */
export function nameCandidates(label: string): string[] {
  const out = [foldName(label)];
  const comma = label.indexOf(',');
  if (comma > 0) out.push(foldName(label.slice(0, comma)));
  return out;
}

export type Match<T> = { status: 'found'; value: T } | { status: 'not_found' } | { status: 'ambiguous'; count: number };

export function matchInFile(item: OpenItemRecord, idx: PartnerIndex): Match<PartnerRecord> {
  if (item.partnerRef !== null) {
    const p = idx.byRef.get(item.partnerRef);
    if (p) return { status: 'found', value: p };
  }
  for (const n of nameCandidates(item.partnerName)) {
    const list = idx.byName.get(n) ?? [];
    if (list.length === 1) return { status: 'found', value: list[0] as PartnerRecord };
    if (list.length > 1) return { status: 'ambiguous', count: list.length };
  }
  return { status: 'not_found' };
}

export function fmt(centimes: number): string {
  const neg = centimes < 0;
  const a = Math.abs(centimes);
  const units = Math.floor(a / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${neg ? '-' : ''}${units},${String(a % 100).padStart(2, '0')} MAD`;
}
