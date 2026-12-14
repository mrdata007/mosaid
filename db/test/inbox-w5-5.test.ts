// W5-5 (1220-1222) database tests:
//   - 1220 (W5-5a): external channels, nullable sender_user_id & files.created_by with CHECKs,
//                   external_sender masked in audit_log, inbox_accept_external (accept/refuse),
//                   inbox_list(external) & inbox_counts('external').
//   - 1221 (W5-5c): inbox_upload_links CRUD + inbox.manage permission, companies.inbox_public default false
//                   + owner switch, auth.inbox_public_submit caps + duplicate + read-only/blocked plan.
//   - 1222 (W5-5b): inbox_hr_terms seeded FR+AR, app.inbox_hr_route into walled RH Drive tree,
//                   app.inbox_release_from_rh (inbox.process + employees.edit, audited),
//                   app.inbox_confirm_not_hr, AND ALL THREE MANDATORY DATABASE LOCKS:
//                   (a) intake.next_jobs returns ONLY hr_gate = 'clear' (and accepted if external),
//                   (b) trigger refuses status 'reading' / 'proposed' for hr_gate <> 'clear' or unaccepted external,
//                   (c) inbox_items & files policies + inbox ops hide hr_gate IN ('pending','hr','unknown')
//                       when app._payroll_ai_channel() is true (even for Owner!).
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let C: InvoicingCo;
let Z: InvoicingCo;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> =>
  (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin((q) => q<T>(sql, params));
const asAuth = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return q<T>(sql, params);
  });
const asAiUser = <T extends Record<string, unknown>>(who: UserCtx, sql: string, params: unknown[] = []) =>
  t.asUser(who, async (q) => {
    await q("SELECT set_config('app.ai_channel', '1', true)");
    return q<T>(sql, params);
  });
const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toThrow(new RegExp(code));

async function ensureKey(companyId: string): Promise<string> {
  const rows = await asAuth<{ key_id: string }>(
    `SELECT key_id::text FROM auth.inbox_public_upload_key($1::uuid, gen_random_uuid(), $2)`,
    [companyId, `k1:${'A'.repeat(80)}`],
  );
  return rows[0]!.key_id;
}

async function internalPage(who: UserCtx, content: string = randomUUID()): Promise<string> {
  const k = await val<string>(who, `SELECT key_id::text AS v FROM app.inbox_upload_key(gen_random_uuid(), $1)`, [
    `k1:${'A'.repeat(80)}`,
  ]);
  const id = randomUUID();
  await val(who, `SELECT app.register_inbox_file($1, 'application/pdf', 1024, $2, $3::uuid)::text AS v`, [
    id,
    sha(content),
    k,
  ]);
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Inbox W5-5 Co');
  Z = await seedInvoicing(t, 'Inbox W5-5 Other');
  await admin(
    `INSERT INTO role_permissions (company_id, role_id, permission_code)
     SELECT r.company_id, r.id, tp.permission_code FROM company_roles r
       JOIN template_role_permissions tp ON tp.template_key = r.template_key AND tp.permission_code LIKE 'inbox.%'
      WHERE r.company_id IN ($1, $2) ON CONFLICT DO NOTHING`,
    [C.co.companyId, Z.co.companyId],
  );
}, 180_000);

afterAll(async () => {
  await t?.db.close();
});

describe('1220: external channels, nullable constraints, audit masking', () => {
  it('enforces CHECKs on nullable sender_user_id and files.created_by', async () => {
    // Non-inbox file cannot have NULL created_by
    await fails(
      admin(
        `INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by)
         VALUES (gen_random_uuid(), $1, 'document', 'application/pdf', 100, $2, NULL)`,
        [C.co.companyId, sha('no-creator-doc')],
      ),
      'files_created_by_external_check',
    );
    // Internal channel cannot have NULL sender_user_id
    await fails(
      admin(
        `INSERT INTO inbox_items (company_id, channel, sender_user_id, external, client_event_id, next_attempt_at)
         VALUES ($1, 'upload', NULL, false, gen_random_uuid(), now())`,
        [C.co.companyId],
      ),
      'inbox_items_external_sender_check',
    );
    // External upload_link channel requires external=true, external_sender, upload_link_id, sender_user_id=NULL
    await fails(
      admin(
        `INSERT INTO inbox_items (company_id, channel, sender_user_id, external, external_sender, client_event_id, next_attempt_at)
         VALUES ($1, 'upload_link', $2, true, '{}'::jsonb, gen_random_uuid(), now())`,
        [C.co.companyId, C.co.userIds.owner],
      ),
      'inbox_items_external_sender_check',
    );
    // share_target is accepted as an internal channel
    const shareId = (
      await admin<{ id: string }>(
        `INSERT INTO inbox_items (company_id, channel, sender_user_id, external, client_event_id, next_attempt_at)
         VALUES ($1, 'share_target', $2, false, gen_random_uuid(), now()) RETURNING id::text`,
        [C.co.companyId, C.co.userIds.rep],
      )
    )[0]!.id;
    expect(shareId).toBeTruthy();
  });
});

