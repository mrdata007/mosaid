// Capture Slice 2 — DB tests for 1580_capture_whatsapp.sql (PGlite / Postgres).
// Covers:
//   - RLS enabled, deny-all app_user policy, zero direct grants on both new tables
//   - Function ACLs (app.* -> app_user only; auth.* -> app_auth only)
//   - Owner / inbox.manage management ops, payroll wall, cross-company isolation
//   - Global active phone_e164 uniqueness across companies (revoke -> rebind allowed)
//   - Masked audit log entries (raw E.164 phone never stored in audit_log)
//   - Fail-closed decoupling before 1579 (companies.capture_on absent -> capture_off)
//   - Full ingest lifecycle (simulating 1579 columns): dedup, SHA-256 dup, rate limits (30/hr/user, 300/day/co)
//   - RH gatekeeper wall preserved (all 3 locks of 1222: next_jobs, trigger lock, AI channel visibility)
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

const FAKE_WRAPPED = 'k1:' + randomBytes(60).toString('base64');
const FAKE_SHA = (tag: string) => tag.padEnd(64, '0').slice(0, 64);

let t: TestDb;
let a: InvoicingCo;
let b: InvoicingCo;

const asAuth = <T>(fn: (q: <R = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<R[]>) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return fn(q);
  });

const asAi = <T>(ctx: UserCtx, fn: (q: <R = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<R[]>) => Promise<T>) =>
  t.asUser(ctx, async (q) => {
    await q(`SELECT set_config('app.ai_channel', 'voice', true)`);
    return fn(q);
  });

async function registerWaFile(
  companyId: string,
  userId: string,
  shaTag: string,
  opts: { fileId?: string; mime?: string; bytes?: number } = {},
): Promise<string> {
  const fileId = opts.fileId ?? randomUUID();
  const candKey = randomUUID();
  const [key] = await asAuth((q) =>
    q<{ key_id: string }>('SELECT key_id::text FROM auth.whatsapp_upload_key($1::uuid, $2::uuid, $3::uuid, $4::text)', [
      companyId,
      userId,
      candKey,
      FAKE_WRAPPED,
    ]),
  );
  await asAuth((q) =>
    q(
      'SELECT auth.whatsapp_register_file($1::uuid, $2::uuid, $3::uuid, $4::text, $5::integer, $6::text, $7::uuid)',
      [companyId, userId, fileId, opts.mime ?? 'image/jpeg', opts.bytes ?? 1024, FAKE_SHA(shaTag), key!.key_id],
    ),
  );
  return fileId;
}

beforeAll(async () => {
  t = await createTestDb();
  a = await seedInvoicing(t, 'co-wa-a');
  b = await seedInvoicing(t, 'co-wa-b');
});

afterAll(async () => {
  await t.db.close();
});

