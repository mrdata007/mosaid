// Pure helpers for Capture Slice 1B: validation, digit normalization, formatting, file checks.
import { LOW_CONFIDENCE_THRESHOLD, normalizeWesternDigits, type CaptureMode } from './ops';

export { LOW_CONFIDENCE_THRESHOLD, normalizeWesternDigits };

export const MAX_CAPTURE_FILES = 10;
export const MAX_CAPTURE_BYTES = 5 * 1024 * 1024;
export const CAPTURE_ACCEPT = 'image/*,application/pdf';
const ALLOWED_MIME_PREFIXES = ['image/'];
const ALLOWED_EXACT_MIMES = new Set(['application/pdf']);

export const CAPTURE_MODES: readonly CaptureMode[] = ['invoice', 'receipt', 'handwritten', 'stock_photo'];

export type CaptureFileProblem = 'too_large' | 'invalid_file';

export function checkCaptureFile(file: { type: string; size: number; name?: string }): CaptureFileProblem | null {
  if (file.size > MAX_CAPTURE_BYTES) return 'too_large';
  const mime = (file.type || '').toLowerCase();
  if (ALLOWED_EXACT_MIMES.has(mime) || ALLOWED_MIME_PREFIXES.some((p) => mime.startsWith(p))) return null;
  // Some mobile browsers leave type empty for PDFs or photos; fall back to extension.
  const name = (file.name ?? '').toLowerCase();
  if (/\.(jpe?g|png|webp|heic|heif|pdf)$/.test(name)) return null;
  return 'invalid_file';
}

export function isLowConfidence(confidence: number | undefined | null): boolean {
  return typeof confidence === 'number' && confidence < LOW_CONFIDENCE_THRESHOLD;
}

/** Parse a user-entered DH amount (accepting Western or Arabic digits, comma or dot decimal) into integer centimes. */
export function parseDhToCentimes(raw: string): number | null {
  const normalized = normalizeWesternDigits(raw).replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  if (normalized === '') return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const [wholePart, fracPart = ''] = normalized.split('.');
  const value = Number(wholePart) * 100 + Number(fracPart.padEnd(2, '0'));
  if (!Number.isSafeInteger(value) || value < 0) return null;
  return value;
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
  const whole = String(Math.floor(safe / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const frac = String(safe % 100).padStart(2, '0');
  return `${whole},${frac} DH`;
}

/** Parse a non-negative integer from user input (normalizing Arabic-Indic digits). */
export function parseNonNegInt(raw: string): number | null {
  const normalized = normalizeWesternDigits(raw).replace(/[\s\u00a0\u202f]/g, '');
  if (normalized === '') return 0;
  if (!/^\d+$/.test(normalized)) return null;
  const n = Number(normalized);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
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
      case 'forbidden':
        return 'errors.forbidden';
      case 'network':
        return 'errors.network';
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
