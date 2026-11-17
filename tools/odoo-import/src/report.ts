// Plain-text report of a dry run (and of a load). Numbers first, then every refused row.
import type { LoadResult } from './load.js';
import { missingColumns, planIssues, type Plan } from './plan.js';
import type { Entity } from './spec.js';
import { fmt, type Issue, type OpenItemRecord, type Validated } from './validate.js';

const LABEL: Record<Entity, string> = {
  customers: 'Customers',
  suppliers: 'Suppliers',
  products: 'Products',
  customer_invoices: 'Open customer invoices',
  supplier_bills: 'Open supplier bills',
};

export interface EntitySummary {
  entity: Entity;
  file: string;
  rows: number;
  toLoad: number;
  rejected: number;
  skipped: number;
  warnings: number;
  duplicates: number;
  /** Rows merged into another partner (same ICE, or a nameless copy with the same name). */
  merged: number;
  iceWarnings: number;
  partnerNotFound: number;
  /** Open items only. */
  residualToLoadCentimes?: number;
  residualRejectedCentimes?: number;
}

const sumAmounts = (issues: readonly Issue[]): number => issues.reduce((s, i) => s + (i.amountCentimes ?? 0), 0);

export function summarize(plan: Plan): EntitySummary[] {
  const out: EntitySummary[] = [];
  for (const v of [plan.customers, plan.suppliers, plan.products, plan.customer_invoices, plan.supplier_bills]) {
    if (!v) continue;
    const by = (s: Issue['severity']) => v.issues.filter((i) => i.severity === s);
    const s: EntitySummary = {
      entity: v.entity,
      file: v.file,
      rows: v.rows,
      toLoad: v.records.length,
      rejected: by('rejected').length,
      skipped: by('skipped').length,
      warnings: by('warning').filter((i) => i.row > 0).length,
      duplicates: v.issues.filter((i) => i.code.startsWith('duplicate')).length,
      merged: v.issues.filter((i) => i.code.startsWith('merged_')).length,
      iceWarnings: v.issues.filter((i) => i.code.startsWith('ice_')).length,
      partnerNotFound: v.issues.filter((i) => i.code === 'partner_not_found' || i.code === 'partner_ambiguous').length,
    };
    if (v.entity === 'customer_invoices' || v.entity === 'supplier_bills') {
      s.residualToLoadCentimes = (v as Validated<OpenItemRecord>).records.reduce((a, r) => a + r.residualCentimes, 0);
      s.residualRejectedCentimes = sumAmounts(by('rejected'));
    }
    out.push(s);
  }
  return out;
}

export function formatPlan(plan: Plan, load = false): string {
  const lines: string[] = [];
  lines.push(load ? `ODOO IMPORT — LOAD (checks first, then writes)   today = ${plan.today}` : `ODOO IMPORT — DRY RUN (nothing written)   today = ${plan.today}`);
  lines.push('');
  const missing = missingColumns(plan);
  for (const m of missing) {
    lines.push(`!! ${LABEL[m.entity]}: required column(s) missing: ${m.columns.join(', ')} — file not read. See MAPPING.md.`);
  }
  for (const s of summarize(plan)) {
    lines.push(`${LABEL[s.entity]}  (${s.file})`);
    lines.push(
      `  rows ${s.rows} | to load ${s.toLoad} | rejected ${s.rejected} | skipped ${s.skipped} | warnings ${s.warnings} | duplicates ${s.duplicates}` +
        (s.merged > 0 ? ` | merged ${s.merged}` : '') +
        (s.entity === 'customers' || s.entity === 'suppliers' ? ` | ICE warnings [Verify] ${s.iceWarnings}` : '') +
        (s.residualToLoadCentimes !== undefined ? ` | partner not found ${s.partnerNotFound}` : ''),
    );
    if (s.residualToLoadCentimes !== undefined) {
      lines.push(`  amount due to load: ${fmt(s.residualToLoadCentimes)}   (rejected rows: ${fmt(s.residualRejectedCentimes ?? 0)})`);
    }
  }
  const issues = planIssues(plan);
  for (const sev of ['rejected', 'skipped', 'warning'] as const) {
    const list = issues.filter((i) => i.severity === sev);
    if (list.length === 0) continue;
    lines.push('');
    lines.push(`${sev.toUpperCase()} (${list.length})`);
    for (const i of list) lines.push(`  ${LABEL[i.entity]}${i.row > 0 ? ` row ${i.row}` : ''}: [${i.code}] ${i.message}`);
  }
  return lines.join('\n');
}

export function formatLoad(result: LoadResult): string {
  const lines: string[] = ['', 'LOAD'];
  for (const l of result.loads) {
    lines.push(
      `  ${LABEL[l.entity]}: created ${l.created} | linked to existing ${l.linked} | already imported ${l.alreadyImported} | refused ${l.rejected.length}` +
        (l.residualInDbCentimes !== undefined
          ? ` | amount due loaded now ${fmt(l.residualInDbCentimes)} (file ${fmt(l.residualExpectedCentimes ?? 0)}) ${l.residualInDbCentimes === l.residualExpectedCentimes ? 'OK' : 'MISMATCH'}`
          : ''),
    );
    for (const i of [...l.rejected, ...l.warnings]) lines.push(`    row ${i.row}: [${i.code}] ${i.message}`);
  }
  if (result.failed) {
    lines.push(`  FAILED ${LABEL[result.failed.entity]}: ${result.failed.message}`);
    for (const i of result.failed.rejected) lines.push(`    row ${i.row}: [${i.code}] ${i.message}`);
    lines.push('  Nothing of that file was written; later files were not tried. Earlier files are complete and a re-run skips them.');
  }
  return lines.join('\n');
}
