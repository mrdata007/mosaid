import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { loadPacksFor } from '../src/load.js';
import { buildReadPrompt } from '../src/prompt.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const packs = loadPacksFor(root, ['btp']);

describe('buildReadPrompt', () => {
  const ex = [{ field_key: 'previous_total', read_value: 'ZZREAD 12', fixed_value: 'ZZFIXED 34' }];
  const p = buildReadPrompt(packs, 'decompte', ex);
  const dt = packs.flatMap((x) => x.doc_types).find((d) => d.code === 'decompte')!;

  it('has doc label and every field key', () => {
    expect(p.cacheable).toContain(dt.label_fr);
    for (const f of dt.fields) expect(p.cacheable).toContain(f.key);
  });
  it('commun glossary before btp, even if packs are passed reversed', () => {
    const [commun, btp] = packs;
    const ct = commun!.glossary[0]!.term;
    const bt = btp!.glossary[0]!.term;
    for (const list of [packs, [btp!, commun!]]) {
      const c = buildReadPrompt(list, 'decompte', []).cacheable;
      expect(c.indexOf(`${ct}:`)).toBeGreaterThanOrEqual(0);
      expect(c.indexOf(`${ct}:`)).toBeLessThan(c.indexOf(`${bt}:`));
    }
  });
  it('company examples only in perCall', () => {
    expect(p.perCall).toContain('ZZREAD 12');
    expect(p.perCall).toContain('ZZFIXED 34');
    expect(p.cacheable).not.toContain('ZZREAD');
    expect(p.system).not.toContain('ZZREAD');
    expect(buildReadPrompt(packs, 'decompte', []).perCall).toBe('');
  });
  it('system says: values as printed, null when absent', () => {
    expect(p.system).toMatch(/null/);
    expect(p.system).toMatch(/as printed/);
    expect(p.system.length).toBeLessThan(900);
  });
  it('never tells the model about centimes or basis points', () => {
    for (const d of packs.flatMap((x) => x.doc_types)) {
      const c = buildReadPrompt(packs, d.code, []);
      const all = c.cacheable + c.system;
      expect(all).not.toContain('centimes');
      expect(all).not.toContain('_bp');
      expect(all).not.toMatch(/convertir/i);
    }
  });
  it('unknown doc type throws', () => {
    expect(() => buildReadPrompt(packs, 'nope', [])).toThrow(/nope/);
  });
});
