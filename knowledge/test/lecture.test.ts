import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPack, loadPacksFor, packVersionString, PackError } from '../src/load.js';
import { buildReadPrompt } from '../src/prompt.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const packs = loadPacksFor(root, ['btp']);
const allRules = packs.flatMap((p) => p.rules);
const rule = (id: string) => allRules.find((r) => r.id === id)!;
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const allCodes = packs.flatMap((p) => p.doc_types).map((d) => d.code);

function tmpPack(sector: string, body: string, rootDir = mkdtempSync(join(tmpdir(), 'kn-'))): string {
  mkdirSync(join(rootDir, sector), { recursive: true });
  writeFileSync(join(rootDir, sector, 'pack.yaml'), `sector: ${sector}\nversion: "1.0.0"\n${body}`);
  return rootDir;
}

describe('read prompts carry only reading rules (kind: lecture)', () => {
  it('kind defaults to metier', () => {
    const r = tmpPack('btp', 'rules:\n  - { id: r1, text_fr: x, source: y }\n');
    expect(loadPack(join(r, 'btp')).rules[0]!.kind).toBe('metier');
  });
  it('an unknown kind is refused', () => {
    const r = tmpPack('btp', 'rules:\n  - { id: r1, text_fr: x, source: y, kind: autre }\n');
    expect(() => loadPack(join(r, 'btp'))).toThrow(PackError);
  });
  it('a reading rule cannot be "à vérifier"', () => {
    const r = tmpPack('btp', 'rules:\n  - { id: r1, text_fr: x, source: à vérifier, kind: lecture }\n');
    expect(() => loadPack(join(r, 'btp'))).toThrow(/r1.*vérifier|vérifier.*r1/s);
  });
  it('the cps prompt has lecture_ne_rien_inventer and no metier rule', () => {
    const c = buildReadPrompt(packs, 'cps', []).cacheable;
    expect(c).toContain(rule('lecture_ne_rien_inventer').text_fr);
    expect(c).toContain(rule('lecture_nombres').text_fr);
    for (const r of allRules.filter((x) => x.kind === 'metier')) expect(c, r.id).not.toContain(r.text_fr);
    // CCAG-T default values never reach the cps read prompt
    for (const id of ['ccagt_caution_definitive', 'ccagt_retenue_garantie', 'ccagt_penalite_retard', 'ccagt_delai_garantie']) {
      expect(c).not.toContain(rule(id).text_fr);
    }
  });
  it('no "à vérifier" rule and no metier rule reaches any read prompt', () => {
    for (const code of allCodes) {
      const c = buildReadPrompt(packs, code, []).cacheable;
      for (const r of allRules) {
        if (r.kind === 'metier' || fold(r.source) === 'a verifier') expect(c, `${code}: ${r.id}`).not.toContain(r.text_fr);
      }
    }
  });
  it('reads [] = every doc type; otherwise only the doc types named', () => {
    for (const code of allCodes) expect(buildReadPrompt(packs, code, []).cacheable, code).toContain(rule('lecture_dates').text_fr);
    expect(buildReadPrompt(packs, 'cheque', []).cacheable).toContain(rule('cheque_ligne_code_ignoree').text_fr);
    expect(buildReadPrompt(packs, 'cps', []).cacheable).not.toContain(rule('cheque_ligne_code_ignoree').text_fr);
    expect(buildReadPrompt(packs, 'cps', []).cacheable).toContain(rule('cps_passe_avant_ccagt').text_fr);
    expect(buildReadPrompt(packs, 'decompte', []).cacheable).not.toContain(rule('cps_passe_avant_ccagt').text_fr);
  });
  it('reading rules never ask the model to convert (copy as printed)', () => {
    for (const r of allRules.filter((x) => x.kind === 'lecture')) expect(r.text_fr, r.id).not.toMatch(/AAAA-MM-JJ|rend la date en/);
  });
});

describe('packs loaded together', () => {
  it('a doc type code in two packs is refused, naming both packs', () => {
    const doc = 'doc_types:\n  - { code: facture, label_fr: F, looks_like: F, fields: [] }\n';
    const r = tmpPack('commun', doc);
    tmpPack('btp', doc, r);
    try {
      loadPacksFor(r, ['btp']);
      throw new Error('expected PackError');
    } catch (e) {
      expect(e).toBeInstanceOf(PackError);
      expect((e as PackError).message).toMatch(/facture/);
      expect((e as PackError).message).toMatch(/commun/);
      expect((e as PackError).message).toMatch(/btp/);
    }
  });
  it('packVersionString lists every pack in load order', () => {
    expect(packVersionString(packs)).toBe(`commun@${packs[0]!.version}+btp@${packs[1]!.version}`);
    expect(packVersionString(packs).length).toBeLessThanOrEqual(32);
  });
});