describe('1221: per-company upload links and public submit', () => {
  it('companies.inbox_public defaults to false; only owner can toggle; AI channel refused', async () => {
    const status = (await t.asUser(C.as('owner'), (q) => q<{ on: boolean; is_owner: boolean }>('SELECT * FROM app.inbox_public_status()')))[0]!;
    expect(status).toEqual({ on: false, is_owner: true });
    await fails(val(C.as('achats'), 'SELECT app.set_company_inbox_public(true) AS v'), 'forbidden_role');
    await fails(asAiUser(C.as('owner'), 'SELECT app.set_company_inbox_public(true)'), 'forbidden_role');
    expect(await val<boolean>(C.as('owner'), 'SELECT app.set_company_inbox_public(true) AS v')).toBe(true);
  });

  it('inbox_links CRUD requires inbox.manage, increments version on rotate, and enforces daily caps', async () => {
    await fails(val(C.as('rep'), `SELECT app.inbox_links_create('Test', NULL, NULL, 30, 30, 52428800) AS v`), 'forbidden_role');
    const created = await val<{ id: string; version: number; active: boolean }>(
      C.as('owner'),
      `SELECT app.inbox_links_create('Fournisseurs Casa', NULL, NULL, 30, 2, 52428800) AS v`,
    );
    expect(created.version).toBe(1);
    expect(created.active).toBe(true);

    const rotated = await val<{ id: string; version: number }>(
      C.as('owner'),
      `SELECT app.inbox_links_rotate($1::uuid) AS v`,
      [created.id],
    );
    expect(rotated.version).toBe(2);

    // Old version 1 refused by auth.inbox_public_submit
    const keyId = await ensureKey(C.co.companyId);
    await fails(
      asAuth(
        `SELECT * FROM auth.inbox_public_submit($1::uuid, 1, gen_random_uuid(), 'application/pdf', 1000, $2, $3::uuid, 'test', '{"name":"Ali"}'::jsonb)`,
        [created.id, sha('old-ver'), keyId],
      ),
      'not_found',
    );

    // Version 2 succeeds twice (max_files_per_day = 2), third hits quota_exceeded
    const s1 = (
      await asAuth<{ item_id: string }>(
        `SELECT item_id::text FROM auth.inbox_public_submit($1::uuid, 2, gen_random_uuid(), 'application/pdf', 1000, $2, $3::uuid, 'Facture 1', '{"name":"Fournisseur Ext","phone":"0600000001"}'::jsonb)`,
        [created.id, sha('pub-1'), keyId],
      )
    )[0]!;
    expect(s1.item_id).toBeTruthy();

    // Audit log masks external_sender PII
    const audit = await admin<{ new_row: Record<string, unknown> }>(
      `SELECT new_row FROM audit_log WHERE table_name = 'inbox_items' AND row_id = $1 ORDER BY id DESC LIMIT 1`,
      [s1.item_id],
    );
    expect(audit[0]!.new_row.external_sender).toBe('[masqué]');
    expect(audit[0]!.new_row.note).toBe('[masqué]');

    // Duplicate SHA-256 detected on second upload
    const s2 = (
      await asAuth<{ item_id: string; duplicate_of: string | null }>(
        `SELECT item_id::text, duplicate_of::text FROM auth.inbox_public_submit($1::uuid, 2, gen_random_uuid(), 'application/pdf', 1000, $2, $3::uuid, 'Facture 1 bis', '{"name":"Fournisseur Ext"}'::jsonb)`,
        [created.id, sha('pub-1'), keyId],
      )
    )[0]!;
    expect(s2.duplicate_of).toBe(s1.item_id);

    // Third upload hits per-link daily cap (max_files_per_day = 2)
    await fails(
      asAuth(
        `SELECT * FROM auth.inbox_public_submit($1::uuid, 2, gen_random_uuid(), 'application/pdf', 1000, $2, $3::uuid, 'Facture 3', '{}'::jsonb)`,
        [created.id, sha('pub-3'), keyId],
      ),
      'quota_exceeded',
    );

    // Revoke invalidates link
    await val(C.as('owner'), `SELECT app.inbox_links_revoke($1::uuid)::text AS v`, [created.id]);
    const meta = (await asAuth<{ revoked_at: string | null }>(`SELECT revoked_at::text FROM auth.inbox_public_link_get($1::uuid)`, [created.id]))[0]!;
    expect(meta.revoked_at).not.toBeNull();
  });
});

