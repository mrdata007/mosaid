// 0974 on an existing database (lead MUST-FIX on #236): a company whose payroll rubrics were seeded BEFORE 0974 gets
// the two new rubrics (assurance_sante, remboursement_frais) once, and the behaviours of its seeded allowances; a
// company never seeded gets nothing; running the data step again changes nothing. Invented companies only.
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openPglite } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { MIGRATIONS_DIR } from '../src/testing.js';

const FILE = '0974_payroll_cimr_exempt_insurance.sql';

it('0974 seeds the two new rubrics once for companies already seeded, sets the behaviours, and a rerun adds none', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'db-0974-'));
  const db = await openPglite();
  try {
    for (const f of readdirSync(MIGRATIONS_DIR)) if (/^\d{4}_.*\.sql$/.test(f) && f < '0974') copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
    await migrate(db, dir);
    const [seeded] = await db.query<{ id: string }>(`INSERT INTO companies (name) VALUES ('Atelier paie ancien fictif') RETURNING id::text AS id`);
    const [never] = await db.query<{ id: string }>(`INSERT INTO companies (name) VALUES ('Atelier sans paie fictif') RETURNING id::text AS id`);
    // The rubrics as the pre-0974 seed made them (0969: 26 rows, no behaviour).
    await db.query(
      `INSERT INTO pay_rubrics (company_id, code, label_fr, label_ar, kind, in_cnss_base, in_ir_base, in_seniority_base, in_overtime_base,
                                ledger_key, system, active, position)
       SELECT $1, r.code, r.label_fr, r.label_ar, r.kind, r.in_cnss_base, r.in_ir_base, r.in_seniority_base, r.in_overtime_base,
              r.ledger_key, true, r.active, r."position"
         FROM app._payroll_rubric_seed() r`, [seeded!.id]);
    const count = async (company: string) =>
      (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM pay_rubrics WHERE company_id = $1', [company]))[0]!.n;
    expect(await count(seeded!.id)).toBe(26);

    copyFileSync(join(MIGRATIONS_DIR, FILE), join(dir, FILE));
    expect(await migrate(db, dir)).toEqual(['0974']);
    const rows = () => db.query<{ code: string; behaviour: string | null; exempt_code: string | null; active: boolean; ledger_key: string }>(
      `SELECT code, behaviour, exempt_code, active, ledger_key FROM pay_rubrics
        WHERE company_id = $1 AND (behaviour IS NOT NULL OR code IN ('assurance_sante', 'remboursement_frais')) ORDER BY position`, [seeded!.id]);
    const expected = [
      { code: 'indemnite_transport', behaviour: 'exempt_allowance', exempt_code: 'transport', active: false, ledger_key: 'payroll_allowances' },
      { code: 'prime_panier', behaviour: 'exempt_allowance', exempt_code: 'panier', active: false, ledger_key: 'payroll_allowances' },
      { code: 'indemnite_representation', behaviour: 'exempt_allowance', exempt_code: 'representation', active: false, ledger_key: 'payroll_allowances' },
      { code: 'assurance_sante', behaviour: 'health_insurance', exempt_code: null, active: true, ledger_key: 'payroll_insurance' },
      { code: 'remboursement_frais', behaviour: null, exempt_code: null, active: true, ledger_key: 'payroll_allowances' },
    ];
    expect(await rows()).toEqual(expected);
    expect(await count(seeded!.id)).toBe(28);
    expect(await count(never!.id)).toBe(0);

    // The data step again (between its markers in the migration): nothing added, nothing changed.
    const sql = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
    const step = /-- 0974 data step \(begin\)[^\n]*\n([\s\S]*?)-- 0974 data step \(end\)/.exec(sql)?.[1];
    expect(step).toBeTruthy();
    await db.exec(step!);
    expect(await count(seeded!.id)).toBe(28);
    expect(await count(never!.id)).toBe(0);
    expect(await rows()).toEqual(expected);
  } finally {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 300_000);
