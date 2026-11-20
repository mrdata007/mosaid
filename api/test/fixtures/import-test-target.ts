// TEST-ONLY import target (S1): proves the engine with the real customers.create op. Never registered
// in api/src/imports/targets/index.ts; tests pass it to buildServer({ importTargets }).
// Columns: Nom* (name), ICE (digits only here: the 15-digit rule is the database's, so a 14-digit ICE
// comes back with the form's own code invalid_ice), CIN (personal: masked everywhere; a CIN with an
// 'X' is refused with the value in the params, to prove the engine masks it).
// Key: ice:<ICE>, else name:<lower-case name>. existing(): a map the test fills.
import { fold, z, type ImportTargetMeta } from '@erp/contract';
import type { ImportTarget } from '../../src/imports/targets/types.js';

interface Rec {
  name: string;
  ice: string | null;
}

export function testTarget(key: string, opts: { partial?: boolean; pack?: boolean; existing?: Map<string, string> } = {}): ImportTarget<Rec, Record<string, never>, Record<string, never>> {
  const meta: ImportTargetMeta = {
    key,
    labelFr: 'Clients (test)',
    pack: opts.pack ?? false,
    maxRows: 5000,
    partial: opts.partial ?? true,
    needs: ['partners.edit'],
    fields: [
      { key: 'name', labelFr: 'Nom', aliases: ['name', 'Raison sociale'], required: true, kind: 'text', example: 'Client Exemple' },
      { key: 'ice', labelFr: 'ICE', aliases: ['ice'], kind: 'ice', example: '001234567000089' },
      { key: 'cin', labelFr: 'CIN', aliases: ['cin'], kind: 'text', pii: true, example: 'AB123456' },
    ],
  };
  const existing = opts.existing ?? new Map<string, string>();
  return {
    meta,
    entity: 'customer',
    options: z.strictObject({}),
    async lookups() {
      return {};
    },
    parseRow(cells) {
      const name = cells.name === null || cells.name === undefined ? '' : String(cells.name).trim();
      if (name === '') return { ok: false, issues: [{ code: 'required_missing', params: { field: 'Nom' } }] };
      const iceRaw = cells.ice === null || cells.ice === undefined ? '' : String(cells.ice).replace(/[\s.-]/g, '');
      if (iceRaw !== '' && !/^[0-9]+$/.test(iceRaw)) return { ok: false, issues: [{ code: 'invalid_value', params: { field: 'ICE', value: iceRaw } }] };
      const cin = cells.cin === null || cells.cin === undefined ? '' : String(cells.cin);
      if (cin.includes('X')) return { ok: false, issues: [{ code: 'invalid_value', params: { field: 'CIN', value: cin } }] };
      const ice = iceRaw === '' ? null : iceRaw;
      return { ok: true, record: { name, ice }, key: ice ? `ice:${ice}` : `name:${fold(name)}` };
    },
    fileChecks(lines) {
      const first = new Map<string, number>();
      const out: { line: number; issue: { code: string; params: Record<string, string | number> } }[] = [];
      for (const l of lines) {
        const seen = first.get(l.key);
        if (seen === undefined) first.set(l.key, l.line);
        else out.push({ line: l.line, issue: { code: 'duplicate_in_file', params: { field: l.record.ice ? 'ICE' : 'Nom', firstLine: seen } } });
      }
      return out;
    },
    existing(record) {
      return existing.get(record.ice ? `ice:${record.ice}` : `name:${fold(record.name)}`) ?? null;
    },
    steps(record) {
      return [{ op: 'customers.create', input: { name: record.name, legal: record.ice ? { ice: record.ice } : {} } }];
    },
  };
}

export interface HookOpts {
  partial?: boolean;
  /** steps: customers.create, then customers.update on the NEW id (chained input). */
  chained?: boolean;
  /** beforeLines: one customer 'Pré-ligne' created once (idempotent through partners.index). */
  before?: boolean;
  /** Whole-file mode: one customers.create named 'Fichier <n> lignes', file key from the lines' keys. */
  whole?: boolean;
  /** afterRun: refuses with totals_mismatch while `refuse.on` is true. */
  refuse?: { on: boolean };
  /** prepare: two lines with the same name become 'Nom (ligne N)'. */
  prepare?: boolean;
  existing?: Map<string, string>;
}

