// /v1/public/mail-unsubscribe: the link at the bottom of every automatic e-mail (design 2026-11-20 §5).
// REVIEW STOP: public, unauthenticated, consent.
//
// - GET ?t=<token> shows a French page with ONE button. It changes nothing: mail scanners and link
//   previews open links, and must not unsubscribe anybody.
// - POST t=<token> (form-urlencoded, the button) applies it: a customer stops receiving every automatic
//   e-mail; a member stops the Marchés digests and the owner summary. Applying twice is harmless.
// - A bad token: 400 with no detail. No secret configured (MAIL_UNSUBSCRIBE_SECRET): 503.
// - Outside the op registry, no session, no cookie read (like /v1/public/demo-request; the web CSRF
//   guard skips /v1/public/*). Route log level 'warn': the request log line (which carries the URL and so
//   the token) is never written. Referrer-Policy no-referrer: the token never leaves in a Referer.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { verifyToken, type UnsubTarget } from '../mail/unsub.js';

export const MAIL_UNSUB_ROUTE = '/v1/public/mail-unsubscribe';

export interface MailUnsubDeps {
  secret: string | undefined;
  /** Stops the e-mails of this target (the database call; Task 7: app.mail_unsubscribe as app_auth). */
  apply: (t: UnsubTarget) => Promise<void>;
  ipMaxPerHour?: number;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function page(reply: FastifyReply, status: number, body: string): FastifyReply {
  return reply
    .code(status)
    .header('content-type', 'text/html; charset=utf-8')
    .header('cache-control', 'no-store')
    .header('referrer-policy', 'no-referrer')
    .header('x-robots-tag', 'noindex')
    .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'")
    .send(
      `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
        `<title>E-mails automatiques</title><style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5}button{font-size:1rem;padding:.6rem 1rem}</style>` +
        `</head><body>${body}</body></html>`,
    );
}

const INVALID = '<h1>Lien non valable</h1><p>Ce lien de désinscription n\'est pas valable. Répondez simplement à l\'e-mail reçu pour ne plus rien recevoir.</p>';

export function registerMailUnsubscribeRoute(app: FastifyInstance, deps: MailUnsubDeps): void {
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 2048 }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });
  const rateLimit = { max: deps.ipMaxPerHour ?? 60, timeWindow: 3_600_000 };
  const tokenOf = (v: unknown): string => (typeof v === 'string' ? v : '');

  app.get(MAIL_UNSUB_ROUTE, { logLevel: 'warn', config: { rateLimit } }, async (req, reply) => {
    if (!deps.secret) return page(reply, 503, '<h1>Service indisponible</h1>');
    const t = tokenOf((req.query as Record<string, unknown>).t);
    if (!verifyToken(t, deps.secret)) return page(reply, 400, INVALID);
    return page(
      reply,
      200,
      `<h1>Ne plus recevoir nos e-mails automatiques</h1><p>Cliquez sur le bouton pour ne plus recevoir les e-mails envoyés automatiquement (rappels, relevés, résumés).</p>` +
        `<form method="post" action="${MAIL_UNSUB_ROUTE}"><input type="hidden" name="t" value="${escapeHtml(t)}"><button type="submit">Ne plus recevoir ces e-mails</button></form>`,
    );
  });

  app.post(MAIL_UNSUB_ROUTE, { logLevel: 'warn', config: { rateLimit } }, async (req, reply) => {
    if (!deps.secret) return page(reply, 503, '<h1>Service indisponible</h1>');
    const target = verifyToken(tokenOf((req.body as Record<string, unknown> | undefined)?.t), deps.secret);
    if (!target) return page(reply, 400, INVALID);
    await deps.apply(target);
    return page(reply, 200, '<h1>C\'est noté</h1><p>Vous ne recevrez plus nos e-mails automatiques. Vous pouvez toujours nous écrire ou répondre à un ancien e-mail.</p>');
  });
}
