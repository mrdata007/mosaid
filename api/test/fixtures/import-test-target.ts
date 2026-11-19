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
