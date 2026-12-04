// W5-5b (1222): Server-side RH keyword gatekeeper (NO AI model, zero npm packages).
// Runs BEFORE any model sees a document:
//   1. Type tile: 'document_rh' -> immediate 'hr'.
//   2. Metadata: filename + note (+ email subject/body if supplied).
//   3. Locally extracted text from the file bytes (strict fail-closed):
//      - PDF: ONLY unfiltered or pure FlateDecode content streams that are NOT /Subtype /Image,
//        /FontFile*, /XML, /Metadata, /XRef, or /ObjStm; NO raw-bytes BT..ET fallback.
//        Fails closed to 'unknown' on /Encrypt, any Identity-H / Identity-V / CID / Type0 font
//        (without ToUnicode mapping), or any /Subtype /Image XObject without plausible text.
//        Any other stream that is not read (unsupported filter, dictionary not found, inflate error,
//        size caps) -> 'unknown' (pdf_unread_stream); any content stream with 40+ readable chars that
//        is not plausible FR/AR/EN text -> 'unknown' (unrecognised_text). Kerned TJ arrays are joined
//        without spaces (a space only for gaps <= -200), and strong terms also match despaced text.
//      - Images (JPEG/PNG/WebP): optional local OCR hook (e.g. host Tesseract; NEVER an external AI API).
//   4. Two-level keyword rule (from public.inbox_hr_terms, FR + AR):
//      - 1 strong hit -> 'hr'
//      - >= 2 distinct weak hits -> 'hr'
//      - >= 1 weak hit + Moroccan CIN pattern -> 'hr'
//      - Single weak hit alone (e.g. supplier invoice with "CNSS" footer) -> stays 'clear'
//   5. Real plausibility test (fail closed): if no HR hit AND extracted text fails plausibility
//      (< 40 readable chars, < 5 real words of 3+ letters, or < 85% printable non-whitespace chars)
//      -> 'unknown' (never eligible for AI reading until a human confirms "Ce n'est pas un document RH").
import { inflateSync } from 'node:zlib';

export interface HrTerm {
  term: string;
  lang: 'fr' | 'ar';
  strength: 'strong' | 'weak';
}

export type PublicDocTypeTile = 'facture' | 'bon_livraison' | 'document_rh' | 'autre';

export type HrGateOutcome = {
  gate: 'clear' | 'hr' | 'unknown';
  reason: string;
  matchedTerms: string[];
  hasCinPattern: boolean;
  extractedChars: number;
};

/** Optional local-only OCR hook (e.g. local Tesseract binary; never an external AI provider). */
export type LocalOcrHook = (bytes: Buffer, mime: string) => Promise<string | null>;

export interface HrGateInput {
  typeTile?: PublicDocTypeTile | null;
  filename?: string | null;
  note?: string | null;
  mime: string;
  bytes: Buffer;
  terms?: readonly HrTerm[];
  localOcr?: LocalOcrHook | null;
}

export interface HrGatePage {
  mime: string;
  bytes: Buffer;
  filename?: string | null;
}

export interface HrGatePagesInput {
  typeTile?: PublicDocTypeTile | null;
  filename?: string | null;
  note?: string | null;
  pages: readonly HrGatePage[];
  terms?: readonly HrTerm[];
  localOcr?: LocalOcrHook | null;
}

/** Default terms mirroring db/migrations/1222_inbox_hr_gatekeeper.sql (used when DB terms are not passed). */
export const DEFAULT_HR_TERMS: readonly HrTerm[] = [
  { term: 'bulletin de paie', lang: 'fr', strength: 'strong' },
  { term: 'bulletin de salaire', lang: 'fr', strength: 'strong' },
  { term: 'fiche de paie', lang: 'fr', strength: 'strong' },
  { term: 'contrat de travail', lang: 'fr', strength: 'strong' },
  { term: 'carte de sejour', lang: 'fr', strength: 'strong' },
  { term: 'carte nationale d identite', lang: 'fr', strength: 'strong' },
  { term: 'attestation de salaire', lang: 'fr', strength: 'strong' },
  { term: 'attestation de travail', lang: 'fr', strength: 'strong' },
  { term: 'bordereau de declaration des salaires', lang: 'fr', strength: 'strong' },
  { term: 'certificat medical', lang: 'fr', strength: 'strong' },
  { term: 'ورقة الأداء', lang: 'ar', strength: 'strong' },
  { term: 'كشف الراتب', lang: 'ar', strength: 'strong' },
  { term: 'بيان الراتب', lang: 'ar', strength: 'strong' },
  { term: 'عقد العمل', lang: 'ar', strength: 'strong' },
  { term: 'عقد الشغل', lang: 'ar', strength: 'strong' },
  { term: 'بطاقة الإقامة', lang: 'ar', strength: 'strong' },
  { term: 'البطاقة الوطنية للتعريف', lang: 'ar', strength: 'strong' },
  { term: 'بطاقة التعريف الوطنية', lang: 'ar', strength: 'strong' },
  { term: 'شهادة الأجر', lang: 'ar', strength: 'strong' },
  { term: 'شهادة العمل', lang: 'ar', strength: 'strong' },
  { term: 'بيان التصريح بالأجور', lang: 'ar', strength: 'strong' },
  { term: 'جدول التصريح بالأجور', lang: 'ar', strength: 'strong' },
  { term: 'شهادة طبية', lang: 'ar', strength: 'strong' },
  { term: 'cnss', lang: 'fr', strength: 'weak' },
  { term: 'cin', lang: 'fr', strength: 'weak' },
  { term: 'cnie', lang: 'fr', strength: 'weak' },
  { term: 'salaire', lang: 'fr', strength: 'weak' },
  { term: 'amo', lang: 'fr', strength: 'weak' },
  { term: 'cimr', lang: 'fr', strength: 'weak' },
  { term: 'الصندوق الوطني للضمان الاجتماعي', lang: 'ar', strength: 'weak' },
  { term: 'الضمان الاجتماعي', lang: 'ar', strength: 'weak' },
  { term: 'ب ت و', lang: 'ar', strength: 'weak' },
  { term: 'الأجر', lang: 'ar', strength: 'weak' },
  { term: 'الراتب', lang: 'ar', strength: 'weak' },
  { term: 'التأمين الإجباري عن المرض', lang: 'ar', strength: 'weak' },
  { term: 'التقاعد التكميلي', lang: 'ar', strength: 'weak' },
];

/** Normalizes Latin/French text: lowercase, strip accents, punctuation -> space. */
export function normalizeFrench(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Normalizes Arabic text: strip tashkeel/tatweel, unify alef forms, collapse non-Arabic/digit runs to space. */
export function normalizeArabic(s: string): string {
  return s
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/[^\u0600-\u06FF0-9]+/g, ' ')
    .trim();
}

