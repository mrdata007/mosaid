// Synthetic tenants only. clone-company must never leave a copied row pointing at a user who is not in the copy.
// Catalog-driven: every FK and CHECK on a copied table that involves a user column needs a decision here.
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { cloneCompany } from '../src/cli/clone-company.js';
import { nullFields, zeroFields } from '../src/cli/company-copy-data.js';
import { copyTables } from '../src/cli/company-copy-policy.js';
import { newDataKey } from '../src/files/crypto.js';

let t: TestDb;
let source: InvoicingCo;
let root: string;
const master = { id: 'test', key: newDataKey() };
const query = <T>(sql: string, params: unknown[] = []) => t.db.query<T>(sql, params);

// A copy has no seats. An FK to app.company_record_actors is historical authorship: the copy carries the actors
// (ids remapped with pg_temp.copy_id), so those columns need no decision. An FK to users or memberships is a
// real seat or a real person: it must be nulled or the row left out of the copy (company-copy-data.ts).
// key = table.column. 'null' must be listed in nullFields; 'filtered' rows are left out (copyWhere).
const seatColumns: Record<string, 'null' | 'filtered'> = {
  'capture_results.decided_by': 'filtered',
  'companies.text_chat_by': 'null',
  'companies.voice_chat_by': 'null',
  'customers.salesperson_user_id': 'null',
  'discount_limits.user_id': 'filtered',
  'employees.user_id': 'null',
  'opportunities.salesperson_user_id': 'null',
  'projects.manager_user_id': 'null',
  'rep_scopes.user_id': 'filtered',
  'tenders.responsible_user_id': 'null',
};
// CHECKs that read a column the copy rewrites (a seat column set to NULL, or a reset field). The copy must still
// satisfy each one: say how. Checks that only read actor columns stay true because copy_id keeps NULL as NULL.
const checkDecisions: Record<string, string> = {
  'capture_results.capture_results_check': 'decided rows (with decided_by) are left out by copyWhere; pending rows keep status pending with decided_at and decided_by NULL',
  'companies.companies_ai_consent_version_check': 'version, by and at are all NULL together',
  'companies.companies_paid_dates': 'paid_until and grace_until are both NULL (a copy never carries a subscription); the check allows it',
  'companies.companies_portal_code_format': 'portal_code is NULL; the check allows it',
  'companies.companies_text_chat_notice': 'text_chat is set false in the same row as the notice, by and at going NULL',
  'companies.companies_text_chat_notice_check': 'notice is NULL',
  'companies.companies_voice_chat_notice': 'voice_chat is false, notice, by and at are NULL',
  'companies.companies_voice_chat_notice_check': 'notice is NULL',
  'discount_limits.discount_limits_check': 'rows with a user_id are left out; role rows keep role_id',
  'rep_scopes.rep_scopes_check': 'rows with a user_id are left out; role rows keep role_id',
  'employees.employees_day_rate_centimes_check': 'NULL passes',
  'employees.employees_hourly_cost_centimes_check': 'set to 0, within the range',
  'inbox_items.inbox_items_ai_reserved': 'the three reserve fields are cleared together',
  'inbox_items.inbox_items_check5': 'received / reading rows become failed (copied_not_read), because next_attempt_at is cleared',
  'ledger_settings.ledger_settings_check': 'live is false and live_at is NULL together',
  'run_step_totals.run_step_totals_labour_centimes_check': 'set to 0, within the range',
  'step_events.step_events_check1': 'device_id is NULL; the check allows it',
  'step_events.step_events_hourly_cost_centimes_check': 'set to 0, within the range',
  'timesheet_lines.timesheet_lines_hourly_cost_centimes_check': 'set to 0, within the range',
};

async function userColumns() {
  const copied = ['companies', ...copyTables].map((x) => (x.includes('.') ? x : 'public.' + x));
  return query<{ tbl: string; col: string; ref: string }>(
    `SELECT n.nspname||'.'||r.relname AS tbl, a.attname AS col, fr.relname AS ref
       FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid JOIN pg_namespace n ON n.oid=r.relnamespace
       JOIN pg_class fr ON fr.oid=c.confrelid JOIN pg_namespace fn ON fn.oid=fr.relnamespace
       CROSS JOIN LATERAL unnest(c.conkey) k JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k
      WHERE c.contype='f' AND a.attname<>'company_id' AND (fn.nspname||'.'||fr.relname) IN
            ('public.users','public.memberships','app.company_record_actors')
        AND (n.nspname||'.'||r.relname)=ANY($1::text[]) ORDER BY 1,2`,
    [copied],
  );
}
const short = (tbl: string) => tbl.replace(/^public\./, '');

