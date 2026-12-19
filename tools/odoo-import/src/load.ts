// Load a validated plan through the app.* functions (and the RLS-guarded catalogue tables), as the
// owner, ONE transaction per entity file: all of a file or none of it. Idempotent: every record's
// Odoo ref is stored in import_refs; a re-run finds it and creates nothing.
//
// Write paths used (never app.post_invoice: our invoice numbers stay ours):
//   customers / suppliers  app.create_customer / app.create_supplier (+ a Checker text check each)
//   products               INSERT units / items (RLS: catalog.edit)
//   open invoices / bills  app.add_customer_open_item_once / app.add_supplier_open_item_once (1580: the 0042
//                          bodies are no longer app_user's; the wrappers' PIN gate passes on the operator login)
//   refs                   app.record_import_ref / app.find_import_ref (0042, owner only)
// Table names in SQL below come from fixed literals, never from the files.
import type { Plan } from './plan.js';
import type { Entity } from './spec.js';
import { foldName, nameCandidates, type Issue, type OpenItemRecord, type PartnerRecord, type ProductRecord } from './validate.js';

export type Q = <T>(sql: string, params?: unknown[]) => Promise<T[]>;

/** Runs fn inside one transaction as app_user with the session context; rolls back on any error. */
export type RunAsOwner = <T>(fn: (q: Q) => Promise<T>) => Promise<T>;

/** Our records need a photo; imported ones get this placeholder until someone takes one. */
export const PHOTO_PLACEHOLDER = 'placeholder:odoo-import';

export interface EntityLoad {
  entity: Entity;
  created: number;
  linked: number;
  alreadyImported: number;
  /** Rows refused at load time (partner missing in the database, ...). */
  rejected: Issue[];
  /** Load-time warnings (e.g. an open item imported earlier whose amount changed in Odoo since). */
  warnings: Issue[];
  /** Open items loaded by THIS run (created + linked): amount due in the file vs in the database. */
  residualExpectedCentimes?: number;
  residualInDbCentimes?: number;
}

export class LoadError extends Error {
  constructor(
    message: string,
    readonly entity: Entity,
  ) {
    super(message);
  }
}

const empty = (entity: Entity): EntityLoad => ({ entity, created: 0, linked: 0, alreadyImported: 0, rejected: [], warnings: [] });

async function one<T>(q: Q, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await q<T>(sql, params))[0];
}

async function requireOwner(q: Q, entity: Entity): Promise<void> {
  const r = await one<{ ok: boolean }>(q, 'SELECT app.is_owner() AS ok');
  if (!r?.ok) throw new LoadError('not_owner: --as-owner must be an active owner of --company', entity);
}

async function findRef(q: Q, entity: string, ref: string): Promise<string | null> {
  return (await one<{ id: string | null }>(q, 'SELECT app.find_import_ref($1, $2)::text AS id', [entity, ref]))?.id ?? null;
}

async function recordRef(q: Q, entity: string, ref: string, target: string, data: object): Promise<void> {
  await q('SELECT app.record_import_ref($1, $2, $3, $4::jsonb)', [entity, ref, target, JSON.stringify(data)]);
}

// ---------------------------------------------------------------------------------------------
// Partners
// ---------------------------------------------------------------------------------------------

const PARTNER_ENTITY = { customers: 'customer', suppliers: 'supplier' } as const;

/** Rows merged into this partner (same ICE / nameless copy): their Odoo refs and names point at it too. */
async function recordAliases(q: Q, refEntity: string, p: PartnerRecord, target: string): Promise<void> {
  for (const a of p.aliases) {
    if ((await findRef(q, refEntity, a.ref)) !== null) continue;
    await recordRef(q, refEntity, a.ref, target, { odoo_ref: a.ref, odoo_name: a.name, merged_into: p.ref });
  }
}

