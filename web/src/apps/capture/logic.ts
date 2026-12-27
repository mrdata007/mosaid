// Pure helpers for Capture Slice 1B: validation, digit normalization, formatting, file checks, canvas resize.
import { GROUP, isolated } from '../../i18n/format';
import { LOW_CONFIDENCE_THRESHOLD, normalizeWesternDigits, type CaptureMode } from './ops';

export { LOW_CONFIDENCE_THRESHOLD, normalizeWesternDigits };

export const MAX_CAPTURE_FILES = 10;
export const MAX_CAPTURE_BYTES = 5 * 1024 * 1024;
export const CAPTURE_ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf';
const ALLOWED_EXACT_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
const RESIZABLE_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const HEIC_MIMES = new Set(['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence']);

export const CAPTURE_MODES: readonly CaptureMode[] = ['invoice', 'receipt', 'handwritten', 'stock_photo'];

export type CaptureFileProblem = 'too_large' | 'invalid_file' | 'heic_unsupported';

function inferMime(file: { type: string; name?: string }): string {
  const mime = (file.type || '').toLowerCase();
  if (mime) return mime;
  const name = (file.name ?? '').toLowerCase();
  if (/\.(jpe?g)$/.test(name)) return 'image/jpeg';
  if (name.endsWith('.png')) return 'image/png';
  if (name.endsWith('.webp')) return 'image/webp';
  if (name.endsWith('.pdf')) return 'application/pdf';
  if (/\.(heic|heif)$/.test(name)) return 'image/heic';
  return '';
}

export function isHeicFile(file: { type: string; name?: string }): boolean {
  const mime = (file.type || '').toLowerCase();
  if (HEIC_MIMES.has(mime)) return true;
  return /\.(heic|heif)$/i.test(file.name ?? '');
}

export function isResizableImage(file: { type: string; name?: string }): boolean {
  return RESIZABLE_IMAGE_MIMES.has(inferMime(file));
}

export function checkCaptureFile(file: { type: string; size: number; name?: string }): CaptureFileProblem | null {
  if (isHeicFile(file)) return 'heic_unsupported';
  const mime = inferMime(file);
  if (!ALLOWED_EXACT_MIMES.has(mime)) return 'invalid_file';
  if (file.size > MAX_CAPTURE_BYTES) return 'too_large';
  return null;
}

/**
 * Checks whether a selected file can be accepted directly or shrunk client-side.
 * Oversized JPEG/PNG/WebP photos are allowed here so `prepareCaptureFile` can resize them.
 */
export function checkCaptureFileBeforeResize(file: { type: string; size: number; name?: string }): CaptureFileProblem | null {
  const problem = checkCaptureFile(file);
  if (problem === 'too_large' && isResizableImage(file)) return null;
  return problem;
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), mime, quality));
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('invalid_file'));
    };
    img.src = url;
  });
}

/**
 * Returns the original file when <= 5 MB.
 * For oversized JPEG/PNG/WebP photos, shrinks dimensions and re-encodes to JPEG on a client canvas.
 * Throws `{ code: 'too_large' }` if resizing still leaves the file > 5 MB or is unavailable.
 */
export async function prepareCaptureFile(file: File): Promise<File> {
  const pre = checkCaptureFile(file);
  if (pre === null) return file;
  if (pre !== 'too_large' || !isResizableImage(file)) {
    throw { code: pre };
  }
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw { code: 'too_large' };
  }
  const img = await loadImage(file);
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) throw { code: 'too_large' };

  const maxDims = [2400, 1800, 1400, 1024];
  const qualities = [0.85, 0.72, 0.6];
  const baseName = file.name.replace(/\.[^.]+$/, '') || 'capture';

  for (const maxDim of maxDims) {
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(srcW * scale));
    canvas.height = Math.max(1, Math.round(srcH * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw { code: 'too_large' };
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    for (const quality of qualities) {
      const blob = await canvasToBlob(canvas, 'image/jpeg', quality);
      if (blob && blob.size <= MAX_CAPTURE_BYTES) {
        return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified });
      }
    }
  }
  throw { code: 'too_large' };
}

export function isLowConfidence(confidence: number | undefined | null): boolean {
  return typeof confidence === 'number' && confidence < LOW_CONFIDENCE_THRESHOLD;
}

