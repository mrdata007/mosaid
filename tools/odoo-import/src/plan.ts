// Dry run: read every given export, validate, cross-check invoice partners against the partner
// files, and build the report. Writes nothing, opens no connection.
import type { Entity } from './spec.js';
import { readTable } from './table.js';
import {
  matchInFile,
  partnerIndex,
  validateOpenItems,
  validatePartners,
  validateProducts,
  type Issue,
  type OpenItemRecord,
  type PartnerRecord,
  type ProductRecord,
  type Validated,
} from './validate.js';

export type Files = Partial<Record<Entity, string>>;

export interface Plan {
  today: string;
  customers?: Validated<PartnerRecord>;
  suppliers?: Validated<PartnerRecord>;
  products?: Validated<ProductRecord>;
  customer_invoices?: Validated<OpenItemRecord>;
  supplier_bills?: Validated<OpenItemRecord>;
}

/** Today in Morocco (the database's app.today() is the Casablanca day too). */
export function casablancaToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function crossCheck(items: Validated<OpenItemRecord>, partners: Validated<PartnerRecord> | undefined, side: string): void {
  if (!partners) {
    if (items.records.length > 0) {
      items.issues.push({
        entity: items.entity,
        row: 0,
        severity: 'warning',
        code: 'partner_check_skipped',
        message: `no ${side} file given: partners are checked only against the database at load time`,
      });
    }
    return;
  }
  const idx = partnerIndex(partners.records);
  const kept: OpenItemRecord[] = [];
  for (const it of items.records) {
    const m = matchInFile(it, idx);
    if (m.status === 'found') {
      kept.push(it);
      continue;
    }
    const issue: Issue = {
      entity: items.entity,
      row: it.row,
      severity: 'rejected',
      code: m.status === 'ambiguous' ? 'partner_ambiguous' : 'partner_not_found',
      message:
        m.status === 'ambiguous'
          ? `${it.number}: "${it.partnerName}" matches ${m.count} ${side} by name`
          : `${it.number}: partner "${it.partnerName || it.partnerRef}" not found in the ${side} file`,
      amountCentimes: it.residualCentimes,
    };
    items.issues.push(issue);
  }
  items.records = kept;
}

export async function buildPlan(files: Files, today: string = casablancaToday()): Promise<Plan> {
  const plan: Plan = { today };
  if (files.customers) plan.customers = validatePartners(await readTable(files.customers), 'customers');
  if (files.suppliers) plan.suppliers = validatePartners(await readTable(files.suppliers), 'suppliers');
  if (files.products) plan.products = validateProducts(await readTable(files.products));
  if (files.customer_invoices) {
    plan.customer_invoices = validateOpenItems(await readTable(files.customer_invoices), 'customer_invoices', { today });
    crossCheck(plan.customer_invoices, plan.customers, 'customers');
  }
  if (files.supplier_bills) {
    plan.supplier_bills = validateOpenItems(await readTable(files.supplier_bills), 'supplier_bills', { today });
    crossCheck(plan.supplier_bills, plan.suppliers, 'suppliers');
  }
  return plan;
}

export function planIssues(plan: Plan): Issue[] {
  return [plan.customers, plan.suppliers, plan.products, plan.customer_invoices, plan.supplier_bills].flatMap((v) => v?.issues ?? []);
}

export function rejectedCount(plan: Plan): number {
  return planIssues(plan).filter((i) => i.severity === 'rejected').length;
}

export function missingColumns(plan: Plan): { entity: Entity; columns: string[] }[] {
  return [plan.customers, plan.suppliers, plan.products, plan.customer_invoices, plan.supplier_bills]
    .filter((v): v is Validated<PartnerRecord> | Validated<ProductRecord> | Validated<OpenItemRecord> => v !== undefined && v.missingColumns.length > 0)
    .map((v) => ({ entity: v.entity, columns: v.missingColumns }));
}
