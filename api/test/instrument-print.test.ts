import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  formGeometry, placeFields, renderInstrument, type InstrumentLayout, type PrintProfile, type PrintPaper,
} from '../src/pdf/instrument.js';

const sql = () => readFileSync(new URL('../../db/migrations/0992_instrument_printing.sql', import.meta.url), 'utf8');
const layouts = () => [...sql().matchAll(/\$bam\$([\s\S]*?)\$bam\$/g)].map(m => JSON.parse(m[1]!) as InstrumentLayout);
const profile: PrintProfile = { sheet: 'exact', feedEdge: 'long', align: 'left', rotate: 0, dx: 0, dy: 0, nudges: {}, nonEndossable: false };
const paper: PrintPaper = {
  kind: 'cheque', lang: 'fr', amountCentimes: 123456, words: 'mille deux cent trente-quatre dirhams et cinquante-six centimes',
  payee: 'BENEFICIAIRE', place: 'Rabat', issueDate: '2026-11-30', dueDate: '2026-12-10', drawerName: 'FOURNISSEUR', drawerAddress: 'ADRESSE', cause: 'Marchandises'
};
const layoutFor = (kind: 'cheque' | 'lcn') => layouts().find(l => l.kind === kind)!;
const pdfText = (buf: Buffer) => [...buf.toString('latin1').matchAll(/<([0-9a-f]+)>/gi)].map(m => Buffer.from(m[1]!, 'hex').toString('latin1')).join('');

