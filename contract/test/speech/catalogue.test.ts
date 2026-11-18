import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseCatalogue, phraseClipId, splitTemplate } from '../../src/speech/catalogue.js';

const csv = readFileSync(fileURLToPath(new URL('../../src/speech/phrases.csv', import.meta.url)), 'utf8');
const slots = (t: string) => splitTemplate(t).filter((p) => p.kind === 'slot').map((p) => (p as { slot: string }).slot).sort();
const HEAD = 'key;meaning_fr;display_ary;voice_ary;voice_fr;statut';

describe('phrase catalogue', () => {
  const rows = parseCatalogue(csv);
  it('parses, keys unique and well formed', () => {
    expect(rows.length).toBeGreaterThanOrEqual(6);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
    for (const r of rows) expect(r.key).toMatch(/^[a-z]+(\.[a-z_]+)+$/);
  });
  it('same slots in Darija and French, no digits in voice text', () => {
    for (const r of rows) {
      expect(slots(r.voice.ary), r.key).toEqual(slots(r.voice.fr));
      expect(/[0-9٠-٩]/.test(r.voice.ary + r.voice.fr), r.key).toBe(false);
    }
  });
  it('splitTemplate', () => {
    expect(splitTemplate('a {amount} b')).toEqual([
      { kind: 'text', text: 'a' }, { kind: 'slot', slot: 'amount' }, { kind: 'text', text: 'b' }]);
    expect(splitTemplate('{name}')).toEqual([{ kind: 'slot', slot: 'name' }]);
  });
  it('bad rows are refused with the key named', () => {
    expect(() => parseCatalogue(`${HEAD}\nx.bad;m;d {price};v {price};f {price};à vérifier\n`)).toThrow(/x\.bad/);
    expect(() => parseCatalogue(`${HEAD}\nx.dig;m;d;v 3;f;à vérifier\n`)).toThrow(/x\.dig/);
    expect(() => parseCatalogue(`${HEAD}\nx.st;m;d;v;f;peut-être\n`)).toThrow(/x\.st/);
    expect(() => parseCatalogue(`${HEAD}\nx.cols;m;d;v\n`)).toThrow(/x\.cols/);
  });
  it('clip ids', () => {
    expect(phraseClipId('alert.invoice_to_check', 'ary', 0)).toBe('ary.p.alert.invoice_to_check.0');
  });
});
