// HTML / Brevo-template send path (after the freeze; plan: erp-data/ops/email-templates/CATALOGUE.md).
// A sender that has an HTML template says WHICH one (`name`), in which language and with which params;
// the mailer looks the Brevo template id up in the config and sends `templateId + params` to Brevo's
// /v3/smtp/email. No id configured for that template / language, a non-JSON provider, or a template that
// Brevo refuses (400 / 404): the plain-text message (always built next to it) goes out as before.
//
// Config (env MAIL_TEMPLATE_IDS, JSON, the map printed by tools/brevo-upload-templates.mjs):
//   {"recovery-code-fr": 12, "recovery-code-ar": 13, "new-tenders-digest-fr": 20, ...}
// Key = file name without .html. Lookup for (name, lang): "<name>-<lang>", then the French one
// "<name>-fr", then "<name>" (one template for both). Extra keys (templates not wired yet) are fine.
//
// Escaping: Brevo puts a param into the HTML as it is. Every string param (names, objects, buyers come
// from users or from the tender portal) is HTML-escaped HERE, before it leaves, so `A & B <x>` can never
// become markup. Numbers and booleans pass through. In an href, `&amp;` is the correct form of `&`.
import type { ProviderConfig } from '../auth/recovery-http.js';
import { oneLine, type MailLang } from './templates.js';

/** The templates wired to a sender today (security set and engagement set). */
export const TEMPLATE_NAMES = [
  'recovery-code',
  'email-confirm',
  'password-reset',
  'owner-transfer-requested',
  'owner-transferred',
  'new-tenders-digest',
  'client-payment-reminder',
] as const;
export type TemplateName = (typeof TEMPLATE_NAMES)[number];

export type TemplateParam = string | number | boolean | TemplateParam[] | { [k: string]: TemplateParam };

export interface MailTemplate {
  name: TemplateName;
  lang: MailLang;
  /** Values of the template's `{{ params.NAME }}` (UPPERCASE names). Strings are escaped when sent. */
  params: Record<string, TemplateParam>;
}

/** "<template>-<lang>" (or "<template>") -> Brevo template id. */
export type TemplateIds = Readonly<Record<string, number>>;

const ID_KEY = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** MAIL_TEMPLATE_IDS -> the map; empty = none. Throws the NAME of the variable, never its value. */
export function parseTemplateIds(raw: string | undefined): TemplateIds {
  const s = (raw ?? '').trim();
  if (s === '') return {};
  let v: unknown;
  try {
    v = JSON.parse(s);
  } catch {
    throw new Error('MAIL_TEMPLATE_IDS');
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('MAIL_TEMPLATE_IDS');
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(v)) {
    if (!ID_KEY.test(k) || typeof n !== 'number' || !Number.isInteger(n) || n < 1) throw new Error('MAIL_TEMPLATE_IDS');
    out[k] = n;
  }
  return out;
}

/** The Brevo template for this message: the recipient's language, else French, else the bare name. */
export function templateIdFor(ids: TemplateIds | undefined, name: string, lang: MailLang): number | undefined {
  if (!ids) return undefined;
  for (const key of [`${name}-${lang}`, `${name}-fr`, name]) {
    if (Object.hasOwn(ids, key)) return ids[key];
  }
  return undefined;
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESC[c]!);
}

/** Every string inside the params (any depth) escaped; numbers and booleans untouched. */
export function escapeParam(v: TemplateParam): TemplateParam {
  if (typeof v === 'string') return escapeHtml(v);
  if (Array.isArray(v)) return v.map(escapeParam);
  if (typeof v === 'object' && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, escapeParam(x)]));
  return v;
}

/** Brevo runs its template engine on the subject too: no `{{ }}` / `{% %}` from a name may reach it. */
export function noTags(s: string): string {
  return s.replace(/\{\{|\}\}|\{%|%\}/g, '');
}

/** Name of the template and the status only (no code, address or param): the HTML path is down, plain text went out. */
export function reportTemplateRefused(name: string, status: number): void {
  console.warn(`mail_template_refused:${status}:${name}`);
}

export interface TemplateMessage {
  to: string;
  subject: string;
  template: MailTemplate;
  fromName?: string;
  replyTo?: string;
}

/**
 * The JSON object for Brevo (templateId + escaped params), or null when this message has no template path:
 * no id configured for it, or a provider that is not a JSON one. The subject is sent too (the code sets it:
 * company name, level, ...). `sender` is left out when no sender address is configured (the template's own
 * sender is used then). Headers and attachments are added by the caller.
 */
export function buildTemplateObject(p: ProviderConfig, m: TemplateMessage): Record<string, unknown> | null {
  if (p.format !== 'json') return null;
  const templateId = templateIdFor(p.templates, m.template.name, m.template.lang);
  if (templateId === undefined) return null;
  const replyTo = m.replyTo ? oneLine(m.replyTo) : p.from;
  return {
    ...(p.from ? { sender: { name: noTags(oneLine(m.fromName ?? 'Mosaid')) || 'Mosaid', email: p.from } } : {}),
    ...(replyTo ? { replyTo: { email: replyTo } } : {}),
    to: [{ email: oneLine(m.to) }],
    subject: noTags(oneLine(m.subject)),
    templateId,
    params: escapeParam(m.template.params),
  };
}

/** Brevo refused the template itself (unknown / inactive id, bad params): worth one plain-text try. */
export function templateRefused(status: number): boolean {
  return status === 400 || status === 404;
}
