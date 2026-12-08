// Simple in-house text marks for the main Moroccan banks, drawn with PDF primitives (rounded box + short name).
// A bank's real logo is drawn instead when bank-logos/<key>.png exists (images taken from each bank's own website,
// sources listed in bank-logos/SOURCES.md). Without a logo file the text mark is drawn.
// An unknown bank gets its name as plain text (no box, never an image).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type PDFDocument from 'pdfkit';

export interface BankMark {
  key: string;
  /** Short text printed in the box (shrunk to fit the drawn width). */
  label: string;
  color: string;
}

const MARKS: Record<string, BankMark> = {
  attijariwafa: { key: 'attijariwafa', label: 'ATTIJARIWAFA BANK', color: '#b45309' },
  bmce: { key: 'bmce', label: 'BANK OF AFRICA', color: '#15803d' },
  bmci: { key: 'bmci', label: 'BMCI', color: '#0369a1' },
  cdm: { key: 'cdm', label: 'CRÉDIT DU MAROC', color: '#1d4ed8' },
  sgma: { key: 'sgma', label: 'SOCIÉTÉ GÉNÉRALE', color: '#b91c1c' },
  bp: { key: 'bp', label: 'BANQUE POPULAIRE', color: '#c2410c' },
  cam: { key: 'cam', label: 'CRÉDIT AGRICOLE', color: '#166534' },
  cih: { key: 'cih', label: 'CIH BANK', color: '#7c3aed' },
  barid: { key: 'barid', label: 'AL BARID BANK', color: '#a16207' },
};

// 3-digit bank code of the RIB (first 3 digits of the 24-digit RIB, same code the cheque printer reads).
// Only codes we are sure of are listed; anything else falls back to name matching, then to plain text.
// Banque Populaire regional banks use 101 to 190 (handled in findBankMark).
const CODE_TO_KEY: Record<string, string> = {
  '007': 'attijariwafa',
  '011': 'bmce',
  '013': 'bmci',
  '021': 'cdm',
  '022': 'sgma',
  '225': 'cam',
  '230': 'cih',
  '350': 'barid',
};

function norm(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function byName(name: string): string | null {
  const n = norm(name);
  if (!n) return null;
  if (/attijari|wafa ?bank/.test(n)) return 'attijariwafa';
  if (/bmce|bank of africa/.test(n)) return 'bmce';
  if (/\bbmci\b/.test(n)) return 'bmci';
  if (/credit du maroc|\bcdm\b/.test(n)) return 'cdm';
  if (/societe generale|saham|\bsgmb\b/.test(n)) return 'sgma';
  if (/banque populaire|\bbcp\b|chaabi/.test(n)) return 'bp';
  if (/credit agricole|\bcam\b/.test(n)) return 'cam';
  if (/\bcih\b/.test(n)) return 'cih';
  if (/barid/.test(n)) return 'barid';
  return null;
}

/** Bank code (first 3 digits) of a RIB written with or without spaces, or null. */
export function ribBankCode(rib: string | null | undefined): string | null {
  const compact = (rib ?? '').replace(/[\s-]/g, '');
  return /^\d{3,}$/.test(compact) ? compact.slice(0, 3) : null;
}

/** Find our text mark for a bank by its name first, then by the RIB's 3-digit code. Null if unknown. */
export function findBankMark(bankName: string | null | undefined, rib?: string | null): BankMark | null {
  const viaName = byName(bankName ?? '');
  if (viaName) return MARKS[viaName]!;
  const code = ribBankCode(rib);
  if (code) {
    const n = Number(code);
    if (n >= 101 && n <= 190) return MARKS.bp!;
    const k = CODE_TO_KEY[code];
    if (k) return MARKS[k]!;
  }
  return null;
}

// Real logo files, only if present in bank-logos/<key>.png.
// A missing file never breaks the slip: the text mark (or the bank name) is drawn instead.
const LOGO_DIR = fileURLToPath(new URL('./bank-logos/', import.meta.url));

/** Path of the logo file for a bank key, or null when there is none. `dir` is only changed by tests. */
export function bankLogoFile(key: string, dir: string = LOGO_DIR): string | null {
  const p = join(dir, `${key}.png`);
  return existsSync(p) ? p : null;
}

/**
 * Draws the bank mark (coloured rounded box + white short name) in a w x h area at x,y.
 * Unknown bank: prints the bank name as plain text instead. Draws nothing without a name.
 */
export function drawBankMark(
  doc: PDFDocument,
  bankName: string | null | undefined,
  rib: string | null | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  logoDir?: string,
): void {
  const mark = findBankMark(bankName, rib);
  const name = bankName?.trim() ?? '';
  if (!mark && !name) return;
  doc.save();
  const logo = mark ? bankLogoFile(mark.key, logoDir) : null;
  if (logo) {
    doc.image(logo, x, y, { fit: [w, h], align: 'left', valign: 'center' });
    doc.restore();
    return;
  }
  doc.font('Helvetica-Bold');
  let size = 11;
  if (mark) {
    doc.roundedRect(x, y, w, h, 5).fill(mark.color);
    while (size > 5 && doc.fontSize(size).widthOfString(mark.label) > w - 10) size -= 0.5;
    doc.fillColor('#ffffff').fontSize(size);
    doc.text(mark.label, x + 5, y + (h - size) / 2 + 0.5, { width: w - 10, align: 'center', lineBreak: false });
  } else {
    while (size > 6 && doc.fontSize(size).widthOfString(name) > w) size -= 0.5;
    doc.fillColor('#111827').fontSize(size);
    doc.text(name, x, y + (h - size) / 2 + 0.5, { width: w, align: 'left', lineBreak: false });
  }
  doc.restore();
}
