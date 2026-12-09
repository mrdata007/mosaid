// 1484: the print options ticked on the issue form (barré, payable à vue; acceptance date, bon pour aval).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  formGeometry, paperOptions, placeFields, renderInstrument, withOptionFields,
  type InstrumentLayout, type PrintOptions, type PrintPaper, type PrintProfile,
} from '../src/pdf/instrument.js';

const sql = () => readFileSync(new URL('../../db/migrations/0992_instrument_printing.sql', import.meta.url), 'utf8');
const layouts = () => [...sql().matchAll(/\$bam\$([\s\S]*?)\$bam\$/g)].map(m => JSON.parse(m[1]!) as InstrumentLayout);
const layoutFor = (kind: 'cheque' | 'lcn') => layouts().find(l => l.kind === kind)!;
const profile: PrintProfile = { sheet: 'exact', feedEdge: 'long', align: 'left', rotate: 0, dx: 0, dy: 0, nudges: {}, nonEndossable: false };
const off: PrintOptions = { crossed: false, payableAtSight: false, acceptanceDate: null, bonPourAval: false };
const base: PrintPaper = {
  kind: 'cheque', lang: 'fr', amountCentimes: 123456, words: 'mille deux cent trente-quatre dirhams et cinquante-six centimes',
  payee: 'BENEFICIAIRE', place: 'Rabat', issueDate: '2026-11-30', dueDate: '2026-12-20', drawerName: 'FOURNISSEUR', drawerAddress: 'ADRESSE', cause: 'Marchandises',
};
const cheque = (options?: Partial<PrintOptions>, lang: 'fr' | 'ar' = 'fr'): PrintPaper =>
  ({ ...base, lang, ...(options && { options: { ...off, ...options } }) });
const lcn = (options?: Partial<PrintOptions>, lang: 'fr' | 'ar' = 'fr'): PrintPaper =>
  ({ ...base, kind: 'lcn', lang, draweeName: 'TIRE SA', ...(options && { options: { ...off, ...options } }) });
const render = (paper: PrintPaper, p: PrintProfile = profile) => renderInstrument(layoutFor(paper.kind), p, paper, 'live');
// PDFKit splits a run at kerning pairs; join the pieces of a field back together (fields stay apart by text, not by a separator).
const pdfText = (buf: Buffer) => [...buf.toString('latin1').matchAll(/<([0-9a-f]+)>/gi)].map(m => Buffer.from(m[1]!, 'hex').toString('latin1')).join('');
const stream = (buf: Buffer) => buf.toString('latin1').split('stream\n')[1]!.split('endstream')[0]!;
const pt = (tenths: number) => tenths * 72 / 254;
/** The two « barré » strokes: a moveTo / lineTo pair painted with S. */
const strokes = (buf: Buffer) => [...stream(buf).matchAll(/^([\d.-]+) ([\d.-]+) m\n([\d.-]+) ([\d.-]+) l\nS$/gm)].map(m => m.slice(1).map(Number));
const clipCount = (buf: Buffer) => (stream(buf).match(/^W n$|^W\* n$/gm) ?? []).length;

describe('options are off by default', () => {
  it('prints a paper with no options exactly like one with every option off', async () => {
    for (const kind of ['cheque', 'lcn'] as const) {
      const none = await render({ ...base, kind });
      expect((await render({ ...base, kind, options: off })).equals(none)).toBe(true);
      expect(strokes(none)).toEqual([]);
      expect(pdfText(none)).not.toMatch(/payable|Accept|aval/);
    }
  });
  it('treats an absent options object as all off', () => {
    expect(paperOptions(cheque())).toEqual(off);
    expect(paperOptions(lcn())).toEqual(off);
  });
});

describe('cheque options', () => {
  it('prints « payable à vue » only when ticked', async () => {
    const ticked = await render(cheque({ payableAtSight: true }));
    expect(pdfText(ticked)).toContain('payable à vue');
    expect(pdfText(await render(cheque({ crossed: true })))).not.toContain('payable');
    expect(strokes(ticked)).toEqual([]);
  });
  it('draws « barré » as two parallel lines inside the printable area, clear of the magnetic band', async () => {
    const crossed = await render(cheque({ crossed: true }));
    const lines = strokes(crossed);
    expect(lines).toHaveLength(2);
    const slope = (l: number[]) => (l[3]! - l[1]!) / (l[2]! - l[0]!);
    expect(slope(lines[0]!)).toBeCloseTo(slope(lines[1]!), 6);
    expect(slope(lines[0]!)).not.toBe(0);
    for (const [x1, y1, x2, y2] of lines) {
      for (const [x, y] of [[x1!, y1!], [x2!, y2!]]) {
        expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(pt(formGeometry('cheque')[0]));
        expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(pt(formGeometry('cheque')[1] - 170));
      }
    }
    // One clip for the printable area plus one even-odd cut per protected zone (the band).
    const plain = await render(cheque());
    expect(clipCount(crossed)).toBe(clipCount(plain) + 1 + Object.keys(layoutFor('cheque').protectedZones).length);
    expect(crossed.equals(plain)).toBe(false);
  });
  it('moves the lines with the printer offset, like every field', async () => {
    const still = strokes(await render(cheque({ crossed: true })));
    const moved = strokes(await render(cheque({ crossed: true }), { ...profile, dx: 15, dy: -5 }));
    moved.forEach((line, i) => {
      expect(line[0]! - still[i]![0]!).toBeCloseTo(pt(15), 4); expect(line[1]! - still[i]![1]!).toBeCloseTo(pt(-5), 4);
      expect(line[2]! - still[i]![2]!).toBeCloseTo(pt(15), 4); expect(line[3]! - still[i]![3]!).toBeCloseTo(pt(-5), 4);
    });
  });
  it('refuses the LCN options on a cheque', async () => {
    await expect(render(cheque({ acceptanceDate: '2026-12-05' }))).rejects.toThrow('invalid_layout');
    await expect(render(cheque({ bonPourAval: true }))).rejects.toThrow('invalid_layout');
  });
});