const COMMERCIAL_REF_PREFIXES = new Set(['FA', 'FC', 'FT', 'BC', 'BL', 'BR', 'DV', 'AV', 'RC', 'IF', 'TP', 'CN', 'PO', 'SO', 'DE']);

/**
 * Detects a Moroccan CIN number pattern (1-2 uppercase letters + 5-6 digits, e.g. AB123456, BK45678, J123456).
 * Excludes common commercial document / tax prefixes (FA202601, BL123456, RC123456, IF123456, etc.) unless
 * immediately preceded by CIN/CNIE so a supplier invoice footer ("CNSS 1234567" + "FA202601") stays clear.
 */
export function hasMoroccanCinPattern(rawText: string): boolean {
  const re = /(?:^|[^A-Za-z0-9])([A-Za-z]{1,2})[\s-]?(\d{5,6})(?=$|[^0-9A-Za-z])/g;
  for (const m of rawText.matchAll(re)) {
    const prefix = m[1]!.toUpperCase();
    const idx = m.index ?? 0;
    const before = rawText.slice(Math.max(0, idx - 16), idx).toLowerCase();
    const explicitCin = /\b(?:cin|cnie)\b/.test(before);
    if (!explicitCin && COMMERCIAL_REF_PREFIXES.has(prefix)) continue;
    return true;
  }
  return false;
}

/** Decodes a PDF literal string `(...)` content (PDF 1.7 §7.3.4.2). */
function decodePdfLiteral(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = raw[++i];
    if (next === undefined) break;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === '(' || next === ')' || next === '\\') out += next;
    else if (next === '\r' || next === '\n') {
      if (next === '\r' && raw[i + 1] === '\n') i++;
    } else if (next >= '0' && next <= '7') {
      let oct = next;
      if (i + 1 < raw.length && raw[i + 1]! >= '0' && raw[i + 1]! <= '7') oct += raw[++i]!;
      if (i + 1 < raw.length && raw[i + 1]! >= '0' && raw[i + 1]! <= '7') oct += raw[++i]!;
      out += String.fromCharCode(parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  if (out.length >= 2 && out.charCodeAt(0) === 0xfe && out.charCodeAt(1) === 0xff) {
    return decodeUtf16Be(Buffer.from(out.slice(2), 'latin1'));
  }
  return out;
}

function decodeUtf16Be(buf: Buffer): string {
  const chars: string[] = [];
  for (let i = 0; i + 1 < buf.length; i += 2) {
    chars.push(String.fromCharCode((buf[i]! << 8) | buf[i + 1]!));
  }
  return chars.join('');
}

/**
 * Decodes a PDF hex string `<...>` strictly:
 * - Explicit UTF-16BE BOM (FEFF)
 * - Clean printable UTF-8/ASCII (no replacement chars, no binary control bytes)
 * BOM-less 16-bit hex strings in content streams are glyph codes (not text) and return ''.
 */
function decodePdfHex(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  if (clean.length < 2 || !/^[0-9a-fA-F]+$/.test(clean)) return '';
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const buf = Buffer.from(padded, 'hex');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return decodeUtf16Be(buf.subarray(2));
  }
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i]!;
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) return '';
  }
  const asUtf8 = buf.toString('utf8');
  // Not UTF-8 but free of control bytes: single-byte (WinAnsi / Latin-1) codes, as written for simple fonts.
  if (asUtf8.includes('\uFFFD')) return buf.toString('latin1');
  return asUtf8;
}

/**
 * Reads a PDF literal string starting just after its opening `(`; returns the raw body, the index
 * after `)` and whether the string was closed (an unclosed literal runs to the end of the stream).
 */
function readPdfLiteral(block: string, i: number): { raw: string; next: number; closed: boolean } {
  let depth = 1;
  let buf = '';
  while (i < block.length && depth > 0) {
    const ch = block[i]!;
    if (ch === '\\' && i + 1 < block.length) {
      buf += ch + block[i + 1]!;
      i += 2;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) {
        i++;
        break;
      }
    }
    buf += ch;
    i++;
  }
  return { raw: buf, next: i, closed: depth === 0 };
}

/** TJ adjustment (thousandths of an em) at or beyond which a gap inside one TJ array counts as a word space. */
const TJ_WORD_GAP = -200;

/**
 * What one content stream gives the gatekeeper.
 * Fable S1 (2026-12-04): inside one TJ array the strings are concatenated with NO separator (kerning
 * splits words: `[(Bul) -28 (leti) -28 (n)] TJ` is "Bulletin"); a space is added only when the number
 * between two strings is <= -200 (a real word gap). Separate show operators stay space-separated.
 * Fable re-check (head 34df49d3): `spaced` keeps every shown string separated by a space (the old
 * join), so weak terms and the CIN pattern still match at TJ gaps tighter than -200; `shown` counts
 * every shown code unit.
 * Fable round 3 (head 4c0c8151), structural rule: a text stream may only count toward 'clear' when the
 * tokenizer consumed EVERY byte of it as a known PDF content token (`clean`) and EVERY shown string
 * decoded to readable characters (`unreadableStrings` = 0). Anything else fails the file closed.
 */
interface PdfContentText {
  text: string;
  spaced: string;
  shown: number;
  /** BT / ET out of order, a block left open, or a show operator outside any BT..ET block. */
  unbalanced: boolean;
  /**
   * The tokenizer lost its place or met something it does not know: an unclosed literal / hex string /
   * array / dictionary, inline image data without its EI, a byte outside strings that is not printable
   * ASCII or white space, a bad hex digit, a stray delimiter, or a token that is not a number, a name,
   * true / false / null or a PDF content operator.
   */
  lostSync: boolean;
  /** Shown strings (in BT..ET) that decode to nothing or to anything other than readable characters. */
  unreadableStrings: number;
  /** A text operator (BT, ET, Tf, Tj, TJ, ', ") was read as a real token. */
  textOps: boolean;
  /**
   * Content operators read as real tokens (before any loss of place). Font programs, ICC profiles and
   * CMaps lose their place at their first token, so a stream with 1+ operator is page content.
   */
  opsRead: number;
  /** Font resource names selected with Tf in this stream. */
  fontNames: Set<string>;
}