describe('1222: RH gatekeeper + THREE MANDATORY DATABASE LOCKS', () => {
  it('seeds FR + AR strong and weak terms and hides direct table from app_user', async () => {
    await expect(t.asUser(C.as('owner'), (q) => q('SELECT * FROM inbox_hr_terms'))).rejects.toThrow(/permission denied/);
    const terms = await asAuth<{ term: string; lang: string; strength: string }>('SELECT * FROM auth.inbox_hr_terms_list()');
    expect(terms.some((x) => x.lang === 'fr' && x.strength === 'strong' && x.term === 'bulletin de paie')).toBe(true);
    expect(terms.some((x) => x.lang === 'ar' && x.strength === 'strong' && x.term === 'ورقة الأداء')).toBe(true);
    expect(terms.some((x) => x.lang === 'fr' && x.strength === 'weak' && x.term === 'cnss')).toBe(true);
    expect(terms.some((x) => x.lang === 'ar' && x.strength === 'weak' && x.term === 'الراتب')).toBe(true);
  });

  it('Lock (a), Lock (b), and Lock (c): DB blocks pending/hr/unknown from next_jobs, reading/proposed, and AI channels (even owner)', async () => {
    const fPending = await internalPage(C.as('achats'), 'pending-doc');
    const idPending = await val<string>(C.as('achats'), `SELECT app.inbox_upload_once($1, $2::uuid[], 'Note')::text AS v`, [
      randomUUID(),
      [fPending],
    ]);

    const fUnknown = await internalPage(C.as('achats'), 'unknown-doc');
    const idUnknown = await val<string>(C.as('achats'), `SELECT app.inbox_upload_once($1, $2::uuid[], 'Scan')::text AS v`, [
      randomUUID(),
      [fUnknown],
    ]);
    await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'unknown', 'no_readable_text')`, [idUnknown]);

    const fHr = await internalPage(C.as('achats'), 'hr-payslip');
    const idHr = await val<string>(C.as('achats'), `SELECT app.inbox_upload_once($1, $2::uuid[], 'Paie')::text AS v`, [
      randomUUID(),
      [fHr],
    ]);
    const routed = (await asAuth<{ hr_gate: string; drive_document_id: string }>(`SELECT hr_gate, drive_document_id::text FROM auth.inbox_apply_hr_gate($1::uuid, 'hr', 'strong:bulletin de paie')`, [idHr]))[0]!;
    expect(routed.hr_gate).toBe('hr');
    expect(routed.drive_document_id).toMatch(/^[0-9a-f-]{36}$/);

    const fClear = await internalPage(C.as('achats'), 'clear-invoice');
    const idClear = await val<string>(C.as('achats'), `SELECT app.inbox_upload_once($1, $2::uuid[], 'Facture')::text AS v`, [
      randomUUID(),
      [fClear],
    ]);
    await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'clear')`, [idClear]);

    // LOCK (a): intake.next_jobs returns ONLY idClear (never pending, unknown, or hr)
    const jobs = await asAuth<{ item_id: string }>('SELECT item_id::text FROM intake.next_jobs(50)');
    const jobIds = jobs.map((j) => j.item_id);
    expect(jobIds).toContain(idClear);
    expect(jobIds).not.toContain(idPending);
    expect(jobIds).not.toContain(idUnknown);
    expect(jobIds).not.toContain(idHr);
    // Reset idClear back to received for subsequent assertions
    await asAuth(`SELECT intake.job_failed($1::uuid, 'test')`, [idClear]);

    // LOCK (b): trigger refuses status = 'reading' or 'proposed' for any hr_gate <> 'clear'
    for (const blockedId of [idPending, idUnknown, idHr]) {
      await fails(admin(`UPDATE inbox_items SET status = 'reading', next_attempt_at = now() WHERE id = $1`, [blockedId]), 'hr_gate_blocked');
      await fails(admin(`UPDATE inbox_items SET status = 'proposed', next_attempt_at = NULL WHERE id = $1`, [blockedId]), 'hr_gate_blocked');
    }

    // LOCK (c): on AI channel (app.ai_channel = '1'), EVEN OWNER cannot see pending / unknown / hr rows or files
    const aiRows = await asAiUser<{ id: string }>(C.as('owner'), `SELECT id::text FROM inbox_items WHERE id = ANY($1::uuid[])`, [
      [idPending, idUnknown, idHr, idClear],
    ]);
    expect(aiRows.map((r) => r.id)).toEqual([idClear]);

    const aiList = await asAiUser<{ item: { id: string } }>(C.as('owner'), `SELECT app.inbox_list(NULL, NULL, false, 200, 0, NULL) AS item`);
    const aiListIds = aiList.map((r) => r.item.id);
    expect(aiListIds).toContain(idClear);
    expect(aiListIds).not.toContain(idPending);
    expect(aiListIds).not.toContain(idUnknown);
    expect(aiListIds).not.toContain(idHr);

    await fails(asAiUser(C.as('owner'), `SELECT app.inbox_get($1::uuid)`, [idHr]), 'not_found');
    await fails(asAiUser(C.as('owner'), `SELECT app.inbox_get($1::uuid)`, [idUnknown]), 'not_found');
    await fails(asAiUser(C.as('owner'), `SELECT app.inbox_get($1::uuid)`, [idPending]), 'not_found');

    // Files policy also hides non-clear inbox files AND RH-routed drive files on AI channel (even for Owner!)
    const aiFiles = await asAiUser<{ id: string }>(C.as('owner'), `SELECT id::text FROM files WHERE id = ANY($1::uuid[])`, [
      [fPending, fUnknown, fHr, fClear],
    ]);
    expect(aiFiles.map((f) => f.id)).toEqual([fClear]);

    // Drive policy hides the RH-routed document from Owner on AI channel too
    const aiDriveDocs = await asAiUser<{ id: string }>(C.as('owner'), `SELECT id::text FROM drive_documents WHERE id = $1`, [
      routed.drive_document_id,
    ]);
    expect(aiDriveDocs).toEqual([]);

    // Non-RH human (achats: no employees.edit) cannot see the HR-routed item or release it
    await fails(val(C.as('achats'), `SELECT app.inbox_get($1::uuid) AS v`, [idHr]), 'not_found');
    await fails(val(C.as('achats'), `SELECT app.inbox_release_from_rh($1::uuid)::text AS v`, [idHr]), 'forbidden_role');
    await fails(val(C.as('achats'), `SELECT app.inbox_confirm_not_hr($1::uuid)::text AS v`, [idHr]), 'not_found');

    // Human confirm_not_hr clears idUnknown
    await val(C.as('achats'), `SELECT app.inbox_confirm_not_hr($1::uuid)::text AS v`, [idUnknown]);
    const uRow = (await admin<{ hr_gate: string; status: string }>(`SELECT hr_gate, status FROM inbox_items WHERE id = $1`, [idUnknown]))[0]!;
    expect(uRow).toEqual({ hr_gate: 'clear', status: 'received' });

    // Owner (human session: has inbox.process + employees.edit) can release false-positive idHr (audited)
    await fails(asAiUser(C.as('owner'), `SELECT app.inbox_release_from_rh($1::uuid)`, [idHr]), 'forbidden_role');
    await val(C.as('owner'), `SELECT app.inbox_release_from_rh($1::uuid)::text AS v`, [idHr]);
    const hrAfter = (await admin<{ hr_gate: string; hr_gate_reason: string; hr_drive_document_id: string | null; status: string }>(
      `SELECT hr_gate, hr_gate_reason, hr_drive_document_id::text, status FROM inbox_items WHERE id = $1`,
      [idHr],
    ))[0]!;
    expect(hrAfter).toEqual({ hr_gate: 'clear', hr_gate_reason: 'released_from_rh', hr_drive_document_id: null, status: 'received' });
    const fHrKind = (await admin<{ kind: string }>(`SELECT kind FROM files WHERE id = $1`, [fHr]))[0]!.kind;
    expect(fHrKind).toBe('inbox');
  });

  it('external clear item is blocked by Lock (a) & Lock (b) until accepted via inbox.accept_external', async () => {
    const link = await val<{ id: string; version: number }>(
      C.as('owner'),
      `SELECT app.inbox_links_create('Fournisseur Test', NULL, NULL, 30, 30, 52428800) AS v`,
    );
    const keyId = await ensureKey(C.co.companyId);
    const fileId = randomUUID();
    const sub = (
      await asAuth<{ item_id: string }>(
        `SELECT item_id::text FROM auth.inbox_public_submit($1::uuid, $2, $3::uuid, 'application/pdf', 512, $4, $5::uuid, 'Facture', '{"name":"Atlas"}'::jsonb)`,
        [link.id, link.version, fileId, sha('ext-clear-1'), keyId],
      )
    )[0]!;
    await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'clear')`, [sub.item_id]);

    // Before acceptance: Lock (a) excludes it from next_jobs, Lock (b) refuses 'reading', counts shows external
    const beforeJobs = await asAuth<{ item_id: string }>('SELECT item_id::text FROM intake.next_jobs(50)');
    expect(beforeJobs.map((j) => j.item_id)).not.toContain(sub.item_id);
    await fails(admin(`UPDATE inbox_items SET status = 'reading', next_attempt_at = now() WHERE id = $1`, [sub.item_id]), 'hr_gate_blocked');

    const counts = await t.asUser(C.as('achats'), (q) => q<{ bucket: string; n: number }>('SELECT * FROM app.inbox_counts()'));
    expect(counts.find((c) => c.bucket === 'external')?.n).toBeGreaterThanOrEqual(1);

    // Accept external item -> now eligible
    await val(C.as('achats'), `SELECT app.inbox_accept_external($1::uuid, true)::text AS v`, [sub.item_id]);
    const acceptedRow = (await admin<{ accepted_by: string | null }>(`SELECT accepted_by::text FROM inbox_items WHERE id = $1`, [sub.item_id]))[0]!;
    expect(acceptedRow.accepted_by).toBe(C.co.userIds.achats);
  });

  it('rejects GUC spoofing on app.inbox_hr_route across tenants and unprivileged callers; private helper & 3-arg _inbox_access locked down', async () => {
    const f = await internalPage(C.as('achats'), 'guc-spoof-target');
    const targetId = await val<string>(C.as('achats'), `SELECT app.inbox_upload_once($1, $2::uuid[], 'Facture') ::text AS v`, [
      randomUUID(),
      [f],
    ]);

    // Cross-tenant attacker (Company Z owner) spoofing app.inbox_hr_routing = 'on' MUST fail with not_found
    await fails(
      t.asUser(Z.as('owner'), async (q) => {
        await q(`SELECT set_config('app.inbox_hr_routing', 'on', true)`);
        return q(`SELECT app.inbox_hr_route($1::uuid)`, [targetId]);
      }),
      'not_found',
    );

    // Same-company unprivileged user (rep, no inbox.process) spoofing GUC MUST fail with forbidden_role
    await fails(
      t.asUser(C.as('rep'), async (q) => {
        await q(`SELECT set_config('app.inbox_hr_routing', 'on', true)`);
        return q(`SELECT app.inbox_hr_route($1::uuid)`, [targetId]);
      }),
      'forbidden_role',
    );

    // Target item untouched (still pending, no RH drive doc)
    const after = (await admin<{ hr_gate: string; hr_drive_document_id: string | null }>(
      `SELECT hr_gate, hr_drive_document_id::text FROM inbox_items WHERE id = $1`,
      [targetId],
    ))[0]!;
    expect(after).toEqual({ hr_gate: 'pending', hr_drive_document_id: null });

    // Private helper app._inbox_hr_route_internal is not callable by app_user OR app_auth
    await fails(val(C.as('owner'), `SELECT app._inbox_hr_route_internal($1::uuid) AS v`, [targetId]), 'permission denied');
    await fails(asAuth(`SELECT app._inbox_hr_route_internal($1::uuid)`, [targetId]), 'permission denied');

    // Legacy 3-arg app._inbox_access(uuid, uuid, text) is dropped
    const legacy = await admin<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname = '_inbox_access' AND p.pronargs = 3`,
    );
    expect(legacy[0]!.n).toBe(0);
  });

  it('inbox_bin_once / inbox_restore_once / inbox_bin_list refuse non-clear items on AI channel and HR items for non-RH (no existence oracle)', async () => {
    const fHr = await internalPage(C.as('owner'), 'bin-oracle-hr');
    const fPending = await internalPage(C.as('owner'), 'bin-oracle-pending');
    const idHr = await val<string>(C.as('owner'), `SELECT app.inbox_upload_once($1, $2::uuid[], 'Bulletin') ::text AS v`, [randomUUID(), [fHr]]);
    const idPending = await val<string>(C.as('owner'), `SELECT app.inbox_upload_once($1, $2::uuid[], 'Pending') ::text AS v`, [randomUUID(), [fPending]]);
    await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'hr', 'strong:bulletin de paie')`, [idHr]);

    // Unbinned HR & pending items: AI channel (even owner) gets not_found on BOTH bin AND restore (no existence oracle when binned_at IS NULL)
    await fails(asAiUser(C.as('owner'), `SELECT app.inbox_bin_once($1::uuid, $2::uuid)`, [randomUUID(), idHr]), 'not_found');
    await fails(asAiUser(C.as('owner'), `SELECT app.inbox_restore_once($1::uuid, $2::uuid)`, [randomUUID(), idHr]), 'not_found');
    await fails(asAiUser(C.as('owner'), `SELECT app.inbox_bin_once($1::uuid, $2::uuid)`, [randomUUID(), idPending]), 'not_found');
    await fails(asAiUser(C.as('owner'), `SELECT app.inbox_restore_once($1::uuid, $2::uuid)`, [randomUUID(), idPending]), 'not_found');

    // Non-RH human (achats: inbox.process, no employees.edit) gets not_found on HR item (both bin AND restore)
    await fails(val(C.as('achats'), `SELECT app.inbox_bin_once($1::uuid, $2::uuid)::text AS v`, [randomUUID(), idHr]), 'not_found');
    await fails(val(C.as('achats'), `SELECT app.inbox_restore_once($1::uuid, $2::uuid)::text AS v`, [randomUUID(), idHr]), 'not_found');

    // After binning pending item as human owner: AI channel still gets not_found on BOTH bin (no oracle when binned_at IS NOT NULL) and restore, and bin_list hides it
    await val(C.as('owner'), `SELECT app.inbox_bin_once($1::uuid, $2::uuid)::text AS v`, [randomUUID(), idPending]);
    await fails(asAiUser(C.as('owner'), `SELECT app.inbox_bin_once($1::uuid, $2::uuid)`, [randomUUID(), idPending]), 'not_found');
    await fails(asAiUser(C.as('owner'), `SELECT app.inbox_restore_once($1::uuid, $2::uuid)`, [randomUUID(), idPending]), 'not_found');
    const aiBinList = await asAiUser<{ v: { id: string } }>(C.as('owner'), `SELECT app.inbox_bin_list() AS v`);
    expect(aiBinList.map((r) => r.v.id)).not.toContain(idPending);
  });

  it('audit_log masks hr_gate_reason & hr_drive_document_id and hides HR/non-clear inbox_items audit rows on AI channel and for non-RH audit.view', async () => {
    const fHr = await internalPage(C.as('owner'), 'audit-hr-secret');
    const fPending = await internalPage(C.as('owner'), 'audit-pending-secret');
    const idHr = await val<string>(C.as('owner'), `SELECT app.inbox_upload_once($1, $2::uuid[], 'Doc') ::text AS v`, [randomUUID(), [fHr]]);
    const idPending = await val<string>(C.as('owner'), `SELECT app.inbox_upload_once($1, $2::uuid[], 'Doc2') ::text AS v`, [randomUUID(), [fPending]]);
    const routed = (await asAuth<{ hr_gate: string; drive_document_id: string }>(
      `SELECT hr_gate, drive_document_id::text FROM auth.inbox_apply_hr_gate($1::uuid, 'hr', 'strong:certificat medical')`,
      [idHr],
    ))[0]!;

    // Raw audit_log masks hr_gate_reason and hr_drive_document_id
    const rawAudit = await admin<{ new_row: Record<string, unknown> | null }>(
      `SELECT new_row FROM audit_log WHERE table_name = 'inbox_items' AND row_id = $1`,
      [idHr],
    );
    expect(rawAudit.length).toBeGreaterThanOrEqual(2);
    const rawText = JSON.stringify(rawAudit);
    expect(rawText).not.toContain('certificat medical');
    expect(rawText).not.toContain(routed.drive_document_id);
    expect(rawAudit.at(-1)!.new_row).toMatchObject({ hr_gate: 'hr', hr_gate_reason: '[masqué]', hr_drive_document_id: '[masqué]' });

    // Owner on AI channel sees ZERO audit_log rows for idHr or idPending
    const aiAudit = await asAiUser<{ row_id: string }>(
      C.as('owner'),
      `SELECT row_id FROM audit_log WHERE table_name = 'inbox_items' AND row_id = ANY ($1::text[])`,
      [[idHr, idPending]],
    );
    expect(aiAudit).toEqual([]);

    // Human owner (has audit.view + employees.edit) sees them
    const ownerAudit = await t.asUser(C.as('owner'), (q) =>
      q<{ row_id: string }>(`SELECT row_id FROM audit_log WHERE table_name = 'inbox_items' AND row_id = $1`, [idHr]),
    );
    expect(ownerAudit.length).toBeGreaterThanOrEqual(1);

    // Non-RH user granted audit.view (without employees.edit): sees ZERO audit rows for hr_gate = 'hr'
    await admin(
      `INSERT INTO role_permissions (company_id, role_id, permission_code)
       VALUES ($1, $2, 'costs.view'), ($1, $2, 'stock_value.view'), ($1, $2, 'audit.view')
       ON CONFLICT DO NOTHING`,
      [C.co.companyId, C.co.roleIds.achats],
    );
    const achatsAudit = await t.asUser(C.as('achats'), (q) =>
      q<{ row_id: string; hr_gate: string | null }>(
        `SELECT row_id, coalesce(new_row ->> 'hr_gate', old_row ->> 'hr_gate') AS hr_gate
           FROM audit_log WHERE table_name = 'inbox_items' AND row_id = $1`,
        [idHr],
      ),
    );
    expect(achatsAudit.filter((r) => r.hr_gate === 'hr')).toEqual([]);
  });

  it('replays the manual bill and all six opening reminder changes without accepting drift', async () => {
    const bill = readFileSync(new URL('../migrations/1513_inbox_bill_source.sql', import.meta.url), 'utf8');
    const reminders = readFileSync(new URL('../migrations/1515_opening_reminders.sql', import.meta.url), 'utf8');
    await t.db.exec(bill);
    await t.db.exec(reminders);
    expect(await admin("SELECT count(*)::int AS n FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'inbox_supplier_bill_source'"))
      .toEqual([{ n: 1 }]);
    const definitions = await admin<{ body: string }>(`SELECT pg_get_functiondef(sig::regprocedure) AS body
      FROM unnest(ARRAY['app.collection_queue()', 'app.collection_prepare(uuid,uuid[])', 'app.collection_due(date)',
        'app.collection_auto_claim(uuid,uuid,date,uuid[],text)', 'app.mail_c1_due(uuid,text,date)', 'app.mail_c3_due(uuid,text,date)']) AS t(sig)`);
    expect(definitions).toHaveLength(6);
    for (const { body } of definitions) {
      expect(body).not.toContain("coalesce(i.display_number, 'Solde antérieur')");
      expect(body.split("coalesce(i.display_number, nullif(i.opening_ref, ''), 'Solde antérieur')")).toHaveLength(2);
    }
    // Exercise the same drift check with malformed inputs, leaving the installed definitions intact.
    for (const expr of ["'unrelated'", "old_number || new_number", "new_number || new_number", "old_number || old_number"]) {
      await expect(t.db.exec(reminders.replace('pg_get_functiondef(sig::regprocedure)', expr)))
        .rejects.toThrow('unexpected opening reference');
    }
  });

  it('manual entry locks a cleared item once, retains all pages and rolls back on an invalid bill', async () => {
    const buyer = C.as('achats');
    const pages = [await internalPage(buyer, 'TEST-manual-1'), await internalPage(buyer, 'TEST-manual-2')];
    const item = await val<string>(buyer, 'SELECT app.inbox_upload_once($1, $2::uuid[], NULL)::text AS v', [randomUUID(), pages]);
    const sql = "SELECT app.propose_supplier_bill_with_source_once($1, NULL, 'invoice', $2::jsonb, '[]', NULL, $3)::text AS v";
    const args = [randomUUID(), JSON.stringify({ supplier_id: C.p.supplier, supplier_ref: 'TEST-07' }), item];
    await fails(val(buyer, sql, args), 'hr_gate_blocked');
    await val(buyer, 'SELECT app.inbox_confirm_not_hr($1)::text AS v', [item]);
    await fails(val(C.as('ventes'), sql, args), 'forbidden_role');
    await fails(val(Z.as('owner'), sql, args), 'not_found');
    await fails(val(buyer, sql, [args[0], JSON.stringify({ supplier_id: Z.p.supplier }), item]), 'not_found');
    expect(await val(buyer, 'SELECT linked_id AS v FROM inbox_items WHERE id = $1 AND company_id = $2', [item, C.co.companyId])).toBeNull();
    const bill = await val<string>(buyer, sql, args);
    expect(await val(buyer, sql, args)).toBe(bill);
    await fails(val(buyer, sql, [randomUUID(), args[1], item]), 'already_decided');
    expect(await admin('SELECT photo_path, supplier_ref FROM supplier_invoices WHERE id = $1 AND company_id = $2', [bill, C.co.companyId])).toEqual([
      { photo_path: `file:${pages[0]}`, supplier_ref: 'TEST-07' },
    ]);
    expect(await admin('SELECT linked_id, status, class FROM inbox_items WHERE id = $1 AND company_id = $2', [item, C.co.companyId])).toEqual([
      { linked_id: bill, status: 'drafted', class: 'supplier_invoice' },
    ]);
    expect(await admin('SELECT file_id FROM inbox_item_files WHERE item_id = $1 AND company_id = $2 ORDER BY page_no', [item, C.co.companyId]))
      .toEqual(pages.map(file_id => ({ file_id })));
  });

  it('auth.inbox_apply_hr_gate is one-way (idempotent on same verdict, already_decided on flip) and 6-arg bills.propose enforces hr_gate=clear + accepted', async () => {
    const f1 = await internalPage(C.as('achats'), 'one-way-hr');
    const id1 = await val<string>(C.as('achats'), `SELECT app.inbox_upload_once($1, $2::uuid[], 'Doc') ::text AS v`, [randomUUID(), [f1]]);
    const r1 = (await asAuth<{ hr_gate: string; drive_document_id: string }>(
      `SELECT hr_gate, drive_document_id::text FROM auth.inbox_apply_hr_gate($1::uuid, 'hr', 'strong:fiche de paie')`,
      [id1],
    ))[0]!;
    expect(r1.hr_gate).toBe('hr');
    // Re-applying same verdict is idempotent
    const r1Again = (await asAuth<{ hr_gate: string; drive_document_id: string }>(
      `SELECT hr_gate, drive_document_id::text FROM auth.inbox_apply_hr_gate($1::uuid, 'hr', 'strong:fiche de paie')`,
      [id1],
    ))[0]!;
    expect(r1Again).toEqual(r1);
    // Attempting to flip 'hr' -> 'clear' or 'unknown' raises already_decided
    await fails(asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'bypass')`, [id1]), 'already_decided');
    await fails(asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'unknown', 'bypass')`, [id1]), 'already_decided');

    // Same for 'unknown' -> cannot be flipped to 'clear' via auth.inbox_apply_hr_gate (only human inbox.confirm_not_hr)
    const f2 = await internalPage(C.as('achats'), 'one-way-unk');
    const id2 = await val<string>(C.as('achats'), `SELECT app.inbox_upload_once($1, $2::uuid[], 'Scan') ::text AS v`, [randomUUID(), [f2]]);
    await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'unknown', 'no_readable_text')`, [id2]);
    await fails(asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'bypass')`, [id2]), 'already_decided');

    // 6-arg bills.propose with a PO (app._propose_supplier_bill_with_order) rejects non-clear / unaccepted inbox file
    const poId = await val<string>(
      C.as('achats'),
      `SELECT app.create_purchase_order($1::uuid, jsonb_build_array(jsonb_build_object('item_id', $2::uuid, 'unit_id', $3::uuid, 'qty', 1, 'line_total_centimes', 120000, 'vat_centimes', 20000)), NULL)::text AS v`,
      [C.p.supplier, C.cat.wood, C.cat.piece],
    );
    await val(C.as('achats'), `SELECT app.send_purchase_order($1::uuid)::text AS v`, [poId]);
    const poLineId = (await admin<{ id: string }>(`SELECT id::text FROM purchase_order_lines WHERE purchase_order_id = $1 LIMIT 1`, [poId]))[0]!.id;
    const rcId = await val<string>(
      C.as('achats'),
      `SELECT app.draft_receipt($1::uuid, $2::uuid, NULL, NULL, jsonb_build_array(jsonb_build_object('item_id', $3::uuid, 'unit_id', $4::uuid, 'qty', 1, 'po_line_id', $5::uuid)), $6::uuid)::text AS v`,
      [randomUUID(), C.p.supplier, C.cat.wood, C.cat.piece, poLineId, poId],
    );
    await val(C.as('achats'), `SELECT app.post_receipt($1::uuid)::text AS v`, [rcId]);
    const header = JSON.stringify({
      supplier_id: C.p.supplier,
      supplier_ref: 'PO-W55-1',
      invoice_date: '2026-11-22',
      due_date: '2026-12-22',
      total_centimes: 120000,
      vat_centimes: 20000,
      corrects_id: null,
    });
    // f2 is still 'unknown' -> 6-arg propose_supplier_bill_once refuses with not_found
    await fails(
      val(
        C.as('achats'),
        `SELECT app.propose_supplier_bill_once($1::uuid, $2::uuid, 'invoice'::app.payable_kind, $3::jsonb, '[]'::jsonb, $4::uuid)::text AS v`,
        [randomUUID(), f2, header, poId],
      ),
      'not_found',
    );
    // Confirm f2 as not HR -> 6-arg propose_supplier_bill_once with PO succeeds!
    await val(C.as('achats'), `SELECT app.inbox_confirm_not_hr($1::uuid)::text AS v`, [id2]);
    const billId = await val<string>(
      C.as('achats'),
      `SELECT app.propose_supplier_bill_once($1::uuid, $2::uuid, 'invoice'::app.payable_kind, $3::jsonb, '[]'::jsonb, $4::uuid)::text AS v`,
      [randomUUID(), f2, header, poId],
    );
    expect(billId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('P1-7 upgrade + retry: a pre-W5-5 item (clear / pre_w5_5, never screened) goes back to pending on inbox.retry and is never claimed until a fresh local verdict; a human "not RH" is kept', async () => {
    const due = async () => {
      const rows = await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM intake.next_jobs(50)`);
      // Send every claimed item back so later steps start clean.
      for (const r of rows) await asAuth(`SELECT intake.job_failed($1, 't')`, [r.item_id]);
      return rows.map((r) => r.item_id);
    };
    const gateOf = async (id: string) =>
      (await admin<{ hr_gate: string; hr_gate_reason: string | null; status: string }>(
        `SELECT hr_gate, hr_gate_reason, status FROM inbox_items WHERE id = $1`,
        [id],
      ))[0]!;

    for (const oldStatus of ['proposed', 'needs_check'] as const) {
      // Built the way the 1222 backfill leaves a pre-W5-5 row on live: read before the gate existed.
      const f = await internalPage(C.as('achats'), `pre-w5-5-${oldStatus}`);
      const id = await val<string>(C.as('achats'), `SELECT app.inbox_upload_once($1, $2::uuid[], NULL)::text AS v`, [randomUUID(), [f]]);
      await admin(
        `UPDATE inbox_items SET hr_gate = 'clear', hr_gate_reason = 'pre_w5_5', status = $2, class = 'other', check_reason = CASE WHEN $2 = 'needs_check' THEN 'unreadable' END, next_attempt_at = NULL WHERE id = $1`,
        [id, oldStatus],
      );
      expect(await gateOf(id)).toEqual({ hr_gate: 'clear', hr_gate_reason: 'pre_w5_5', status: oldStatus });

      await val(C.as('achats'), `SELECT app.inbox_retry($1)::text AS v`, [id]);
      expect(await gateOf(id)).toEqual({ hr_gate: 'pending', hr_gate_reason: null, status: 'received' });
      // Lock (a): no reader claim before the gatekeeper's fresh verdict; it is queued for the gate.
      expect(await due()).not.toContain(id);
      expect((await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM auth.inbox_pending_gate_ids(100)`)).map((r) => r.item_id)).toContain(id);
      // The gate tick finds a payslip: filed under RH, still never claimed.
      const r = (await asAuth<{ hr_gate: string; drive_document_id: string | null }>(
        `SELECT hr_gate, drive_document_id::text FROM auth.inbox_apply_hr_gate($1::uuid, 'hr', 'strong:bulletin de paie')`,
        [id],
      ))[0]!;
      expect(r.hr_gate).toBe('hr');
      expect(r.drive_document_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(await due()).not.toContain(id);
    }

    // Same upgrade path with an invoice: fresh verdict 'clear' -> claimed for a new read.
    const fi = await internalPage(C.as('achats'), 'pre-w5-5-invoice');
    const inv = await val<string>(C.as('achats'), `SELECT app.inbox_upload_once($1, $2::uuid[], NULL)::text AS v`, [randomUUID(), [fi]]);
    await admin(
      `UPDATE inbox_items SET hr_gate = 'clear', hr_gate_reason = 'pre_w5_5', status = 'needs_check', class = 'other', check_reason = 'unreadable', next_attempt_at = NULL WHERE id = $1`,
      [inv],
    );
    await val(C.as('achats'), `SELECT app.inbox_retry($1)::text AS v`, [inv]);
    expect((await gateOf(inv)).hr_gate).toBe('pending');
    expect(await due()).not.toContain(inv);
    await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'clear')`, [inv]);
    expect(await due()).toContain(inv);

    // A human "Ce n'est pas un document RH" decision survives the retry (no second click needed).
    const fu = await internalPage(C.as('achats'), 'pre-w5-5-confirmed');
    const unk = await val<string>(C.as('achats'), `SELECT app.inbox_upload_once($1, $2::uuid[], NULL)::text AS v`, [randomUUID(), [fu]]);
    await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'unknown', 'no_readable_text')`, [unk]);
    await val(C.as('achats'), `SELECT app.inbox_confirm_not_hr($1::uuid)::text AS v`, [unk]);
    expect(await gateOf(unk)).toEqual({ hr_gate: 'clear', hr_gate_reason: 'confirmed_not_hr', status: 'received' });
    expect(await due()).toContain(unk);
    // The read came back as needs_check; the user asks for a new read.
    await admin(`UPDATE inbox_items SET status = 'needs_check', class = 'other', check_reason = 'unreadable', next_attempt_at = NULL WHERE id = $1`, [unk]);
    await val(C.as('achats'), `SELECT app.inbox_retry($1)::text AS v`, [unk]);
    expect(await gateOf(unk)).toEqual({ hr_gate: 'clear', hr_gate_reason: 'confirmed_not_hr', status: 'received' });
    expect(await due()).toContain(unk);
  });

  it('Fable S3 gate back-off: auth.inbox_gate_failed backs a pending item off (1, 2, 4, 8, 16 min), the 6th failure is unknown / gate_error; app_auth only; retry resets it', async () => {
    const pendingIds = async () =>
      (await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM auth.inbox_pending_gate_ids(100)`)).map((r) => r.item_id);
    const row = async (id: string) =>
      (await admin<{ hr_gate: string; hr_gate_reason: string | null; status: string; hr_gate_failures: number; wait_min: string | null }>(
        `SELECT hr_gate, hr_gate_reason, status, hr_gate_failures,
                round(extract(epoch FROM hr_gate_next_at - now()) / 60)::text AS wait_min
           FROM inbox_items WHERE id = $1`,
        [id],
      ))[0]!;
    const f = await internalPage(C.as('achats'), 'gate-backoff');
    const id = await val<string>(C.as('achats'), `SELECT app.inbox_upload_once($1, $2::uuid[], NULL)::text AS v`, [randomUUID(), [f]]);
    expect(await pendingIds()).toContain(id);

    for (const [k, wait] of [[1, '1'], [2, '2'], [3, '4'], [4, '8'], [5, '16']] as const) {
      const s = (await asAuth<{ s: string }>(`SELECT auth.inbox_gate_failed($1) AS s`, [id]))[0]!.s;
      expect([k, s]).toEqual([k, 'pending']);
      expect(await row(id)).toMatchObject({ hr_gate: 'pending', hr_gate_failures: k, wait_min: wait });
      // Backing off: not offered to the gate (nor ever to the reader) until it is due again.
      expect(await pendingIds()).not.toContain(id);
      await admin(`UPDATE inbox_items SET hr_gate_next_at = now() - interval '1 second' WHERE id = $1`, [id]);
      expect(await pendingIds()).toContain(id);
    }
    expect((await asAuth<{ s: string }>(`SELECT auth.inbox_gate_failed($1) AS s`, [id]))[0]!.s).toBe('unknown');
    expect(await row(id)).toMatchObject({ hr_gate: 'unknown', hr_gate_reason: 'gate_error', status: 'needs_check', hr_gate_failures: 6 });
    // No longer pending: further calls change nothing.
    expect((await asAuth<{ s: string }>(`SELECT auth.inbox_gate_failed($1) AS s`, [id]))[0]!.s).toBe('skipped');
    const claimed = await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM intake.next_jobs(50)`);
    for (const c of claimed) await asAuth(`SELECT intake.job_failed($1, 't')`, [c.item_id]);
    expect(claimed.map((c) => c.item_id)).not.toContain(id);
    // app_auth only.
    await fails(val(C.as('owner'), `SELECT auth.inbox_gate_failed($1)::text AS v`, [id]), 'permission denied');

    // A retry gives a fresh start: pending, failures and back-off cleared.
    const f2 = await internalPage(C.as('achats'), 'gate-backoff-retry');
    const id2 = await val<string>(C.as('achats'), `SELECT app.inbox_upload_once($1, $2::uuid[], NULL)::text AS v`, [randomUUID(), [f2]]);
    await asAuth(`SELECT auth.inbox_gate_failed($1)`, [id2]);
    await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'clear')`, [id2]);
    await admin(`UPDATE inbox_items SET status = 'needs_check', check_reason = 'unreadable', class = 'other', next_attempt_at = NULL WHERE id = $1`, [id2]);
    await val(C.as('achats'), `SELECT app.inbox_retry($1)::text AS v`, [id2]);
    expect(await row(id2)).toMatchObject({ hr_gate: 'pending', hr_gate_failures: 0, wait_min: null });
    expect(await pendingIds()).toContain(id2);
  });
});