async function loadPartners(q: Q, entity: 'customers' | 'suppliers', records: readonly PartnerRecord[]): Promise<EntityLoad> {
  await requireOwner(q, entity);
  const refEntity = PARTNER_ENTITY[entity];
  const res = empty(entity);
  // Our partners by folded name (loaded once; this run's new partners are not added: two rows with
  // the same name in one file are two partners, the dry run warned about it).
  const byName = new Map<string, string[]>();
  for (const r of await q<{ id: string; name: string }>(`SELECT id::text, name FROM ${entity}`)) {
    byName.set(foldName(r.name), [...(byName.get(foldName(r.name)) ?? []), r.id]);
  }
  for (const p of records) {
    const knownId = await findRef(q, refEntity, p.ref);
    if (knownId !== null) {
      res.alreadyImported++;
      await recordAliases(q, refEntity, p, knownId);
      continue;
    }
    // Already in our ERP (typed by hand, or imported from an older export without IDs)?
    // Same ICE, else exactly one partner with the same name: link it, change nothing.
    let existing: string | null = null;
    if (p.ice !== null) {
      existing = (await one<{ id: string }>(q, `SELECT id::text FROM ${entity} WHERE ice = $1`, [p.ice]))?.id ?? null;
    }
    if (existing === null) {
      const same = byName.get(foldName(p.name)) ?? [];
      if (same.length > 1) {
        res.rejected.push({
          entity,
          row: p.row,
          severity: 'rejected',
          code: 'ambiguous_in_db',
          message: `"${p.name}": ${same.length} ${entity} with this name already in the ERP — link it by hand`,
        });
        continue;
      }
      existing = same[0] ?? null;
    }
    const data = { odoo_ref: p.ref, odoo_name: p.name, ...p.extra };
    if (existing !== null) {
      await recordRef(q, refEntity, p.ref, existing, { ...data, linked_existing: true });
      await recordAliases(q, refEntity, p, existing);
      res.linked++;
      continue;
    }
    const legal: Record<string, string | boolean> = { is_company: p.isCompany };
    if (p.isCompany) legal.legal_name = p.name;
    if (p.ice !== null) legal.ice = p.ice;
    if (p.taxId !== null) legal.tax_id = p.taxId;
    if (p.address !== null) legal.address = p.address;
    if (p.city !== null) legal.city = p.city;
    if (p.phone !== null) legal.phone = p.phone;
    const fn = entity === 'customers' ? 'app.create_customer' : 'app.create_supplier';
    const created = await one<{ id: string }>(q, `SELECT ${fn}($1, $2, $3::jsonb)::text AS id`, [p.name, PHOTO_PLACEHOLDER, JSON.stringify(legal)]);
    if (!created) throw new LoadError(`create failed for row ${p.row}`, entity);
    await recordRef(q, refEntity, p.ref, created.id, data);
    await recordAliases(q, refEntity, p, created.id);
    res.created++;
  }
  return res;
}

// ---------------------------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------------------------

async function loadProducts(q: Q, records: readonly ProductRecord[]): Promise<EntityLoad> {
  const entity = 'products' as const;
  await requireOwner(q, entity);
  const res = empty(entity);
  const company = (await one<{ id: string }>(q, 'SELECT app.current_company_id()::text AS id'))?.id;
  const units = new Map<string, string>();
  for (const u of await q<{ id: string; code: string }>('SELECT id::text, code FROM units ORDER BY created_at, code')) {
    if (!units.has(foldName(u.code))) units.set(foldName(u.code), u.id);
  }
  const unitId = async (code: string): Promise<string> => {
    const known = units.get(foldName(code));
    if (known) return known;
    const id = (await one<{ id: string }>(q, 'INSERT INTO units (company_id, code) VALUES ($1, $2) RETURNING id::text', [company, code]))?.id;
    if (!id) throw new LoadError(`unit ${code} could not be created`, entity);
    units.set(foldName(code), id);
    return id;
  };
  for (const p of records) {
    if ((await findRef(q, 'product', p.ref)) !== null) {
      res.alreadyImported++;
      continue;
    }
    // Sale price, cost and category have no column of ours yet: kept in import_refs.data (owner only).
    const data = {
      odoo_ref: p.ref,
      odoo_uom: p.uom,
      sale_price_centimes: p.salePriceCentimes,
      cost_centimes: p.costCentimes,
      category: p.category,
    };
    const existing = await one<{ id: string }>(q, 'SELECT id::text FROM items WHERE lower(code) = lower($1)', [p.code]);
    if (existing) {
      await recordRef(q, 'product', p.ref, existing.id, { ...data, linked_existing: true });
      res.linked++;
      continue;
    }
    const unit = await unitId(p.uom);
    const created = await one<{ id: string }>(
      q,
      'INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, $2, $3, $4, $5) RETURNING id::text',
      [company, p.code, p.name, PHOTO_PLACEHOLDER, unit],
    );
    if (!created) throw new LoadError(`create failed for row ${p.row}`, entity);
    await recordRef(q, 'product', p.ref, created.id, data);
    res.created++;
  }
  return res;
}

