import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { parse } from 'yaml';
import { loadPack, loadPackAr, loadPacksArFor } from '../src/load.js';
import type { SectorCode } from '../src/schema.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const ARABIC_RE = /[\u0600-\u06FF]/;
const ARABIC_INDIC_DIGITS_RE = /[\u0660-\u0669\u06F0-\u06F9]/;

function expectArabicText(value: string, label: string) {
  expect(value.trim().length, `${label} must be non-empty`).toBeGreaterThan(0);
  expect(value, `${label} must contain Arabic script`).toMatch(ARABIC_RE);
  expect(value, `${label} must use Western digits 0-9`).not.toMatch(ARABIC_INDIC_DIGITS_RE);
}

describe('knowledge Arabic parity (commun + btp)', () => {
  const sectors: SectorCode[] = ['commun', 'btp'];

  for (const sector of sectors) {
    describe(`${sector} pack`, () => {
      const fr = loadPack(join(root, sector));
      const ar = loadPackAr(join(root, sector));

      it('matches sector and version', () => {
        expect(ar.sector).toBe(fr.sector);
        expect(ar.version).toBe(fr.version);
      });

      it('has a non-empty Arabic counterpart for every glossary term', () => {
        expect(ar.glossary.map((g) => g.term)).toEqual(fr.glossary.map((g) => g.term));
        for (const g of ar.glossary) {
          expectArabicText(g.term_ar, `${sector}.glossary.${g.term}.term_ar`);
          expectArabicText(g.meaning_ar, `${sector}.glossary.${g.term}.meaning_ar`);
        }
      });

      it('has a non-empty Arabic counterpart for every doc type, field, and check', () => {
        expect(ar.doc_types.map((d) => d.code)).toEqual(fr.doc_types.map((d) => d.code));
        const arByCode = new Map(ar.doc_types.map((d) => [d.code, d]));
        for (const df of fr.doc_types) {
          const da = arByCode.get(df.code)!;
          expectArabicText(da.label_ar, `${sector}.doc_types.${df.code}.label_ar`);
          expectArabicText(da.looks_like_ar, `${sector}.doc_types.${df.code}.looks_like_ar`);

          expect(da.fields.map((f) => f.key), `${sector}.${df.code}.fields`).toEqual(df.fields.map((f) => f.key));
          for (const f of da.fields) {
            expectArabicText(f.label_ar, `${sector}.doc_types.${df.code}.fields.${f.key}.label_ar`);
          }

          expect(da.checks.map((c) => c.id), `${sector}.${df.code}.checks`).toEqual(df.checks.map((c) => c.id));
          for (const c of da.checks) {
            expectArabicText(c.label_ar, `${sector}.doc_types.${df.code}.checks.${c.id}.label_ar`);
          }
        }
      });

      it('has a non-empty Arabic counterpart for every rule', () => {
        expect(ar.rules.map((r) => r.id)).toEqual(fr.rules.map((r) => r.id));
        for (const r of ar.rules) {
          expectArabicText(r.text_ar, `${sector}.rules.${r.id}.text_ar`);
          expectArabicText(r.source_ar, `${sector}.rules.${r.id}.source_ar`);
        }
      });

      it('has a non-empty Arabic counterpart for every owner question', () => {
        expect(ar.owner_questions.map((q) => q.id)).toEqual(fr.owner_questions.map((q) => q.id));
        for (const q of ar.owner_questions) {
          expectArabicText(q.text_ar, `${sector}.owner_questions.${q.id}.text_ar`);
        }
      });

      it('has no stray keys in raw pack.ar.yaml', () => {
        const allowed: Record<string, string[]> = {
          glossary: ['term', 'term_ar', 'meaning_ar', 'also_ar'],
          doc_types: ['code', 'label_ar', 'looks_like_ar', 'fields', 'checks'],
          rules: ['id', 'text_ar', 'source_ar'],
          owner_questions: ['id', 'text_ar'],
        };
        const stray: string[] = [];
        const only = (o: Record<string, unknown>, keys: string[], where: string) => {
          for (const k of Object.keys(o)) if (!keys.includes(k)) stray.push(`${where}: ${k}`);
        };
        const raw = parse(readFileSync(join(root, sector, 'pack.ar.yaml'), 'utf8')) as Record<string, Record<string, unknown>[]>;
        for (const [list, keys] of Object.entries(allowed)) {
          for (const e of raw[list] ?? []) only(e, keys, `${sector}.${list}`);
        }
        for (const d of raw.doc_types ?? []) {
          for (const f of (d.fields as Record<string, unknown>[]) ?? []) only(f, ['key', 'label_ar'], `${sector}.${String(d.code)}.fields`);
          for (const c of (d.checks as Record<string, unknown>[]) ?? []) only(c, ['id', 'label_ar'], `${sector}.${String(d.code)}.checks`);
        }
        expect(stray).toEqual([]);
      });
    });
  }

  it('loadPacksArFor loads commun first, then btp', () => {
    const packs = loadPacksArFor(root, ['btp']);
    expect(packs.map((p) => p.sector)).toEqual(['commun', 'btp']);
  });
});
