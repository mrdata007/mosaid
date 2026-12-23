// Small pure helpers shared by the webhook and the inbox parser: phone numbers, link codes, constant-time comparison.
import { createHash, timingSafeEqual } from 'node:crypto';
import { isPotentialVerifyCodeText } from './sales-bot.js';

const E164_RE = /^\+[1-9][0-9]{7,14}$/;
const USER_ID_RE = /^[A-Z]{2}\.[A-Za-z0-9._-]{1,140}$/;
const VERIFY_CODE_RE = /\b(MOSAID-[0-9A-Fa-f]{8})\b/i;
// "mosaid", a separator, then 4 to 12 letters / digits (accents and Arabic digits included, as isPotentialVerifyCodeText folds them)
const CODE_LIKE_RE = /(m[oòóôö]s[aàáâä][iìíîï]d[\s_-]+)[0-9a-zÀ-ÿ\u0660-\u0669\u06f0-\u06f9]{4,}/giu;
// a real code (8 hex characters, 1581) however it was typed: a colon, any dash, any space, nothing at all before it. Words
// after "Mosaid" are not hexadecimal, so a sentence is left alone.
const TYPED_CODE_RE = /(mosaid[\s:\uFF1A._\-\u00AD\u2010-\u2015\u2212\uFE58\uFE63\uFF0D\u200B-\u200F\u2060]{0,6})[0-9a-f]{8}(?![\p{L}\p{N}])/giu;
const MASK = '••••';

/** Constant-time string comparison using SHA-256 digests so lengths never leak timing. */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

/** Normalizes Meta's `from` digits to strict E.164 (`+<digits>`), or null if invalid. */
export function normalizeWaPhoneE164(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^00/, '').replace(/^\+/, '').replace(/[^0-9]/g, '');
  if (!cleaned) return null;
  const e164 = `+${cleaned}`;
  return E164_RE.test(e164) ? e164 : null;
}

/** Meta's ID of a WhatsApp user (country code, dot, letters and digits), or null if it is not one. */
export function normalizeWaUserId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim();
  return USER_ID_RE.test(v) ? v : null;
}

/** Extracts an uppercase MOSAID-XXXXXXXX proof-of-ownership code from a text message, if present. */
export function extractVerificationCode(text: string | null | undefined): string | null {
  if (!text) return null;
  const match = VERIFY_CODE_RE.exec(text.trim());
  return match && match[1] ? match[1].toUpperCase() : null;
}

/**
 * The message is a link code: the code, with at most a word or two around it ("Code : MOSAID-..."). It is never stored. A
 * code inside a real sentence is not this case: the sentence is kept, its code masked.
 */
export function isLinkCodeMessage(text: string): boolean {
  if (!VERIFY_CODE_RE.test(text)) return false;
  const around = text.replace(VERIFY_CODE_RE, '').replace(/[^\p{L}\p{N}]/gu, '');
  return around.length <= 20;
}

/** Hides a link code in any text, whatever stands between "MOSAID" and the code. */
export function hideLinkCodes(text: string): string {
  return text.replace(TYPED_CODE_RE, `$1${MASK}`);
}

/** A text that carries a link code, right or mistyped: the code part becomes ••••. masked = something was hidden. */
export function maskLinkCodes(raw: string): { text: string; masked: boolean } {
  const text = hideLinkCodes(raw);
  const suspect = (s: string): boolean => VERIFY_CODE_RE.test(s) || isPotentialVerifyCodeText(s);
  if (!suspect(text)) return { text, masked: text !== raw };
  const out = text.replace(CODE_LIKE_RE, `$1${MASK}`);
  return { text: suspect(out) ? MASK : out, masked: true };
}