const pt = (tenths: number) => tenths * 72 / 254;
const stream = (buf: Buffer) => buf.toString('latin1').split('stream\n')[1]!.split('endstream')[0]!;
function clips(buf: Buffer) {
  return [...stream(buf).matchAll(/^([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) re\nW n$/gm)].map(m => m.slice(1).map(Number));
}

describe('BAM PDF at actual size', () => {
  it('keeps every painted text run inside an ink-safe rectangle, including the three independent LCN signature masks', async () => {
    const masks = [[44, 518, 760, 167], [1455, 778, 505, 170], [595, 45, 1360, 200]].map(b => b.map(pt));
    for (const kind of ['cheque', 'lcn'] as const) {
      const l = layoutFor(kind), buf = await renderInstrument(l, profile, { ...paper, kind }, 'live');
      const ink = clips(buf);
      expect(ink.length).toBeGreaterThan(4);
      const drawing = stream(buf);
      // Each text sequence is enclosed in a clipped field. PDFKit also saves/restores around each BT/ET pair.
      expect(drawing.replace(/q\n[\d .-]+ re\nW n\n[\s\S]*?Q\nQ\n/g, '')).not.toContain('BT');
      for (const [x, y, w, h] of ink) {
        expect(y! + h!).toBeLessThanOrEqual(pt(formGeometry(kind)[1] - 160));
        for (const [a, b, c, d] of kind === 'lcn' ? masks : []) {
          expect(x! < a! + c! && x! + w! > a! && y! < b! + d! && y! + h! > b!).toBe(false);
        }
      }
      const moved = clips(await renderInstrument(l, { ...profile, dx: 15, dy: -5 }, { ...paper, kind }, 'live'));
      expect(moved.length).toBe(ink.length);
      ink.forEach(([x, y, w, h], i) => {
        expect(moved[i]![0]! - x!).toBeCloseTo(pt(15), 4); expect(moved[i]![1]! - y!).toBeCloseTo(pt(-5), 4);
        expect(moved[i]!.slice(2)).toEqual([w, h]);
      });
    }
  });
  it('wraps whole words and refuses a word or payee that cannot fit at the minimum size', async () => {
    const l = layoutFor('cheque');
    const wrapped = await renderInstrument(l, profile, { ...paper, words: Array(16).fill('dirhams').join(' ') }, 'live');
    expect(clips(wrapped).length).toBe(6);
    await expect(renderInstrument(l, profile, { ...paper, words: 'W'.repeat(200) }, 'live')).rejects.toThrow('words_too_long');
    await expect(renderInstrument(l, profile, { ...paper, payee: 'W'.repeat(200) }, 'live')).rejects.toThrow('payee_too_long');
  });
  it('validates the actual seed for every form including the 17 mm bottom guard', () => {
    expect(layouts().map(l => l.kind).sort()).toEqual(['cheque', 'lcn']);
    for (const l of layouts()) {
      const fields = placeFields(l, profile);
      expect(fields.length).toBeGreaterThan(4);
      for (const { box: [x, y, w, h] } of fields) {
        const [width, height] = formGeometry(l.kind);
        expect(x).toBeGreaterThanOrEqual(0); expect(y).toBeGreaterThanOrEqual(0);
        expect(x + w).toBeLessThanOrEqual(width); expect(y + h).toBeLessThanOrEqual(height - 170);
      }
    }
  });
  it('moves every box +1.5 mm / -0.5 mm, and applies a nudge only to its field', () => {
    const l = layoutFor('cheque');
    const before = placeFields(l, profile);
    const after = placeFields(l, { ...profile, dx: 15, dy: -5, nudges: { payee: [5, 0] } });
    before.forEach(({ key, box }, i) => expect(after[i]!.box).toEqual([box[0] + 15 + (key === 'payee' ? 5 : 0), box[1] - 5, box[2], box[3]]));
    expect(() => placeFields(l, { ...profile, dx: 1 })).toThrow('invalid_layout');
  });
  it('refuses ink in a signature box or the magnetic band after calibration', () => {
    const l = layoutFor('lcn');
    for (const zone of ['10', '14', '17']) {
      const [x, y] = l.protectedZones[zone]!;
      const changed = { ...l, fields: { ...l.fields, payee: { ...l.fields.payee!, box: [x, y, 30, 20] as [number, number, number, number] } } };
      expect(() => placeFields(changed, profile)).toThrow('invalid_layout');
    }
    const l2 = layoutFor('cheque');
    const changed = { ...l2, fields: { ...l2.fields, place: { ...l2.fields.place!, box: [20, 610, 100, 15] as [number, number, number, number] } } };
    expect(() => placeFields(changed, { ...profile, dy: 15 })).toThrow('invalid_layout');
  });
  it('prints exact MediaBoxes, words with a dash fill, and never paints a real form background', async () => {
    for (const kind of ['cheque', 'lcn'] as const) {
      const l = layoutFor(kind);
      const input = { ...paper, kind };
      const pdf = await renderInstrument(l, profile, input, 'live');
      const data = pdf.toString('latin1');
      expect(data).toMatch(kind === 'cheque' ? /\/MediaBox \[0 0 496\.06299\d* 226\.77165\d*\]/ : /\/MediaBox \[0 0 566\.92913\d* 297\.63779\d*\]/);
      expect(data).toContain('/PrintScaling /None');
      expect(data).not.toMatch(/\/Subtype \/Image|^S$|^f$/m);
      expect(pdfText(pdf)).toContain('BENEFICIAIRE');
      expect(data).toMatch(/(?:97){2,}/i); // WinAnsi em dashes in the text operator
      expect(await renderInstrument(l, profile, input, 'live')).toEqual(pdf);
    }
  });
  it('prints A4 carriers at every feed alignment and quarter turn, specimens in Arabic, and gates live Arabic words', async () => {
    const l = layoutFor('cheque');
    for (const align of ['left', 'centre', 'right'] as const) for (const rotate of [0, 90, 180, 270] as const) {
      const p = { ...profile, sheet: 'a4' as const, align, rotate };
      const pdf = await renderInstrument(l, p, paper, 'live');
      expect(pdf.toString('latin1')).toMatch(/\/MediaBox \[0 0 595\.27559\d* 841\.88976\d*\]/);
      const [w, h] = formGeometry('cheque'), available = 2100 - (rotate % 180 === 0 ? w : h);
      const x = align === 'left' ? 0 : align === 'right' ? available : available / 2;
      const matrix = rotate === 90 ? [0, 1, -1, 0, pt(x + h), 0] : rotate === 180 ? [-1, 0, 0, -1, pt(x + w), pt(h)] :
        rotate === 270 ? [0, -1, 1, 0, pt(x), pt(w)] : [1, 0, 0, 1, pt(x), 0];
      // PDFKit drops a redundant identity matrix. Read only page placement, before the first field saves its graphics state.
      const placement = stream(pdf).split('\nq\n')[0]!.split('\n').filter(line => line.endsWith(' cm'));
      expect(placement[0]).toMatch(/^1 0 0 -1 0 841\.88976\d* cm$/);
      const actual = placement[1]?.split(' ').slice(0, 6).map(Number) ?? [1, 0, 0, 1, 0, 0];
      matrix.forEach((v, i) => expect(actual[i]).toBeCloseTo(v, 4));
    }
    const ar = { ...paper, lang: 'ar' as const, words: 'ألف درهم', payee: 'شركة الأطلس' };
    await expect(renderInstrument(l, profile, ar, 'live')).rejects.toThrow('arabic_words_unconfirmed');
    const approved = { ...ar, arabicWordsConfirmed: true };
    expect((await renderInstrument(l, profile, approved, 'live')).toString('latin1')).toContain('/FontFile2');
    await expect(renderInstrument(l, profile, { ...approved, lang: 'fr' }, 'live')).rejects.toThrow('arabic_words_unconfirmed');
    await expect(renderInstrument(l, profile, ar, 'position')).rejects.toThrow('arabic_words_unconfirmed');
    expect((await renderInstrument(l, profile, approved, 'position')).toString('latin1')).toContain('/FontFile2');
    expect(pdfText(await renderInstrument(l, profile, paper, 'scale'))).toContain('100 mm');
  });
  it('gives Courier amount_digits ample clip headroom above and below the baseline on cheques and LCNs (#506)', async () => {
    for (const kind of ['cheque', 'lcn'] as const) {
      const l = layoutFor(kind);
      const pageH = pt(formGeometry(kind)[1]);
      for (const amountCentimes of [123456, 98765432100]) {
        const buf = await renderInstrument(l, profile, { ...paper, kind, amountCentimes }, 'live');
        const s = stream(buf);
        const blocks = [...s.matchAll(/q\n([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) re\nW n\nq\n[\s\S]*?1 0 0 1 ([\d.-]+) ([\d.-]+) Tm\n\/\w+ ([\d.]+) Tf\n(\[[\s\S]*?\]) TJ\nET\nQ\nQ/g)];
        const amountBlock = blocks.find(b => {
          const decoded = [...b[8]!.matchAll(/<([0-9a-f]+)>/gi)].map(h => Buffer.from(h[1]!, 'hex').toString('latin1')).join('');
          return decoded.includes(',');
        });
        expect(amountBlock, `${kind} ${amountCentimes}`).toBeDefined();
        const clipYTopDown = Number(amountBlock![2]);
        const clipH = Number(amountBlock![4]);
        const baselinePdf = Number(amountBlock![6]);
        const fontSize = Number(amountBlock![7]);
        const clipTopPdf = pageH - clipYTopDown;
        const clipBottomPdf = pageH - (clipYTopDown + clipH);
        const headroomAboveBaseline = clipTopPdf - baselinePdf;
        const roomBelowBaseline = baselinePdf - clipBottomPdf;
        // Must clear Courier AFM bbox top (0.805 em) & substituted monospace digit cap height (~0.75 em).
        expect(headroomAboveBaseline, `${kind} headroom`).toBeGreaterThanOrEqual(0.805 * fontSize);
        // Must clear Courier AFM bbox bottom (-0.25 em) including comma descender.
        expect(roomBelowBaseline, `${kind} descender`).toBeGreaterThanOrEqual(0.25 * fontSize);
        // Clip box must still stay strictly inside the declared layout box.
        const fieldBox = l.fields.amount_digits!.box;
        expect(clipYTopDown).toBeGreaterThanOrEqual(pt(fieldBox[1]) - 1e-4);
        expect(clipYTopDown + clipH).toBeLessThanOrEqual(pt(fieldBox[1] + fieldBox[3]) + 1e-4);
      }
    }
  });
});
