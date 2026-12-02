// 1085 pre-trigger cleanup upgrade tests (Must-Fix #3):
//   1. Registered test company (in app.test_companies) with a credential-less synthetic duplicate
//      owner + a credentialed test owner: 1085 demotes the synthetic duplicate cleanly and installs
//      the single-owner triggers leaving exactly 1 active owner.
//   2. Any duplicate owner in a non-test company (NOT in app.test_companies), OR two credentialed
//      owners in a test company: 1085 fails deployment loudly with duplicate_owner_exists.
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openPglite } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { MIGRATIONS_DIR } from '../src/testing.js';

const FILE = '1085_single_owner_trigger.sql';

async function prepPre1085() {
  const dir = mkdtempSync(join(tmpdir(), 'db-1085-'));
  const db = await openPglite();
  for (const f of readdirSync(MIGRATIONS_DIR)) {
    if (/^\d{4}_.*\.sql$/.test(f) && f < '1085') copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
  }
  await migrate(db, dir);
  return { dir, db };
}

async function seedWithTwoOwners(
  db: Awaited<ReturnType<typeof openPglite>>,
  opts: { inTestCompanies: boolean; credForBoth: boolean; name: string },
) {
  const [c] = await db.query<{ id: string }>(`INSERT INTO public.companies (name) VALUES ($1) RETURNING id::text AS id`, [opts.name]);
  const cid = c!.id;
  await db.query('SELECT app.create_template_roles($1)', [cid]);
  const [rOwner] = await db.query<{ id: string }>(
    'SELECT id::text AS id FROM public.company_roles WHERE company_id = $1 AND is_owner',
    [cid],
  );
  const [uSynth] = await db.query<{ id: string }>(`INSERT INTO public.users (display_name) VALUES ('Synth Owner') RETURNING id::text AS id`);
  const [uReal] = await db.query<{ id: string }>(`INSERT INTO public.users (display_name) VALUES ('Test Owner') RETURNING id::text AS id`);
  await db.query('INSERT INTO public.memberships (company_id, user_id, role_id) VALUES ($1, $2, $3), ($1, $4, $3)', [
    cid,
    uSynth!.id,
    rOwner!.id,
    uReal!.id,
  ]);
  const suffix = Math.floor(Math.random() * 1_000_000_000)
    .toString()
    .padStart(9, '0');
  await db.query('INSERT INTO auth.credentials (user_id, phone_e164) VALUES ($1, $2)', [uReal!.id, `+999100${suffix}`]);
  if (opts.credForBoth) {
    await db.query('INSERT INTO auth.credentials (user_id, phone_e164) VALUES ($1, $2)', [uSynth!.id, `+999200${suffix}`]);
  }
  if (opts.inTestCompanies) {
    await db.query('INSERT INTO app.test_companies (company_id) VALUES ($1)', [cid]);
  }
  return { cid, synthId: uSynth!.id, realId: uReal!.id };
}

describe('1085 pre-trigger duplicate owner cleanup', () => {
  it('demotes credential-less synthetic duplicate owner in app.test_companies and enforces single owner after', async () => {
    const { dir, db } = await prepPre1085();
    try {
      const { cid, synthId, realId } = await seedWithTwoOwners(db, {
        inTestCompanies: true,
        credForBoth: false,
        name: 'Trade Test Co',
      });
      // Custom role with template_key IS NULL sorting alphabetically first must NOT beat 'office' (NULLS LAST).
      await db.query(
        `INSERT INTO public.company_roles (company_id, name, template_key, draft_only, is_owner, active)
         VALUES ($1, 'Aaa Custom', NULL, false, false, true),
                ($1, 'Zzz Bureau', 'office', false, false, true)`,
        [cid],
      );
      copyFileSync(join(MIGRATIONS_DIR, FILE), join(dir, FILE));
      expect(await migrate(db, dir)).toEqual(['1085']);

      const owners = await db.query<{ user_id: string; is_owner: boolean; template_key: string | null }>(
        `SELECT m.user_id::text AS user_id, r.is_owner, r.template_key
           FROM public.memberships m
           JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
          WHERE m.company_id = $1 AND m.user_id IN ($2, $3)`,
        [cid, synthId, realId],
      );
      expect(owners).toEqual(
        expect.arrayContaining([
          { user_id: realId, is_owner: true, template_key: 'owner' },
          { user_id: synthId, is_owner: false, template_key: 'office' },
        ]),
      );

      // Single-owner trigger is active immediately after cleanup
      const [u3] = await db.query<{ id: string }>(`INSERT INTO public.users (display_name) VALUES ('Extra') RETURNING id::text AS id`);
      const [rOwner] = await db.query<{ id: string }>(
        'SELECT id::text AS id FROM public.company_roles WHERE company_id = $1 AND is_owner',
        [cid],
      );
      await expect(
        db.query('INSERT INTO public.memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [cid, u3!.id, rOwner!.id]),
      ).rejects.toThrow('owner_role_not_assignable');
    } finally {
      await db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 240_000);

  it('fails loudly if a non-test company has >1 owner', async () => {
    const { dir, db } = await prepPre1085();
    try {
      await seedWithTwoOwners(db, {
        inTestCompanies: false,
        credForBoth: false,
        name: 'Real Dup Co',
      });
      copyFileSync(join(MIGRATIONS_DIR, FILE), join(dir, FILE));
      await expect(migrate(db, dir)).rejects.toThrow(/duplicate_owner_exists/);
    } finally {
      await db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 240_000);

  it('fails loudly if a test company has two credentialed owners', async () => {
    const { dir, db } = await prepPre1085();
    try {
      await seedWithTwoOwners(db, {
        inTestCompanies: true,
        credForBoth: true,
        name: 'Test Both Cred Co',
      });
      copyFileSync(join(MIGRATIONS_DIR, FILE), join(dir, FILE));
      await expect(migrate(db, dir)).rejects.toThrow(/duplicate_owner_exists/);
    } finally {
      await db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 240_000);
});
