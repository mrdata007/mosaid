// Owner recovery codes over HTTP (0157): one SMS provider and one e-mail provider, chosen by the
// environment only (e-mail alone is allowed: SMS / Twilio is optional, for later). Each is "POST a JSON body to an HTTPS URL with a key in a header", which is how
// the usual SMS / e-mail APIs work; what differs between providers (URL, header, body shape) is
// configuration, not code:
//   RECOVERY_SMS_URL     https://… (empty = no SMS provider)
//   RECOVERY_SMS_KEY     the API key (never logged, never in git)
//   RECOVERY_SMS_AUTH    header line, default "Authorization: Bearer {{key}}"
//   RECOVERY_SMS_BODY    JSON template, default {"to":"{{to}}","text":"{{text}}"}
//   RECOVERY_EMAIL_URL / _KEY / _AUTH  same for e-mail
//   RECOVERY_EMAIL_BODY  default {"to":"{{to}}","subject":"{{subject}}","text":"{{text}}"}
//   RECOVERY_EMAIL_FROM  sender address, as {{from}} in the template (optional)
//   RECOVERY_SMS_FROM    sender number / name, as {{from}} (optional)
//   RECOVERY_*_FORMAT    json (default) or form (application/x-www-form-urlencoded, e.g. Twilio)
// Placeholders: {{to}} {{text}} {{subject}} {{from}} {{key}} in the body, and {{fromName}} {{replyTo}}
// (automatic e-mails, api/src/mail/mailer.ts; default 'Mosaid' and {{from}}); each value is JSON-escaped
// (json) or URL-encoded (form) where it goes, so a value can never break the body or add a field.
// In the header line: {{key}} (the key as is) or {{key64}} (base64 of the key: HTTP Basic with a key
// written "user:password", e.g. Twilio's "AccountSid:AuthToken"). The template is checked at start.
// Presets for Twilio (SMS) and Brevo (e-mail): deploy/mosaid.env.example. 2xx = sent; anything else, or 10 s without an answer, is a failure (the
// route logs recovery_send_failed:<channel>; the code, the address and the key are never logged).
import type { RecoveryMessage, RecoverySender } from './recovery.js';

export type Channel = 'sms' | 'email';

export interface ProviderConfig {
  url: string;
  key: string;
  /** Header name and value template ("{{key}}"). */
  authHeader: string;
  authValue: string;
  body: string;
  from: string;
  format: 'json' | 'form';
}

export interface RecoveryProviders {
  sms: ProviderConfig | null;
  email: ProviderConfig | null;
}

export const DEFAULT_SMS_BODY = '{"to":"{{to}}","text":"{{text}}"}';
export const DEFAULT_EMAIL_BODY = '{"to":"{{to}}","subject":"{{subject}}","text":"{{text}}"}';
export const DEFAULT_AUTH = 'Authorization: Bearer {{key}}';

export const RECOVERY_SUBJECT = 'Mosaid : code de récupération';
export const recoveryText = (code: string) =>
  `Mosaid : votre code de récupération est ${code}. Il expire dans 10 minutes. Ne le donnez à personne.`;

const PLACEHOLDER = /\{\{(to|text|subject|from|key|fromName|replyTo)\}\}/g;

/** Values of a template. fromName / replyTo (automatic e-mails, 2026-11-20) default to 'Mosaid' / from. */
export type FillValues = Record<'to' | 'text' | 'subject' | 'from' | 'key', string> & Partial<Record<'fromName' | 'replyTo', string>>;

/** The template with every placeholder replaced by its JSON-escaped (json) or URL-encoded (form) value. */
export function fill(template: string, v: FillValues, format: 'json' | 'form' = 'json'): string {
  const all: Record<string, string> = { ...v, fromName: v.fromName ?? 'Mosaid', replyTo: v.replyTo ?? v.from };
  return template.replace(PLACEHOLDER, (_m, name: string) => (format === 'form' ? encodeURIComponent(all[name]!) : JSON.stringify(all[name]).slice(1, -1)));
}

/** The header value: {{key}} as is, {{key64}} base64 of the key (HTTP Basic). */
export function authHeaderValue(template: string, key: string): string {
  return template.replaceAll('{{key64}}', Buffer.from(key, 'utf8').toString('base64')).replaceAll('{{key}}', key);
}

/**
 * One provider from its environment variables, or null when its URL is empty. Throws the NAME of a
 * bad variable (never a value). `allowHttp`: the dev server on loopback may point at a local stub.
 */
