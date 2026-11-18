// Task 2 meta-test: the registry is the list of allowed queries. Every SQL text is a constant
// with $n parameters only; every write goes through one app.* function; contract and registry match.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ALL_OPS, API_ERROR_CODES } from '@erp/contract';
import { DB_ERRORS } from '../src/errors.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';

// An op is a read when its name starts with one of these; everything else is a write.
const READ_PREFIXES = ['me.', 'devices.list', 'plan.status'];
// Task 4 reads (fixed SELECTs on tables under RLS, or on an app.* read function).
const READ_OPS = new Set([
  'people.list',
  'roles.list',
  'roles.assignable',
  'employees.faces',
  'employees.list',
  'units.list',
  'items.list',
  'locations.list',
  'products.list',
  'runs.open',
  'usages.to_confirm',
  'files.get',
  // Plan 4b S1
  'customers.list',
  'checks.waiting',
  'vat.rates',
  'quotes.list',
  'quotes.get',
  'orders.list',
  'orders.get',
  // Plan 4b S2 + aggregates
  'deliveries.list',
  'deliveries.get',
  'invoices.list',
  'invoices.get',
  'quotes.aggregate',
  'orders.aggregate',
  'quotes.calendar',
  'quotes.margin_analysis',
  // Plan 4b W12a chatter reads
  'chatter.summary',
  'chatter.thread',
  'activities.for_record',
  'activities.mine',
  'activities.my_summary',
  'activity_types.list',
  'followers.list',
  'members.pick',
  // Plan 4b V9 (internal, PDF route)
  'documents.legal',
  // Comptabilité reads
  'payments.list',
  'supplier_payments.list',
  'payments.get',
  'supplier_payments.get',
  'bills.list',
  'bills.get',
  'receivables.aging',
  'payables.aging',
  'vat.summary',
  'cash.registers',
  // Achats reads
  'suppliers.list',
  'purchase_orders.list',
  'purchase_orders.get',
  'receipts.list',
  'receipts.get',
  'purchase_orders.remaining',
  // Inventaire + Fabrication reads
  'stock.on_hand',
  'stock.items',
  'stock.reorder',
  'stock.moves',
  'transfers.list',
  'batches.list',
  'batches.suggest',
  'runs.list',
  'runs.get',
  'products.get',
  // Plan 4b verdict V4 (Brief A)
  'customers.get',
  'orders.calendar',
]);
const isRead = (name: string) => READ_OPS.has(name) || READ_PREFIXES.some((p) => name.startsWith(p));

const all = [...REGISTRY.values(), ...INTERNAL_REGISTRY.values()];

describe('registry meta', () => {
  it('has entries (sanity)', () => {
    expect(REGISTRY.size).toBeGreaterThan(0);
  });

  it('every sql has no ${, no ;, and starts with SELECT or WITH', () => {
    for (const e of all) {
      expect(e.sql, e.op.name).not.toContain('${');
      expect(e.sql, e.op.name).not.toContain(';');
      expect(e.sql, e.op.name).toMatch(/^\s*(select|with)\b/i);
    }
  });

  it('every write op is exactly one app.* function call', () => {
    for (const e of all) {
      if (isRead(e.op.name)) continue;
      expect(e.sql, e.op.name).toMatch(/^\s*select\s+(\*\s+from\s+)?app\.[a-z_]+\(/i);
    }
  });

  it('the registry source files hold no template substitution, and sql is always a literal', () => {
    const dir = fileURLToPath(new URL('../src/registry/', import.meta.url));
    for (const f of readdirSync(dir)) {
      const text = readFileSync(join(dir, f), 'utf8');
      expect(text, f).not.toContain('${');
      // `sql:` must be followed by a quote or backtick, never a variable or a call.
      expect(text, f).not.toMatch(/\bsql:\s*[^\s`'"]/);
    }
  });

  it('every op in the contract has a registry entry, and the reverse', () => {
    const contractNames = ALL_OPS.map((o) => o.name).sort();
    expect([...REGISTRY.keys()].sort()).toEqual(contractNames);
    for (const o of ALL_OPS) expect(REGISTRY.get(o.name)?.op).toBe(o);
  });

  it('internal entries are not reachable as public ops', () => {
    for (const k of INTERNAL_REGISTRY.keys()) expect(REGISTRY.has(k)).toBe(false);
  });

  it('every error code the API can answer is in the contract list', () => {
    for (const { code } of Object.values(DB_ERRORS)) expect(API_ERROR_CODES).toContain(code);
  });
});
