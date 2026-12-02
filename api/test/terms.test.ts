// 1130-1132 through the server: terms.pending (the sign-in gate: owner-only texts for the owner only), terms.text,
// terms.overview, POST /v1/terms/accept (no session 401, bad body 400, owner-only text by staff 403, another text 409
// terms_outdated, once, a keyed IP hash and the device stored, allowed for an expired trial, refused when blocked),
// the AI data wall's code (409 ai_data_not_accepted) and the publish command (next version only; the text comes back
// to the gate). Invented company only.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TERMS_ACCEPT_PATH, termsPending, type TermsPendingDocValue } from '@erp/contract';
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

type Answer = { statusCode: number; json: () => { data?: unknown; code?: string; created?: boolean } };
const op = (name: string, token: string, body: object = {}) =>
  app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload: body }) as unknown as Promise<Answer>;
const accept = (token: string | null, body: unknown) =>
  app.inject({ method: 'POST', url: TERMS_ACCEPT_PATH, headers: token ? bearer(token) : {}, payload: body as object }) as unknown as Promise<Answer>;
const pending = async (token: string) => {
  const r = await op('terms.pending', token);
  expect(r.statusCode).toBe(200);
  return termsPending.output.parse(r.json().data);
};
const doc = (docs: TermsPendingDocValue[], kind: string) => docs.find((d) => d.kind === kind)!;
const setEnd = (offsetDays: number) =>
  t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [c.companyId, offsetDays]));

beforeAll(async () => {
  t = await createTestDb();
  c = await seedCompany(t, 'Essai documents', { acceptAiData: false });
  pool = poolFor(t, 2);
  const ctx = (role: 'owner' | 'worker' | 'admin') => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
  // no fresh PIN anywhere: accepting never asks for one
  const sessions = fakeSessions({ owner: ctx('owner'), worker: ctx('worker'), admin: ctx('admin') });
  dir = mkdtempSync(join(tmpdir(), 'erp-terms-'));
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir }), sessions, now: () => now });
  await app.ready();
}, 240_000);

afterAll(async () => {
  await app?.close();
  await t?.db.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('terms ops', () => {
  it('the gate: the owner gets the four texts (fr + ar), staff only the "every person" ones; ai_data alone can wait', async () => {
    const owner = await pending('owner');
    expect(owner.map((d) => d.kind)).toEqual(['cgu', 'privacy', 'guidelines', 'ai_data']);
    expect(owner.map((d) => d.declinable)).toEqual([false, false, false, true]);
    for (const d of owner) {
      expect(d.draft).toBe(true);
      expect(d.texts.fr.title).toMatch(/^PROJET — /);
      expect(d.texts.ar.title).toMatch(/^مشروع — /);
    }
    expect((await pending('worker')).map((d) => d.kind)).toEqual(['privacy', 'guidelines']);
    expect((await pending('admin')).map((d) => d.kind)).toEqual(['privacy', 'guidelines']);
  });

  it('terms.text: any member reads any text; unknown -> 404', async () => {
    const r = await op('terms.text', 'worker', { kind: 'ai_data', version: 1, lang: 'ar' });
    expect(r.statusCode).toBe(200);
    expect((r.json().data as { title: string }).title).toMatch(/^مشروع/);
    expect((await op('terms.text', 'worker', { kind: 'ai_data', version: 7, lang: 'fr' })).statusCode).toBe(404);
  });

  it('every op is a registered read with the right guard', () => {
    expect(REGISTRY.get('terms.pending')!.guard).toBe('member');
    expect(REGISTRY.get('terms.overview')!.guard).toBe('member_no_shop');
    expect(REGISTRY.has('terms.accept')).toBe(false); // internal: the route only
  });
});

describe('POST /v1/terms/accept', () => {
  it('refusals: no session 401, bad body 400, staff on an owner text 403, another text or an old version 409', async () => {
    const docs = await pending('owner');
    const cgu = doc(docs, 'cgu');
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

  it('the owner accepting ai_data opens the AI / voice wall; overview says it, staff see only their own rows', async () => {
    let ov = (await op('terms.overview', 'owner')).json().data as { aiDataOn: boolean; isOwner: boolean; acceptances: { name: string }[] };
    expect(ov.aiDataOn).toBe(false);
    const ai = doc(await pending('owner'), 'ai_data');
    const admin = await accept('admin', { kind: 'ai_data', version: ai.version, lang: 'fr', sha256: ai.texts.fr.sha256 });
    expect([admin.statusCode, admin.json().code]).toEqual([403, 'forbidden_role']);
    expect((await accept('owner', { kind: 'ai_data', version: ai.version, lang: 'fr', sha256: ai.texts.fr.sha256 })).json()).toEqual({ created: true });
    ov = (await op('terms.overview', 'owner')).json().data as typeof ov;
    expect(ov.aiDataOn).toBe(true);
    expect(ov.isOwner).toBe(true);
    expect(ov.acceptances.map((a) => a.name).sort()).toEqual(['Essai documents owner', 'Essai documents worker', 'Essai documents worker']);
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
  const base = ['--kind', 'privacy', '--version', '2', '--required-for', 'member', '--title-fr', 'Confidentialité', '--body-fr', 'fr.md',
    '--title-ar', 'الخصوصية', '--body-ar', 'ar.md'];

  it('parses a full command line; anything missing, repeated or unknown is refused', () => {
    expect(parsePublishTermsArgs(base)).toEqual({
      kind: 'privacy', version: 2, requiredFor: 'member', draft: false, titleFr: 'Confidentialité', bodyFrPath: 'fr.md', titleAr: 'الخصوصية', bodyArPath: 'ar.md',
    });
    expect(parsePublishTermsArgs([...base, '--draft']).draft).toBe(true);
    expect(() => parsePublishTermsArgs(base.slice(2))).toThrow('invalid_input');
    expect(() => parsePublishTermsArgs([...base, '--kind', 'cgu'])).toThrow('invalid_input');
    expect(() => parsePublishTermsArgs([...base, '--other', 'x'])).toThrow('invalid_input');
    expect(() => parsePublishTermsArgs(base.map((a) => (a === 'privacy' ? 'ai_data' : a)))).toThrow('invalid_input'); // ai_data is owner-only
    expect(() => parsePublishTermsArgs(base.map((a) => (a === '2' ? '0' : a)))).toThrow('invalid_input');
  });

  it('publishes the next version only; it comes back to the gate of everyone concerned', async () => {
    const files: Record<string, string> = { 'fr.md': '﻿## Nouveau texte\n\nVersion 2.', 'ar.md': '## نص جديد\n\nالنسخة 2.' };
    const read = (p: string) => files[p]!;
    await expect(publishTerms(t.db, parsePublishTermsArgs(base.map((a) => (a === '2' ? '3' : a))), read)).rejects.toThrow(/terms_outdated/);
    await publishTerms(t.db, parsePublishTermsArgs(base), read);
    const again = await pending('worker');
    expect(again.map((d) => [d.kind, d.version, d.draft])).toEqual([['privacy', 2, false]]);
    expect(again[0]!.texts.fr.title).toBe('Confidentialité');
    expect(again[0]!.texts.fr.sha256).not.toBe('');
  });
});
