// The lifecycle e-mails straight to Brevo (2026-12-18), without n8n. Since 2026-12-16 the n8n cloud account was out of
// runs and every lifecycle e-mail posted to it (above all `signup_verify`, the confirmation of the public sign-up) got
// HTTP 500: the mail path must not depend on a metered third service. This file does what the n8n workflow
// « Mosaid 10 - Lifecycle e-mails » did: event -> Brevo template id -> POST /v3/smtp/email { to, templateId, params }.
//
// Settings: the API's own Brevo settings, the same names and values as the activation mails (RECOVERY_EMAIL_URL / _KEY /
// _AUTH / _FORMAT=json, recovery-http.ts providerFromEnv). Present = direct; absent = the n8n path, unchanged.
//   LIFECYCLE_MAIL_VIA=n8n   forces the n8n path even when the Brevo settings are present (the off switch, no secret).
// Template ids: LIFECYCLE_TEMPLATE_IDS below (the ids the n8n workflow used). MAIL_TEMPLATE_IDS may override one, the
// brevo.ts way: key "lifecycle-<event with dashes>-<lang>", e.g. "lifecycle-signup-verify-fr".
// Language: every automatic e-mail goes out in French whatever the app language (decision 2026-12-14): ALWAYS_FRENCH.
// The sender of the e-mail is the template's own (as with n8n). Errors carry codes only, never an address, a param or the key.
import { authHeaderValue, providerFromEnv, type Fetcher, type ProviderConfig } from '../auth/recovery-http.js';
import { oneLine } from '../auth/activation-mail.js';
import { escapeHtml, noTags, templateIdFor } from './brevo.js';

/** 2026-12-14: every automatic e-mail in French. Set to false to send the Arabic templates again. */
export const ALWAYS_FRENCH = true;

/** Event -> Brevo template ids (the n8n workflow's map). inactive_7d and owner_weekly_summary are not queued by the app today. */
export const LIFECYCLE_TEMPLATE_IDS: Readonly<Record<string, Readonly<{ fr: number; ar: number }>>> = {
  welcome_first_login: { fr: 56, ar: 55 },
  trial_started: { fr: 46, ar: 45 },
  trial_lock_7d: { fr: 52, ar: 51 },
  team_invite: { fr: 44, ar: 43 },
  payment_received: { fr: 32, ar: 31 },
  plan_changed: { fr: 36, ar: 35 },
  plan_chosen_transfer: { fr: 38, ar: 37 },
  inactive_7d: { fr: 16, ar: 15 },
  owner_weekly_summary: { fr: 26, ar: 25 },
  new_device_login: { fr: 18, ar: 17 },
  pin_locked: { fr: 34, ar: 33 },
  signup_verify: { fr: 58, ar: 57 },
};

export const isDirectEvent = (event: string): boolean => Object.hasOwn(LIFECYCLE_TEMPLATE_IDS, event);

/**
 * The direct settings, or null (= the n8n path): LIFECYCLE_MAIL_VIA=n8n, no RECOVERY_EMAIL_URL / _KEY, or a non-JSON
 * provider. A bad setting is reported by NAME in `invalid` (never its value) and also means null: the n8n path keeps working.
 */
export function directConfigFromEnv(env: Record<string, string | undefined>): { provider: ProviderConfig | null; invalid?: string } {
  if ((env.LIFECYCLE_MAIL_VIA ?? '').trim().toLowerCase() === 'n8n') return { provider: null };
  try {
    const p = providerFromEnv('RECOVERY_EMAIL', env, false);
    if (p === null) return { provider: null };
    if (p.format !== 'json') return { provider: null, invalid: 'RECOVERY_EMAIL_FORMAT' };
    return { provider: p };
  } catch (e) {
    return { provider: null, invalid: e instanceof Error ? e.message : 'RECOVERY_EMAIL' };
  }
}

// One address, no spaces, no brackets / quotes / commas, a dotted domain with a 2+ letter end. Like the workflow: a
// malformed address is a permanent failure.
const EMAIL = /^[^\s@<>()[\]",;:\\]+@[^\s@<>()[\]",;:\\]+\.[A-Za-z]{2,}$/;
export const validEmail = (s: string): boolean => s.length >= 6 && s.length <= 254 && EMAIL.test(s) && !s.includes('..');

export interface DirectRow {
  event: string;
  recipient: string;
  recipient_name: string;
  lang: string;
  params: Record<string, unknown>;
}

const param = (v: unknown): string | number | boolean | null => {
  if (typeof v === 'string') return noTags(escapeHtml(oneLine(v, 1000)));
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  return null;
};

/** The Brevo body for a row, or an error code (permanent): bad_email, no_template. Exported for the tests. */
export function brevoBodyFor(p: Pick<ProviderConfig, 'templates'>, row: DirectRow): { body: Record<string, unknown> } | { error: string } {
  const email = row.recipient.trim();
  if (!validEmail(email)) return { error: 'bad_email' };
  const ids = LIFECYCLE_TEMPLATE_IDS[row.event];
  if (!ids) return { error: 'no_template' };
  const lang: 'fr' | 'ar' = ALWAYS_FRENCH || row.lang !== 'ar' ? 'fr' : 'ar';
  const templateId = templateIdFor(p.templates, `lifecycle-${row.event.replaceAll('_', '-')}`, lang) ?? ids[lang];
  const params: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(row.params ?? {})) {
    const x = param(v);
    if (x !== null) params[k] = x;
  }
  if (ALWAYS_FRENCH && Object.hasOwn(params, 'LANG')) params.LANG = 'fr';
  const name = oneLine(row.recipient_name ?? '', 80);
  return { body: { to: [name ? { email, name } : { email }], templateId, params } };
}

export type DirectResult = { ok: true } | { ok: false; retry: boolean; error: string };

/** One POST to Brevo. Never throws. 2xx done; 408 / 429 / 5xx / no answer retried; other 4xx failed at once (brevo_<n>). */
export async function sendDirect(p: ProviderConfig, row: DirectRow, fetcher: Fetcher = (u, i) => fetch(u, { ...i, redirect: 'error' })): Promise<DirectResult> {
  const b = brevoBodyFor(p, row);
  if ('error' in b) return { ok: false, retry: false, error: b.error };
  try {
    const res = await fetcher(p.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', [p.authHeader]: authHeaderValue(p.authValue, p.key) },
      body: JSON.stringify(b.body),
      signal: AbortSignal.timeout(10_000),
    });
    await res.body?.cancel().catch(() => undefined);
    if (res.ok) return { ok: true };
    return { ok: false, retry: res.status === 408 || res.status === 429 || res.status >= 500, error: `brevo_${res.status}` };
  } catch {
    return { ok: false, retry: true, error: 'network' };
  }
}
