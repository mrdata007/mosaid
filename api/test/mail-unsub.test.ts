// Unsubscribe links of the automatic e-mails (design 2026-11-20 §5 rule 6; plan Task 3).
// The database side (app.mail_unsubscribe) is tested with the migration (Task 7).
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signToken, verifyToken, type UnsubTarget } from '../src/mail/unsub.js';
import { MAIL_UNSUB_ROUTE, registerMailUnsubscribeRoute } from '../src/public/mail-unsubscribe.js';

const SECRET = 'x'.repeat(40);
const target: UnsubTarget = { kind: 'customer', company: randomUUID(), id: randomUUID() };

describe('tokens', () => {
  it('round trip', () => {
    expect(verifyToken(signToken(target, SECRET), SECRET)).toEqual(target);
  });
  it('one changed character, another secret, or garbage: refused', () => {
    const t = signToken(target, SECRET);
    const i = t.length - 3;
    const flipped = t.slice(0, i) + (t[i] === 'A' ? 'B' : 'A') + t.slice(i + 1);
    expect(verifyToken(flipped, SECRET)).toBeNull();
    expect(verifyToken(t, 'y'.repeat(40))).toBeNull();
    for (const bad of ['', '.', 'abc', 'a.b.c', `${t}x`, '%%%.%%%']) expect(verifyToken(bad, SECRET)).toBeNull();
  });
  it('a signed payload that is not a target is refused', () => {
    expect(verifyToken(signToken({ ...target, kind: 'admin' } as unknown as UnsubTarget, SECRET), SECRET)).toBeNull();
    expect(verifyToken(signToken({ ...target, id: 'not-a-uuid' }, SECRET), SECRET)).toBeNull();
  });
  it('refuses to sign with a short secret', () => {
    expect(() => signToken(target, 'short')).toThrow('mail_unsubscribe_secret');
  });
});

describe('config MAIL_UNSUBSCRIBE_SECRET', () => {
  const base = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), COOKIE_SECURE: 'false', HOST: '127.0.0.1', WEB_ORIGINS: 'http://127.0.0.1:5173' };
  it('absent = route answers 503; set = kept; shorter than 32 characters = refused by name', async () => {
    const { loadConfig } = await import('../src/config.js');
    expect(loadConfig(base).mailUnsubscribeSecret).toBeUndefined();
    expect(loadConfig({ ...base, MAIL_UNSUBSCRIBE_SECRET: SECRET }).mailUnsubscribeSecret).toBe(SECRET);
    expect(() => loadConfig({ ...base, MAIL_UNSUBSCRIBE_SECRET: 'short' })).toThrow(/MAIL_UNSUBSCRIBE_SECRET/);
  });
});

describe('route', () => {
  let app: FastifyInstance;
  let off: FastifyInstance;
  const applied: UnsubTarget[] = [];
  let logs = '';
  const stream = new Writable({
    write(chunk, _enc, cb) {
      logs += String(chunk);
      cb();
    },
  });

  beforeAll(async () => {
    app = Fastify({ logger: { level: 'info', stream } });
    await app.register(async (scope) =>
      registerMailUnsubscribeRoute(scope, {
        secret: SECRET,
        apply: async (p) => {
          applied.push(p);
        },
      }),
    );
    await app.ready();
    off = Fastify();
    await off.register(async (scope) => registerMailUnsubscribeRoute(scope, { secret: undefined, apply: async () => undefined }));
    await off.ready();
  });
  afterAll(async () => {
    await app.close();
    await off.close();
  });

  it('GET shows a French confirmation form and changes nothing (link scanners open links)', async () => {
    const t = signToken(target, SECRET);
    const r = await app.inject({ method: 'GET', url: `${MAIL_UNSUB_ROUTE}?t=${encodeURIComponent(t)}` });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('text/html');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(r.body).toContain('<form method="post"');
    expect(r.body).toContain('Ne plus recevoir');
    expect(applied).toHaveLength(0);
  });

  it('POST with a valid token applies it once and says so', async () => {
    const t = signToken(target, SECRET);
    const r = await app.inject({
      method: 'POST',
      url: MAIL_UNSUB_ROUTE,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: `t=${encodeURIComponent(t)}`,
    });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('ne recevrez plus');
    expect(applied).toEqual([target]);
  });

  it('a bad token: 400, nothing applied, no detail', async () => {
    const before = applied.length;
    const g = await app.inject({ method: 'GET', url: `${MAIL_UNSUB_ROUTE}?t=nope` });
    const p = await app.inject({ method: 'POST', url: MAIL_UNSUB_ROUTE, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 't=nope' });
    expect(g.statusCode).toBe(400);
    expect(p.statusCode).toBe(400);
    expect(applied.length).toBe(before);
  });

  it('no secret configured: 503', async () => {
    const g = await off.inject({ method: 'GET', url: `${MAIL_UNSUB_ROUTE}?t=x` });
    expect(g.statusCode).toBe(503);
  });

  it('the token never reaches the logs', async () => {
    const t = signToken(target, SECRET);
    await app.inject({ method: 'GET', url: `${MAIL_UNSUB_ROUTE}?t=${encodeURIComponent(t)}` });
    expect(logs).not.toContain(t.slice(0, 20));
  });
});
