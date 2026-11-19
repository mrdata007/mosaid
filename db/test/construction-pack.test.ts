// 0175 the construction pack switch:
//   - back-fill: sectors known and none construction -> off; btp / amenagement (alone or mixed) or no
//     sector -> on
//   - default on for a new company; app.construction_pack_on() reads the session's company only
//   - app.set_construction_pack: owner only (admin / users.manage holder -> forbidden_role), NULL ->
//     invalid_event, same value -> no audit row; off then on keeps every row (nothing deleted)
//   - app.construction_pack_codes(): the 9 pack codes, all real permission codes
import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPglite } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let A: InvoicingCo;
let B: InvoicingCo;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Pack A');
  B = await seedInvoicing(t, 'Pack B');
});
afterAll(async () => {
  await t.db.close();
});

const flag = async (companyId: string) =>
  (await t.asAdmin((q) => q<{ on: boolean }>('SELECT construction_pack AS on FROM companies WHERE id = $1', [companyId])))[0]!.on;
const err = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
};

describe('0175 back-fill', () => {
  it('sectors known and none construction -> off; btp, amenagement, mixed or no sector -> on', { timeout: 180_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'db-0175-'));
    for (const f of readdirSync(MIGRATIONS_DIR)) if (/^\d{4}_.*\.sql$/.test(f) && f < '0175') copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
    const db = await openPglite();
    try {
      await migrate(db, dir);
      const mk = async (name: string, sectors: string[]) => {
        const id = (await db.query<{ id: string }>('INSERT INTO companies (name) VALUES ($1) RETURNING id::text AS id', [name]))[0]!.id;
        for (const s of sectors) await db.query('INSERT INTO company_sectors (company_id, sector) VALUES ($1, $2)', [id, s]);
        return id;
      };
      const ids = {
        negoce: await mk('Négoce', ['negoce']),
        fab: await mk('Atelier', ['fabrication', 'negoce']),
        btp: await mk('BTP', ['btp']),
        amen: await mk('Aménagement', ['amenagement']),
        mixed: await mk('Mixte', ['fabrication', 'amenagement']),
        none: await mk('Sans secteur', []),
      };
      copyFileSync(join(MIGRATIONS_DIR, '0175_construction_pack.sql'), join(dir, '0175_construction_pack.sql'));
      expect(await migrate(db, dir)).toEqual(['0175']);
      const got: Record<string, boolean> = {};
      for (const [k, id] of Object.entries(ids)) {
        got[k] = (await db.query<{ on: boolean }>('SELECT construction_pack AS on FROM companies WHERE id = $1', [id]))[0]!.on;
      }
      expect(got).toEqual({ negoce: false, fab: false, btp: true, amen: true, mixed: true, none: true });
    } finally {
      await db.close();
    }
  });
});

