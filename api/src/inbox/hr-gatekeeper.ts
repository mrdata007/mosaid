// W5-5b (1222): Server-side RH keyword gatekeeper (NO AI model, zero npm packages).
// Runs BEFORE any model sees a document:
//   1. Type tile: 'document_rh' -> immediate 'hr'.
//   2. Metadata: filename + note (+ email subject/body if supplied).
//   3. Locally extracted text from the file bytes:
//      - PDF: zero-dep text layer extractor (literal & hex strings, UTF-16BE for Arabic, FlateDecode via node:zlib).
//      - Images (JPEG/PNG/WebP): optional local OCR hook (e.g. host Tesseract; NEVER an external AI API).
//   4. Two-level keyword rule (from public.inbox_hr_terms, FR + AR):
//      - 1 strong hit -> 'hr'
//      - >= 2 distinct weak hits -> 'hr'
//      - >= 1 weak hit + Moroccan CIN pattern -> 'hr'
//      - Single weak hit alone (e.g. supplier invoice with "CNSS" footer) -> stays 'clear'
//   5. Fail closed: if no HR hit AND the document bytes yield no readable text (< 8 alphanumeric/Arabic chars)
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
  // If UTF-16BE BOM is present inside a literal string (common for Arabic metadata/text), decode UTF-16BE.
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

/** Decodes a PDF hex string `<...>` (UTF-16BE with BOM, UTF-8, or Latin-1). */
function decodePdfHex(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  if (clean.length < 2 || !/^[0-9a-fA-F]+$/.test(clean)) return '';
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const buf = Buffer.from(padded, 'hex');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return decodeUtf16Be(buf.subarray(2));
  }
  // Check for UTF-16BE without BOM (alternating 0x06 Arabic high bytes or 0x00 Latin high bytes)
  if (buf.length >= 4 && buf.length % 2 === 0) {
    let utf16Like = 0;
    for (let i = 0; i < buf.length; i += 2) {
      if (buf[i] === 0x00 || buf[i] === 0x06) utf16Like++;
    }
    if (utf16Like >= buf.length / 4) return decodeUtf16Be(buf);
  }
  return buf.toString('utf8');
}

