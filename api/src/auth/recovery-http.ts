// Owner recovery codes over HTTP (0157): one SMS provider and one e-mail provider, chosen by the
// environment only. Each is "POST a JSON body to an HTTPS URL with a key in a header", which is how
// the usual SMS / e-mail APIs work; what differs between providers (URL, header, body shape) is
// configuration, not code:
//   RECOVERY_SMS_URL     https://… (empty = no SMS provider)
//   RECOVERY_SMS_KEY     the API key (never logged, never in git)
//   RECOVERY_SMS_AUTH    header line, default "Authorization: Bearer {{key}}"
//   RECOVERY_SMS_BODY    JSON template, default {"to":"{{to}}","text":"{{text}}"}
//   RECOVERY_EMAIL_URL / _KEY / _AUTH  same for e-mail
//   RECOVERY_EMAIL_BODY  default {"to":"{{to}}","subject":"{{subject}}","text":"{{text}}"}
//   RECOVERY_EMAIL_FROM  sender address, as {{from}} in the template (optional)
// Placeholders: {{to}} {{text}} {{subject}} {{from}} {{key}}; each value is JSON-escaped where it
// goes, so a value can never break the JSON or add a field. The template is checked at start (it
// must give valid JSON). 2xx = sent; anything else, or 10 s without an answer, is a failure (the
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

const PLACEHOLDER = /\{\{(to|text|subject|from|key)\}\}/g;

/** The template with every placeholder replaced by its JSON-escaped value. */
export function fill(template: string, v: Record<'to' | 'text' | 'subject' | 'from' | 'key', string>): string {
  return template.replace(PLACEHOLDER, (_m, name: keyof typeof v) => JSON.stringify(v[name]).slice(1, -1));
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
  const body = (e[`${prefix}_BODY`] ?? '').trim() || (prefix === 'RECOVERY_SMS' ? DEFAULT_SMS_BODY : DEFAULT_EMAIL_BODY);
  try {
    JSON.parse(fill(body, { to: 'x', text: 'x"\\\n', subject: 'x', from: 'x', key: 'x' }));
  } catch {
    throw new Error(`${prefix}_BODY`);
  }
  if (!body.includes('{{to}}') || !body.includes('{{text}}')) throw new Error(`${prefix}_BODY`);
  const from = (e[`${prefix}_FROM`] ?? '').trim();
  if (CTRL.test(from)) throw new Error(`${prefix}_FROM`);
  return { url, key, authHeader, authValue, body, from };
}

export type Fetcher = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; body?: { cancel(): Promise<void> } | null }>;

/**
 * Both providers, or neither (config.ts): every owner starts on SMS and may switch to e-mail, so a single
 * provider would leave some owners with a route that silently sends nothing. `fallback` (the dev server
 * on loopback only) answers for a channel with no provider.
 */
export function bothOrNeither(p: RecoveryProviders): string | null {
  if (p.sms && !p.email) return 'RECOVERY_EMAIL_URL';
  if (p.email && !p.sms) return 'RECOVERY_SMS_URL';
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
        // The header gets the raw key (a header is not JSON); the body gets JSON-escaped values.
        headers: { 'content-type': 'application/json', [c.authHeader]: c.authValue.replaceAll('{{key}}', c.key) },
        body: fill(c.body, v),
        signal: AbortSignal.timeout(10_000),
      });
      // The answer is never read (it may echo the message): released at once.
      await res.body?.cancel().catch(() => undefined);
      if (!res.ok) throw new Error(`recovery_send_status:${res.status}`);
    },
  };
}
