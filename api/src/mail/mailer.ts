// The one sender of the automatic e-mails (design 2026-11-20 §5): Ali's Brevo settings (RECOVERY_EMAIL_*,
// the same template and the same HTTP call as the owner-recovery codes; no second library, no second
// provider). The answer is never read (it may echo the message). Errors carry no address and no text:
//   mail_send_status:<n>  the provider answered and refused (4xx / 5xx): the run may retry later.
//   mail_send_unknown     no answer (network error, 10 s timeout): it may have left, never retried.
//   mail_off              no provider configured (the job previews instead of calling send).
// HTML: a message with `template` (brevo.ts) goes to Brevo as templateId + escaped params when MAIL_TEMPLATE_IDS
// has an id for it; no id, a non-JSON provider, or a template Brevo refuses (400 / 404) = the plain `text`.
// W5-3e: supports JSON `headers` (e.g. List-Unsubscribe header only) and Brevo `attachment` array
// (`[{ name, content }]` base64), with CR/LF stripped from every header/subject/name/filename.
import { authHeaderValue, fill, type Fetcher, type ProviderConfig } from '../auth/recovery-http.js';
import { buildTemplateObject, reportTemplateRefused, templateRefused } from './brevo.js';
import { oneLine } from './templates.js';
import type { Mailer, OutMail } from './types.js';

function safeAttachmentName(raw: string): string {
  const clean = oneLine(raw).replace(/[\\/:*?"<>|]/g, '_').slice(0, 120).trim();
  return clean || 'document.pdf';
}

/** Headers and attachments (sanitised) on a JSON body: the same for the text and the template message. */
function withExtras(parsed: Record<string, unknown>, m: OutMail): Record<string, unknown> {
  if (m.headers && Object.keys(m.headers).length > 0) {
    const prev = (parsed.headers && typeof parsed.headers === 'object' ? parsed.headers : {}) as Record<string, string>;
    const next: Record<string, string> = { ...prev };
    for (const [k, v] of Object.entries(m.headers)) {
      const ck = oneLine(k).replace(/[^A-Za-z0-9-]/g, '');
      const cv = oneLine(v);
      if (ck && cv) next[ck] = cv;
    }
    if (Object.keys(next).length > 0) parsed.headers = next;
  }
  if (m.attachments && m.attachments.length > 0) {
    parsed.attachment = m.attachments.map((a) => ({
      name: safeAttachmentName(a.name),
      content: a.content,
    }));
  }
  return parsed;
}

/** The Brevo template body (templateId + escaped params), or null when this message has no template path. */
function templateBody(p: ProviderConfig, m: OutMail): string | null {
  if (!m.template) return null;
  const obj = buildTemplateObject(p, {
    to: m.to,
    subject: m.subject,
    template: m.template,
    ...(m.fromName ? { fromName: m.fromName } : {}),
    ...(m.replyTo ? { replyTo: m.replyTo } : {}),
  });
  return obj ? JSON.stringify(withExtras(obj, m)) : null;
}

export function buildMailBody(p: ProviderConfig, m: OutMail, opts: { plainOnly?: boolean } = {}): string {
  if (!opts.plainOnly) {
    const t = templateBody(p, m);
    if (t) return t;
  }
  const filled = fill(
    p.body,
    {
      to: oneLine(m.to),
      subject: oneLine(m.subject),
      text: m.text,
      from: oneLine(p.from),
      key: p.key,
      ...(m.fromName ? { fromName: oneLine(m.fromName) } : {}),
      ...(m.replyTo ? { replyTo: oneLine(m.replyTo) } : {}),
    },
    p.format,
  );
  if (p.format !== 'json') return filled;
  const hasHeaders = m.headers && Object.keys(m.headers).length > 0;
  const hasAttachments = m.attachments && m.attachments.length > 0;
  if (!hasHeaders && !hasAttachments) return filled;
  return JSON.stringify(withExtras(JSON.parse(filled) as Record<string, unknown>, m));
}

export function httpMailer(p: ProviderConfig | null, fetcher: Fetcher = (u, i) => fetch(u, { ...i, redirect: 'error' })): Mailer {
  return {
    live: p !== null,
    async send(m: OutMail) {
      if (!p) throw new Error('mail_off');
      const post = async (body: string) => {
        let res: Awaited<ReturnType<Fetcher>>;
        try {
          res = await fetcher(p.url, {
            method: 'POST',
            headers: {
              'content-type': p.format === 'form' ? 'application/x-www-form-urlencoded' : 'application/json',
              [p.authHeader]: authHeaderValue(p.authValue, p.key),
            },
            body,
            signal: AbortSignal.timeout(10_000),
          });
        } catch {
          throw new Error('mail_send_unknown');
        }
        await res.body?.cancel().catch(() => undefined);
        return res;
      };
      const asTemplate = templateBody(p, m);
      if (asTemplate) {
        const res = await post(asTemplate);
        if (res.ok) return;
        // Brevo refused the template itself (unknown / inactive id): the plain text still goes out.
        if (!templateRefused(res.status)) throw new Error(`mail_send_status:${res.status}`);
        reportTemplateRefused(m.template!.name, res.status);
      }
      const res = await post(buildMailBody(p, m, { plainOnly: true }));
      if (!res.ok) throw new Error(`mail_send_status:${res.status}`);
    },
  };
}

/** Tests and previews: keeps every message, never touches the network. */
export function recordingMailer(live = true): Mailer & { sent: OutMail[] } {
  const sent: OutMail[] = [];
  return {
    live,
    sent,
    send(m) {
      sent.push(m);
      return Promise.resolve();
    },
  };
}
