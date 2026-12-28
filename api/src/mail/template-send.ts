// One Brevo template e-mail to one person (1455): the billing e-mails and the "demande reçue" e-mail of the demo form.
// Same provider settings and the same HTTP call as the activation mails (activation-mail.ts): the API's RECOVERY_EMAIL_*
// and the Brevo template ids of MAIL_TEMPLATE_IDS (key "<template>-<lang>", else the French one).
//   - NO template id for (template, language) = nothing is sent (`no_template`): these mails have no plain-text version,
//     the approved wording lives only in the Brevo templates.
//   - Every string param is HTML-escaped here and stripped of template-engine tags; names are cut to one line.
//   - The provider's answer is never read. Errors carry no address and no text:
//       mail_send_status:<n>  the provider answered and refused (4xx / 5xx): a later run may try again
//       mail_send_unknown     no answer in 10 s (network error): it may have left, never tried again
//       mail_off              no provider configured
import { authHeaderValue, type Fetcher, type ProviderConfig } from '../auth/recovery-http.js';
import { escapeHtml, noTags, templateIdFor } from './brevo.js';
import { oneLine } from '../auth/activation-mail.js';

export type MailLang = 'fr' | 'ar';

/**
 * Brevo template ids known in code (like LIFECYCLE_TEMPLATE_IDS): the two e-mails of a trial that is locked at its end (1632).
 * MAIL_TEMPLATE_IDS wins when it has the key. French only: every automatic e-mail goes out in French (2026-12-14).
 */
const BUILT_IN_IDS: Readonly<Record<string, number>> = { 'trial-off-1d': 67, 'trial-off': 68 };
const idFor = (p: ProviderConfig, template: string, lang: MailLang): number | undefined =>
  templateIdFor(p.templates, template, lang) ?? (Object.hasOwn(BUILT_IN_IDS, template) ? BUILT_IN_IDS[template] : undefined);

export interface TemplateMail {
  to: string;
  /** The person's name as stored (the provider's "to" name). */
  name: string;
  /** The Brevo template's file name without .html, e.g. 'trial-ends-7d'. */
  template: string;
  lang: MailLang;
  /** The template's `{{ params.NAME }}` values (UPPERCASE). Escaped here. */
  params: Record<string, string | number>;
}

export interface TemplateMailer {
  /** false = nothing can leave (no provider configured). */
  readonly live: boolean;
  /** Whether a Brevo template id is configured for this (template, language). */
  hasTemplate(template: string, lang: MailLang): boolean;
  send(m: TemplateMail): Promise<'sent' | 'no_template'>;
}

const param = (s: string): string => noTags(escapeHtml(oneLine(s, 300)));

/** The body Brevo's transactional endpoint takes, or null when no template id is configured. Exported for the tests. */
export function templateBody(p: ProviderConfig, replyTo: string | undefined, m: TemplateMail): Record<string, unknown> | null {
  const templateId = idFor(p, m.template, m.lang);
  if (templateId === undefined) return null;
  const from = p.from.trim();
  return {
    ...(from ? { sender: { name: 'Mosaid', email: from } } : {}),
    ...(replyTo ? { replyTo: { email: replyTo } } : {}),
    to: [{ email: m.to, name: oneLine(m.name, 80) || m.to }],
    templateId,
    params: Object.fromEntries(Object.entries(m.params).map(([k, v]) => [k, typeof v === 'string' ? param(v) : v])),
  };
}

export function httpTemplateMailer(
  p: ProviderConfig | null,
  replyTo?: string,
  fetcher: Fetcher = (u, i) => fetch(u, { ...i, redirect: 'error' }),
): TemplateMailer {
  return {
    live: p !== null,
    hasTemplate: (template, lang) => p !== null && idFor(p, template, lang) !== undefined,
    async send(m) {
      if (!p) throw new Error('mail_off');
      const body = templateBody(p, replyTo, m);
      if (body === null) return 'no_template';
      let res: Awaited<ReturnType<Fetcher>>;
      try {
        res = await fetcher(p.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [p.authHeader]: authHeaderValue(p.authValue, p.key) },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        throw new Error('mail_send_unknown');
      }
      await res.body?.cancel().catch(() => undefined);
      if (!res.ok) throw new Error(`mail_send_status:${res.status}`);
      return 'sent';
    },
  };
}

/** Tests and previews: keeps every message, never touches the network. `templates` = the template names it "has". */
export function recordingTemplateMailer(
  opts: { live?: boolean; templates?: readonly string[] } = {},
): TemplateMailer & { sent: TemplateMail[]; failWith: string | null } {
  const has = (t: string) => opts.templates === undefined || opts.templates.includes(t);
  const r = {
    live: opts.live ?? true,
    sent: [] as TemplateMail[],
    failWith: null as string | null,
    hasTemplate: (t: string) => has(t),
    send(m: TemplateMail): Promise<'sent' | 'no_template'> {
      if (!has(m.template)) return Promise.resolve('no_template');
      if (r.failWith) return Promise.reject(new Error(r.failWith));
      r.sent.push(m);
      return Promise.resolve('sent');
    },
  };
  return r;
}