describe('1580_capture_whatsapp — schema, RLS, and ACLs', () => {
  it('enables RLS, sets owner app_owner, and grants no direct access on new tables', async () => {
    const rows = await t.asAdmin((q) =>
      q<{
        name: string;
        owner: string;
        rls: boolean;
        policies: number;
        app_priv: boolean;
        auth_priv: boolean;
      }>(`
        SELECT c.relname AS name,
               pg_get_userbyid(c.relowner) AS owner,
               c.relrowsecurity AS rls,
               (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
               has_any_column_privilege('app_user', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES') AS app_priv,
               has_any_column_privilege('app_auth', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES') AS auth_priv
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname IN ('whatsapp_sender_links', 'whatsapp_inbound_messages')
         ORDER BY c.relname
      `),
    );
    expect(rows).toEqual([
      { name: 'whatsapp_inbound_messages', owner: 'app_owner', rls: true, policies: 1, app_priv: false, auth_priv: false },
      { name: 'whatsapp_sender_links', owner: 'app_owner', rls: true, policies: 1, app_priv: false, auth_priv: false },
    ]);

    await expect(t.asUser(a.as('owner'), (q) => q('SELECT * FROM public.whatsapp_sender_links'))).rejects.toMatchObject({
      code: '42501',
    });
    await expect(t.asUser(a.as('owner'), (q) => q('SELECT * FROM public.whatsapp_inbound_messages'))).rejects.toMatchObject({
      code: '42501',
    });
    await expect(asAuth((q) => q('SELECT * FROM public.whatsapp_sender_links'))).rejects.toMatchObject({
      code: '42501',
    });
    await expect(asAuth((q) => q('SELECT * FROM public.whatsapp_inbound_messages'))).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('restricts app.* functions to app_user and auth.* functions to app_auth only', async () => {
    const appFns = [
      'app.whatsapp_sender_link_set(uuid,text)',
      'app.whatsapp_sender_link_revoke(uuid,text)',
      'app.whatsapp_sender_links_list()',
    ];
    for (const sig of appFns) {
      const [row] = await t.asAdmin((q) =>
        q<{ u: boolean; a: boolean; p: boolean }>(`
          SELECT has_function_privilege('app_user', $1::regprocedure, 'EXECUTE') AS u,
                 has_function_privilege('app_auth', $1::regprocedure, 'EXECUTE') AS a,
                 has_function_privilege('public', $1::regprocedure, 'EXECUTE') AS p
        `, [sig]),
      );
      expect(row).toEqual({ u: true, a: false, p: false });
    }

    const authFns = [
      'auth.whatsapp_resolve_sender(text)',
      'auth.whatsapp_message_seen(text)',
      'auth.whatsapp_upload_key(uuid,uuid,uuid,text)',
      'auth.whatsapp_register_file(uuid,uuid,uuid,text,integer,text,uuid)',
      'auth.whatsapp_ingest_once(text,uuid,uuid,uuid,text,text)',
    ];
    for (const sig of authFns) {
      const [row] = await t.asAdmin((q) =>
        q<{ u: boolean; a: boolean; p: boolean }>(`
          SELECT has_function_privilege('app_user', $1::regprocedure, 'EXECUTE') AS u,
                 has_function_privilege('app_auth', $1::regprocedure, 'EXECUTE') AS a,
                 has_function_privilege('public', $1::regprocedure, 'EXECUTE') AS p
        `, [sig]),
      );
      expect(row).toEqual({ u: false, a: true, p: false });
    }
  });
});

describe('1580_capture_whatsapp — sender links, uniqueness, permissions, and audit', () => {
  const phone1 = '+212612345678';
  const phone2 = '+212698765432';

  it('enforces owner or inbox.manage and blocks AI channel via payroll wall', async () => {
    // Non-manager (ventes) is refused
    await expect(
      t.asUser(a.as('ventes'), (q) =>
        q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [a.co.userIds.ventes, phone1]),
      ),
    ).rejects.toThrow(/forbidden_role/);
    await expect(t.asUser(a.as('ventes'), (q) => q('SELECT app.whatsapp_sender_links_list()'))).rejects.toThrow(
      /forbidden_role/,
    );

    // AI channel is refused even for owner
    await expect(
      asAi(a.as('owner'), (q) =>
        q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [a.co.userIds.ventes, phone1]),
      ),
    ).rejects.toThrow(/ai_channel_denied|forbidden_role/);
    await expect(asAi(a.as('owner'), (q) => q('SELECT app.whatsapp_sender_links_list()'))).rejects.toThrow(
      /ai_channel_denied|forbidden_role/,
    );

    // Owner binds phone1 to ventes member in company A
    const [created] = await t.asUser(a.as('owner'), (q) =>
      q<{ r: { userId: string; phoneE164: string; active: boolean } }>(
        'SELECT app.whatsapp_sender_link_set($1::uuid, $2::text) AS r',
        [a.co.userIds.ventes, phone1],
      ),
    );
    expect(created!.r).toMatchObject({ userId: a.co.userIds.ventes, phoneE164: phone1, active: true });

    // Admin (inbox.manage) can also list
    const adminList = await t.asUser(a.as('admin'), (q) =>
      q<{ r: { phoneE164: string } }>('SELECT app.whatsapp_sender_links_list() AS r'),
    );
    expect(adminList.map((x) => x.r.phoneE164)).toEqual([phone1]);

    // Invalid E.164 format refused
    await expect(
      t.asUser(a.as('owner'), (q) =>
        q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [a.co.userIds.ventes, '0612345678']),
      ),
    ).rejects.toThrow(/invalid_input/);

    // Cross-company member cannot be linked by company A
    await expect(
      t.asUser(a.as('owner'), (q) =>
        q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [b.co.userIds.owner, phone2]),
      ),
    ).rejects.toThrow(/not_found/);

    // List only shows company A links
    const listA = await t.asUser(a.as('owner'), (q) =>
      q<{ r: { userId: string; phoneE164: string; active: boolean } }>('SELECT app.whatsapp_sender_links_list() AS r'),
    );
    expect(listA.map((x) => x.r.phoneE164)).toEqual([phone1]);

    const listB = await t.asUser(b.as('owner'), (q) =>
      q<{ r: { userId: string; phoneE164: string } }>('SELECT app.whatsapp_sender_links_list() AS r'),
    );
    expect(listB).toEqual([]);
  });

  it('enforces global active phone uniqueness across companies and allows rebind after revoke', async () => {
    // Same active phone on another user in company A -> refused
    await expect(
      t.asUser(a.as('owner'), (q) =>
        q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [a.co.userIds.owner, phone1]),
      ),
    ).rejects.toThrow(/phone_already_linked/);

    // Same active phone in company B -> refused without leaking company A
    await expect(
      t.asUser(b.as('owner'), (q) =>
        q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [b.co.userIds.ventes, phone1]),
      ),
    ).rejects.toThrow(/phone_already_linked/);

    // Company B cannot revoke company A's link
    await expect(
      t.asUser(b.as('owner'), (q) =>
        q('SELECT app.whatsapp_sender_link_revoke($1::uuid, $2::text)', [a.co.userIds.ventes, phone1]),
      ),
    ).rejects.toThrow(/not_found/);

    // Company A revokes phone1 (idempotent second revoke also succeeds)
    await t.asUser(a.as('owner'), (q) =>
      q('SELECT app.whatsapp_sender_link_revoke($1::uuid, $2::text)', [a.co.userIds.ventes, phone1]),
    );
    await t.asUser(a.as('owner'), (q) =>
      q('SELECT app.whatsapp_sender_link_revoke($1::uuid, $2::text)', [a.co.userIds.ventes, phone1]),
    );

    // Revoked phone resolves to empty
    const resolvedRevoked = await asAuth((q) =>
      q('SELECT * FROM auth.whatsapp_resolve_sender($1::text)', [phone1]),
    );
    expect(resolvedRevoked).toEqual([]);

    // Now company B can bind phone1 cleanly
    await t.asUser(b.as('owner'), (q) =>
      q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [b.co.userIds.ventes, phone1]),
    );

    // Company A trying to re-activate its old row fails because company B owns the active slot
    await expect(
      t.asUser(a.as('owner'), (q) =>
        q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [a.co.userIds.ventes, phone1]),
      ),
    ).rejects.toThrow(/phone_already_linked/);

    // Clean up: revoke B, rebind A for subsequent ingest tests
    await t.asUser(b.as('owner'), (q) =>
      q('SELECT app.whatsapp_sender_link_revoke($1::uuid, $2::text)', [b.co.userIds.ventes, phone1]),
    );
    await t.asUser(a.as('owner'), (q) =>
      q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [a.co.userIds.ventes, phone1]),
    );
  });

  it('masks phone_e164 in audit_log (never stores raw number)', async () => {
    const logs = await t.asAdmin((q) =>
      q<{ action: string; new_row: Record<string, unknown> }>(
        `SELECT action, new_row FROM public.audit_log WHERE table_name = 'whatsapp_sender_links' ORDER BY id`,
      ),
    );
    expect(logs.length).toBeGreaterThanOrEqual(3);
    for (const row of logs) {
      const serialized = JSON.stringify(row.new_row);
      expect(serialized).not.toContain(phone1);
      expect(row.new_row.phone_masked).toBe('***5678');
      expect(typeof row.new_row.phone_sha256_prefix).toBe('string');
    }
  });
});