/** PDF delimiters (PDF 1.7 §7.2.2); everything else that is not whitespace is a regular character. */
const isPdfWhite = (c: string) => c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\f' || c === '\0';
const isPdfDelim = (c: string) => '()<>[]{}/%'.includes(c);
const SHOW_OPS = new Set(['Tj', 'TJ', "'", '"']);
const TEXT_OPS = new Set(['BT', 'ET', 'Tf', 'Tj', 'TJ', "'", '"']);
/** Every content stream operator of PDF 1.7 (Annex A), plus the operand keywords true / false / null. */
const CONTENT_OPS = new Set([
  'b', 'B', 'b*', 'B*', 'BDC', 'BI', 'BMC', 'BT', 'BX', 'c', 'cm', 'CS', 'cs', 'd', 'd0', 'd1', 'Do', 'DP', 'EI',
  'EMC', 'ET', 'EX', 'f', 'F', 'f*', 'G', 'g', 'gs', 'h', 'i', 'ID', 'j', 'J', 'K', 'k', 'l', 'm', 'M', 'MP', 'n',
  'q', 'Q', 're', 'RG', 'rg', 'ri', 's', 'S', 'SC', 'sc', 'SCN', 'scn', 'sh', 'T*', 'Tc', 'Td', 'TD', 'Tf', 'Tj',
  'TJ', 'TL', 'Tm', 'Tr', 'Ts', 'Tw', 'Tz', 'v', 'w', 'W', 'W*', 'y', "'", '"', 'true', 'false', 'null',
]);
const NUMBER_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)$/;

/**
 * A shown string is readable when it holds only printable characters: printable ASCII, tab / CR / LF,
 * WinAnsi punctuation (0x80-0x9F as Windows-1252), Latin-1 letters, Latin Extended, Arabic, common
 * typographic punctuation. Empty / white-space-only strings are fine (spacing). A string that decoded
 * to nothing although it had bytes (a dropped hex string) is not.
 */
function isReadableShown(raw: string): boolean {
  // Single-byte strings holding UTF-8 (e.g. Arabic) are judged on their UTF-8 reading.
  const decoded = latin1ToUtf8IfValid(raw);
  // Text-like: a string of 4+ visible characters where more than 60 % are WinAnsi / Latin-1 / Latin
  // Extended characters (0x80-0x24F) is a coded subset font, not French (even "aérée" is 60 %).
  const visible = decoded.replace(/\s+/g, '');
  if (visible.length >= 4) {
    let exotic = 0;
    for (let k = 0; k < visible.length; k++) {
      const c = visible.charCodeAt(k);
      if (c >= 0x80 && c <= 0x024f) exotic++;
    }
    if (exotic / visible.length > 0.6) return false;
  }
  for (let k = 0; k < decoded.length; k++) {
    const c = decoded.charCodeAt(k);
    const ok =
      c === 0x09 || c === 0x0a || c === 0x0d ||
      (c >= 0x20 && c <= 0x7e) ||
      (c >= 0x80 && c <= 0x024f) ||
      (c >= 0x0600 && c <= 0x06ff) || (c >= 0x0750 && c <= 0x077f) ||
      (c >= 0xfb50 && c <= 0xfdff) || (c >= 0xfe70 && c <= 0xfefc) ||
      (c >= 0x2010 && c <= 0x2027) || c === 0x20ac || c === 0x2122 || c === 0x00a0;
    if (!ok) return false;
  }
  return true;
}

/**
 * One pass over a content stream with a small tokenizer (strings, hex strings, arrays, dictionaries,
 * names, numbers, comments, inline images and operators). A `BT` / `ET` inside a string never cuts a
 * text block, and any byte the tokenizer cannot account for sets `lostSync`.
 */
function extractFromPdfContent(content: string): PdfContentText {
  const parts: string[] = [];
  const spacedParts: string[] = [];
  let shown = 0;
  let unbalanced = false;
  let lostSync = false;
  let unreadableStrings = 0;
  let textOps = false;
  let opsRead = 0;
  let lastName: string | null = null;
  const fontNames = new Set<string>();
  let inText = false;
  let arrayDepth = 0;
  let dictDepth = 0;
  let arrayBuf = '';
  let gap = false;
  // True right after a string / array operand: a show operator then really shows text.
  let afterOperand = false;

  const flushArray = (): void => {
    const t = arrayBuf.trim();
    if (t) parts.push(t);
    arrayBuf = '';
    gap = false;
  };
  const show = (decoded: string, hadBytes: boolean): void => {
    if (!inText) return;
    if ((hadBytes && decoded.length === 0) || !isReadableShown(decoded)) unreadableStrings++;
    const s = decoded.trim();
    if (s) spacedParts.push(s);
    if (arrayDepth > 0) {
      if (gap && arrayBuf) arrayBuf += ' ';
      gap = false;
      arrayBuf += decoded;
      return;
    }
    if (s) parts.push(s);
  };

  const n = content.length;
  let i = 0;
  while (i < n && !lostSync) {
    const c = content[i]!;
    if (isPdfWhite(c)) {
      i++;
      continue;
    }
    if (c === '%') {
      while (i < n && content[i] !== '\n' && content[i] !== '\r') i++;
      continue;
    }
    if (c === '(') {
      const lit = readPdfLiteral(content, i + 1);
      if (!lit.closed) {
        lostSync = true;
        break;
      }
      i = lit.next;
      const decoded = decodePdfLiteral(lit.raw);
      if (inText) shown += decoded.length;
      show(decoded, lit.raw.length > 0);
      afterOperand = arrayDepth === 0;
      continue;
    }
    if (c === '<') {
      if (content[i + 1] === '<') {
        dictDepth++;
        i += 2;
        afterOperand = false;
        continue;
      }
      const end = content.indexOf('>', i + 1);
      const hex = end === -1 ? '' : content.slice(i + 1, end);
      if (end === -1 || !/^[0-9a-fA-F\s]*$/.test(hex)) {
        lostSync = true;
        break;
      }
      const bytes = Math.ceil(hex.replace(/\s+/g, '').length / 2);
      if (inText) shown += bytes;
      show(decodePdfHex(hex), bytes > 0);
      i = end + 1;
      afterOperand = arrayDepth === 0;
      continue;
    }
    if (c === '>') {
      if (content[i + 1] !== '>' || dictDepth === 0) {
        lostSync = true;
        break;
      }
      dictDepth--;
      i += 2;
      afterOperand = false;
      continue;
    }
    if (c === '[') {
      if (arrayDepth === 0) {
        arrayBuf = '';
        gap = false;
      }
      arrayDepth++;
      i++;
      continue;
    }
    if (c === ']') {
      if (arrayDepth === 0) {
        lostSync = true;
        break;
      }
      arrayDepth--;
      if (arrayDepth === 0) {
        if (inText) flushArray();
        arrayBuf = '';
        afterOperand = true;
      }
      i++;
      continue;
    }
    if (c === '/') {
      // Name: '/' then regular characters (printable ASCII only).
      const nameStart = i + 1;
      i++;
      while (i < n && !isPdfWhite(content[i]!) && !isPdfDelim(content[i]!)) {
        const code = content.charCodeAt(i);
        if (code < 0x21 || code > 0x7e) lostSync = true;
        i++;
      }
      lastName = content.slice(nameStart, i);
      afterOperand = false;
      continue;
    }
    if (c === ')' || c === '{' || c === '}') {
      lostSync = true;
      break;
    }
    // Regular token: number, keyword or operator. Only printable ASCII is allowed.
    let j = i;
    while (j < n && !isPdfWhite(content[j]!) && !isPdfDelim(content[j]!)) {
      const code = content.charCodeAt(j);
      if (code < 0x21 || code > 0x7e) lostSync = true;
      j++;
    }
    if (lostSync) break;
    const tok = content.slice(i, j);
    i = j;
    if (NUMBER_RE.test(tok)) {
      if (arrayDepth > 0 && inText && Number(tok) <= TJ_WORD_GAP) gap = true;
      continue;
    }
    if (!CONTENT_OPS.has(tok)) {
      lostSync = true;
      break;
    }
    if (arrayDepth > 0 && tok !== 'true' && tok !== 'false' && tok !== 'null') {
      // An operator inside an array: the array was never closed.
      lostSync = true;
      break;
    }
    if (tok !== 'true' && tok !== 'false' && tok !== 'null') opsRead++;
    if (TEXT_OPS.has(tok)) textOps = true;
    if (tok === 'Tf' && lastName !== null) fontNames.add(lastName);
    if (tok === 'BT') {
      if (inText) unbalanced = true;
      inText = true;
    } else if (tok === 'ET') {
      if (!inText) unbalanced = true;
      inText = false;
    } else if (SHOW_OPS.has(tok)) {
      if (!inText && afterOperand) unbalanced = true;
    } else if (tok === 'ID') {
      // Inline image data: one white-space byte, then the data up to an EI operator. Readers accept an
      // EI with no white space before it, so the first "EI" followed by white space, a delimiter or the
      // end is taken; if the data itself held such an "EI", the bytes after it are not valid tokens and
      // the stream loses sync (fail closed). No EI at all: lost sync.
      const ei = /EI(?=[\s()<>[\]{}/%]|$)/g;
      ei.lastIndex = i + 1;
      const m = ei.exec(content);
      if (!m) {
        lostSync = true;
        break;
      }
      i = m.index + 2;
    }
    afterOperand = false;
  }
  if (arrayDepth > 0 || dictDepth > 0) lostSync = true;
  if (arrayDepth > 0 && inText) flushArray();
  if (inText) unbalanced = true;
  return { text: parts.join(' '), spaced: spacedParts.join(' '), shown, unbalanced, lostSync, unreadableStrings, textOps, opsRead, fontNames };
}


