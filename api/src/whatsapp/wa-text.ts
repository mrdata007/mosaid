// Small pure helpers shared by the webhook and the inbox parser: phone numbers, link codes, constant-time comparison.
import { createHash, timingSafeEqual } from 'node:crypto';

const E164_RE = /^\+[1-9][0-9]{7,14}$/;
const USER_ID_RE = /^[A-Z]{2}\.[A-Za-z0-9._-]{1,140}$/;
const VERIFY_CODE_RE = /\b(MOSAID-[0-9A-Fa-f]{8})\b/i;
// A link code is "MOSAID-" and 8 hexadecimal characters (1581). Exactly that is always hidden. Written any other way (a colon,
// another dash, a space, nothing), only 8 hexadecimal characters that MIX digits and letters: a phone number, an amount, a
// date or a word after "Mosaid" is what the client says, and stays.
const HIDE_RE = /(mosaid-)[0-9a-f]{8}(?![0-9a-z])|(mosaid[\s:\uFF1A._\-\u00AD\u2010-\u2015\u2212\uFE58\uFE63\uFF0D\u200B-\u200F\u2060]{0,6})(?=[0-9]*[a-f])(?=[a-f]*[0-9])[0-9a-f]{8}(?![\p{L}\p{N}])/giu;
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

/** The message is a link code and nothing else: it is not stored. With any word beside it, the message is, its code hidden. */
export function isLinkCodeMessage(text: string): boolean {
  return VERIFY_CODE_RE.test(text) && !/[\p{L}\p{N}]/u.test(text.replace(VERIFY_CODE_RE, ''));
}

/** Hides the link codes of a text; every other word stays. */
export function hideLinkCodes(text: string): string {
  return text.replace(HIDE_RE, (_all, exact?: string, typed?: string) => `${exact ?? typed ?? ''}${MASK}`);
}
