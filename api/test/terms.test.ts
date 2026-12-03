// 1130-1131 through the server: terms.pending (a fresh server: no text, AI off; the sign-in gate: owner-only texts
// for the owner only, the company's name, owner or not, the wall), terms.text, terms.overview, POST /v1/terms/accept
// (no session 401, bad body 400, owner-only text by staff 403, another text 409 terms_outdated, once, a keyed IP hash
// and the device stored, allowed for an expired trial, refused when blocked; 'ai_data' asks the owner's PIN of the
// last hour, the other documents none), the AI data wall's code (409 ai_data_not_accepted) and the publish command
// (summary, checkbox label, pop-up for ai_data only; next version only; the text comes back to the gate).
// The test publishes its own fixture texts. Invented company only.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TERMS_ACCEPT_PATH, termsPending, type TermsPendingAnswerValue, type TermsPendingDocValue } from '@erp/contract';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { parsePublishTermsArgs, publishTerms } from '../src/cli/publish-terms.js';
import type { DbPool } from '../src/db.js';
import { mapDbError } from '../src/errors.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { termsIpHash } from '../src/terms/routes.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

const now = new Date('2026-12-02T10:00:00Z');
const PEPPER = testConfig().pinPepper;
let t: TestDb;
let c: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let dir: string;
let fresh: TermsPendingAnswerValue | undefined;

type Answer = { statusCode: number; json: () => { data?: unknown; code?: string; created?: boolean } };
const op = (name: string, token: string, body: object = {}) =>
  app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload: body }) as unknown as Promise<Answer>;
const accept = (token: string | null, body: unknown) =>
  app.inject({ method: 'POST', url: TERMS_ACCEPT_PATH, headers: token ? bearer(token) : {}, payload: body as object }) as unknown as Promise<Answer>;
const status = async (token: string) => {
  const r = await op('terms.pending', token);
  expect(r.statusCode).toBe(200);
  return termsPending.output.parse(r.json().data);
};
const pending = async (token: string) => (await status(token)).docs;
const doc = (docs: TermsPendingDocValue[], kind: string) => docs.find((d) => d.kind === kind)!;
const setEnd = (offsetDays: number) =>
  t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [c.companyId, offsetDays]));

/** A fixture command line: PLACEHOLDER texts, never Mosaid's real ones. */
function fixtureArgs(kind: string, version: number, requiredFor: string, extra: string[] = []): string[] {
  const popup = kind === 'ai_data' ? ['--popup-fr', 'FIXTURE pop-up', '--popup-ar', 'FIXTURE نافذة'] : [];
  return ['--kind', kind, '--version', String(version), '--required-for', requiredFor,
    '--title-fr', `FIXTURE ${kind}`, '--summary-fr', `FIXTURE résumé ${kind}`, '--checkbox-fr', `FIXTURE case ${kind}`, '--body-fr', 'fr.md',
    '--title-ar', `FIXTURE ${kind} ar`, '--summary-ar', `FIXTURE ملخص ${kind}`, '--checkbox-ar', `FIXTURE خانة ${kind}`, '--body-ar', 'ar.md',
    ...popup, ...extra];
}
const FILES: Record<string, string> = { 'fr.md': '﻿## Texte\n\nFIXTURE.', 'ar.md': '## نص\n\nFIXTURE.' };
const read = (p: string) => FILES[p]!;

beforeAll(async () => {
  t = await createTestDb();
  c = await seedCompany(t, 'Essai documents', { acceptAiData: false });
  pool = poolFor(t, 2);
  const ctx = (role: 'owner' | 'worker' | 'admin') => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
  // 'owner': PIN typed 2 h ago; 'ownerPin': the same person, PIN typed a minute ago
  const sessions = fakeSessions({
    owner: { ...ctx('owner'), pinVerifiedAt: new Date(now.getTime() - 2 * 3600_000) },
    ownerPin: { ...ctx('owner'), pinVerifiedAt: new Date(now.getTime() - 60_000) },
    worker: ctx('worker'),
    admin: ctx('admin'),
  });
  dir = mkdtempSync(join(tmpdir(), 'erp-terms-'));
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir }), sessions, now: () => now });
  await app.ready();
  fresh = await status('owner');
  for (const [kind, req] of [['cgu', 'owner'], ['privacy', 'member'], ['guidelines', 'member'], ['ai_data', 'owner']] as const) {
    await publishTerms(t.db, parsePublishTermsArgs(fixtureArgs(kind, 1, req, ['--draft'])), read);
  }
}, 240_000);