beforeAll(async () => {
  t = await createTestDb();
  root = await mkdtemp(join(tmpdir(), 'mosaid-clone-refs-'));
  source = await seedInvoicing(t, 'Refs workshop');
  await mkdir(join(root, source.co.companyId));
});
afterAll(async () => {
  await t?.db.close();
  if (root) await rm(root, { recursive: true, force: true });
});

it('every seat reference (users / memberships) on a copied table has a decision, and every decision is applied', async () => {
  const cols = await userColumns();
  const seat = cols.filter((c) => c.ref !== 'company_record_actors').map((c) => short(c.tbl) + '.' + c.col);
  expect(seat.sort(), 'add the new column to seatColumns and to company-copy-data.ts, or point it at app.company_record_actors').toEqual(
    Object.keys(seatColumns).sort(),
  );
  for (const [key, how] of Object.entries(seatColumns)) {
    const [table, column] = key.split('.') as [string, string];
    if (how === 'null') expect(nullFields[table], key).toContain(column);
  }
});

it('every CHECK that reads a rewritten or seat column has a decision', async () => {
  const cols = await userColumns();
  const rewritten = new Map<string, Set<string>>();
  const add = (table: string, col: string) => rewritten.set(table, (rewritten.get(table) ?? new Set()).add(col));
  for (const c of cols) if (c.ref !== 'company_record_actors') add(short(c.tbl), c.col);
  for (const [table, list] of [...Object.entries(nullFields), ...Object.entries(zeroFields)]) for (const col of list) add(table, col);
  const checks = await query<{ tbl: string; name: string; cols: string[] }>(
    `SELECT r.relname AS tbl, c.conname AS name,
            ARRAY(SELECT a.attname::text FROM unnest(c.conkey) k JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k) AS cols
       FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid JOIN pg_namespace n ON n.oid=r.relnamespace
      WHERE c.contype='c' AND n.nspname='public' AND r.relname=ANY($1::text[])`,
    [[...rewritten.keys()]],
  );
  const hit = checks.filter((c) => c.cols.some((x) => rewritten.get(c.tbl)!.has(x))).map((c) => c.tbl + '.' + c.name);
  expect(hit.sort(), 'a new CHECK reads a column the copy rewrites: decide how the copy keeps it true').toEqual(
    Object.keys(checkDecisions).sort(),
  );
});

