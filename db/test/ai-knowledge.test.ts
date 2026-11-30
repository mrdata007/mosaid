// 0097 (REVIEW STOP: AI path + company data): company sectors, AI corrections, per-document AI switch.
//   - app.save_ai_correction / app.recent_ai_corrections: purchase_prices.view (interim rule, fix round 1);
//     company and user from the session, never from arguments; no direct SELECT on ai_corrections
//   - app.delete_ai_corrections: owner only; another company's ids are silently not found
//   - app.set_ai_doc_switch / app.admin_add_company_sector: admin login only (CLI), not app_user
//   - app.recent_ai_corrections: own company, newest first, limit capped at 50
// Values are test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'IA A');
  B = await seedCompany(t, 'IA B');
});
afterAll(async () => {
  await t.db.close();
});

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });

const save = (who: UserCtx, docType: string, ref: string, key: string, read: string | null, fixed: string | null, pv = '1.0.1') =>
  t.asUser(who, (q) =>
    q<{ v: string }>('SELECT app.save_ai_correction($1, $2, $3, $4, $5, $6)::text AS v', [docType, ref, key, read, fixed, pv]),
  ).then((r) => r[0]!.v);

const recent = (who: UserCtx, docType: string, limit: number) =>
  t.asUser(who, (q) => q<{ id: string; company_id: string; field_key: string }>('SELECT id::text, company_id::text, field_key FROM app.recent_ai_corrections($1, $2)', [docType, limit]));

