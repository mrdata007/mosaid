// The onboarding adapter without a database (slice A8): only the HASH goes to the database, the hash of the
// sheet's canonical form; the shown password is the one hashed; a replay row gives sheet null; a full hashing
// queue answers 503 busy (never a 500).
import { describe, expect, it } from 'vitest';
import { credentialOnboarding } from '../src/admin/onboarding-credential.js';
import { AdminError } from '../src/admin/tx.js';
import { normaliseTemporary, type PasswordHasher } from '../src/auth/password.js';
import type { DbConn } from '../src/db.js';
import { ApiError } from '../src/errors.js';

const ID = '11111111-1111-4111-8111-111111111111';

function fakeHasher(): PasswordHasher & { hashed: string[] } {
  const h = {
    hashed: [] as string[],
    async hash(p: string) {
      h.hashed.push(p);
      return `argon2id$19456$2$1$${'0'.repeat(32)}$${'1'.repeat(64)}`;
    },
    async verify() {
      return false;
    },
    async dummy() {},
  };
  return h;
}

function fakeTx(answer: Record<string, unknown>): DbConn & { params: unknown[][] } {
  const tx = {
    params: [] as unknown[][],
    async query<T>(_sql: string, params?: unknown[]) {
      tx.params.push(params ?? []);
      return [{ r: answer }] as T[];
    },
    release() {},
  };
  return tx;
}

const input = { tokenHash: 'th', clientEventId: ID, reason: 'raison assez longue', company: { name: 'X' }, owner: { name: 'A', phone: '+212600000001' }, admin: { name: 'B', phone: '+212600000002' } };

describe('credentialOnboarding', () => {
  it('first answer: the sheet with the shown password, whose canonical form was hashed; only the hash is sent', async () => {
    const h = fakeHasher();
    const tx = fakeTx({ companyId: ID, ownerUserId: ID, adminUserId: ID, trialEndsOn: '2026-12-20', demoRequestId: null, login: '+212600000002', expiresAt: '2026-11-27T10:00:00Z', replay: false });
    const out = await credentialOnboarding(h).createCompany(tx, input);
    expect(out.sheet).toMatchObject({ login: '+212600000002', expiresAt: '2026-11-27T10:00:00.000Z' });
    expect(h.hashed).toEqual([normaliseTemporary(out.sheet!.temporaryPassword)]);
    const sent = JSON.stringify(tx.params);
    expect(sent).not.toContain(out.sheet!.temporaryPassword);
    expect(sent).not.toContain(normaliseTemporary(out.sheet!.temporaryPassword)!);
    expect(sent).toContain('argon2id$');
  });

  it('a replay row (replay: true, no login) -> sheet null', async () => {
    const tx = fakeTx({ companyId: ID, ownerUserId: ID, adminUserId: ID, trialEndsOn: null, demoRequestId: null, replay: true });
    expect((await credentialOnboarding(fakeHasher()).createCompany(tx, input)).sheet).toBeNull();
    const tx2 = fakeTx({ companyId: ID, userId: ID, expiresAt: '2026-11-27T10:00:00Z', replay: true });
    expect((await credentialOnboarding(fakeHasher()).issueSheet(tx2, { tokenHash: 'th', clientEventId: ID, reason: 'raison assez longue', companyId: ID, userId: ID })).sheet).toBeNull();
  });

  it('the hashing queue full (ApiError busy) -> AdminError 503 busy, nothing sent', async () => {
    const h = fakeHasher();
    h.hash = async () => {
      throw new ApiError(503, 'busy');
    };
    const tx = fakeTx({});
    const err = await credentialOnboarding(h).createCompany(tx, input).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AdminError);
    expect(err).toMatchObject({ status: 503, code: 'busy' });
    expect(tx.params).toHaveLength(0);
  });
});
