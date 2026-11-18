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
    // punctuation alone is not a clip (it came back from the engine as empty audio)
    expect(splitTemplate('هادي {days}.')).toEqual([{ kind: 'text', text: 'هادي' }, { kind: 'slot', slot: 'days' }]);
    expect(splitTemplate('{name} : {amount}, b')).toEqual([
      { kind: 'slot', slot: 'name' }, { kind: 'slot', slot: 'amount' }, { kind: 'text', text: ', b' }]);
  });
  it('bad rows are refused with the key named', () => {
    expect(() => parseCatalogue(`${HEAD}\nx.bad;m;d {price};v {price};f {price};à vérifier\n`)).toThrow(/x\.bad/);
    expect(() => parseCatalogue(`${HEAD}\nx.dig;m;d;v 3;f;à vérifier\n`)).toThrow(/x\.dig/);
    expect(() => parseCatalogue(`${HEAD}\nx.st;m;d;v;f;peut-être\n`)).toThrow(/x\.st/);
    expect(() => parseCatalogue(`${HEAD}\nx.cols;m;d;v\n`)).toThrow(/x\.cols/);
  });
  it('review fixes: braces, header, duplicates, empty text, other digits, one error prefix', () => {
    expect(() => parseCatalogue(`${HEAD}
x.br;m;d {amount;v {amount;f {amount;à vérifier
`)).toThrow(/x\.br/);
    expect(() => parseCatalogue(`x.nohead;m;d;v;f;à vérifier
`)).toThrow(/header/);
    expect(() => parseCatalogue(`${HEAD}
x.a;m;d;v;f;à vérifier
x.a;m;d;v;f;à vérifier
`)).toThrow(/x\.a.*duplicate/);
    expect(() => parseCatalogue(`${HEAD}
x.empty;m;a;;;à vérifier
`)).toThrow(/x\.empty/);
    expect(() => parseCatalogue(`${HEAD}
x.fa;m;d;v ۵;f;à vérifier
`)).toThrow(/x\.fa/);
    expect(() => parseCatalogue(`${HEAD}
x.fw;m;d;v;f ３;à vérifier
`)).toThrow(/x\.fw/);
    expect(() => parseCatalogue(`${HEAD}
x.mis;m;d {name};v {name};f {amount};à vérifier
`)).toThrow(/^phrases\.csv row x\.mis: slots differ/);
    expect(parseCatalogue(`﻿${HEAD}
x.ok;m;d;v;f;confirmé
`)[0]!.checked).toBe(true);
  });
  it('clip ids', () => {
    expect(phraseClipId('alert.invoice_to_check', 'ary', 0)).toBe('ary.p.alert.invoice_to_check.0');
  });
});