afterAll(async () => {
  await app?.close();
  await t?.db.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('terms ops', () => {
  it('a fresh server (nothing published): no document, AI off, no error', () => {
    expect(fresh).toEqual({ company: 'Essai documents', isOwner: true, aiDataOn: false, docs: [] });
  });

  it('the gate: the owner gets the four texts (fr + ar) with summary, checkbox and the AI pop-up; staff only theirs', async () => {
    const owner = await status('owner');
    expect(owner).toMatchObject({ company: 'Essai documents', isOwner: true, aiDataOn: false });
    expect(owner.docs.map((d) => d.kind)).toEqual(['cgu', 'privacy', 'guidelines', 'ai_data']);
    expect(owner.docs.map((d) => d.declinable)).toEqual([false, false, false, true]);
    expect(doc(owner.docs, 'ai_data').texts.ar).toMatchObject({ summary: 'FIXTURE ملخص ai_data', checkbox: 'FIXTURE خانة ai_data', popup: 'FIXTURE نافذة' });
    expect(doc(owner.docs, 'cgu').texts.fr.popup).toBeNull();
    for (const d of owner.docs) expect(d.draft).toBe(true);
    const worker = await status('worker');
    expect(worker).toMatchObject({ company: 'Essai documents', isOwner: false, aiDataOn: false });
    expect(worker.docs.map((d) => d.kind)).toEqual(['privacy', 'guidelines']);
    expect((await pending('admin')).map((d) => d.kind)).toEqual(['privacy', 'guidelines']);
  });

  it('terms.text: any member reads any text; unknown -> 404', async () => {
    const r = await op('terms.text', 'worker', { kind: 'ai_data', version: 1, lang: 'ar' });
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toMatchObject({ title: 'FIXTURE ai_data ar', summary: 'FIXTURE ملخص ai_data', popup: 'FIXTURE نافذة' });
    expect((await op('terms.text', 'worker', { kind: 'ai_data', version: 7, lang: 'fr' })).statusCode).toBe(404);
  });

  it('every op is a registered read with the right guard', () => {
    expect(REGISTRY.get('terms.pending')!.guard).toBe('member_no_shop');
    expect(REGISTRY.get('terms.text')!.guard).toBe('member_no_shop');
    expect(REGISTRY.get('terms.overview')!.guard).toBe('member_no_shop');
    expect(REGISTRY.has('terms.accept')).toBe(false); // internal: the route only
  });
});

describe('POST /v1/terms/accept', () => {
  it('refusals: no session 401, bad body 400, staff on an owner text 403, another text or an old version 409', async () => {
    const cgu = doc(await pending('owner'), 'cgu');
    const body = { kind: 'cgu', version: cgu.version, lang: 'fr', sha256: cgu.texts.fr.sha256 };
    expect((await accept(null, body)).statusCode).toBe(401);
    expect((await accept('owner', { ...body, sha256: 'x' })).json()).toEqual({ code: 'invalid_input' });
    expect((await accept('owner', { ...body, extra: 1 })).statusCode).toBe(400);
    const staff = await accept('worker', body);
    expect([staff.statusCode, staff.json().code]).toEqual([403, 'forbidden_role']);
    // the French hash with the Arabic text: not the text shown
    const other = await accept('owner', { ...body, lang: 'ar' });
    expect([other.statusCode, other.json().code]).toEqual([409, 'terms_outdated']);
    const missing = await accept('owner', { ...body, version: 42 });
    expect(missing.statusCode).toBe(404);
  });

  it('the owner accepts the CGU without a fresh PIN', async () => {
    const cgu = doc(await pending('owner'), 'cgu');
    expect((await accept('owner', { kind: 'cgu', version: cgu.version, lang: 'fr', sha256: cgu.texts.fr.sha256 })).json()).toEqual({ created: true });
  });

  it('accepts once, without a PIN; stores the device and a keyed hash of the IP, never the IP', async () => {
    const g = doc(await pending('worker'), 'guidelines');
    const body = { kind: 'guidelines', version: g.version, lang: 'ar', sha256: g.texts.ar.sha256 };
    const first = await accept('worker', body);
    expect([first.statusCode, first.json()]).toEqual([200, { created: true }]);
    expect((await accept('worker', body)).json()).toEqual({ created: false });
    expect((await pending('worker')).map((d) => d.kind)).toEqual(['privacy']);
    const row = (await t.asAdmin((q) => q<{ ip_hash: string; device_id: string; lang: string }>(
      `SELECT ip_hash, device_id::text AS device_id, lang FROM terms_acceptances WHERE company_id = $1 AND user_id = $2`, [c.companyId, c.userIds.worker])))[0]!;
    expect(row).toEqual({ ip_hash: termsIpHash(PEPPER, '127.0.0.1'), device_id: c.deviceId, lang: 'ar' });
    expect(row.ip_hash).not.toContain('127');
  });

  it('an expired trial (read-only) may still accept; a blocked account may not', async () => {
    const p = doc(await pending('worker'), 'privacy');
    const body = { kind: 'privacy', version: p.version, lang: 'fr', sha256: p.texts.fr.sha256 };
    await setEnd(-31);
    try {
      const blocked = await accept('worker', body);
      expect([blocked.statusCode, blocked.json().code]).toEqual([403, 'account_blocked']);
      // the gate itself: blocked -> 403 (the web opens the shell, whose lock page says it)
      expect((await op('terms.pending', 'worker')).statusCode).toBe(403);
    } finally {
      await setEnd(30);
    }
    await setEnd(-5);
    try {
      expect((await accept('worker', body)).json()).toEqual({ created: true });
      expect(await pending('worker')).toEqual([]);
    } finally {
      await setEnd(30);
    }
  });

  it('ai_data: the owner\'s PIN of the last hour; accepting opens the wall; overview says it, staff see only their own rows', async () => {
    let ov = (await op('terms.overview', 'owner')).json().data as { aiDataOn: boolean; isOwner: boolean; acceptances: { name: string }[] };
    expect(ov.aiDataOn).toBe(false);
    const ai = doc(await pending('owner'), 'ai_data');
    const body = { kind: 'ai_data', version: ai.version, lang: 'fr', sha256: ai.texts.fr.sha256 };
    const admin = await accept('admin', body);
    expect([admin.statusCode, admin.json().code]).toEqual([401, 'pin_required']); // no fresh PIN: asked before anything else
    const stale = await accept('owner', body);
    expect([stale.statusCode, stale.json().code]).toEqual([401, 'pin_required']);
    expect((await status('owner')).aiDataOn).toBe(false);
    expect((await accept('ownerPin', body)).json()).toEqual({ created: true });
    expect((await status('worker')).aiDataOn).toBe(true);
    ov = (await op('terms.overview', 'owner')).json().data as typeof ov;
    expect(ov.aiDataOn).toBe(true);
    expect(ov.isOwner).toBe(true);
    expect(ov.acceptances.map((a) => a.name).sort()).toEqual(['Essai documents owner', 'Essai documents owner', 'Essai documents worker', 'Essai documents worker']);
    const mine = (await op('terms.overview', 'worker')).json().data as typeof ov;
    expect(mine.isOwner).toBe(false);
    expect(new Set(mine.acceptances.map((a) => a.name))).toEqual(new Set(['Essai documents worker']));
    expect(JSON.stringify(mine)).not.toMatch(/ip|device/i);
  });

  it('the wall\'s refusal is a 409 the screens can name', () => {
    expect(mapDbError(Object.assign(new Error('ai_data_not_accepted'), { code: 'P0001' }))).toEqual({ status: 409, code: 'ai_data_not_accepted' });
    expect(mapDbError(Object.assign(new Error('terms_outdated'), { code: 'P0001' }))).toEqual({ status: 409, code: 'terms_outdated' });
  });
});

describe('publish-terms command', () => {
  const base = fixtureArgs('privacy', 2, 'member');

  it('parses a full command line; anything missing, repeated or unknown is refused; the pop-up for ai_data only', () => {
    expect(parsePublishTermsArgs(base)).toEqual({
      kind: 'privacy', version: 2, requiredFor: 'member', draft: false,
      fr: { title: 'FIXTURE privacy', summary: 'FIXTURE résumé privacy', checkbox: 'FIXTURE case privacy', popup: null, bodyPath: 'fr.md' },
      ar: { title: 'FIXTURE privacy ar', summary: 'FIXTURE ملخص privacy', checkbox: 'FIXTURE خانة privacy', popup: null, bodyPath: 'ar.md' },
    });
    expect(parsePublishTermsArgs([...base, '--draft']).draft).toBe(true);
    expect(parsePublishTermsArgs(fixtureArgs('ai_data', 2, 'owner')).ar.popup).toBe('FIXTURE نافذة');
    expect(() => parsePublishTermsArgs(base.slice(2))).toThrow('invalid_input');
    expect(() => parsePublishTermsArgs([...base, '--kind', 'cgu'])).toThrow('invalid_input');
    expect(() => parsePublishTermsArgs([...base, '--other', 'x'])).toThrow('invalid_input');
    expect(() => parsePublishTermsArgs([...base, '--popup-fr', 'x', '--popup-ar', 'y'])).toThrow('invalid_input'); // no pop-up on privacy
    expect(() => parsePublishTermsArgs(fixtureArgs('ai_data', 2, 'owner').slice(0, -4))).toThrow('invalid_input'); // ai_data without its pop-up
    expect(() => parsePublishTermsArgs(fixtureArgs('ai_data', 2, 'member'))).toThrow('invalid_input'); // ai_data is owner-only
    const noSummary = base.slice();
    noSummary.splice(noSummary.indexOf('--summary-ar'), 2);
    expect(() => parsePublishTermsArgs(noSummary)).toThrow('invalid_input');
    expect(() => parsePublishTermsArgs(base.map((a) => (a === '2' ? '0' : a)))).toThrow('invalid_input');
  });

  it('publishes the next version only; it comes back to the gate of everyone concerned', async () => {
    await expect(publishTerms(t.db, parsePublishTermsArgs(fixtureArgs('privacy', 3, 'member')), read)).rejects.toThrow(/terms_outdated/);
    await publishTerms(t.db, parsePublishTermsArgs(base), read);
    const again = await pending('worker');
    expect(again.map((d) => [d.kind, d.version, d.draft])).toEqual([['privacy', 2, false]]);
    expect(again[0]!.texts.fr).toMatchObject({ title: 'FIXTURE privacy', summary: 'FIXTURE résumé privacy', checkbox: 'FIXTURE case privacy', body: '## Texte\n\nFIXTURE.' });
  });
});
