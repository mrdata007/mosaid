// 0742 upgrade: the database is built up to 0741, owners switch official invoicing on and off by hand (audited),
// then 0742 is applied. A company whose owner switched it OFF himself gets invoicing_switched_off_at (from the audit
// log) and is never switched back on by an approval; one never switched off is left free. Test data only.
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrate } from '../src/migrate.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
const staged = mkdtempSync(join(tmpdir(), 'mosaid-0742-backfill-'));
const stage = (name: string) => copyFileSync(join(MIGRATIONS_DIR, name), join(staged, name));

beforeAll(async () => {
  for (const name of readdirSync(MIGRATIONS_DIR)) {
    if (/^\d{4}_.*\.sql$/.test(name) && name.slice(0, 4) < '0742') stage(name);
  }
  t = await createTestDb(staged);
  await t.asAdmin((q) => q('UPDATE invoice_mention_rules SET verified = true WHERE required'));
}, 180_000);
afterAll(async () => {
  await t?.db.close();
  rmSync(staged, { recursive: true, force: true });
});

const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const setLive = (who: UserCtx, on: boolean) => t.asUser(who, (q) => q('SELECT app.set_invoicing_live($1)', [on]));
const offAt = async (c: InvoicingCo) =>
  (await admin<{ off: string | null; live: boolean }>('SELECT invoicing_switched_off_at::text AS off, invoicing_live AS live FROM companies WHERE id = $1', [c.co.companyId]))[0]!;

it('backfills "switched off by the owner" from the audit log, then an approval respects it', async () => {
  const off = await seedInvoicing(t, 'Coupée par le patron', { live: false });
  const neverOn = await seedInvoicing(t, 'Jamais en service', { live: false });
  const onNow = await seedInvoicing(t, 'Toujours en service', { live: false });
  // before 0742: the owner's own switch, audited
  await setLive(off.as('owner'), true);
  await setLive(off.as('owner'), false);
  await setLive(onNow.as('owner'), true);

  stage('0742_invoicing_switches_on_by_itself.sql');
  await migrate(t.db, staged);

  expect((await offAt(off)).off).not.toBeNull();
  expect((await offAt(neverOn)).off).toBeNull();
  expect(await offAt(onNow)).toMatchObject({ off: null, live: true });

  // the owner of the company he switched off saves his details and they are approved: it stays off
  for (const c of [off, neverOn]) {
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.set_company_legal_details('{"phone": "0522000099"}'::jsonb)`));
    const check = (await admin<{ id: string }>(`SELECT id::text FROM text_checks WHERE company_id = $1 AND subject_type = 'company_legal' AND status = 'waiting'`, [c.co.companyId]))[0]!.id;
    await t.asUser(c.as('checker'), (q) => q('SELECT app.decide_text_check($1, true)', [check]));
  }
  expect((await offAt(off)).live).toBe(false);
  expect((await offAt(neverOn)).live).toBe(true);
});