/** Finds the enclosing `<< ... >>` stream dictionary immediately before `streamIndex`. */
function extractStreamDict(latin: string, streamIndex: number): string {
  const windowStart = Math.max(0, streamIndex - 2048);
  const before = latin.slice(windowStart, streamIndex);
  const closeIdx = before.lastIndexOf('>>');
  if (closeIdx === -1) return '';
  let depth = 0;
  for (let i = closeIdx + 1; i >= 1; i--) {
    if (before[i] === '>' && before[i - 1] === '>') {
      depth++;
      i--;
    } else if (before[i] === '<' && before[i - 1] === '<') {
      depth--;
      if (depth === 0) {
        return before.slice(i - 1, closeIdx + 2);
      }
      i--;
    }
  }
  return '';
}

/**
 * The bytes of one stream body (between `stream<EOL>` and `endstream`). Uses a direct /Length when it
 * fits exactly (only whitespace before `endstream`); otherwise strips the ONE end-of-line marker that
 * precedes `endstream`. Never strips more: a compressed body may itself end with 0x0a / 0x0d bytes.
 */
function streamBody(bytes: Buffer, start: number, end: number, dict: string): Buffer {
  const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)\b/.exec(dict);
  if (len) {
    const n = Number(len[1]);
    if (n <= end - start) {
      const tail = bytes.subarray(start + n, end);
      if (tail.every((b) => b === 0x0a || b === 0x0d || b === 0x20 || b === 0x09 || b === 0x0c || b === 0x00)) {
        return bytes.subarray(start, start + n);
      }
    }
  }
  let stop = end;
  if (stop - start >= 2 && bytes[stop - 2] === 0x0d && bytes[stop - 1] === 0x0a) stop -= 2;
  else if (stop > start && (bytes[stop - 1] === 0x0a || bytes[stop - 1] === 0x0d)) stop -= 1;
  return bytes.subarray(start, stop);
}

/**
 * Inflates one stream body; null when no reading works. Tries the body from streamBody first, then
 * the body uncut and cut by one byte (an indirect /Length with a body ending in 0x0d before "\n").
 */
function inflateStreamBody(bytes: Buffer, start: number, end: number, dict: string, maxOut: number): Buffer | null {
  const first = streamBody(bytes, start, end, dict);
  const candidates = [first, bytes.subarray(start, end), bytes.subarray(start, Math.max(start, end - 1))];
  for (const body of candidates) {
    try {
      return inflateSync(body, { maxOutputLength: maxOut });
    } catch {
      // next candidate
    }
  }
  return null;
}

/**
 * Text signatures searched in the raw bytes of a stream, also where the tokenizer lost its place before
 * reaching them: a font select (`/F1 11 Tf`) or a show operator after its operand (`) Tj`, `> Tj`,
 * `] TJ`). Specific enough to (practically) never occur by chance in a binary font or ICC program.
 */
