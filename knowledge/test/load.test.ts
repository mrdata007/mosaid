import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { loadPack, loadPacksFor, PackError } from '../src/load.js';

const fx = (n: string) => fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url));
const root = fileURLToPath(new URL('..', import.meta.url));

function catchErr(dir: string): PackError {
  try {
    loadPack(fx(dir));
  } catch (e) {
    expect(e).toBeInstanceOf(PackError);
    return e as PackError;
  }
  throw new Error('expected PackError');
}

describe('loadPack', () => {
  it('loads a valid pack', () => {
    const p = loadPack(fx('valid'));
    expect(p.sector).toBe('btp');
    expect(p.doc_types).toHaveLength(1);
    expect(p.rules).toHaveLength(1);
  });
  it('refuses duplicate field key', () => {
    expect(catchErr('dupfield').entry).toBe('doc_types.decompte.fields.cumulative_total');
  });
  it('refuses rule without source', () => {
    expect(catchErr('nosource').problem).toContain('source');
  });
  it('refuses glossary term listed twice', () => {
    expect(catchErr('dupterm').entry).toContain('glossary');
  });
  it('refuses check expr naming an unknown field', () => {
    const e = catchErr('unknownexpr');
    expect(e.problem).toContain('ghost_field');
  });
  it('refuses an unknown key (comma-split YAML flow map)', () => {
    const e = catchErr('straykey');
    expect(e.entry).toBe('doc_types.0.fields.0');
    expect(e.problem).toContain('unknown key "et formule)"');
  });
  it('refuses expr with other characters', () => {
    expect(catchErr('badchars').problem).toContain('characters');
    // dots and brackets pass the character filter but 'process' is not a field key
    expect(catchErr('badexpr').problem).toContain('unknown field process');
  });
});

describe('loadPacksFor', () => {
  it('puts commun first', () => {
    const packs = loadPacksFor(root, ['btp']);
    expect(packs.map((p) => p.sector)).toEqual(['commun', 'btp']);
  });
});

describe("loadPack expr syntax", () => {
  it("refuses an expr that does not parse, naming the check", () => {
    const e = catchErr("badsyntax");
    expect(e.entry).toBe("doc_types.decompte.checks.cumul");
    expect(e.problem).toContain("expr");
  });
});