/** Parse a user-entered DH amount (accepting Western or Arabic digits, comma or dot decimal) into integer centimes. */
export function parseDhToCentimes(raw: string): number | null {
  const normalized = normalizeWesternDigits(raw).replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  if (normalized === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const [wholePart, fracPart = ''] = normalized.split('.');
  const value = Number(wholePart) * 100 + Number(fracPart.padEnd(2, '0'));
  if (!Number.isSafeInteger(value) || value < 0) return null;
  return value;
}

/**
 * Parse an optional DH amount:
 * - empty string -> `undefined` (omit from payload, never coerce to 0)
 * - valid number -> non-negative integer centimes
 * - invalid string -> `null`
 */
export function parseOptionalDhToCentimes(raw: string): number | null | undefined {
  const normalized = normalizeWesternDigits(raw).replace(/[\s\u00a0\u202f]/g, '');
  if (normalized === '') return undefined;
  return parseDhToCentimes(raw);
}

/** Format integer centimes as plain editable DH decimal using Western digits (e.g. "650,00"). */
export function centimesToEditable(centimes: number): string {
  const safe = Number.isSafeInteger(centimes) && centimes >= 0 ? centimes : 0;
  const whole = Math.floor(safe / 100);
  const frac = String(safe % 100).padStart(2, '0');
  return `${whole},${frac}`;
}

/** Format integer centimes with thousands grouping and Western digits (e.g. "14 400,00 DH"). */
export function formatCaptureMoney(centimes: number): string {
  const safe = Number.isSafeInteger(centimes) && centimes >= 0 ? centimes : 0;
  const whole = String(Math.floor(safe / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, GROUP);
  const frac = String(safe % 100).padStart(2, '0');
  return isolated(`${whole},${frac}${GROUP}DH`);
}

/** Parse a non-negative integer from user input (normalizing Arabic-Indic digits). Empty returns null. */
export function parseNonNegInt(raw: string): number | null {
  const normalized = normalizeWesternDigits(raw).replace(/[\s\u00a0\u202f]/g, '');
  if (normalized === '') return null;
  if (!/^\d+$/.test(normalized)) return null;
  const n = Number(normalized);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** Parse an optional non-negative decimal quantity. Empty returns undefined, invalid returns null. */
export function parseOptionalQty(raw: string): number | null | undefined {
  const normalized = normalizeWesternDigits(raw).replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  if (normalized === '') return undefined;
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const n = Number(normalized);
  return Number.isFinite(n) && n >= 0 && n <= 1_000_000_000 ? n : null;
}

/** Parse an optional VAT rate percentage (e.g. "10" or "20") into integer basis points (0..10000). */
export function parseOptionalVatPercentToBp(raw: string): number | null | undefined {
  const normalized = normalizeWesternDigits(raw).replace(/[\s\u00a0\u202f]/g, '').replace('%', '').replace(',', '.');
  if (normalized === '') return undefined;
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const pct = Number(normalized);
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) return null;
  return Math.round(pct * 100);
}

/** Normalize an optional range so 0 <= min <= estimate <= max is valid before submit. */
export function isValidStockRange(min: number, estimate: number, max: number): boolean {
  return (
    Number.isInteger(min) &&
    Number.isInteger(estimate) &&
    Number.isInteger(max) &&
    min >= 0 &&
    min <= estimate &&
    estimate <= max
  );
}

/** Format a date ISO string (YYYY-MM-DD...) in Western digits DD/MM/YYYY for display. */
export function formatWesternDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(normalizeWesternDigits(iso));
  if (!m) return normalizeWesternDigits(iso);
  return `${m[3]}/${m[2]}/${m[1]}`;
}

/** Map known French/English unit tokens to a translated display label (e.g. "cartons" -> "صناديق" in AR). */
export function localizeStockUnit(
  unit: string,
  t: (key: 'review.stock.units.cartons' | 'review.stock.units.seaux' | 'review.stock.defaultUnit') => string,
): string {
  const clean = normalizeWesternDigits(unit).trim();
  if (!clean) return t('review.stock.defaultUnit');
  const lower = clean.toLowerCase();
  if (lower === 'carton' || lower === 'cartons') return t('review.stock.units.cartons');
  if (lower === 'seau' || lower === 'seaux') return t('review.stock.units.seaux');
  return clean;
}

/** Extract a safe, user-facing error code from an API failure. */
export function captureErrorKey(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = String((err as { code: unknown }).code);
    switch (code) {
      case 'capture_off':
        return 'errors.captureOff';
      case 'quota_exceeded':
        return 'errors.quotaExceeded';
      case 'already_decided':
        return 'errors.alreadyDecided';
      case 'not_ready':
        return 'errors.notReady';
      case 'invalid_amount':
        return 'errors.invalidAmount';
      case 'invalid_input':
        return 'errors.invalidInput';
      case 'forbidden':
        return 'errors.forbidden';
      case 'forbidden_role':
        return 'errors.forbiddenRole';
      case 'network':
        return 'errors.network';
      case 'heic_unsupported':
        return 'errors.heicUnsupported';
      case 'invalid_file':
        return 'errors.invalidFile';
      case 'too_large':
        return 'errors.tooLarge';
      default:
        return 'errors.generic';
    }
  }
  return 'errors.generic';
}
