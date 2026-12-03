// issue-credentials --new-test-owner: allowed on a REGISTERED test company whose members hold no
// credentials yet (a seeded trade company: synthetic members, no phone); refused on a real company;
// refused on a test company where some member already has credentials.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { makePasswordHasher } from '../src/auth/password.js';
import { runIssueCredentials } from '../src/cli/issue-credentials.js';
import { testConfig } from './helpers.js';

let t: TestDb;
let seeded: SeededCompany;
let real: SeededCompany;
let withLogin: SeededCompany;
const lines: string[] = [];
const cli = () => ({
  openDb: async () => ({ ...t.db, close: async () => {} }),
  hasher: async () => makePasswordHasher(testConfig().pinPepper),
  appUrl: 'https://fixture.example',
  out: (l: string) => lines.push(l),
});
const members = async (c: SeededCompany) =>
  Number((await t.db.query<{ n: string }>('SELECT count(*)::text AS n FROM public.memberships WHERE company_id=$1', [c.companyId]))[0]!.n);
const creds = async (c: SeededCompany) =>
  t.db.query<{ phone_e164: string }>(
    'SELECT c.phone_e164 FROM auth.credentials c JOIN public.memberships m ON m.user_id=c.user_id WHERE m.company_id=$1', [c.companyId]);
const stripCredentials = (c: SeededCompany) =>
  t.db.query('DELETE FROM auth.credentials WHERE user_id IN (SELECT user_id FROM public.memberships WHERE company_id=$1)', [c.companyId]);

beforeAll(async () => {
  t = await createTestDb();
  seeded = await seedCompany(t, 'Seeded trade test');
  real = await seedCompany(t, 'Real company');
  withLogin = await seedCompany(t, 'Test company with a login');
  for (const c of [seeded, withLogin]) await t.db.query('INSERT INTO app.test_companies(company_id) VALUES ($1)', [c.companyId]);
  await stripCredentials(seeded);
  await stripCredentials(real);
  await stripCredentials(withLogin);
  // one member of withLogin has credentials
  await t.db.query('INSERT INTO auth.credentials(user_id, phone_e164) VALUES ($1, $2)', [withLogin.userIds.owner, '+2126000999999']);
});
afterAll(async () => {
  await t.db.close();
});

describe('issue-credentials --new-test-owner', () => {
  it('seeded test company with credential-less members: dry run, then one new owner with a +999 identifier and a sheet', async () => {
    const before = await members(seeded);
    expect(before).toBeGreaterThan(0);
    // Custom role with template_key IS NULL sorting alphabetically before 'office' must NOT beat 'office'.
    await t.db.query(
      `INSERT INTO public.company_roles (company_id, name, template_key, draft_only, is_owner, active)
       VALUES ($1, 'Aaa Custom', NULL, false, false, true)`,
      [seeded.companyId],
    );
    const args = ['--company', seeded.companyId, '--new-test-owner', 'Opérateur essai'];
    expect(await runIssueCredentials(args, cli())).toBe(2);
    expect(await members(seeded)).toBe(before);
    expect(await runIssueCredentials([...args, '--confirm'], cli()), lines.join('\n')).toBe(0);
    expect(await members(seeded)).toBe(before + 1);
    const c = await creds(seeded);
    expect(c).toHaveLength(1);
    expect(c[0]!.phone_e164).toMatch(/^\+999\d{12}$/);
    expect(lines.join('\n')).toContain('Test owner');
    const owners = await t.db.query<{ user_id: string }>(
      `SELECT m.user_id::text AS user_id
         FROM public.memberships m
         JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        WHERE m.company_id = $1 AND r.is_owner`,
      [seeded.companyId],
    );
    expect(owners).toHaveLength(1);
    expect(owners[0]!.user_id).not.toBe(seeded.userIds.owner);
    const [demoted] = await t.db.query<{ template_key: string | null }>(
      `SELECT r.template_key
         FROM public.memberships m
         JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        WHERE m.company_id = $1 AND m.user_id = $2`,
      [seeded.companyId, seeded.userIds.owner],
    );
    expect(demoted?.template_key).toBe('office');
    // the new owner now holds credentials: a second one is refused
    expect(await runIssueCredentials([...args, '--confirm'], cli())).toBe(1);
    expect(await members(seeded)).toBe(before + 1);
  });

  it('a real company is refused and nothing is added', async () => {
    const before = await members(real);
    expect(await runIssueCredentials(['--company', real.companyId, '--new-test-owner', 'X', '--confirm'], cli())).toBe(1);
    expect(await members(real)).toBe(before);
    expect(await creds(real)).toHaveLength(0);
  });

  it('a test company where a member already has credentials is refused', async () => {
    const before = await members(withLogin);
    expect(await runIssueCredentials(['--company', withLogin.companyId, '--new-test-owner', 'X', '--confirm'], cli())).toBe(1);
    expect(await members(withLogin)).toBe(before);
    expect(await creds(withLogin)).toHaveLength(1);
  });
});
