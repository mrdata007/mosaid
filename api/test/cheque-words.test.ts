import PDFDocument from 'pdfkit';
import { describe, expect, it } from 'vitest';
import { chequeWordFiller, printableChequeWords } from '../src/pdf/cheque-words.js';

describe('cheque PDF words', () => {
  it('capitalises only the first French letter before layout', () => {
    expect(printableChequeWords('quatre-vingt-un dirhams et un centime', 'fr')).toBe('Quatre-vingt-un dirhams et un centime');
  });

  it('prints the exact signed Arabic spelling only under the Arabic language', () => {
    expect(printableChequeWords('درهم واحد', 'ar', true)).toBe('درهم واحد');
    expect(() => printableChequeWords('درهم واحد', 'fr', true)).toThrow('arabic_words_unconfirmed');
  });

  it('refuses Arabic print while the B0 list awaits accountant sign-off', () => {
    expect(() => printableChequeWords('درهم واحد', 'ar')).toThrow('arabic_words_unconfirmed');
    expect(() => printableChequeWords('درهم واحد', 'fr')).toThrow('arabic_words_unconfirmed');
  });

  it('fills the last-line remainder with em dash glyphs in the selected font to its exact edge', async () => {
    const pdf = new PDFDocument({ compress: false });
    const bytes = new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      pdf.on('data', (chunk) => chunks.push(chunk)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject);
    });
    pdf.font('Helvetica').fontSize(9);
    const measure = (text: string) => pdf.widthOfString(text);
    const dashWidth = measure('—');
    for (const remainder of [0.5, dashWidth, dashWidth * 2.25, 179.15]) {
      const fill = chequeWordFiller(remainder, measure);
      expect(fill.text).toMatch(/^—+$/);
      expect(fill.horizontalScaling).toBeGreaterThan(0);
      expect(fill.horizontalScaling).toBeLessThanOrEqual(100);
      pdf.text(fill.text, 50, 50, { lineBreak: false, horizontalScaling: fill.horizontalScaling });
      expect(measure(fill.text) * fill.horizontalScaling / 100).toBeCloseTo(remainder, 6);
    }
    expect(chequeWordFiller(0, measure).text).toBe('');
    expect(() => chequeWordFiller(-1, measure)).toThrow('invalid_layout');
    expect(() => chequeWordFiller(1, () => 0)).toThrow('invalid_layout');
    pdf.end();
    // At 9 pt, three em dashes at 75% occupy exactly 20.25 pt. Assert the emitted text operators.
    const scale = (await bytes).toString('latin1').match(/([\d.]+) Tz\s+\[<979797> 0\] TJ/);
    expect(27 * Number(scale?.[1]) / 100).toBeCloseTo(20.25, 6);
  });
});