export function providerFromEnv(
  prefix: 'RECOVERY_SMS' | 'RECOVERY_EMAIL',
  e: Record<string, string | undefined>,
  allowHttp: boolean,
): ProviderConfig | null {
  const url = (e[`${prefix}_URL`] ?? '').trim();
  if (url === '') return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`${prefix}_URL`);
  }
  if (!(u.protocol === 'https:' || (allowHttp && u.protocol === 'http:')) || u.username !== '' || u.password !== '') throw new Error(`${prefix}_URL`);
  const key = (e[`${prefix}_KEY`] ?? '').trim();
  // No control character anywhere a value lands in a header (CR / LF would split it).
  const CTRL = /[\u0000-\u001f\u007f]/;
  if (key === '' || CTRL.test(key)) throw new Error(`${prefix}_KEY`);
  const auth = (e[`${prefix}_AUTH`] ?? '').trim() || DEFAULT_AUTH;
  const colon = auth.indexOf(':');
  const authHeader = colon > 0 ? auth.slice(0, colon).trim() : '';
  if (!/^[A-Za-z0-9-]{1,64}$/.test(authHeader)) throw new Error(`${prefix}_AUTH`);
  const authValue = auth.slice(colon + 1).trim();
  if (CTRL.test(auth)) throw new Error(`${prefix}_AUTH`);
  const formatRaw = (e[`${prefix}_FORMAT`] ?? '').trim() || 'json';
  if (formatRaw !== 'json' && formatRaw !== 'form') throw new Error(`${prefix}_FORMAT`);
  const format: 'json' | 'form' = formatRaw;
  const body = (e[`${prefix}_BODY`] ?? '').trim() || (prefix === 'RECOVERY_SMS' ? DEFAULT_SMS_BODY : DEFAULT_EMAIL_BODY);
  if (format === 'json') {
    try {
      JSON.parse(fill(body, { to: 'x', text: 'x"\\\n', subject: 'x', from: 'x', key: 'x' }));
    } catch {
      throw new Error(`${prefix}_BODY`);
    }
  } else if (!/^[A-Za-z0-9_.\-[\]]+=[^&=\s]*(&[A-Za-z0-9_.\-[\]]+=[^&=\s]*)*$/.test(body)) {
    // name=value&name=value, values only placeholders or plain text without spaces
    throw new Error(`${prefix}_BODY`);
  }
  if (!body.includes('{{to}}') || !body.includes('{{text}}')) throw new Error(`${prefix}_BODY`);
  const from = (e[`${prefix}_FROM`] ?? '').trim();
  if (CTRL.test(from)) throw new Error(`${prefix}_FROM`);
  return { url, key, authHeader, authValue, body, from, format };
}

export type Fetcher = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; body?: { cancel(): Promise<void> } | null }>;

/**
 * E-mail alone, both, or neither (config.ts; Ali 2026-11-20 "we will use email only for now"). SMS alone is
 * refused: the e-mail check, the password reset and the e-mail recovery route all need the e-mail
 * provider. With e-mail alone the recovery start refuses a phone contact (409 recovery_email_only) and the
 * web hides the SMS choice (POST /v1/web/recovery/channels). `fallback` (the dev server on loopback only)
 * answers for a channel with no provider.
 */
export function smsNeedsEmail(p: RecoveryProviders): string | null {
  if (p.sms && !p.email) return 'RECOVERY_EMAIL_URL';
  return null;
}

/** The sender of the configured providers; null when none is configured (and no fallback). */
export function httpRecoverySender(
  p: RecoveryProviders,
  fetcher: Fetcher = (u, i) => fetch(u, { ...i, redirect: 'error' }),
  fallback: RecoverySender | null = null,
): (RecoverySender & { channels: ReadonlySet<Channel> }) | null {
  const channels = new Set<Channel>();
  if (p.sms || fallback) channels.add('sms');
  if (p.email || fallback) channels.add('email');
  if (channels.size === 0) return null;
  return {
    channels,
    async send(m: RecoveryMessage) {
      const c = m.channel === 'sms' ? p.sms : p.email;
      if (!c && fallback) return fallback.send(m);
      if (!c) throw new Error(`recovery_channel_off:${m.channel}`);
      const v = { to: m.to, text: recoveryText(m.code), subject: RECOVERY_SUBJECT, from: c.from, key: c.key };
      const res = await fetcher(c.url, {
        method: 'POST',
        // The header gets the raw key (or its base64); the body gets JSON-escaped / URL-encoded values.
        headers: {
          'content-type': c.format === 'form' ? 'application/x-www-form-urlencoded' : 'application/json',
          [c.authHeader]: authHeaderValue(c.authValue, c.key),
        },
        body: fill(c.body, v, c.format),
        signal: AbortSignal.timeout(10_000),
      });
      // The answer is never read (it may echo the message): released at once.
      await res.body?.cancel().catch(() => undefined);
      if (!res.ok) throw new Error(`recovery_send_status:${res.status}`);
    },
  };
}