describe('the switch', () => {
  it('a new company starts with the pack on; construction_pack_on() reads the session company', async () => {
    expect(await flag(A.co.companyId)).toBe(true);
    expect((await t.asUser(A.as('ventes'), (q) => q<{ on: boolean }>('SELECT app.construction_pack_on() AS on')))[0]!.on).toBe(true);
  });

  it('owner only: admin and ventes -> forbidden_role; NULL -> invalid_event', async () => {
    expect(await err(t.asUser(A.as('admin'), (q) => q('SELECT app.set_construction_pack(false)')))).toContain('forbidden_role');
    expect(await err(t.asUser(A.as('ventes'), (q) => q('SELECT app.set_construction_pack(false)')))).toContain('forbidden_role');
    expect(await err(t.asUser(A.as('owner'), (q) => q('SELECT app.set_construction_pack(NULL)')))).toContain('invalid_event');
    expect(await flag(A.co.companyId)).toBe(true);
  });

  it('app_user cannot write the column directly', async () => {
    expect(await err(t.asUser(A.as('owner'), (q) => q('UPDATE companies SET construction_pack = false')))).toContain('permission denied');
  });

  it('off then on: only the own company changes, every row kept, one audit row per real change', async () => {
    const counts = async () =>
      (
        await t.asAdmin((q) =>
          q<{ p: string; s: string; a: string }>(
            `SELECT (SELECT count(*) FROM projects)::text AS p, (SELECT count(*) FROM project_lots)::text AS s,
                    (SELECT count(*) FROM audit_log WHERE table_name = 'companies' AND row_id = $1)::text AS a`,
            [A.co.companyId],
          ),
        )
      )[0]!;
    // a chantier, so there is pack data to keep
    await t.asUser(A.as('owner'), (q) =>
      q(`SELECT app.create_chantier_once(gen_random_uuid(), NULL, 'Villa Pack', NULL, '{}'::jsonb, 'direct', ARRAY['Gros œuvre'])`),
    );
    const before = await counts();
    expect((await t.asUser(A.as('owner'), (q) => q<{ on: boolean }>('SELECT app.set_construction_pack(false) AS on')))[0]!.on).toBe(false);
    expect(await flag(A.co.companyId)).toBe(false);
    expect(await flag(B.co.companyId)).toBe(true);
    expect((await t.asUser(A.as('ventes'), (q) => q<{ on: boolean }>('SELECT app.construction_pack_on() AS on')))[0]!.on).toBe(false);
    expect((await t.asUser(B.as('ventes'), (q) => q<{ on: boolean }>('SELECT app.construction_pack_on() AS on')))[0]!.on).toBe(true);
    // same value again: no change
    await t.asUser(A.as('owner'), (q) => q('SELECT app.set_construction_pack(false)'));
    const off = await counts();
    expect(off.p).toBe(before.p);
    expect(off.s).toBe(before.s);
    expect(Number(off.a) - Number(before.a)).toBe(1);
    await t.asUser(A.as('owner'), (q) => q('SELECT app.set_construction_pack(true)'));
    const on = await counts();
    expect(on.p).toBe(before.p);
    expect(Number(on.a) - Number(before.a)).toBe(2);
    expect(await flag(A.co.companyId)).toBe(true);
  });

  it('follows the activity: a wholesale sector turns it off, btp on again; once the owner chose, sectors no longer change it', async () => {
    const C = await seedInvoicing(t, 'Négoce Tanger');
    const addSector = (s: string) => t.asAdmin((q) => q('SELECT app.admin_add_company_sector($1, $2)', [C.co.companyId, s]));
    const dropSector = (s: string) => t.asAdmin((q) => q('DELETE FROM company_sectors WHERE company_id = $1 AND sector = $2', [C.co.companyId, s]));
    expect(await flag(C.co.companyId)).toBe(true); // no sector yet: activity unknown
    await addSector('negoce');
    expect(await flag(C.co.companyId)).toBe(false);
    await addSector('fabrication');
    expect(await flag(C.co.companyId)).toBe(false);
    await addSector('amenagement');
    expect(await flag(C.co.companyId)).toBe(true);
    await dropSector('amenagement');
    expect(await flag(C.co.companyId)).toBe(false);
    // the owner turns it on by hand: a sector change no longer moves it
    await t.asUser(C.as('owner'), (q) => q('SELECT app.set_construction_pack(true)'));
    expect(await flag(C.co.companyId)).toBe(true);
    await addSector('btp');
    await dropSector('btp');
    expect(await flag(C.co.companyId)).toBe(true);
    // the other companies are not touched by C's sectors
    expect(await flag(B.co.companyId)).toBe(true);
  });

  it('pack codes: 9 codes, every one a real permission', async () => {
    const r = await t.asAdmin((q) =>
      q<{ c: string; known: boolean }>('SELECT c, EXISTS (SELECT 1 FROM permissions p WHERE p.code = c) AS known FROM unnest(app.construction_pack_codes()) AS c'),
    );
    expect(r.map((x) => x.c).sort()).toEqual(
      ['attendance.approve', 'attendance.draft', 'site_requests.draft', 'sites.manage', 'sites.view', 'sites.view_all', 'tenders.manage', 'tenders.submit', 'tenders.view'].sort(),
    );
    expect(r.every((x) => x.known)).toBe(true);
  });
});
