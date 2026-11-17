// Task 3: gap-free document numbers per (company, doc_type, year).
// app.next_document_number is called by document-creating functions only; tests call it as admin.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
});

afterAll(async () => {
  await t.db.close();
});

async function next(companyId: string, docType: string, year: number): Promise<number> {
  const rows = await t.asAdmin((q) =>
    q<{ n: number }>('SELECT app.next_document_number($1, $2, $3) AS n', [companyId, docType, year]),
  );
  return Number(rows[0]?.n);
}

describe('app.next_document_number', () => {
  it('counts 1, 2, 3 for the same company / type / year', async () => {
    expect(await next(A.companyId, 'production_run', 2026)).toBe(1);
    expect(await next(A.companyId, 'production_run', 2026)).toBe(2);
    expect(await next(A.companyId, 'production_run', 2026)).toBe(3);
  });

  it('each company / type / year has its own counter', async () => {
    expect(await next(A.companyId, 'project', 2026)).toBe(1);
    expect(await next(A.companyId, 'production_run', 2027)).toBe(1);
    expect(await next(B.companyId, 'production_run', 2026)).toBe(1);
  });

  it('a rolled-back transaction gives its number back (no gap)', async () => {
    await expect(
      t.asAdmin(async (q) => {
        const rows = await q<{ n: number }>('SELECT app.next_document_number($1, $2, $3) AS n', [A.companyId, 'production_run', 2026]);
        expect(Number(rows[0]?.n)).toBe(4);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await next(A.companyId, 'production_run', 2026)).toBe(4);
  });

  it('rejects a doc_type that is not lowercase letters and underscores', async () => {
    await expect(next(A.companyId, 'Invoice 1', 2026)).rejects.toThrow(/check constraint/);
    await expect(next(A.companyId, '', 2026)).rejects.toThrow(/check constraint/);
  });

  it('rejects an unknown company', async () => {
    await expect(next('99999999-9999-4999-8999-999999999999', 'project', 2026)).rejects.toThrow(/foreign key/);
  });
});

describe('document_counters as app_user', () => {
  const ownerA = () => ({ userId: A.userIds.owner, companyId: A.companyId });

  it('app_user cannot call next_document_number', async () => {
    await expect(
      t.asUser(ownerA(), (q) => q(`SELECT app.next_document_number($1, 'project', 2026)`, [A.companyId])),
    ).rejects.toThrow(/permission denied/);
  });

  it('app_user cannot write counters', async () => {
    await expect(t.asUser(ownerA(), (q) => q('UPDATE document_counters SET last_number = 0'))).rejects.toThrow(/permission denied/);
    await expect(
      t.asUser(ownerA(), (q) =>
        q(`INSERT INTO document_counters (company_id, doc_type, year, last_number) VALUES ($1, 'x', 2026, 0)`, [A.companyId]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(t.asUser(ownerA(), (q) => q('DELETE FROM document_counters'))).rejects.toThrow(/permission denied/);
  });

  it("owner, office and checker read only their company's counters; other roles read none", async () => {
    for (const role of ['owner', 'office', 'checker'] as const) {
      const rows = await t.asUser({ userId: A.userIds[role], companyId: A.companyId }, (q) =>
        q<{ company_id: string }>('SELECT DISTINCT company_id::text FROM document_counters'),
      );
      expect(rows).toEqual([{ company_id: A.companyId }]);
    }
    for (const role of ['worker', 'warehouse', 'rep', 'driver'] as const) {
      const rows = await t.asUser({ userId: A.userIds[role], companyId: A.companyId }, (q) =>
        q<{ n: number }>('SELECT count(*)::int AS n FROM document_counters'),
      );
      expect(rows[0]?.n).toBe(0);
    }
    const wrong = await t.asUser({ userId: A.userIds.owner, companyId: B.companyId }, (q) =>
      q<{ n: number }>('SELECT count(*)::int AS n FROM document_counters'),
    );
    expect(wrong[0]?.n).toBe(0);
  });
});
