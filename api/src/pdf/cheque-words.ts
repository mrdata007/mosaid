import { hasArabic } from './arabic.js';

/** Give the PDF layout the server's words before measuring or wrapping them. */
export function printableChequeWords(words: string, language: 'fr' | 'ar'): string {
  // B0 still needs the accountant's signed list. Preview uses the DB words directly.
  if (language === 'ar' || hasArabic(words)) throw new Error('arabic_words_unconfirmed');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Text and PDFKit horizontal scaling for the unoccupied part of the final line, in points. */
export function chequeWordFiller(remainingWidth: number, measure: (text: string) => number) {
  if (!Number.isFinite(remainingWidth) || remainingWidth < 0) throw new Error('invalid_layout');
  if (remainingWidth === 0) return { text: '', horizontalScaling: 100 };
  const dashWidth = measure('—');
  if (!Number.isFinite(dashWidth) || dashWidth <= 0) throw new Error('invalid_layout');
  const text = '—'.repeat(Math.ceil(remainingWidth / dashWidth));
  return { text, horizontalScaling: 100 * remainingWidth / measure(text) };
}