const TEXT_SIGNATURE_RE =
  /\/[A-Za-z0-9_.+#-]{1,64}\s+[-+]?\d*\.?\d+\s+Tf(?=[\s/[(<]|$)|[)>\]]\s*T[jJ](?=\s|$)|[)>]\s+['"](?=\s|$)/;

/** Encodings whose codes our extractor reads as the characters they show (simple fonts). */
const STANDARD_ENCODINGS = new Set(['WinAnsiEncoding', 'MacRomanEncoding', 'StandardEncoding']);
/** Standard-14 text fonts (Symbol / ZapfDingbats left out: their built-in codes are not letters). */
const STANDARD_14 = new Set([
  'Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique', 'Times-Roman', 'Times-Bold',
  'Times-Italic', 'Times-BoldItalic', 'Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique',
]);

/** The `<< ... >>` dictionary that encloses position `idx` (bounded scan), or '' if none is found. */
function enclosingDict(text: string, idx: number): string {
  let depth = 0;
  let start = -1;
  for (let i = idx; i >= Math.max(1, idx - 8192); i--) {
    if (text[i] === '>' && text[i - 1] === '>') {
      depth++;
      i--;
    } else if (text[i] === '<' && text[i - 1] === '<') {
      if (depth === 0) {
        start = i - 1;
        break;
      }
      depth--;
      i--;
    }
  }
  if (start === -1) return '';
  depth = 0;
  for (let i = start; i < Math.min(text.length - 1, start + 16384); i++) {
    if (text[i] === '<' && text[i + 1] === '<') {
      depth++;
      i++;
    } else if (text[i] === '>' && text[i + 1] === '>') {
      depth--;
      i++;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return '';
}

/**
 * Fable round 4 (path B), font dictionary rule: a simple font is only trusted when its codes ARE the
 * characters it shows: Type1 / MMType1 / TrueType with /Encoding given as a standard encoding NAME, or a
 * standard-14 text font with no /Encoding. A custom encoding (dictionary, /Differences, indirect), a
 * Type3 font, a subset / embedded font with no standard encoding (ToUnicode or not: the extractor reads
 * raw codes), or a dictionary that cannot be read -> not trusted. Type0 / CID fonts are handled by
 * pdf_cid_font. Returns true when the font dictionary is NOT trusted.
 */
function isUntrustedFontDict(dict: string): boolean {
  if (!dict) return true;
  const subtype = /\/Subtype\s*\/([A-Za-z0-9]+)/.exec(dict)?.[1];
  if (subtype === 'Type0' || subtype === 'CIDFontType0' || subtype === 'CIDFontType2') return false;
  if (subtype !== 'Type1' && subtype !== 'MMType1' && subtype !== 'TrueType') return true;
  const enc = /\/Encoding\s*(\/[A-Za-z0-9-]+|\d+\s+\d+\s+R|<<)/.exec(dict)?.[1];
  if (enc !== undefined) return !(enc.startsWith('/') && STANDARD_ENCODINGS.has(enc.slice(1)));
  if (/\/Encoding\b/.test(dict)) return true;
  const base = /\/BaseFont\s*\/([^\s/<>[\]()%{}]+)/.exec(dict)?.[1];
  return !(base !== undefined && STANDARD_14.has(base));
}

/** Re-reads latin1-decoded text as UTF-8 when it holds accented byte pairs and decodes cleanly. */
function latin1ToUtf8IfValid(text: string): string {
  if (!text || !/[\xc0-\xff]{2,}/.test(text)) return text;
  const asUtf8 = Buffer.from(text, 'latin1').toString('utf8');
  return asUtf8.includes(String.fromCharCode(0xfffd)) ? text : asUtf8;
}

/** Classifies the /Filter entry of a PDF stream dictionary: 'none' | 'flate' | 'unsupported'. */
function classifyStreamFilter(dict: string): 'none' | 'flate' | 'unsupported' {
  const filterMatch = /\/Filter\b\s*(\[[^\]]*\]|\/[A-Za-z0-9#]+)/.exec(dict);
  if (!filterMatch) {
    // If /Filter appears in any other malformed form, refuse to guess.
    if (/\/Filter\b/.test(dict)) return 'unsupported';
    return 'none';
  }
  const spec = filterMatch[1]!.trim();
  if (spec === '/FlateDecode') return 'flate';
  if (/^\[\s*\/FlateDecode\s*\]$/.test(spec)) return 'flate';
  return 'unsupported';
}

export interface PdfInspection {
  text: string;
  /** Same text with every shown string separated by a space (weak terms / CIN match on either). */
  spacedText: string;
  failClosedReason:
    | 'pdf_encrypted'
    | 'pdf_objstm'
    | 'pdf_unread_stream'
    | 'pdf_cid_font'
    | 'pdf_custom_font'
    | 'pdf_scanned_page'
    | 'unrecognised_text'
    | 'pdf_image_only'
    | null;
  hasImageXObject: boolean;
}

const CID_OR_IDENTITY_FONT_RE =
  /\/Encoding\s*\/Identity-[HV]\b|\/Identity-[HV]\b|\/Subtype\s*\/CIDFontType[02]\b|\/Subtype\s*\/Type0\b/;

/** Returns true when a PDF /Subtype /Image stream dict represents a full-page scan (>= 1000x1000). */
function isLargeImageDict(dict: string): boolean {
  if (!/\/Subtype\s*\/Image\b/.test(dict)) return false;
  const w = /\/Width\s+(\d+)\b/.exec(dict);
  const h = /\/Height\s+(\d+)\b/.exec(dict);
  return w !== null && h !== null && Number(w[1]) >= 1000 && Number(h[1]) >= 1000;
}

/**
 * Zero-dependency fail-closed PDF text-layer inspector.
 * - Rejects encrypted PDFs (/Encrypt, top-level or inside /ObjStm) -> failClosedReason = 'pdf_encrypted'.
 * - Inflates every /Type /ObjStm stream and runs /Encrypt, Identity-H/V/Type0/CIDFontType, and /Subtype /Image
 *   checks on its contents; fails closed to 'pdf_objstm' if any /ObjStm cannot be inflated.
 * - Rejects Identity-H/Identity-V/Type0/CIDFontType PDFs -> 'pdf_cid_font'.
 * - Rejects full-page scanned image XObjects (/Subtype /Image with /Width >= 1000 and /Height >= 1000) -> 'pdf_scanned_page'.
 * - ONLY parses content streams that are unfiltered or pure /FlateDecode AND NOT /Subtype /Image,
 *   /FontFile*, /Subtype /XML, /Type /Metadata, /Type /XRef, or /Type /ObjStm.
 * - Never falls back to scanning raw PDF bytes for BT..ET outside validated streams.
 * - Bounded against zip-bombs (max 2 MiB inflated per stream, 8 MiB total).
 */
export function inspectPdfTextLayer(bytes: Buffer): PdfInspection {
  const MAX_INFLATED_TOTAL = 8 * 1024 * 1024;
  const MAX_STREAM_OUT = 2 * 1024 * 1024;
  const latin = bytes.toString('latin1');

  let hasEncrypted = /\/Encrypt\b/.test(latin);
  if (hasEncrypted) {
    return { text: '', spacedText: '', failClosedReason: 'pdf_encrypted', hasImageXObject: false };
  }

  let hasCidOrIdentityFont = CID_OR_IDENTITY_FONT_RE.test(latin);
  let hasImageXObject = /\/Subtype\s*\/Image\b/.test(latin);
  let hasLargeImageXObject = false;
  let hasObjStmFailed = false;
  let hasUnreadStream = false;
  let hasUnrecognisedStream = false;
  // Font dictionary rule (Fable round 4, path B): texts holding font dictionaries (file + inflated object
  // streams) and the font names the judged content streams select with Tf.
  const fontDictSources: string[] = [latin];
  const usedFontNames = new Set<string>();

  const pieces: string[] = [];
  const spacedPieces: string[] = [];
  let totalOut = 0;

  const streamRe = /stream(?:\r\n|\n)/g;
  let match: RegExpExecArray | null;
  while ((match = streamRe.exec(latin)) !== null) {
    const start = match.index + match[0].length;
    const end = latin.indexOf('endstream', start);
    if (end === -1) break;

    const dict = extractStreamDict(latin, match.index);
    const isImage = /\/Subtype\s*\/Image\b/.test(dict);
    if (isImage) {
      hasImageXObject = true;
      if (isLargeImageDict(dict)) hasLargeImageXObject = true;
    }

    const isObjStm = /\/Type\s*\/ObjStm\b/.test(dict);
    const filterKind = dict ? classifyStreamFilter(dict) : 'unsupported';

    if (isObjStm) {
      const rawStream = streamBody(bytes, start, end, dict);

      let stmText: string | null = null;
      if (totalOut >= MAX_INFLATED_TOTAL) {
        hasObjStmFailed = true;
      } else if (filterKind === 'flate') {
        const inflated = inflateStreamBody(bytes, start, end, dict, MAX_STREAM_OUT);
        if (inflated) {
          totalOut += inflated.length;
          stmText = inflated.toString('latin1');
        } else {
          hasObjStmFailed = true;
        }
      } else if (filterKind === 'none') {
        totalOut += rawStream.length;
        stmText = rawStream.toString('latin1');
      } else {
        hasObjStmFailed = true;
      }

      if (stmText !== null) {
        if (/\/Encrypt\b/.test(stmText)) hasEncrypted = true;
        if (CID_OR_IDENTITY_FONT_RE.test(stmText)) hasCidOrIdentityFont = true;
        fontDictSources.push(stmText);
        if (/\/Subtype\s*\/Image\b/.test(stmText)) hasImageXObject = true;
      }

      streamRe.lastIndex = end + 9;
      continue;
    }

    const isSkippedType =
      isImage ||
      /\/FontFile[23]?\b/.test(dict) ||
      /\/Subtype\s*\/XML\b/.test(dict) ||
      /\/Type\s*\/Metadata\b/.test(dict) ||
      /\/Type\s*\/XRef\b/.test(dict);

    // Fable S1 (2026-12-04): a stream that may hold page content but is NOT read (unsupported filter,
    // dictionary not found, inflate error, per-stream or total cap) fails the whole file closed.
    if (!isSkippedType) {
      if (totalOut >= MAX_INFLATED_TOTAL || (filterKind !== 'none' && filterKind !== 'flate')) {
        hasUnreadStream = true;
      } else {
        let decodedStr: string | null = null;
        if (filterKind === 'flate') {
          const inflated = inflateStreamBody(bytes, start, end, dict, MAX_STREAM_OUT);
          if (inflated) {
            totalOut += inflated.length;
            decodedStr = inflated.toString('latin1');
          } else {
            hasUnreadStream = true;
          }
        } else {
          const rawStream = streamBody(bytes, start, end, dict);
          totalOut += rawStream.length;
          decodedStr = rawStream.toString('latin1');
        }

        if (decodedStr) {
          const content = extractFromPdfContent(decodedStr);
          // Fable round 3 (structural): a stream that carries text (a text operator read as a token,
          // or a font-select / show-operator signature anywhere in its bytes) only counts when the
          // tokenizer consumed every byte of it (no lost sync, no unknown token, balanced BT..ET) and
          // every shown string is readable. Otherwise the whole file fails closed. Streams with no
          // text signature at all (font programs, ICC profiles) carry no page text and are not judged.
          const carriesText = content.textOps || content.opsRead > 0 || TEXT_SIGNATURE_RE.test(decodedStr);
          if (carriesText) for (const f of content.fontNames) usedFontNames.add(f);
          if (carriesText && (content.lostSync || content.unbalanced)) hasUnreadStream = true;
          if (carriesText && content.unreadableStrings > 0) hasUnrecognisedStream = true;
          const text = latin1ToUtf8IfValid(content.text);
          const spaced = latin1ToUtf8IfValid(content.spaced);
          if (text) pieces.push(text);
          if (spaced) spacedPieces.push(spaced);
          // Language check per stream: a stream showing 40+ code units that is not plausible FR/AR/EN
          // text in either reading (e.g. a subset / glyph-id font page next to a readable invoice
          // page, even when its codes decode to nothing or to control codes) fails the file closed.
          const readsAsText = (s: string) => isPlausibleText(s) && hasRecognisedCommonWords(s);
          if (Math.max(content.shown, readableCharCount(text)) >= 40 && !readsAsText(text) && !readsAsText(spaced)) {
            hasUnrecognisedStream = true;
          }
        }
      }
    }

    streamRe.lastIndex = end + 9;
  }

  const joined = pieces.join('\n').trim();
  const spacedText = spacedPieces.join('\n').trim();

  // Font dictionary rule: any untrusted simple font -> unknown; and every font name the page text
  // selects must be matched by a trusted font dictionary in the file (a text font we cannot see, e.g. a
  // coded font next to a WinAnsi letterhead, is never trusted). Counting is the bound: without the page
  // resource graph we only know that N selected names need N trusted dictionaries.
  let trustedFonts = 0;
  let hasCustomFont = false;
  for (const src of fontDictSources) {
    for (const m of src.matchAll(/\/Type\s*\/Font\b/g)) {
      if (isUntrustedFontDict(enclosingDict(src, m.index ?? 0))) hasCustomFont = true;
      else trustedFonts++;
    }
  }
  if (usedFontNames.size > trustedFonts) hasCustomFont = true;

  if (hasEncrypted) {
    return { text: joined, spacedText, failClosedReason: 'pdf_encrypted', hasImageXObject };
  }
  if (hasObjStmFailed) {
    return { text: joined, spacedText, failClosedReason: 'pdf_objstm', hasImageXObject };
  }
  if (hasUnreadStream) {
    return { text: joined, spacedText, failClosedReason: 'pdf_unread_stream', hasImageXObject };
  }
  if (hasCidOrIdentityFont) {
    return { text: joined, spacedText, failClosedReason: 'pdf_cid_font', hasImageXObject };
  }
  if (hasCustomFont) {
    return { text: joined, spacedText, failClosedReason: 'pdf_custom_font', hasImageXObject };
  }
  if (hasLargeImageXObject) {
    return { text: joined, spacedText, failClosedReason: 'pdf_scanned_page', hasImageXObject };
  }
  if (hasUnrecognisedStream) {
    return { text: joined, spacedText, failClosedReason: 'unrecognised_text', hasImageXObject };
  }
  if (hasImageXObject && !isPlausibleText(joined)) {
    return { text: joined, spacedText, failClosedReason: 'pdf_image_only', hasImageXObject };
  }
  return { text: joined, spacedText, failClosedReason: null, hasImageXObject };
}

/** Convenience wrapper returning the extracted text layer string. */
export function extractPdfTextLayer(bytes: Buffer): string {
  return inspectPdfTextLayer(bytes).text;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Weak terms match on word boundaries only. Fable S1 (2026-12-04): strong terms ALSO match on the corpus
 * with every space removed (term despaced too: "bulletindepaie"), so no word splitting (kerning, one
 * glyph per show operator) can hide them. A false 'hr' here only fails closed.
 */
interface TermCorpus {
  fr: string;
  ar: string;
  frDespaced: string;
  arDespaced: string;
}

function buildCorpus(raw: string): TermCorpus {
  const fr = normalizeFrench(raw);
  const ar = normalizeArabic(raw);
  return { fr, ar, frDespaced: fr.replace(/ /g, ''), arDespaced: ar.replace(/ /g, '') };
}

function matchesTerm(corpus: TermCorpus, term: HrTerm): boolean {
  const text = term.lang === 'fr' ? corpus.fr : corpus.ar;
  const norm = term.lang === 'fr' ? normalizeFrench(term.term) : normalizeArabic(term.term);
  if (!norm) return false;
  const re = new RegExp(`(?:^| )${escapeRegExp(norm)}(?:$| )`);
  if (re.test(text)) return true;
  if (term.strength !== 'strong') return false;
  const despacedTerm = norm.replace(/ /g, '');
  return despacedTerm.length > 0 && (term.lang === 'fr' ? corpus.frDespaced : corpus.arDespaced).includes(despacedTerm);
}

/** Counts readable alphanumeric / Latin-accented / Arabic characters extracted from the file bytes themselves. */
function readableCharCount(text: string): number {
  const m = text.match(/[A-Za-z0-9\u00C0-\u024F\u0600-\u06FF]/g);
  return m ? m.length : 0;
}

/**
 * Real plausibility test to prevent binary garbage / sparse artifacts from passing as 'clear':
 * - >= 40 readable alphanumeric/Arabic chars
 * - >= 5 real words of 3+ letters (Latin or Arabic)
 * - >= 85% printable characters among non-whitespace characters
 */
export function isPlausibleText(text: string): boolean {
  if (readableCharCount(text) < 40) return false;

  const words = text.match(/[A-Za-z\u00C0-\u024F\u0600-\u06FF]{3,}/g);
  if (!words || words.length < 5) return false;

  const nonWs = text.replace(/\s+/g, '');
  if (nonWs.length === 0) return false;
  let printable = 0;
  for (let i = 0; i < nonWs.length; i++) {
    const code = nonWs.charCodeAt(i);
    const ok =
      (code >= 0x20 && code <= 0x7e) ||
      (code >= 0x00a0 && code <= 0x024f) ||
      (code >= 0x0600 && code <= 0x06ff) ||
      (code >= 0x0750 && code <= 0x077f) ||
      (code >= 0xfb50 && code <= 0xfdff) ||
      (code >= 0xfe70 && code <= 0xfeff) ||
      code === 0x20ac || // €
      code === 0x2013 || // –
      code === 0x2014 || // —
      code === 0x2018 || // ‘
      code === 0x2019 || // ’
      code === 0x201c || // “
      code === 0x201d || // ”
      code === 0x2026; // …
    if (ok) printable++;
  }
  return printable / nonWs.length >= 0.85;
}

/**
 * Fixed FR / AR / EN common-word set used as a language sanity check before returning 'clear'.
 * Prevents symbolic/custom-encoded TrueType subsets whose glyph codes decode to printable ASCII
 * gibberish from slipping past the gatekeeper as 'clear'.
 */
const COMMON_WORDS_LATIN = new Set([
  // French function words & common commercial document words (normalized: lowercase, unaccented)
  'de', 'la', 'le', 'les', 'du', 'des', 'et', 'en', 'au', 'aux', 'un', 'une', 'par', 'pour', 'sur', 'avec', 'dans',
  'total', 'date', 'facture', 'client', 'fournisseur', 'numero', 'montant', 'prix', 'quantite', 'tva', 'ttc', 'ht',
  'dh', 'dirham', 'dirhams', 'bon', 'livraison', 'commande', 'devis', 'avoir', 'paiement', 'reglement', 'echeance',
  'reference', 'designation', 'unite', 'remise', 'net', 'brut', 'adresse', 'ice', 'rc', 'if', 'sarl', 'sa', 'ste',
  'societe', 'recu', 'cheque', 'virement', 'especes', 'banque', 'compte', 'rib', 'articles', 'produits', 'services',
  'travaux', 'chantier', 'mois', 'annee', 'jour', 'page', 'signature', 'cachet',
  // English function words & common commercial document words
  'the', 'and', 'for', 'from', 'with', 'invoice', 'amount', 'price', 'quantity', 'qty', 'tax', 'vat', 'subtotal',
  'order', 'delivery', 'receipt', 'payment', 'customer', 'supplier', 'vendor', 'number', 'due', 'gross', 'description',
  'unit', 'item', 'items', 'bank', 'account', 'address', 'company',
]);

const COMMON_WORDS_ARABIC = new Set([
  // Arabic function words & common commercial document words (normalized: alef unified to ا, no tashkeel)
  'من', 'في', 'الى', 'على', 'عن', 'مع', 'رقم', 'تاريخ', 'المبلغ', 'مبلغ', 'فاتورة', 'المجموع', 'الاجمالي',
  'مجموع', 'الضريبة', 'شركة', 'عميل', 'زبون', 'مورد', 'الكمية', 'الثمن', 'السعر', 'الوحدة', 'تسليم', 'طلب',
  'وصل', 'اداء', 'دفع', 'درهم', 'دراهم', 'حساب', 'بنك', 'شيك', 'تحويل', 'نقدا', 'مرجع', 'عنوان', 'توقيع',
]);

/** Returns true when normalized text contains at least 3 distinct common FR/AR/EN words. */
export function hasRecognisedCommonWords(text: string): boolean {
  const matched = new Set<string>();
  const frTokens = normalizeFrench(text).split(' ');
  for (const tok of frTokens) {
    if (tok && COMMON_WORDS_LATIN.has(tok)) {
      matched.add(`l:${tok}`);
      if (matched.size >= 3) return true;
    }
  }
  const arTokens = normalizeArabic(text).split(' ');
  for (const tok of arTokens) {
    if (tok && COMMON_WORDS_ARABIC.has(tok)) {
      matched.add(`a:${tok}`);
      if (matched.size >= 3) return true;
    }
  }
  return false;
}

/**
 * Evaluates the RH keyword gatekeeper locally (NO AI model call).
 * - typeTile === 'document_rh' -> 'hr'
 * - 1 strong term hit (in filename, note, or extracted text) -> 'hr'
 * - >= 2 distinct weak hits OR (>= 1 weak hit AND Moroccan CIN pattern) -> 'hr'
 * - Fail closed to 'unknown' if PDF is encrypted, uses Identity-H/CID fonts without ToUnicode,
 *   is image-only, or extracted text fails plausibility (< 40 chars, < 5 real words, < 85% printable).
 * - Otherwise -> 'clear'
 */
export async function evaluateHrGate(input: HrGateInput): Promise<HrGateOutcome> {
  if (input.typeTile === 'document_rh') {
    return { gate: 'hr', reason: 'tile:document_rh', matchedTerms: ['document_rh'], hasCinPattern: false, extractedChars: 0 };
  }

  let extracted = '';
  let extractedSpaced = '';
  let pdfFailReason: PdfInspection['failClosedReason'] = null;
  if (input.mime === 'application/pdf') {
    const pdf = inspectPdfTextLayer(input.bytes);
    extracted = pdf.text;
    extractedSpaced = pdf.spacedText;
    pdfFailReason = pdf.failClosedReason;
  } else if (input.localOcr) {
    extracted = (await input.localOcr(input.bytes, input.mime).catch(() => null)) ?? '';
  }

  const extractedChars = readableCharCount(extracted);
  // Terms and the CIN pattern are matched on BOTH readings of the PDF text: kerned strings joined
  // (words split by kerning) and every shown string separated (words placed by tight TJ gaps).
  const fullRaw = [input.filename ?? '', input.note ?? '', extracted, extractedSpaced !== extracted ? extractedSpaced : '']
    .filter(Boolean)
    .join('\n');
  const corpus = buildCorpus(fullRaw);
  const terms = input.terms && input.terms.length > 0 ? input.terms : DEFAULT_HR_TERMS;

  const strongHits: string[] = [];
  const weakHits: string[] = [];
  for (const t of terms) {
    if (matchesTerm(corpus, t)) {
      if (t.strength === 'strong') strongHits.push(t.term);
      else weakHits.push(t.term);
    }
  }

  const cinHit = hasMoroccanCinPattern(fullRaw);

  if (strongHits.length >= 1) {
    return {
      gate: 'hr',
      reason: `strong:${strongHits[0]}`.slice(0, 200),
      matchedTerms: strongHits,
      hasCinPattern: cinHit,
      extractedChars,
    };
  }

  if (weakHits.length >= 2) {
    return {
      gate: 'hr',
      reason: `weak_multi:${weakHits.slice(0, 3).join(',')}`.slice(0, 200),
      matchedTerms: weakHits,
      hasCinPattern: cinHit,
      extractedChars,
    };
  }

  if (weakHits.length >= 1 && cinHit) {
    return {
      gate: 'hr',
      reason: `weak_cin:${weakHits[0]}`.slice(0, 200),
      matchedTerms: weakHits,
      hasCinPattern: true,
      extractedChars,
    };
  }

  // Fail closed when the PDF uses encryption, CID/Identity-H subset fonts, or image-only pages.
  if (pdfFailReason) {
    return {
      gate: 'unknown',
      reason: pdfFailReason,
      matchedTerms: weakHits,
      hasCinPattern: cinHit,
      extractedChars,
    };
  }

  // Fail closed when extracted text does not pass real plausibility checks.
  if (!isPlausibleText(extracted)) {
    return {
      gate: 'unknown',
      reason: extractedChars === 0 ? 'no_readable_text' : 'implausible_text',
      matchedTerms: weakHits,
      hasCinPattern: cinHit,
      extractedChars,
    };
  }

  // Fail closed when extracted text lacks >= 3 distinct common FR/AR/EN words (catches symbolic glyph-id fonts).
  if (!hasRecognisedCommonWords(extracted)) {
    return {
      gate: 'unknown',
      reason: 'unrecognised_text',
      matchedTerms: weakHits,
      hasCinPattern: cinHit,
      extractedChars,
    };
  }

  return {
    gate: 'clear',
    reason: 'clear',
    matchedTerms: weakHits,
    hasCinPattern: cinHit,
    extractedChars,
  };
}

/**
 * Evaluates a multi-page inbox item (1..10 pages, e.g. member upload).
 * - Any page (or shared note/filename/typeTile) hitting 'hr' -> 'hr'.
 * - Otherwise, if any page fails closed ('unknown') or pages is empty -> 'unknown'.
 * - Only returns 'clear' when EVERY page passes plausibility with zero HR hits.
 */
export async function evaluateHrGatePages(input: HrGatePagesInput): Promise<HrGateOutcome> {
  if (input.typeTile === 'document_rh') {
    return { gate: 'hr', reason: 'tile:document_rh', matchedTerms: ['document_rh'], hasCinPattern: false, extractedChars: 0 };
  }
  if (input.pages.length === 0) {
    return { gate: 'unknown', reason: 'no_readable_text', matchedTerms: [], hasCinPattern: false, extractedChars: 0 };
  }

  let firstUnknown: HrGateOutcome | null = null;
  let totalChars = 0;
  const allWeak = new Set<string>();
  let anyCin = false;

  for (const page of input.pages) {
    const out = await evaluateHrGate({
      typeTile: input.typeTile,
      filename: page.filename ?? input.filename,
      note: input.note,
      mime: page.mime,
      bytes: page.bytes,
      terms: input.terms,
      localOcr: input.localOcr,
    });
    totalChars += out.extractedChars;
    for (const w of out.matchedTerms) allWeak.add(w);
    if (out.hasCinPattern) anyCin = true;
    if (out.gate === 'hr') return out;
    if (out.gate === 'unknown' && !firstUnknown) firstUnknown = out;
  }

  // Cross-page weak-hit / weak+CIN check (e.g. page 1 has CNSS, page 2 has CIMR or CIN)
  const weakList = [...allWeak];
  if (weakList.length >= 2) {
    return {
      gate: 'hr',
      reason: `weak_multi:${weakList.slice(0, 3).join(',')}`.slice(0, 200),
      matchedTerms: weakList,
      hasCinPattern: anyCin,
      extractedChars: totalChars,
    };
  }
  if (weakList.length >= 1 && anyCin) {
    return {
      gate: 'hr',
      reason: `weak_cin:${weakList[0]}`.slice(0, 200),
      matchedTerms: weakList,
      hasCinPattern: true,
      extractedChars: totalChars,
    };
  }

  if (firstUnknown) return firstUnknown;

  return {
    gate: 'clear',
    reason: 'clear',
    matchedTerms: weakList,
    hasCinPattern: anyCin,
    extractedChars: totalChars,
  };
}
