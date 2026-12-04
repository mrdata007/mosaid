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
  if (asUtf8.includes('\uFFFD')) return '';
  return asUtf8;
}

/** Reads a PDF literal string starting just after its opening `(`; returns the raw body and the index after `)`. */
function readPdfLiteral(block: string, i: number): { raw: string; next: number } {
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
  return { raw: buf, next: i };
}

/** TJ adjustment (thousandths of an em) at or beyond which a gap inside one TJ array counts as a word space. */
const TJ_WORD_GAP = -200;

/**
 * Extracts text tokens strictly from BT ... ET text blocks inside a validated PDF content stream.
 * Fable S1 (2026-12-04): inside one TJ array the strings are concatenated with NO separator (kerning
 * splits words: `[(Bul) -28 (leti) -28 (n)] TJ` is "Bulletin"); a space is added only when the number
 * between two strings is <= -200 (a real word gap). Separate show operators stay space-separated.
 */
function extractFromPdfContent(content: string): string {
  const parts: string[] = [];
  const btRe = /\bBT\b([\s\S]*?)\bET\b/g;
  for (const bm of content.matchAll(btRe)) {
    const block = bm[1]!;
    let inArray = false;
    let arrayBuf = '';
    let gap = false;
    const flushArray = (): void => {
      const t = arrayBuf.trim();
      if (t) parts.push(t);
      arrayBuf = '';
      gap = false;
    };
    const emit = (decoded: string): void => {
      if (inArray) {
        if (gap && arrayBuf) arrayBuf += ' ';
        gap = false;
        arrayBuf += decoded;
        return;
      }
      const t = decoded.trim();
      if (t) parts.push(t);
    };
    let i = 0;
    while (i < block.length) {
      const c = block[i]!;
      if (c === '(') {
        const lit = readPdfLiteral(block, i + 1);
        i = lit.next;
        emit(decodePdfLiteral(lit.raw));
        continue;
      }
      if (c === '<' && block[i + 1] !== '<') {
        const end = block.indexOf('>', i + 1);
        if (end !== -1 && end - i <= 4096) {
          emit(decodePdfHex(block.slice(i + 1, end)));
          i = end + 1;
          continue;
        }
      }
      if (c === '[') {
        if (inArray) flushArray();
        inArray = true;
        i++;
        continue;
      }
      if (c === ']') {
        if (inArray) flushArray();
        inArray = false;
        i++;
        continue;
      }
      if (inArray && (c === '-' || c === '+' || c === '.' || (c >= '0' && c <= '9'))) {
        const m = /^[-+]?(?:\d+\.?\d*|\.\d+)/.exec(block.slice(i, i + 32));
        if (m) {
          if (Number(m[0]) <= TJ_WORD_GAP) gap = true;
          i += m[0].length;
          continue;
        }
      }
      i++;
    }
    if (inArray) flushArray();
  }
  return parts.join(' ');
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

/** Re-reads latin1-decoded text as UTF-8 when it holds accented byte pairs and decodes cleanly. */
function latin1ToUtf8IfValid(text: string): string {
  if (!text || !/[À-ÿ]{2,}/.test(text)) return text;
  const asUtf8 = Buffer.from(text, 'latin1').toString('utf8');
  return asUtf8.includes('�') ? text : asUtf8;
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
  failClosedReason:
    | 'pdf_encrypted'
    | 'pdf_objstm'
    | 'pdf_unread_stream'
    | 'pdf_cid_font'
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
    return { text: '', failClosedReason: 'pdf_encrypted', hasImageXObject: false };
  }

  let hasCidOrIdentityFont = CID_OR_IDENTITY_FONT_RE.test(latin);
  let hasImageXObject = /\/Subtype\s*\/Image\b/.test(latin);
  let hasLargeImageXObject = false;
  let hasObjStmFailed = false;
  let hasUnreadStream = false;
  let hasUnrecognisedStream = false;

  const pieces: string[] = [];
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
        try {
          const inflated = inflateSync(rawStream, { maxOutputLength: MAX_STREAM_OUT });
          totalOut += inflated.length;
          stmText = inflated.toString('latin1');
        } catch {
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
        const rawStream = streamBody(bytes, start, end, dict);

        let decodedStr: string | null = null;
        if (filterKind === 'flate') {
          try {
            const inflated = inflateSync(rawStream, { maxOutputLength: MAX_STREAM_OUT });
            totalOut += inflated.length;
            decodedStr = inflated.toString('latin1');
          } catch {
            hasUnreadStream = true;
          }
        } else {
          totalOut += rawStream.length;
          decodedStr = rawStream.toString('latin1');
        }

        if (decodedStr && /\bBT\b/.test(decodedStr) && (decodedStr.includes('Tj') || decodedStr.includes('TJ') || decodedStr.includes("'"))) {
          const text = latin1ToUtf8IfValid(extractFromPdfContent(decodedStr));
          if (text) {
            pieces.push(text);
            // Language check per stream: one readable stream that is not plausible FR/AR/EN text (e.g. a
            // glyph-id font page next to a readable invoice page) fails the whole file closed.
            if (readableCharCount(text) >= 40 && (!isPlausibleText(text) || !hasRecognisedCommonWords(text))) {
              hasUnrecognisedStream = true;
            }
          }
        }
      }
    }

    streamRe.lastIndex = end + 9;
  }

  const joined = pieces.join('\n').trim();

  if (hasEncrypted) {
    return { text: joined, failClosedReason: 'pdf_encrypted', hasImageXObject };
  }
  if (hasObjStmFailed) {
    return { text: joined, failClosedReason: 'pdf_objstm', hasImageXObject };
  }
  if (hasUnreadStream) {
    return { text: joined, failClosedReason: 'pdf_unread_stream', hasImageXObject };
  }
  if (hasCidOrIdentityFont) {
    return { text: joined, failClosedReason: 'pdf_cid_font', hasImageXObject };
  }
  if (hasLargeImageXObject) {
    return { text: joined, failClosedReason: 'pdf_scanned_page', hasImageXObject };
  }
  if (hasUnrecognisedStream) {
    return { text: joined, failClosedReason: 'unrecognised_text', hasImageXObject };
  }
  if (hasImageXObject && !isPlausibleText(joined)) {
    return { text: joined, failClosedReason: 'pdf_image_only', hasImageXObject };
  }
  return { text: joined, failClosedReason: null, hasImageXObject };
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
  let pdfFailReason: PdfInspection['failClosedReason'] = null;
  if (input.mime === 'application/pdf') {
    const pdf = inspectPdfTextLayer(input.bytes);
    extracted = pdf.text;
    pdfFailReason = pdf.failClosedReason;
  } else if (input.localOcr) {
    extracted = (await input.localOcr(input.bytes, input.mime).catch(() => null)) ?? '';
  }

  const extractedChars = readableCharCount(extracted);
  const fullRaw = [input.filename ?? '', input.note ?? '', extracted].filter(Boolean).join('\n');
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