const countRows = (who: UserCtx, table: string) =>
  t.asUser(who, (q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM public.${table}`)).then((r) => r[0]!.n);

describe('corrections', () => {
  it('user saves a correction and reads it back (company and user from the session)', async () => {
    const who = as(A, 'achats');
    const id = await save(who, 'decompte', 'inbox:1', 'montant_ttc', '12 500,00', '12 800,00');
    const rows = await t.asAdmin((q) =>
      q<Record<string, unknown>>(
        `SELECT company_id::text, doc_type, source_ref, field_key, read_value, fixed_value, pack_version, fixed_by::text
           FROM public.ai_corrections WHERE id = $1`,
        [id],
      ),
    );
    expect(rows).toEqual([
      {
        company_id: A.companyId,
        doc_type: 'decompte',
        source_ref: 'inbox:1',
        field_key: 'montant_ttc',
        read_value: '12 500,00',
        fixed_value: '12 800,00',
        pack_version: '1.0.1',
        fixed_by: A.userIds.achats,
      },
    ]);
    // Values may be null (a field the AI missed, or a field cleared by the user).
    await save(who, 'decompte', 'inbox:1', 'date', null, '2026-11-02');
    await save(who, 'decompte', 'inbox:1', 'retenue', '500', null);
  });

  it('empty doc_type / field_key / pack_version / source_ref, or a bad doc type code -> invalid_input', async () => {
    const who = as(A, 'achats');
    await expect(save(who, '', 'r', 'k', null, 'x')).rejects.toThrow('invalid_input');
    await expect(save(who, 'decompte', 'r', '  ', null, 'x')).rejects.toThrow('invalid_input');
    await expect(save(who, 'decompte', 'r', 'k', null, 'x', '')).rejects.toThrow('invalid_input');
    await expect(save(who, 'decompte', '', 'k', null, 'x')).rejects.toThrow('invalid_input');
    await expect(save(who, 'Décompte', 'r', 'k', null, 'x')).rejects.toThrow('invalid_input');
  });

  it('sector is copied from the doc type switch when there is one', async () => {
    await t.asAdmin((q) => q(`SELECT app.set_ai_doc_switch($1, 'cheque', true, 'test-model', '1.1.0', 'commun')`, [A.companyId]));
    const id = await save(as(A, 'finance'), 'cheque', 'inbox:2', 'montant', '100', '1000', '1.1.0');
    const s = await t.asAdmin((q) => q<{ sector: string | null }>('SELECT sector FROM ai_corrections WHERE id = $1', [id]));
    expect(s[0]!.sector).toBe('commun');
  });

  it('without purchase_prices.view (worker, magasin, driver) -> forbidden_role on save and on recent', async () => {
    for (const role of ['worker', 'magasin', 'driver'] as const) {
      await expect(save(as(A, role), 'decompte', 'inbox:w', 'k', null, 'x')).rejects.toThrow('forbidden_role');
      await expect(recent(as(A, role), 'decompte', 10)).rejects.toThrow('forbidden_role');
    }
    // achats holds purchase_prices.view: allowed.
    expect((await recent(as(A, 'achats'), 'decompte', 10)).length).toBeGreaterThan(0);
  });

  it('app_user has no direct SELECT on ai_corrections (even the owner) -> permission denied', async () => {
    await expect(t.asUser(as(A, 'owner'), (q) => q('SELECT 1 FROM public.ai_corrections'))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(as(A, 'achats'), (q) => q('SELECT 1 FROM public.ai_corrections'))).rejects.toThrow(/permission denied/);
  });

  it('recent_ai_corrections: NULL or empty doc_type -> invalid_input', async () => {
    await expect(recent(as(A, 'achats'), '', 10)).rejects.toThrow('invalid_input');
    await expect(
      t.asUser(as(A, 'achats'), (q) => q('SELECT 1 FROM app.recent_ai_corrections(NULL, 10)')),
    ).rejects.toThrow('invalid_input');
  });

  it('app_user cannot write the table directly', async () => {
    await expect(
      t.asUser(as(A, 'owner'), (q) =>
        q(
          `INSERT INTO ai_corrections (company_id, doc_type, source_ref, field_key, pack_version, fixed_by)
           VALUES ($1, 'decompte', 'r', 'k', '1', $2)`,
          [A.companyId, A.userIds.owner],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('recent_ai_corrections: newest first, own company only, limit capped at 50', async () => {
    const who = as(A, 'achats');
    for (let i = 0; i < 55; i++) await save(who, 'attachement', `inbox:r${i}`, `k${i}`, null, 'x');
    // fixed_at is now() per save; on a coarse clock several saves share one instant and "newest" is a tie
    // (#193). Give the rows distinct, increasing instants so the order under test is the real one.
    await t.asAdmin((q) =>
      q(
        `UPDATE ai_corrections SET fixed_at = timestamptz '2026-01-01 00:00:00+00' + substring(field_key from 2)::int * interval '1 second'
          WHERE company_id = $1 AND doc_type = 'attachement'`,
        [A.companyId],
      ),
    );
    const r = await recent(who, 'attachement', 500);
    expect(r).toHaveLength(50);
    expect(r[0]!.field_key).toBe('k54');
    expect(r.every((x) => x.company_id === A.companyId)).toBe(true);
    expect((await recent(who, 'attachement', 3)).map((x) => x.field_key)).toEqual(['k54', 'k53', 'k52']);
    await expect(recent(who, 'attachement', 0)).rejects.toThrow('invalid_input');
  });
});

describe('company isolation', () => {
  it("company B cannot read A's corrections, sectors or switches", async () => {
    await t.asAdmin((q) => q(`SELECT app.admin_add_company_sector($1, 'btp')`, [A.companyId]));
    await save(as(A, 'achats'), 'decompte', 'inbox:iso', 'k', null, 'x');
    const allA = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM ai_corrections WHERE company_id = $1', [A.companyId]));
    expect(allA[0]!.n).toBeGreaterThan(0);
    expect(await countRows(as(A, 'worker'), 'company_sectors')).toBe(1);
    expect(await countRows(as(A, 'worker'), 'ai_doc_switches')).toBeGreaterThan(0);
    for (const table of ['company_sectors', 'ai_doc_switches']) {
      expect([table, await countRows(as(B, 'owner'), table)]).toEqual([table, 0]);
    }
    expect(await recent(as(B, 'owner'), 'decompte', 50)).toEqual([]);
    // B's own correction stays B's.
    await save(as(B, 'achats'), 'decompte', 'inbox:b', 'k', null, 'y');
    const fromB = await recent(as(B, 'owner'), 'decompte', 50);
    expect(fromB).toHaveLength(1);
    expect(fromB[0]!.company_id).toBe(B.companyId);
  });
});

describe('deleting corrections', () => {
  it('non-owner cannot delete corrections -> forbidden_role; owner deletes -> gone', async () => {
    const id = await save(as(A, 'achats'), 'decompte', 'inbox:del', 'k', null, 'x');
    await expect(t.asUser(as(A, 'achats'), (q) => q('SELECT app.delete_ai_corrections($1::uuid[])', [[id]]))).rejects.toThrow('forbidden_role');
    const n = await t.asUser(as(A, 'owner'), (q) => q<{ v: number }>('SELECT app.delete_ai_corrections($1::uuid[]) AS v', [[id]]));
    expect(n[0]!.v).toBe(1);
    const left = await t.asAdmin((q) => q('SELECT 1 FROM ai_corrections WHERE id = $1', [id]));
    expect(left).toHaveLength(0);
    // The delete is in the audit trail.
    const audit = await t.asAdmin((q) => q<{ action: string }>(`SELECT action FROM audit_log WHERE table_name = 'ai_corrections' AND row_id = $1`, [id]));
    expect(audit.map((r) => r.action)).toEqual(['delete']);
  });

  it("another company's ids are silently not found (0 deleted, row kept); unknown id too", async () => {
    const idA = await save(as(A, 'achats'), 'decompte', 'inbox:keep', 'k', null, 'x');
    const n = await t.asUser(as(B, 'owner'), (q) => q<{ v: number }>('SELECT app.delete_ai_corrections($1::uuid[]) AS v', [[idA, randomUUID()]]));
    expect(n[0]!.v).toBe(0);
    expect(await t.asAdmin((q) => q('SELECT 1 FROM ai_corrections WHERE id = $1', [idA]))).toHaveLength(1);
  });
});

describe('switches and sectors (admin only)', () => {
  it('app_user cannot call set_ai_doc_switch or admin_add_company_sector -> permission denied', async () => {
    await expect(
      t.asUser(as(A, 'owner'), (q) => q(`SELECT app.set_ai_doc_switch($1, 'decompte', true, 'm', '1.0.1')`, [A.companyId])),
    ).rejects.toThrow(/permission denied/);
    await expect(t.asUser(as(A, 'owner'), (q) => q(`SELECT app.admin_add_company_sector($1, 'negoce')`, [A.companyId]))).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      t.asUser(as(A, 'owner'), (q) => q(`INSERT INTO ai_doc_switches (company_id, doc_type, enabled) VALUES ($1, 'decompte', true)`, [A.companyId])),
    ).rejects.toThrow(/permission denied/);
  });

  it('switch defaults to off', async () => {
    await t.asAdmin((q) => q(`INSERT INTO ai_doc_switches (company_id, doc_type) VALUES ($1, 'cps')`, [B.companyId]));
    const r = await t.asUser(as(B, 'owner'), (q) => q<{ enabled: boolean }>(`SELECT enabled FROM ai_doc_switches WHERE doc_type = 'cps'`));
    expect(r).toEqual([{ enabled: false }]);
    // A doc type with no row: no row at all (the server reads "no row" as off).
    expect(await t.asUser(as(B, 'owner'), (q) => q(`SELECT 1 FROM ai_doc_switches WHERE doc_type = 'avis_ao'`))).toHaveLength(0);
  });

  it('set_ai_doc_switch: on needs model and pack version; off keeps them; unknown company -> not_found', async () => {
    const set = (on: boolean, model: string | null, pv: string | null, co = A.companyId) =>
      t.asAdmin((q) => q('SELECT app.set_ai_doc_switch($1, $2, $3, $4, $5)', [co, 'decompte', on, model, pv]));
    await expect(set(true, null, '1.0.1')).rejects.toThrow('invalid_input');
    await expect(set(true, 'm', null)).rejects.toThrow('invalid_input');
    await set(true, 'test-model', '1.0.1');
    await set(false, null, null);
    const r = await t.asAdmin((q) =>
      q<{ enabled: boolean; model: string; pack_version: string; set_at: Date | null }>(
        `SELECT enabled, model, pack_version, set_at FROM ai_doc_switches WHERE company_id = $1 AND doc_type = 'decompte'`,
        [A.companyId],
      ),
    );
    expect(r[0]).toMatchObject({ enabled: false, model: 'test-model', pack_version: '1.0.1' });
    expect(r[0]!.set_at).not.toBeNull();
    await expect(set(true, 'm', '1', randomUUID())).rejects.toThrow('not_found');
  });

  it("admin_add_company_sector: idempotent; 'commun' and unknown codes refused", async () => {
    const add = (s: string) => t.asAdmin((q) => q('SELECT app.admin_add_company_sector($1, $2)', [B.companyId, s]));
    await add('amenagement');
    await add('amenagement');
    const r = await t.asAdmin((q) => q<{ sector: string }>('SELECT sector FROM company_sectors WHERE company_id = $1', [B.companyId]));
    expect(r).toEqual([{ sector: 'amenagement' }]);
    await expect(add('commun')).rejects.toThrow('invalid_input');
    await expect(add('peche')).rejects.toThrow('invalid_input');
  });
});