describe('1580_capture_whatsapp — fail-closed before 1579 and full ingest after 1579 columns', () => {
  const senderPhone = '+212611223344';

  it('fails closed (capture_on = false, capture_off) when 1579 columns are absent', async () => {
    await t.asUser(a.as('owner'), (q) =>
      q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [a.co.userIds.ventes, senderPhone]),
    );
    const [resolved] = await asAuth((q) =>
      q<{ company_id: string; user_id: string; capture_on: boolean }>(
        'SELECT company_id::text, user_id::text, capture_on FROM auth.whatsapp_resolve_sender($1::text)',
        [senderPhone],
      ),
    );
    expect(resolved).toEqual({
      company_id: a.co.companyId,
      user_id: a.co.userIds.ventes,
      capture_on: false,
    });

    await expect(
      asAuth((q) =>
        q('SELECT auth.whatsapp_upload_key($1::uuid, $2::uuid, $3::uuid, $4::text)', [
          a.co.companyId,
          a.co.userIds.ventes,
          randomUUID(),
          FAKE_WRAPPED,
        ]),
      ),
    ).rejects.toThrow(/capture_off/);

    await expect(
      asAuth((q) =>
        q('SELECT auth.whatsapp_ingest_once($1::text, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text)', [
          'wamid.before1579',
          a.co.companyId,
          a.co.userIds.ventes,
          randomUUID(),
          'receipt',
          null,
        ]),
      ),
    ).rejects.toThrow(/capture_off/);
  });

  it('ingests cleanly once 1579 columns exist, enforces dedup, rate limits, and preserves RH wall', async () => {
    // Simulate S1A migration 1579_capture.sql columns in this test DB
    await t.asAdmin(async (q) => {
      await q(`ALTER TABLE public.companies ADD COLUMN capture_on boolean NOT NULL DEFAULT false`);
      await q(`ALTER TABLE public.inbox_items ADD COLUMN capture_mode text`);
    });

    // Still OFF by default -> fail closed
    const [offRow] = await asAuth((q) =>
      q<{ capture_on: boolean }>('SELECT capture_on FROM auth.whatsapp_resolve_sender($1::text)', [senderPhone]),
    );
    expect(offRow?.capture_on).toBe(false);

    // Turn capture_on ON for company A only
    await t.asAdmin((q) => q('UPDATE public.companies SET capture_on = true WHERE id = $1::uuid', [a.co.companyId]));

    // Ensure sender (ventes) holds inbox.submit
    await t.asAdmin((q) =>
      q(
        `INSERT INTO public.role_permissions (company_id, role_id, permission_code)
         SELECT m.company_id, m.role_id, 'inbox.submit'
           FROM public.memberships m
          WHERE m.company_id = $1::uuid AND m.user_id = $2::uuid
         ON CONFLICT DO NOTHING`,
        [a.co.companyId, a.co.userIds.ventes],
      ),
    );

    const [onRow] = await asAuth((q) =>
      q<{ company_id: string; user_id: string; capture_on: boolean }>(
        'SELECT company_id::text, user_id::text, capture_on FROM auth.whatsapp_resolve_sender($1::text)',
        [senderPhone],
      ),
    );
    expect(onRow).toEqual({
      company_id: a.co.companyId,
      user_id: a.co.userIds.ventes,
      capture_on: true,
    });

    // Ingest first message (capture_mode = 'invoice')
    const file1 = await registerWaFile(a.co.companyId, a.co.userIds.ventes, 'a1');
    const [item1] = await asAuth((q) =>
      q<{ id: string }>(
        'SELECT auth.whatsapp_ingest_once($1::text, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text)::text AS id',
        ['wamid.test.001', a.co.companyId, a.co.userIds.ventes, file1, 'invoice', 'Facture fournisseur'],
      ),
    );
    expect(item1?.id).toBeTruthy();

    // Check DB state: channel='whatsapp', external=false, hr_gate='pending', capture_mode='invoice'
    const [row1] = await t.asAdmin((q) =>
      q<{
        channel: string;
        external: boolean;
        hr_gate: string;
        status: string;
        capture_mode: string;
        sender_user_id: string;
      }>(
        `SELECT channel, external, hr_gate, status, capture_mode, sender_user_id::text
           FROM public.inbox_items WHERE id = $1::uuid`,
        [item1!.id],
      ),
    );
    expect(row1).toEqual({
      channel: 'whatsapp',
      external: false,
      hr_gate: 'pending',
      status: 'received',
      capture_mode: 'invoice',
      sender_user_id: a.co.userIds.ventes,
    });

    // Duplicate provider_message_id -> returns exact same item id, no second row
    const [seen] = await asAuth((q) =>
      q<{ s: boolean }>('SELECT auth.whatsapp_message_seen($1::text) AS s', ['wamid.test.001']),
    );
    expect(seen?.s).toBe(true);
    const [dupReplay] = await asAuth((q) =>
      q<{ id: string }>(
        'SELECT auth.whatsapp_ingest_once($1::text, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text)::text AS id',
        ['wamid.test.001', a.co.companyId, a.co.userIds.ventes, file1, 'invoice', 'Facture fournisseur'],
      ),
    );
    expect(dupReplay?.id).toBe(item1!.id);

    // Cross-company replay with same provider_message_id returns NULL (no cross-tenant leak)
    const [crossReplay] = await asAuth((q) =>
      q<{ id: string | null }>(
        'SELECT auth.whatsapp_ingest_once($1::text, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text)::text AS id',
        ['wamid.test.001', b.co.companyId, b.co.userIds.ventes, randomUUID(), 'receipt', null],
      ),
    );
    expect(crossReplay?.id).toBeNull();

    // RH wall Lock (a): intake.next_jobs MUST NOT claim hr_gate = 'pending' item
    const claimed = await asAuth((q) => q<{ item_id: string }>('SELECT item_id::text FROM intake.next_jobs(20)'));
    expect(claimed.map((r) => r.item_id)).not.toContain(item1!.id);

    // RH wall Lock (b): trigger refuses reading/proposed when hr_gate <> 'clear'
    await expect(
      t.asAdmin((q) => q(`UPDATE public.inbox_items SET status = 'reading' WHERE id = $1::uuid`, [item1!.id])),
    ).rejects.toThrow(/hr_gate_blocked/);

    // RH wall Lock (c): AI channel cannot see pending WhatsApp item even as owner
    const visibleToAi = await asAi(a.as('owner'), (q) =>
      q<{ id: string }>('SELECT id::text FROM public.inbox_items WHERE id = $1::uuid', [item1!.id]),
    );
    expect(visibleToAi).toEqual([]);

    // SHA-256 duplicate file -> needs_check / duplicate
    const fileDup = await registerWaFile(a.co.companyId, a.co.userIds.ventes, 'a1');
    const [itemDup] = await asAuth((q) =>
      q<{ id: string }>(
        'SELECT auth.whatsapp_ingest_once($1::text, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text)::text AS id',
        ['wamid.test.002', a.co.companyId, a.co.userIds.ventes, fileDup, 'receipt', null],
      ),
    );
    const [dupRow] = await t.asAdmin((q) =>
      q<{ status: string; check_reason: string; duplicate_of: string }>(
        `SELECT status, check_reason, duplicate_of::text FROM public.inbox_items WHERE id = $1::uuid`,
        [itemDup!.id],
      ),
    );
    expect(dupRow).toEqual({ status: 'needs_check', check_reason: 'duplicate', duplicate_of: item1!.id });

    // Rate limit: 30 captures/hour per user (we already have 2 items in the last hour -> add 28 more -> 31st fails)
    await t.asAdmin((q) =>
      q(
        `INSERT INTO public.inbox_items (company_id, channel, sender_user_id, external, client_event_id, status, next_attempt_at, hr_gate, received_at)
         SELECT $1::uuid, 'whatsapp', $2::uuid, false, gen_random_uuid(), 'received', now(), 'pending', now()
           FROM generate_series(1, 28)`,
        [a.co.companyId, a.co.userIds.ventes],
      ),
    );
    const fileLimit = await registerWaFile(a.co.companyId, a.co.userIds.ventes, 'f31');
    await expect(
      asAuth((q) =>
        q('SELECT auth.whatsapp_ingest_once($1::text, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text)', [
          'wamid.test.031',
          a.co.companyId,
          a.co.userIds.ventes,
          fileLimit,
          'receipt',
          null,
        ]),
      ),
    ).rejects.toThrow(/quota_exceeded/);

    // Company daily limit: 300 captures/day per company (seed 270 older-than-1h items by owner -> total 300 -> 301st fails)
    await t.asAdmin((q) =>
      q(
        `INSERT INTO public.inbox_items (company_id, channel, sender_user_id, external, client_event_id, status, next_attempt_at, hr_gate, received_at)
         SELECT $1::uuid, 'whatsapp', $2::uuid, false, gen_random_uuid(), 'received', now(), 'pending', now() - interval '2 hours'
           FROM generate_series(1, 270)`,
        [a.co.companyId, a.co.userIds.owner],
      ),
    );
    await t.asUser(a.as('owner'), (q) =>
      q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [a.co.userIds.owner, '+212655443322']),
    );
    const fileCoLimit = await registerWaFile(a.co.companyId, a.co.userIds.owner, 'f301');
    await expect(
      asAuth((q) =>
        q('SELECT auth.whatsapp_ingest_once($1::text, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text)', [
          'wamid.test.301',
          a.co.companyId,
          a.co.userIds.owner,
          fileCoLimit,
          'receipt',
          null,
        ]),
      ),
    ).rejects.toThrow(/quota_exceeded/);
  });
});