// ---------------------------------------------------------------------------------------------
// Open items
// ---------------------------------------------------------------------------------------------

type Found = { status: 'found'; id: string } | { status: 'not_found' } | { status: 'ambiguous'; count: number };

interface PartnerDirectory {
  /** Odoo name (folded) -> our ids, from import_refs. */
  imported: Map<string, Set<string>>;
  /** Our name (folded) -> our ids. */
  ours: Map<string, Set<string>>;
}

async function partnerDirectory(q: Q, side: 'customers' | 'suppliers'): Promise<PartnerDirectory> {
  const add = (m: Map<string, Set<string>>, k: string, id: string): void => {
    m.set(k, (m.get(k) ?? new Set<string>()).add(id));
  };
  const imported = new Map<string, Set<string>>();
  const ours = new Map<string, Set<string>>();
  const refs = await q<{ id: string; name: string | null }>(
    `SELECT target_id::text AS id, data ->> 'odoo_name' AS name FROM import_refs WHERE entity = $1`,
    [PARTNER_ENTITY[side]],
  );
  for (const r of refs) if (r.name) add(imported, foldName(r.name), r.id);
  for (const r of await q<{ id: string; name: string }>(`SELECT id::text, name FROM ${side}`)) add(ours, foldName(r.name), r.id);
  return { imported, ours };
}

async function findPartnerInDb(q: Q, side: 'customers' | 'suppliers', dir: PartnerDirectory, item: OpenItemRecord): Promise<Found> {
  if (item.partnerRef !== null) {
    const id = await findRef(q, PARTNER_ENTITY[side], item.partnerRef);
    if (id !== null) return { status: 'found', id };
  }
  // By name: an imported partner's Odoo name first, then the name of any partner of ours.
  for (const n of nameCandidates(item.partnerName)) {
    if (n === '') continue;
    for (const m of [dir.imported, dir.ours]) {
      const ids = m.get(n);
      if (ids && ids.size === 1) return { status: 'found', id: [...ids][0] as string };
      if (ids && ids.size > 1) return { status: 'ambiguous', count: ids.size };
    }
  }
  return { status: 'not_found' };
}

async function loadOpenItems(q: Q, entity: 'customer_invoices' | 'supplier_bills', records: readonly OpenItemRecord[]): Promise<EntityLoad> {
  await requireOwner(q, entity);
  const side = entity === 'customer_invoices' ? 'customers' : 'suppliers';
  const refEntity = entity === 'customer_invoices' ? 'customer_invoice' : 'supplier_bill';
  const table = entity === 'customer_invoices' ? 'invoices' : 'supplier_invoices';
  const amountCol = entity === 'customer_invoices' ? 'ttc_centimes' : 'total_centimes';
  const res = empty(entity);
  const loadedNow: OpenItemRecord[] = [];
  const dir = await partnerDirectory(q, side);
  for (const it of records) {
    const known = await findRef(q, refEntity, it.number);
    if (known !== null) {
      res.alreadyImported++;
      const now = await one<{ amount: string }>(q, `SELECT ${amountCol}::text AS amount FROM ${table} WHERE id = $1`, [known]);
      if (now && Number(now.amount) !== it.residualCentimes) {
        res.warnings.push({
          entity,
          row: it.row,
          severity: 'warning',
          code: 'amount_changed',
          message: `${it.number}: imported earlier with ${now.amount} centimes, Odoo now says ${it.residualCentimes} — not changed here; record the payment in the ERP`,
          amountCentimes: it.residualCentimes,
        });
      }
      continue;
    }
    const partner = await findPartnerInDb(q, side, dir, it);
    if (partner.status !== 'found') {
      res.rejected.push({
        entity,
        row: it.row,
        severity: 'rejected',
        code: partner.status === 'ambiguous' ? 'partner_ambiguous' : 'partner_not_found',
        message:
          partner.status === 'ambiguous'
            ? `${it.number}: "${it.partnerName}" matches ${partner.count} ${side} in the ERP`
            : `${it.number}: partner "${it.partnerName || it.partnerRef}" not found in the ERP — import the ${side} file first`,
        amountCentimes: it.residualCentimes,
      });
      continue;
    }
    const data = {
      odoo_number: it.number,
      odoo_partner: it.partnerName,
      odoo_total_centimes: it.totalCentimes,
      residual_centimes: it.residualCentimes,
    };
    // Same number already an open item of ours (e.g. entered by hand): must be the same amount.
    const existing = await one<{ id: string; amount: string }>(
      q,
      `SELECT id::text, ${amountCol}::text AS amount FROM ${table} WHERE kind = 'opening' AND opening_ref = $1`,
      [it.number],
    );
    if (existing) {
      if (Number(existing.amount) !== it.residualCentimes) {
        throw new LoadError(`${it.number} is already an open item with another amount (${existing.amount} vs ${it.residualCentimes} centimes)`, entity);
      }
      await recordRef(q, refEntity, it.number, existing.id, { ...data, linked_existing: true });
      res.linked++;
      loadedNow.push(it);
      continue;
    }
    const created =
      entity === 'customer_invoices'
        ? await one<{ id: string }>(q, 'SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, $2, $3, $4::date, $5::date)::text AS id', [
            partner.id,
            it.number,
            it.residualCentimes,
            it.date,
            it.dueDate,
          ])
        : await one<{ id: string }>(q, 'SELECT app.add_supplier_open_item_once(gen_random_uuid(), $1, $2, $3, $4, $5::date, $6::date)::text AS id', [
            partner.id,
            it.number,
            it.supplierRef,
            it.residualCentimes,
            it.date,
            it.dueDate,
          ]);
    if (!created) throw new LoadError(`create failed for ${it.number}`, entity);
    await recordRef(q, refEntity, it.number, created.id, data);
    res.created++;
    loadedNow.push(it);
  }

  // Totals check inside the transaction: what the database now holds for the numbers loaded by this
  // run (created + linked) must equal their amounts due in the file. A mismatch rolls the whole
  // file back. Rows imported by an earlier run are not counted again.
  const expected = loadedNow.reduce((s, it) => s + it.residualCentimes, 0);
  const inDb = await one<{ total: string }>(
    q,
    `SELECT coalesce(sum(${amountCol}), 0)::text AS total FROM ${table} WHERE kind = 'opening' AND opening_ref = ANY ($1::text[])`,
    [loadedNow.map((it) => it.number)],
  );
  res.residualExpectedCentimes = expected;
  res.residualInDbCentimes = Number(inDb?.total ?? 0);
  if (res.residualInDbCentimes !== expected) {
    throw new LoadError(`totals_mismatch: file ${expected} centimes, database ${res.residualInDbCentimes}`, entity);
  }
  return res;
}