it('clones a company with text chat on, started / posted / cancelled stock counts and every kind of inbox item', async () => {
  const sourceId = source.co.companyId;
  const owner = source.co.userIds.owner;
  const where = source.cat.warehouse;
  await query(
    `UPDATE companies SET text_chat=true, text_chat_notice='v1', text_chat_at=now(), text_chat_by=$2 WHERE id=$1`,
    [sourceId, owner],
  );
  await query(`INSERT INTO stock_counts(company_id,location_id,scope,status,started_by) VALUES ($1,$2,'all','draft',$3)`, [
    sourceId,
    where,
    owner,
  ]);
  const [other] = await query<{ id: string }>(
    `INSERT INTO locations(company_id,kind,name) VALUES ($1,'warehouse','Depot refs') RETURNING id`,
    [sourceId],
  );
  await query(
    `INSERT INTO stock_counts(company_id,location_id,scope,status,started_by,cancelled_by,cancelled_at)
     VALUES ($1,$2,'all','cancelled',$3,$3,now())`,
    [sourceId, other!.id, owner],
  );
  await query(
    `INSERT INTO stock_counts(company_id,location_id,scope,status,number,year,started_by,posted_by,posted_at)
     VALUES ($1,$2,'all','posted',1,2026,$3,$3,now())`,
    [sourceId, other!.id, owner],
  );
  for (const [status, attempt] of [
    ['received', true],
    ['reading', true],
    ['proposed', false],
    ['failed', false],
  ] as const) {
    // 1222 (W5-5b): reading / proposed require hr_gate = 'clear' (enforced by inbox_items_hr_gate_lock).
    await query(
      `INSERT INTO inbox_items(company_id,sender_user_id,status,hr_gate,client_event_id,next_attempt_at)
       VALUES ($1,$2,$3,'clear',gen_random_uuid(),CASE WHEN $4::boolean THEN now() END)`,
      [sourceId, owner, status, attempt],
    );
  }
  await query(
    `INSERT INTO inbox_items(company_id,sender_user_id,status,client_event_id,decided_by,decided_at)
     VALUES ($1,$2,'done',gen_random_uuid(),$2,now())`,
    [sourceId, owner],
  );
  // 1579: pending capture_result is copied; rejected capture_result (decided_by set) is filtered out.
  const [capPending] = await query<{ id: string }>(
    `INSERT INTO inbox_items(company_id,sender_user_id,status,hr_gate,capture_mode,check_reason,client_event_id)
     VALUES ($1,$2,'needs_check','clear','handwritten','capture_review',gen_random_uuid()) RETURNING id`,
    [sourceId, owner],
  );
  await query(
    `INSERT INTO capture_results(company_id,item_id,mode,reading,status)
     VALUES ($1,$2,'handwritten','{"mode":"handwritten"}'::jsonb,'pending')`,
    [sourceId, capPending!.id],
  );
  const [capRejected] = await query<{ id: string }>(
    `INSERT INTO inbox_items(company_id,sender_user_id,status,hr_gate,capture_mode,client_event_id,decided_by,decided_at)
     VALUES ($1,$2,'rejected','clear','handwritten',gen_random_uuid(),$2,now()) RETURNING id`,
    [sourceId, owner],
  );
  await query(
    `INSERT INTO capture_results(company_id,item_id,mode,reading,status,decided_by,decided_at)
     VALUES ($1,$2,'handwritten','{"mode":"handwritten"}'::jsonb,'rejected',$3,now())`,
    [sourceId, capRejected!.id, owner],
  );

  const { id } = await cloneCompany(t.db, root, master, sourceId, 'Refs workshop (copie test)');

  expect(await query('SELECT text_chat,text_chat_notice,text_chat_at,text_chat_by FROM companies WHERE id=$1', [id])).toEqual([
    { text_chat: false, text_chat_notice: null, text_chat_at: null, text_chat_by: null },
  ]);
  expect(await query('SELECT status,count(*)::int AS n FROM stock_counts WHERE company_id=$1 GROUP BY 1 ORDER BY 1', [id])).toEqual([
    { status: 'cancelled', n: 1 },
    { status: 'draft', n: 1 },
    { status: 'posted', n: 1 },
  ]);
  expect(
    await query('SELECT status,check_reason,next_attempt_at FROM inbox_items WHERE company_id=$1 ORDER BY status,check_reason', [id]),
  ).toEqual([
    { status: 'done', check_reason: null, next_attempt_at: null },
    { status: 'failed', check_reason: 'copied_not_read', next_attempt_at: null },
    { status: 'failed', check_reason: 'copied_not_read', next_attempt_at: null },
    { status: 'failed', check_reason: null, next_attempt_at: null },
    { status: 'needs_check', check_reason: 'capture_review', next_attempt_at: null },
    { status: 'proposed', check_reason: null, next_attempt_at: null },
    { status: 'rejected', check_reason: null, next_attempt_at: null },
  ]);
  expect(await query('SELECT status,decided_by,decided_at FROM capture_results WHERE company_id=$1', [id])).toEqual([
    { status: 'pending', decided_by: null, decided_at: null },
  ]);

  // No user column of the copy holds a real user, and no seat exists in the copy.
  expect(await query('SELECT 1 FROM memberships WHERE company_id=$1', [id])).toEqual([]);
  for (const c of await userColumns()) {
    const key = c.tbl === 'public.companies' ? 'id' : 'company_id';
    const inActors = `EXISTS (SELECT FROM app.company_record_actors a WHERE a.company_id=$1 AND a.user_id=x.${c.col})`;
    const bad = await query(
      `SELECT 1 FROM ${c.tbl} x WHERE x.${key}=$1 AND x.${c.col} IS NOT NULL AND
         (EXISTS (SELECT FROM users u WHERE u.id=x.${c.col}) OR ${c.ref === 'company_record_actors' ? 'NOT ' : ''}${inActors})`,
      [id],
    );
    expect(bad, c.tbl + '.' + c.col).toEqual([]);
  }
}, 120000);
