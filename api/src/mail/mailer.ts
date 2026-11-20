// The one sender of the automatic e-mails (design 2026-11-20 §5): Ali's Brevo settings (RECOVERY_EMAIL_*,
// the same template and the same HTTP call as the owner-recovery codes; no second library, no second
// provider). The answer is never read (it may echo the message). Errors carry no address and no text:
//   mail_send_status:<n>  the provider answered and refused (4xx / 5xx): the run may retry later.
//   mail_send_unknown     no answer (network error, 10 s timeout): it may have left, never retried.
//   mail_off              no provider configured (the job previews instead of calling send).
import { authHeaderValue, fill, type Fetcher, type ProviderConfig } from '../auth/recovery-http.js';
import { oneLine } from './templates.js';
import type { Mailer, OutMail } from './types.js';

export function httpMailer(p: ProviderConfig | null, fetcher: Fetcher = (u, i) => fetch(u, { ...i, redirect: 'error' })): Mailer {
  return {
    live: p !== null,
    async send(m: OutMail) {
      if (!p) throw new Error('mail_off');
      const body = fill(
        p.body,
        {
          to: m.to,
          subject: oneLine(m.subject),
          text: m.text,
          from: p.from,
          key: p.key,
          ...(m.fromName ? { fromName: oneLine(m.fromName) } : {}),
          ...(m.replyTo ? { replyTo: oneLine(m.replyTo) } : {}),
        },
        p.format,
      );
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