/** Extracts text tokens from a decoded PDF content stream (BT ... ET text operators). */
function extractFromPdfContent(content: string): string {
  const parts: string[] = [];
  // Match literal strings (...) respecting escaped parentheses, and hex strings <...>
  let i = 0;
  while (i < content.length) {
    const c = content[i]!;
    if (c === '(') {
      let depth = 1;
      let buf = '';
      i++;
      while (i < content.length && depth > 0) {
        const ch = content[i]!;
        if (ch === '\\' && i + 1 < content.length) {
          buf += ch + content[i + 1]!;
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
      const decoded = decodePdfLiteral(buf).trim();
      if (decoded) parts.push(decoded);
      continue;
    }
    if (c === '<' && content[i + 1] !== '<') {
      const end = content.indexOf('>', i + 1);
      if (end !== -1 && end - i <= 4096) {
        const decoded = decodePdfHex(content.slice(i + 1, end)).trim();
        if (decoded) parts.push(decoded);
        i = end + 1;
        continue;
      }
    }
    i++;
  }
  return parts.join(' ');
}

/**
 * Zero-dependency local PDF text-layer extractor.
 * Parses uncompressed and FlateDecode streams, plus UTF-8/UTF-16 PDF strings inside BT..ET blocks.
 * Bounded to prevent zip-bomb / CPU abuse (max 2 MiB inflated per stream, 8 MiB total).
 */
export function extractPdfTextLayer(bytes: Buffer): string {
  const MAX_INFLATED_TOTAL = 8 * 1024 * 1024;
  const MAX_STREAM_OUT = 2 * 1024 * 1024;
  const latin = bytes.toString('latin1');
  const pieces: string[] = [];
  let totalOut = 0;

  // Walk stream ... endstream blocks
  const streamRe = /stream\r?\n/g;
  let match: RegExpExecArray | null;
  while ((match = streamRe.exec(latin)) !== null && totalOut < MAX_INFLATED_TOTAL) {
    const start = match.index + match[0].length;
    const end = latin.indexOf('endstream', start);
    if (end === -1) break;
    const headerSlice = latin.slice(Math.max(0, match.index - 256), match.index);
    const isFlate = /\/FlateDecode\b/.test(headerSlice);
    const isImage = /\/Subtype\s*\/Image\b/.test(headerSlice);
    if (!isImage) {
      let rawStream = bytes.subarray(start, end);
      // Trim trailing CR/LF before endstream
      while (rawStream.length > 0 && (rawStream[rawStream.length - 1] === 0x0a || rawStream[rawStream.length - 1] === 0x0d)) {
        rawStream = rawStream.subarray(0, rawStream.length - 1);
      }
      let decodedStr: string | null = null;
      if (isFlate) {
        try {
          const inflated = inflateSync(rawStream, { maxOutputLength: MAX_STREAM_OUT });
          totalOut += inflated.length;
          decodedStr = inflated.toString('latin1');
        } catch {
          decodedStr = null;
        }
      } else {
        totalOut += rawStream.length;
        decodedStr = rawStream.toString('latin1');
      }
      if (decodedStr && (decodedStr.includes('Tj') || decodedStr.includes('TJ') || decodedStr.includes('BT') || decodedStr.includes('\''))) {
        const text = extractFromPdfContent(decodedStr);
        if (text) pieces.push(text);
      }
    }
    streamRe.lastIndex = end + 9;
  }

  // Fallback for minimalist synthetic PDFs where text operators appear outside stream blocks or directly in UTF-8
  if (pieces.length === 0) {
    const btRe = /BT([\s\S]*?)ET/g;
    for (const m of latin.matchAll(btRe)) {
      const text = extractFromPdfContent(m[1]!);
      if (text) pieces.push(text);
    }
  }

  // Also check if UTF-8 Arabic text was embedded directly in literal strings (latin1 -> utf8 repair for non-ASCII)
  const joined = pieces.join('\n').trim();
  if (joined && /[\u00c0-\u00ff]{2,}/.test(joined)) {
    try {
      const asUtf8 = Buffer.from(joined, 'latin1').toString('utf8');
      if (!asUtf8.includes('\uFFFD')) return asUtf8;
    } catch {
      // keep joined
    }
  }
  return joined;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesTerm(corpusFr: string, corpusAr: string, term: HrTerm): boolean {
  if (term.lang === 'fr') {
    const norm = normalizeFrench(term.term);
    if (!norm) return false;
    const re = new RegExp(`(?:^| )${escapeRegExp(norm)}(?:$| )`);
    return re.test(corpusFr);
  }
  const norm = normalizeArabic(term.term);
  if (!norm) return false;
  const re = new RegExp(`(?:^| )${escapeRegExp(norm)}(?:$| )`);
  return re.test(corpusAr);
}

/** Counts readable alphanumeric / Arabic characters extracted from the file bytes themselves. */
function readableCharCount(text: string): number {
  const m = text.match(/[A-Za-z0-9\u0600-\u06FF]/g);
  return m ? m.length : 0;
}

/**
 * Evaluates the RH keyword gatekeeper locally (NO AI model call).
 * - typeTile === 'document_rh' -> 'hr'
 * - 1 strong term hit (in filename, note, or extracted text) -> 'hr'
 * - >= 2 distinct weak hits OR (>= 1 weak hit AND Moroccan CIN pattern) -> 'hr'
 * - No HR hit AND document bytes yield < 8 readable chars -> 'unknown' (fail closed)
 * - Otherwise -> 'clear'
 */
export async function evaluateHrGate(input: HrGateInput): Promise<HrGateOutcome> {
  if (input.typeTile === 'document_rh') {
    return { gate: 'hr', reason: 'tile:document_rh', matchedTerms: ['document_rh'], hasCinPattern: false, extractedChars: 0 };
  }

  let extracted = '';
  if (input.mime === 'application/pdf') {
    extracted = extractPdfTextLayer(input.bytes);
  } else if (input.localOcr) {
    extracted = (await input.localOcr(input.bytes, input.mime).catch(() => null)) ?? '';
  }

  const extractedChars = readableCharCount(extracted);
  const fullRaw = [input.filename ?? '', input.note ?? '', extracted].filter(Boolean).join('\n');
  const corpusFr = normalizeFrench(fullRaw);
  const corpusAr = normalizeArabic(fullRaw);
  const terms = input.terms && input.terms.length > 0 ? input.terms : DEFAULT_HR_TERMS;

  const strongHits: string[] = [];
  const weakHits: string[] = [];
  for (const t of terms) {
    if (matchesTerm(corpusFr, corpusAr, t)) {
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

  // Fail closed when the file itself has no readable text layer (e.g. photo without local OCR, scanned image-only PDF).
  if (extractedChars < 8) {
    return {
      gate: 'unknown',
      reason: 'no_readable_text',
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