/**
 * TEST-ONLY target for the round-3 hooks. Column Nom* only (+ Ville, used by the chained update).
 * A name containing 'Avert' gets two warnings; 'Info' an info note; starting with 'Maj' ends "updated".
 */
export function testHooksTarget(key: string, o: HookOpts = {}): ImportTarget<{ name: string; city: string | null }, { names: Set<string> }, Record<string, never>> {
  const meta: ImportTargetMeta = {
    key,
    labelFr: 'Crochets (test)',
    pack: false,
    maxRows: 5000,
    partial: o.partial ?? true,
    needs: ['partners.edit'],
    fields: [
      { key: 'name', labelFr: 'Nom', aliases: [], required: true, kind: 'text', example: 'X' },
      { key: 'city', labelFr: 'Ville', aliases: [], kind: 'text', example: 'Fès' },
    ],
  };
  const existing = o.existing ?? new Map<string, string>();
  const target: ImportTarget<{ name: string; city: string | null }, { names: Set<string> }, Record<string, never>> = {
    meta,
    entity: 'customer',
    options: z.strictObject({}),
    async lookups(ctx) {
      const all = await ctx.read<{ name: string }[]>('partners.index', { kind: 'customers' });
      return { names: new Set(all.map((p) => p.name)) };
    },
    parseRow(cells) {
      const name = cells.name === null || cells.name === undefined ? '' : String(cells.name).trim();
      if (!name) return { ok: false, issues: [{ code: 'required_missing', params: { field: 'Nom' } }] };
      const city = cells.city === null || cells.city === undefined ? null : String(cells.city);
      const warnings = name.includes('Avert')
        ? [
            { code: 'ice_padded', params: { field: 'ICE', value: '001' } },
            { code: 'phone_padded', params: { field: 'Téléphone', value: '0600' } },
          ]
        : [];
      return {
        ok: true,
        record: { name, city },
        key: `name:${fold(name)}`,
        ...(warnings.length ? { warnings } : {}),
        ...(name.includes('Info') ? { info: { code: 'stock_value', params: { total: '12,50 MAD' } } } : {}),
      };
    },
    fileChecks() {
      return [];
    },
    existing(record) {
      return existing.get(`name:${fold(record.name)}`) ?? null;
    },
    steps(record) {
      const create = { op: 'customers.create', input: { name: record.name, legal: {} } };
      if (!o.chained) return [create];
      return [
        create,
        { op: 'customers.update', input: (prev: readonly unknown[]) => ({ customerId: (prev[0] as { id: string }).id, fields: { city: record.city ?? 'Chaîne' } }) },
      ];
    },
    outcome(record) {
      return record.name.startsWith('Maj') ? 'updated' : 'created';
    },
  };
  if (o.before) {
    target.beforeLines = (_lines, l) => (l.names.has('Pré-ligne') ? [] : [{ op: 'customers.create', input: { name: 'Pré-ligne', legal: {} } }]);
  }
  if (o.whole) {
    target.fileSteps = (lines) => [{ op: 'customers.create', input: { name: `Fichier ${lines.length} lignes`, legal: {} } }];
    target.fileKey = (lines) => `file:${lines.map((l) => l.key).join('|')}`;
  }
  if (o.refuse) {
    const flag = o.refuse;
    target.afterRun = async (ctx, lines) => {
      // a read inside the run transaction (what T4 does to compare stored sums)
      await ctx.read('partners.index', { kind: 'customers' });
      return flag.on ? { code: 'totals_mismatch', params: { fileTotal: `${lines.length}`, expected: '0' } } : null;
    };
  }
  if (o.prepare) {
    target.prepare = (lines) => {
      const count = new Map<string, number>();
      for (const l of lines) count.set(l.record.name, (count.get(l.record.name) ?? 0) + 1);
      return lines.map((l) => {
        if ((count.get(l.record.name) ?? 0) < 2) return l;
        const name = `${l.record.name} (ligne ${l.line})`;
        return { ...l, record: { ...l.record, name }, key: `name:${fold(name)}` };
      });
    };
  }
  return target;
}