// ---------------------------------------------------------------------------------------------
// Whole plan
// ---------------------------------------------------------------------------------------------

export interface LoadOptions {
  /** Load even when the load finds rows it must refuse (they are left out and listed). */
  allowRejected: boolean;
}

export interface LoadResult {
  loads: EntityLoad[];
  /** The entity whose transaction failed (nothing of it was written); later files were not tried. */
  failed?: { entity: Entity; message: string; rejected: Issue[] };
}

/**
 * Order: customers, suppliers, products, customer invoices, supplier bills. Each file is one
 * transaction (runAsOwner). The first failure stops the run; files already committed stay (each
 * is complete and a re-run skips them).
 */
export async function loadPlan(plan: Plan, runAsOwner: RunAsOwner, opts: LoadOptions): Promise<LoadResult> {
  const out: LoadResult = { loads: [] };
  const steps: [Entity, (q: Q) => Promise<EntityLoad>][] = [];
  const { customers, suppliers, products, customer_invoices, supplier_bills } = plan;
  if (customers) steps.push(['customers', (q) => loadPartners(q, 'customers', customers.records)]);
  if (suppliers) steps.push(['suppliers', (q) => loadPartners(q, 'suppliers', suppliers.records)]);
  if (products) steps.push(['products', (q) => loadProducts(q, products.records)]);
  if (customer_invoices) steps.push(['customer_invoices', (q) => loadOpenItems(q, 'customer_invoices', customer_invoices.records)]);
  if (supplier_bills) steps.push(['supplier_bills', (q) => loadOpenItems(q, 'supplier_bills', supplier_bills.records)]);

  for (const [entity, step] of steps) {
    const seen: { res?: EntityLoad } = {};
    try {
      const r = await runAsOwner(async (q) => {
        const res = await step(q);
        seen.res = res;
        if (res.rejected.length > 0 && !opts.allowRejected) {
          throw new LoadError(`${res.rejected.length} row(s) refused at load time (listed below); nothing of this file written`, entity);
        }
        return res;
      });
      out.loads.push(r);
    } catch (err) {
      out.failed = { entity, message: err instanceof Error ? err.message : String(err), rejected: seen.res?.rejected ?? [] };
      break;
    }
  }
  return out;
}
