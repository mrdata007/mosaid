import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedCompany } from '../src/seed.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

describe('1587: new company default units (S1) and sole checker (S2)', () => {
  it('S1: every new company starts with the standard units including pièce (idempotent)', async () => {
    const [row] = await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO public.companies (name) VALUES ('Atelier Unités') RETURNING id::text AS id`),
    );
    const companyId = row!.id;
    const before = await t.asAdmin((q) =>
      q<{ code: string }>(`SELECT code FROM public.units WHERE company_id = $1 ORDER BY code`, [companyId]),
    );
    const codes = before.map((r) => r.code);
    for (const expected of ['pièce', 'kg', 'm', 'm²', 'm³', 'ml', 'h', 'jour', 'lot', 'forfait']) {
      expect(codes).toContain(expected);
    }
    // Calling the seed helper again is a no-op (no duplicates).
    await t.asAdmin((q) => q(`SELECT app._seed_default_units($1)`, [companyId]));
    const after = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT count(*)::int AS n FROM public.units WHERE company_id = $1`, [companyId]),
    );
    expect(after[0]!.n).toBe(codes.length);
  });

  it('S2: app.is_sole_checker() is true for a solo owner and false when another active member holds text.check', async () => {
    // 1-seat company: only the owner exists.
    const [solo] = await t.asAdmin((q) =>
      q<{ company_id: string; owner_user_id: string }>(
        `SELECT company_id::text, owner_user_id::text FROM app.admin_create_company_one_seat('Solo SARL', 'Nadia', '+212600000101', NULL, 7)`,
      ),
    );
    const soloRes = await t.asUser({ companyId: solo!.company_id, userId: solo!.owner_user_id }, (q) =>
      q<{ ok: boolean }>(`SELECT app.is_sole_checker() AS ok`),
    );
    expect(soloRes[0]!.ok).toBe(true);

    // Seeded company with a separate checker: false for the owner and false for the checker.
    const team = await seedCompany(t, 'Equipe SARL');
    const ownerRes = await t.asUser({ companyId: team.companyId, userId: team.userIds.owner }, (q) =>
      q<{ ok: boolean }>(`SELECT app.is_sole_checker() AS ok`),
    );
    expect(ownerRes[0]!.ok).toBe(false);
    const checkerRes = await t.asUser({ companyId: team.companyId, userId: team.userIds.checker }, (q) =>
      q<{ ok: boolean }>(`SELECT app.is_sole_checker() AS ok`),
    );
    expect(checkerRes[0]!.ok).toBe(false);
  });
});