describe('LCN options', () => {
  it('prints the acceptance date and « bon pour aval » only when ticked', async () => {
    const acceptance = pdfText(await render(lcn({ acceptanceDate: '2026-12-05' })));
    expect(acceptance).toContain('Accepté le 05/12/2026');
    expect(acceptance).not.toContain('bon pour aval');
    const aval = pdfText(await render(lcn({ bonPourAval: true })));
    expect(aval).toContain('bon pour aval');
    expect(aval).not.toContain('Accept');
    const both = pdfText(await render(lcn({ acceptanceDate: '2026-12-05', bonPourAval: true })));
    expect(both).toContain('Accepté le 05/12/2026'); expect(both).toContain('bon pour aval');
  });
  it('refuses the cheque options on an LCN', async () => {
    await expect(render(lcn({ crossed: true }))).rejects.toThrow('invalid_layout');
    await expect(render(lcn({ payableAtSight: true }))).rejects.toThrow('invalid_layout');
  });
  it('never draws a stroke for an LCN', async () => {
    expect(strokes(await render(lcn({ acceptanceDate: '2026-12-05', bonPourAval: true })))).toEqual([]);
  });
});

describe('Arabic', () => {
  it('prints each ticked option in Arabic without refusing the paper', async () => {
    for (const paper of [cheque({ payableAtSight: true, crossed: true }, 'ar'), lcn({ acceptanceDate: '2026-12-05', bonPourAval: true }, 'ar')]) {
      const arabic = { ...paper, arabicWordsConfirmed: true };
      const plain = await render({ ...arabic, options: undefined });
      const ticked = await render(arabic);
      expect(ticked.equals(plain)).toBe(false);
      expect(ticked.length).toBeGreaterThan(plain.length);
    }
  });
});

describe('placement of the option boxes', () => {
  const free = (kind: 'cheque' | 'lcn', options: Partial<PrintOptions>) => {
    const paper = kind === 'cheque' ? cheque(options) : lcn(options);
    const placed = withOptionFields(layoutFor(kind), paper);
    return { placed, fields: placeFields(placed, profile) };
  };
  it('puts each default box in free space: inside the safe area, off the protected zones and off every other field', () => {
    for (const [kind, options, key] of [
      ['cheque', { payableAtSight: true }, 'payable_at_sight'],
      ['lcn', { acceptanceDate: '2026-12-05' }, 'acceptance_date'],
      ['lcn', { bonPourAval: true }, 'bon_pour_aval'],
    ] as const) {
      const { fields } = free(kind, options);
      const mine = fields.find(f => f.key === key)!;
      expect(mine, key).toBeDefined();
      const [x, y, w, h] = mine.box;
      expect(y + h).toBeLessThanOrEqual(formGeometry(kind)[1] - 170);
      for (const other of fields.filter(f => f.key !== key)) {
        const [a, b, c, d] = other.box;
        expect(x < a + c && a < x + w && y < b + d && b < y + h, `${key} overlaps ${other.key}`).toBe(false);
      }
    }
  });
  it('adds no field for an option that is off, and keeps a bank layout box over the default', () => {
    const generic = layoutFor('cheque');
    expect(withOptionFields(generic, cheque())).toBe(generic);
    const bank = { ...layoutFor('cheque'), fields: { ...layoutFor('cheque').fields, payable_at_sight: { box: [400, 700, 300, 40] as [number, number, number, number], fontSize: 9, minFontSize: 7, maxLines: 1 } } };
    expect(withOptionFields(bank, cheque({ payableAtSight: true })).fields.payable_at_sight!.box).toEqual([400, 700, 300, 40]);
  });
  it('moves an option box with the printer offset and refuses it inside a protected zone', () => {
    const { placed } = free('lcn', { bonPourAval: true });
    const before = placeFields(placed, profile).find(f => f.key === 'bon_pour_aval')!.box;
    const after = placeFields(placed, { ...profile, dx: 15, dy: -5 }).find(f => f.key === 'bon_pour_aval')!.box;
    expect(after).toEqual([before[0] + 15, before[1] - 5, before[2], before[3]]);
    const [zx, zy] = layoutFor('lcn').protectedZones['10']!;
    const bad = { ...placed, fields: { ...placed.fields, bon_pour_aval: { ...placed.fields.bon_pour_aval!, box: [zx, zy, 30, 20] as [number, number, number, number] } } };
    expect(() => placeFields(bad, profile)).toThrow('invalid_layout');
  });
  it('refuses an option field on the wrong kind of layout', () => {
    const wrong = { ...layoutFor('cheque'), fields: { ...layoutFor('cheque').fields, acceptance_date: { box: [400, 700, 300, 40] as [number, number, number, number], fontSize: 9, minFontSize: 7, maxLines: 1 } } };
    expect(() => placeFields(wrong, profile)).toThrow('invalid_layout');
    const wrongLcn = { ...layoutFor('lcn'), fields: { ...layoutFor('lcn').fields, payable_at_sight: { box: [830, 575, 300, 40] as [number, number, number, number], fontSize: 9, minFontSize: 7, maxLines: 1 } } };
    expect(() => placeFields(wrongLcn, profile)).toThrow('invalid_layout');
  });
});

describe('existing non endossable option', () => {
  it('is untouched: the printer setting still needs a layout field', async () => {
    await expect(render(cheque(), { ...profile, nonEndossable: true })).rejects.toThrow('invalid_layout');
  });
});
