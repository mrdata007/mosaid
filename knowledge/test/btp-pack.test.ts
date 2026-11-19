import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { parse } from 'yaml';
import { loadPack } from '../src/load.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const btp = () => loadPack(join(root, 'btp'));
const commun = () => loadPack(join(root, 'commun'));

const DOC_CODES = [
  'avis_ao',
  'reglement_consultation',
  'cps',
  'bordereau_prix',
  'ordre_service',
  'attachement',
  'decompte',
  'pv_reception',
];

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim();

const isToCheck = (source: string) => fold(source) === 'a verifier';

describe('btp pack', () => {
  it('btp pack has the eight doc types and passes the checker', () => {
    const p = btp();
    expect(p.sector).toBe('btp');
    expect(p.version).toBe('1.1.0');
    expect(p.doc_types.map((d) => d.code).sort()).toEqual([...DOC_CODES].sort());
  });

  it('decompte has check cumulative', () => {
    const d = btp().doc_types.find((x) => x.code === 'decompte')!;
    expect(d.checks.map((c) => c.expr)).toContain('previous_total + period_total == cumulative_total');
  });

  it('every rule marked à vérifier is listed in README.md', () => {
    const readme = readFileSync(join(root, 'btp', 'README.md'), 'utf8');
    const toCheck = [...btp().rules, ...commun().rules].filter((r) => isToCheck(r.source)).map((r) => r.id);
    expect(toCheck.length).toBeGreaterThan(0);
    const missing = toCheck.filter((id) => !new RegExp(`\\b${id}\\b`).test(readme));
    expect(missing).toEqual([]);
  });

  it('every rule reads only doc types of the btp pack', () => {
    const codes = new Set(DOC_CODES);
    for (const r of btp().rules) for (const c of r.reads) expect(codes.has(c), `${r.id} reads ${c}`).toBe(true);
    const communCodes = new Set(commun().doc_types.map((d) => d.code));
    for (const r of commun().rules) for (const c of r.reads) expect(communCodes.has(c), `${r.id} reads ${c}`).toBe(true);
  });

  it('has the site words and 5 to 10 owner questions without query', () => {
    const p = btp();
    const words = new Set(p.glossary.flatMap((g) => [g.term, ...g.also]).map(fold));
    for (const w of ['placo', 'gravette', 'béton armé', 'ferraillage', 'coffrage']) expect(words.has(fold(w)), w).toBe(true);
    expect(p.owner_questions.length).toBeGreaterThanOrEqual(5);
    expect(p.owner_questions.length).toBeLessThanOrEqual(10);
    for (const q of p.owner_questions) expect(q.query).toBeNull();
  });

  // A comma in an unquoted flow mapping ({ label_fr: a, b }) silently cuts the text and adds a stray key
  // that zod drops. Guard: every raw entry has only the keys of the format.
  it('no entry has a stray key (unquoted comma in YAML)', () => {
    const allowed: Record<string, string[]> = {
      glossary: ['term', 'meaning', 'also'],
      doc_types: ['code', 'label_fr', 'looks_like', 'fields', 'checks', 'examples'],
      rules: ['id', 'text_fr', 'source', 'reads', 'kind'],
      owner_questions: ['id', 'text_fr', 'query'],
    };
    const stray: string[] = [];
    const only = (o: Record<string, unknown>, keys: string[], where: string) => {
      for (const k of Object.keys(o)) if (!keys.includes(k)) stray.push(`${where}: ${k}`);
    };
    for (const sector of ['commun', 'btp']) {
      const raw = parse(readFileSync(join(root, sector, 'pack.yaml'), 'utf8')) as Record<string, Record<string, unknown>[]>;
      for (const [list, keys] of Object.entries(allowed)) {
        for (const e of raw[list] ?? []) only(e, keys, `${sector}.${list}`);
      }
      for (const d of raw.doc_types ?? []) {
        for (const f of (d.fields as Record<string, unknown>[]) ?? []) only(f, ['key', 'label_fr', 'kind', 'required'], `${sector}.${String(d.code)}.fields`);
        for (const c of (d.checks as Record<string, unknown>[]) ?? []) only(c, ['id', 'label_fr', 'expr'], `${sector}.${String(d.code)}.checks`);
      }
    }
    expect(stray).toEqual([]);
  });

  it('no glossary word is listed in both commun and btp', () => {
    const c = new Set(commun().glossary.flatMap((g) => [g.term, ...g.also]).map(fold));
    const both = btp()
      .glossary.flatMap((g) => [g.term, ...g.also])
      .filter((w) => c.has(fold(w)));
    expect(both).toEqual([]);
  });
});

describe('commun pack', () => {
  it('is version 1.2.1 with VAT, ICE and Darija numbers', () => {
    const p = commun();
    expect(p.sector).toBe('commun');
    expect(p.version).toBe('1.2.1');
    const ids = p.rules.map((r) => r.id);
    for (const id of ['tva_taux', 'ice_format']) expect(ids).toContain(id);
    const words = new Set(p.glossary.flatMap((g) => [g.term, ...g.also]).map(fold));
    for (const w of ['jouj', 'ryal', 'mlyoun']) expect(words.has(w), w).toBe(true);
  });
});
