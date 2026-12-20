// Capture Slice 2 — DB tests for 1581_capture_whatsapp.sql (PGlite / Postgres).
// Covers:
//   - RLS enabled, deny-all app_user policy, zero direct grants on both new tables
//   - Function ACLs (app.* -> app_user only; auth.* -> app_auth only)
//   - Strictly self-service phone linking (inbox.submit, p_user_id = current_user_id), refuses manager-as-other
//   - Refuses overwriting an already-verified link with a new pending code ('already_verified')
//   - Owner / inbox.manage list & revoke ops, payroll wall, cross-company isolation
//   - Global active phone_e164 uniqueness across companies (revoke -> rebind allowed)
//   - Auto-revoke trigger when memberships.active transitions true -> false (frees phone across companies)
//   - Masked audit log entries (raw E.164 phone never stored in audit_log)
//   - Fail-closed default (companies.capture_on = false from 1579 -> capture_off)
//   - Full ingest lifecycle: dedup, SHA-256 dup, rate limits (30/hr/user, 300/day/co)
//   - RH gatekeeper wall preserved (all 3 locks of 1222: next_jobs, trigger lock, AI channel visibility)
import { createHash, randomBytes, randomUUID } from 'node:crypto';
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

const sha256Hex = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

async function linkAndVerify(
  userCtx: UserCtx,
  userId: string,
  phone: string,
): Promise<{ verifyCode: string }> {
  const [created] = await t.asUser(userCtx, (q) =>
    q<{ r: { status: string; active: boolean; verifyCode: string; verifiedAt: string | null } }>(
      'SELECT app.whatsapp_sender_link_set($1::uuid, $2::text) AS r',
      [userId, phone],
    ),
  );
  const verifyCode = created!.r.verifyCode;
  const [res] = await asAuth((q) =>
    q<{ outcome: string; company_id: string | null; user_id: string | null }>(
      'SELECT outcome, company_id::text, user_id::text FROM auth.whatsapp_verify_link($1::text, $2::text)',
      [phone, sha256Hex(verifyCode)],
    ),
  );
  expect(res?.outcome).toBe('verified');
  expect(res?.user_id).toBe(userId);
  return { verifyCode };
}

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

describe('1581_capture_whatsapp — schema, RLS, and ACLs', () => {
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
           AND c.relname IN ('whatsapp_sender_links', 'whatsapp_inbound_messages', 'whatsapp_pending_media')
         ORDER BY c.relname
      `),
    );
    expect(rows).toEqual([
      { name: 'whatsapp_inbound_messages', owner: 'app_owner', rls: true, policies: 1, app_priv: false, auth_priv: false },
      { name: 'whatsapp_pending_media', owner: 'app_owner', rls: true, policies: 1, app_priv: false, auth_priv: false },
      { name: 'whatsapp_sender_links', owner: 'app_owner', rls: true, policies: 1, app_priv: false, auth_priv: false },
    ]);

    const policyRows = await t.asAdmin((q) =>
      q<{ pol: string; using_expr: string; check_expr: string }>(`
        SELECT p.polname AS pol,
               pg_get_expr(p.polqual, p.polrelid) AS using_expr,
               pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
          FROM pg_policy p
          JOIN pg_class c ON c.oid = p.polrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname IN ('whatsapp_sender_links', 'whatsapp_inbound_messages', 'whatsapp_pending_media')
         ORDER BY p.polname
      `),
    );
    expect(policyRows).toHaveLength(3);
    for (const p of policyRows) {
      expect(p.using_expr).toContain('app.current_company_id()');
      expect(p.using_expr).toContain('false');
      expect(p.check_expr).toContain('app.current_company_id()');
      expect(p.check_expr).toContain('false');
    }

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
      'app.whatsapp_my_links()',
      'app.whatsapp_status()',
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
      'auth.whatsapp_verify_link(text,text)',
      'auth.whatsapp_resolve_sender(text)',
      'auth.whatsapp_check_quota(uuid,uuid)',
      'auth.whatsapp_record_drop(text,uuid)',
      'auth.whatsapp_message_seen(text)',
      'auth.whatsapp_upload_key(uuid,uuid,uuid,text)',
      'auth.whatsapp_register_file(uuid,uuid,uuid,text,integer,text,uuid)',
      'auth.whatsapp_ingest_once(text,uuid,uuid,uuid,text,text)',
      'auth.whatsapp_enqueue_media(text,text,text,text,text)',
      'auth.whatsapp_claim_pending_media(integer)',
      'auth.whatsapp_complete_pending_media(text)',
      'auth.whatsapp_fail_pending_media(text,text,boolean)',
      'auth.whatsapp_expire_stuck_media()',
      'auth.whatsapp_failed_notification_target(text)',
      'auth.whatsapp_mark_sender_notified(text)',
      'auth.whatsapp_requeue_failed_media(text)',
      'auth.whatsapp_purge_failed_media(integer,boolean)',
      'auth.whatsapp_has_any_link(text)',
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

describe('1581_capture_whatsapp — self-service linking, ownership proof, auto-revoke, and audit', () => {
  const phone1 = '+212612345678';
  const phone2 = '+212698765432';
  let issuedCodeA = '';

  it('enforces self-service linking (inbox.submit), blocks manager-as-other and AI channel, and creates PENDING links only', async () => {
    // Manager (admin with inbox.manage) attempting to link owner's phone is refused
    await expect(
      t.asUser(a.as('admin'), (q) =>
        q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [a.co.userIds.owner, phone1]),
      ),
    ).rejects.toThrow(/forbidden_role/);

    // Owner attempting to link another member's phone is refused
    await expect(
      t.asUser(a.as('owner'), (q) =>
        q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [a.co.userIds.ventes, phone1]),
      ),
    ).rejects.toThrow(/forbidden_role/);

    // Non-manager (ventes) still cannot list all company links or revoke ANOTHER user's link
    await expect(t.asUser(a.as('ventes'), (q) => q('SELECT app.whatsapp_sender_links_list()'))).rejects.toThrow(
      /forbidden_role/,
    );
    await expect(
      t.asUser(a.as('ventes'), (q) =>
        q('SELECT app.whatsapp_sender_link_revoke($1::uuid, $2::text)', [a.co.userIds.owner, phone1]),
      ),
    ).rejects.toThrow(/forbidden_role/);

    // AI channel is refused even for self-link and listing
    await expect(
      asAi(a.as('owner'), (q) =>
        q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [a.co.userIds.owner, phone1]),
      ),
    ).rejects.toThrow(/ai_channel_denied|forbidden_role/);
    await expect(asAi(a.as('owner'), (q) => q('SELECT app.whatsapp_sender_links_list()'))).rejects.toThrow(
      /ai_channel_denied|forbidden_role/,
    );

    // Self-service user (ventes with inbox.submit) creates own PENDING link
    const [created] = await t.asUser(a.as('ventes'), (q) =>
      q<{
        r: {
          userId: string;
          phoneE164: string;
          status: string;
          active: boolean;
          verifyCode: string;
          verifyExpiresAt: string;
          verifiedAt: string | null;
        };
      }>('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text) AS r', [a.co.userIds.ventes, phone1]),
    );
    expect(created!.r).toMatchObject({
      userId: a.co.userIds.ventes,
      phoneE164: phone1,
      status: 'pending',
      active: false,
      verifiedAt: null,
    });
    expect(created!.r.verifyCode).toMatch(/^MOSAID-[0-9A-F]{8}$/);
    expect(Date.parse(created!.r.verifyExpiresAt)).toBeGreaterThan(Date.now());
    issuedCodeA = created!.r.verifyCode;

    // Pending link CANNOT receive documents (resolves to empty!)
    const pendingResolved = await asAuth((q) =>
      q('SELECT * FROM auth.whatsapp_resolve_sender($1::text)', [phone1]),
    );
    expect(pendingResolved).toEqual([]);

    // Admin (inbox.manage) can list (and verify_code / verify_code_hash are NEVER exposed)
    const adminList = await t.asUser(a.as('admin'), (q) =>
      q<{ r: Record<string, unknown> }>('SELECT app.whatsapp_sender_links_list() AS r'),
    );
    expect(adminList.map((x) => x.r.phoneE164)).toEqual([phone1]);
    expect(adminList[0]!.r.status).toBe('pending');
    expect(adminList[0]!.r).not.toHaveProperty('verifyCode');
    expect(adminList[0]!.r).not.toHaveProperty('verifyCodeHash');

    // Invalid E.164 format refused
    await expect(
      t.asUser(a.as('ventes'), (q) =>
        q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [a.co.userIds.ventes, '0612345678']),
      ),
    ).rejects.toThrow(/invalid_input/);

    // Cross-company member cannot be linked by company A
    await expect(
      t.asUser(a.as('owner'), (q) =>
        q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [b.co.userIds.owner, phone2]),
      ),
    ).rejects.toThrow(/forbidden_role/);

    // List only shows company A links
    const listA = await t.asUser(a.as('owner'), (q) =>
      q<{ r: { userId: string; phoneE164: string; active: boolean } }>('SELECT app.whatsapp_sender_links_list() AS r'),
    );
    expect(listA.map((x) => x.r.phoneE164)).toEqual([phone1]);

    const listB = await t.asUser(b.as('owner'), (q) =>
      q<{ r: { userId: string; phoneE164: string } }>('SELECT app.whatsapp_sender_links_list() AS r'),
    );
    expect(listB).toEqual([]);

    // 1584: whatsapp_my_links returns ONLY caller's own links in current company (never verifyCodeHash)
    const myVentesA = await t.asUser(a.as('ventes'), (q) =>
      q<{ r: Record<string, unknown> }>('SELECT app.whatsapp_my_links() AS r'),
    );
    expect(myVentesA).toHaveLength(1);
    expect(myVentesA[0]!.r).toMatchObject({
      userId: a.co.userIds.ventes,
      phoneE164: phone1,
      status: 'pending',
      active: false,
    });
    expect(myVentesA[0]!.r).not.toHaveProperty('verifyCode');
    expect(myVentesA[0]!.r).not.toHaveProperty('verifyCodeHash');

    const myOwnerA = await t.asUser(a.as('owner'), (q) =>
      q<{ r: Record<string, unknown> }>('SELECT app.whatsapp_my_links() AS r'),
    );
    expect(myOwnerA).toEqual([]);

    // 1584: non-manager (ventes) can self-revoke their own link, then recreate pending link for subsequent tests
    await t.asUser(a.as('ventes'), (q) =>
      q('SELECT app.whatsapp_sender_link_revoke($1::uuid, $2::text)', [a.co.userIds.ventes, phone1]),
    );
    const [afterSelfRevoke] = await t.asUser(a.as('ventes'), (q) =>
      q<{ r: { status: string; active: boolean } }>('SELECT app.whatsapp_my_links() AS r'),
    );
    expect(afterSelfRevoke!.r).toMatchObject({ status: 'revoked', active: false });

    const [recreated] = await t.asUser(a.as('ventes'), (q) =>
      q<{ r: { verifyCode: string } }>('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text) AS r', [
        a.co.userIds.ventes,
        phone1,
      ]),
    );
    issuedCodeA = recreated!.r.verifyCode;

    // 1584: AI channel is denied on whatsapp_my_links and self-revoke
    await expect(asAi(a.as('ventes'), (q) => q('SELECT app.whatsapp_my_links()'))).rejects.toThrow(
      /ai_channel_denied|forbidden_role/,
    );
    await expect(
      asAi(a.as('ventes'), (q) =>
        q('SELECT app.whatsapp_sender_link_revoke($1::uuid, $2::text)', [a.co.userIds.ventes, phone1]),
      ),
    ).rejects.toThrow(/ai_channel_denied|forbidden_role/);
  });

  it('prevents hijacking across companies, refuses overwriting verified link, and auto-revokes on membership disable', async () => {
    // Member in company B self-links the exact same phone1 -> SUCCEEDS (pending is never globally unique or leaking!)
    const [pendingB] = await t.asUser(b.as('ventes'), (q) =>
      q<{ r: { verifyCode: string; status: string; active: boolean } }>(
        'SELECT app.whatsapp_sender_link_set($1::uuid, $2::text) AS r',
        [b.co.userIds.ventes, phone1],
      ),
    );
    expect(pendingB!.r).toMatchObject({ status: 'pending', active: false });
    const codeB = pendingB!.r.verifyCode;

    // Neither A nor B can receive docs while pending
    expect(await asAuth((q) => q('SELECT * FROM auth.whatsapp_resolve_sender($1::text)', [phone1]))).toEqual([]);

    // Wrong code -> not_found
    const [wrongRes] = await asAuth((q) =>
      q<{ outcome: string; company_id: string | null }>(
        'SELECT outcome, company_id::text FROM auth.whatsapp_verify_link($1::text, $2::text)',
        [phone1, sha256Hex('MOSAID-00000000')],
      ),
    );
    expect(wrongRes).toEqual({ outcome: 'not_found', company_id: null });

    // Valid code from a DIFFERENT phone -> not_found
    const [wrongPhone] = await asAuth((q) =>
      q<{ outcome: string; company_id: string | null }>(
        'SELECT outcome, company_id::text FROM auth.whatsapp_verify_link($1::text, $2::text)',
        [phone2, sha256Hex(issuedCodeA)],
      ),
    );
    expect(wrongPhone).toEqual({ outcome: 'not_found', company_id: null });

    // Expired code -> expired
    const [expLink] = await t.asUser(a.as('owner'), (q) =>
      q<{ r: { verifyCode: string } }>('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text) AS r', [
        a.co.userIds.owner,
        phone2,
      ]),
    );
    await t.asAdmin((q) =>
      q(
        `UPDATE public.whatsapp_sender_links
            SET verify_expires_at = now() - interval '1 minute'
          WHERE company_id = $1::uuid AND user_id = $2::uuid AND phone_e164 = $3::text`,
        [a.co.companyId, a.co.userIds.owner, phone2],
      ),
    );
    const [expiredRes] = await asAuth((q) =>
      q<{ outcome: string; company_id: string | null }>(
        'SELECT outcome, company_id::text FROM auth.whatsapp_verify_link($1::text, $2::text)',
        [phone2, sha256Hex(expLink!.r.verifyCode)],
      ),
    );
    expect(expiredRes).toEqual({ outcome: 'expired', company_id: null });

    // Member B verifies with B's code -> flips to verified & active (clears code hash & expiry)
    const [verifiedB] = await asAuth((q) =>
      q<{ outcome: string; company_id: string | null; user_id: string | null }>(
        'SELECT outcome, company_id::text, user_id::text FROM auth.whatsapp_verify_link($1::text, $2::text)',
        [phone1, sha256Hex(codeB)],
      ),
    );
    expect(verifiedB).toEqual({
      outcome: 'verified',
      company_id: b.co.companyId,
      user_id: b.co.userIds.ventes,
    });

    // Re-requesting a code on an already-verified link is refused; verified link stays active
    await expect(
      t.asUser(b.as('ventes'), (q) =>
        q('SELECT app.whatsapp_sender_link_set($1::uuid, $2::text)', [b.co.userIds.ventes, phone1]),
      ),
    ).rejects.toThrow(/already_verified/);
    const [stillActiveB] = await t.asAdmin((q) =>
      q<{ status: string; active: boolean }>(
        `SELECT status, active FROM public.whatsapp_sender_links
          WHERE company_id = $1::uuid AND user_id = $2::uuid AND phone_e164 = $3::text`,
        [b.co.companyId, b.co.userIds.ventes, phone1],
      ),
    );
    expect(stillActiveB).toEqual({ status: 'verified', active: true });

    // Replaying B's one-time code -> not_found
    const [replayB] = await asAuth((q) =>
      q<{ outcome: string }>(
        'SELECT outcome FROM auth.whatsapp_verify_link($1::text, $2::text)',
        [phone1, sha256Hex(codeB)],
      ),
    );
    expect(replayB).toEqual({ outcome: 'not_found' });

    // Even if A somehow possessed A's valid pending code, verifying fails with already_verified_elsewhere (no tenant leak!)
    const [hijackAttempt] = await asAuth((q) =>
      q<{ outcome: string; company_id: string | null; user_id: string | null }>(
        'SELECT outcome, company_id::text, user_id::text FROM auth.whatsapp_verify_link($1::text, $2::text)',
        [phone1, sha256Hex(issuedCodeA)],
      ),
    );
    expect(hijackAttempt).toEqual({ outcome: 'already_verified_elsewhere', company_id: null, user_id: null });

    // phone1 routes strictly to company B
    const [resolvedB] = await asAuth((q) =>
      q<{ company_id: string; user_id: string }>(
        'SELECT company_id::text, user_id::text FROM auth.whatsapp_resolve_sender($1::text)',
        [phone1],
      ),
    );
    expect(resolvedB).toEqual({ company_id: b.co.companyId, user_id: b.co.userIds.ventes });

    // Company A cannot revoke company B's link
    await expect(
      t.asUser(a.as('owner'), (q) =>
        q('SELECT app.whatsapp_sender_link_revoke($1::uuid, $2::text)', [b.co.userIds.ventes, phone1]),
      ),
    ).rejects.toThrow(/not_found/);

    // Company B revokes phone1 (idempotent second revoke also succeeds)
    await t.asUser(b.as('owner'), (q) =>
      q('SELECT app.whatsapp_sender_link_revoke($1::uuid, $2::text)', [b.co.userIds.ventes, phone1]),
    );
    await t.asUser(b.as('owner'), (q) =>
      q('SELECT app.whatsapp_sender_link_revoke($1::uuid, $2::text)', [b.co.userIds.ventes, phone1]),
    );

    // Revoked phone resolves to empty
    expect(await asAuth((q) => q('SELECT * FROM auth.whatsapp_resolve_sender($1::text)', [phone1]))).toEqual([]);

    // Now A's still-unexpired pending code can verify cleanly
    const [verifiedA] = await asAuth((q) =>
      q<{ outcome: string; company_id: string | null; user_id: string | null }>(
        'SELECT outcome, company_id::text, user_id::text FROM auth.whatsapp_verify_link($1::text, $2::text)',
        [phone1, sha256Hex(issuedCodeA)],
      ),
    );
    expect(verifiedA).toEqual({
      outcome: 'verified',
      company_id: a.co.companyId,
      user_id: a.co.userIds.ventes,
    });

    // Disabling membership in company A AUTO-REVOKES A's link so company B can immediately verify phone1!
    await t.asAdmin((q) =>
      q('UPDATE public.memberships SET active = false WHERE company_id = $1::uuid AND user_id = $2::uuid', [
        a.co.companyId,
        a.co.userIds.ventes,
      ]),
    );
    const [autoRevoked] = await t.asAdmin((q) =>
      q<{ status: string; active: boolean; verify_code_hash: string | null; verify_expires_at: string | null }>(
        `SELECT status, active, verify_code_hash, verify_expires_at::text
           FROM public.whatsapp_sender_links
          WHERE company_id = $1::uuid AND user_id = $2::uuid AND phone_e164 = $3::text`,
        [a.co.companyId, a.co.userIds.ventes, phone1],
      ),
    );
    expect(autoRevoked).toEqual({
      status: 'revoked',
      active: false,
      verify_code_hash: null,
      verify_expires_at: null,
    });
    expect(await asAuth((q) => q('SELECT * FROM auth.whatsapp_resolve_sender($1::text)', [phone1]))).toEqual([]);

    // Company B can now re-link and verify phone1 because A's disabled member released it
    await linkAndVerify(b.as('ventes'), b.co.userIds.ventes, phone1);

    // Re-enabling A's membership does NOT resurrect A's revoked link
    await t.asAdmin((q) =>
      q('UPDATE public.memberships SET active = true WHERE company_id = $1::uuid AND user_id = $2::uuid', [
        a.co.companyId,
        a.co.userIds.ventes,
      ]),
    );
    const [resolvedAfterReenable] = await asAuth((q) =>
      q<{ company_id: string; user_id: string }>(
        'SELECT company_id::text, user_id::text FROM auth.whatsapp_resolve_sender($1::text)',
        [phone1],
      ),
    );
    expect(resolvedAfterReenable).toEqual({ company_id: b.co.companyId, user_id: b.co.userIds.ventes });

    // Disabled user MUST also be rejected by whatsapp_resolve_sender
    await t.asAdmin((q) =>
      q('UPDATE public.users SET active = false WHERE id = $1::uuid', [b.co.userIds.ventes]),
    );
    expect(await asAuth((q) => q('SELECT * FROM auth.whatsapp_resolve_sender($1::text)', [phone1]))).toEqual([]);
    await t.asAdmin((q) =>
      q('UPDATE public.users SET active = true WHERE id = $1::uuid', [b.co.userIds.ventes]),
    );
  });

  it('masks phone_e164 and never stores verify_code_hash or raw verify code in audit_log', async () => {
    const logs = await t.asAdmin((q) =>
      q<{ action: string; new_row: Record<string, unknown> }>(
        `SELECT action, new_row FROM public.audit_log WHERE table_name = 'whatsapp_sender_links' ORDER BY id`,
      ),
    );
    expect(logs.length).toBeGreaterThanOrEqual(4);
    for (const row of logs) {
      const serialized = JSON.stringify(row.new_row);
      expect(serialized).not.toContain(phone1);
      expect(serialized).not.toContain(issuedCodeA);
      expect(serialized).not.toContain(sha256Hex(issuedCodeA));
      expect(row.new_row).not.toHaveProperty('verify_code_hash');
      expect(row.new_row.phone_masked).toMatch(/^\*\*\*[0-9]{4}$/);
      expect(typeof row.new_row.phone_sha256_prefix).toBe('string');
      expect(['pending', 'verified', 'revoked']).toContain(row.new_row.status);
    }
  });
});

describe('1581_capture_whatsapp — capture_on gate and full ingest lifecycle', () => {
  const senderPhone = '+212611223344';

  it('fails closed (capture_on = false, capture_off) when capture_on is off by default', async () => {
    await linkAndVerify(a.as('ventes'), a.co.userIds.ventes, senderPhone);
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
          'wamid.capture.off',
          a.co.companyId,
          a.co.userIds.ventes,
          randomUUID(),
          'receipt',
          null,
        ]),
      ),
    ).rejects.toThrow(/capture_off/);
  });

  it('ingests cleanly once capture_on is enabled, enforces dedup, rate limits, and preserves RH wall', async () => {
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

    // SHA-256 duplicate file with capture_mode = NULL (standard inbox triage) -> needs_check / duplicate
    const fileDup = await registerWaFile(a.co.companyId, a.co.userIds.ventes, 'a1');
    const [itemDup] = await asAuth((q) =>
      q<{ id: string }>(
        'SELECT auth.whatsapp_ingest_once($1::text, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text)::text AS id',
        ['wamid.test.002', a.co.companyId, a.co.userIds.ventes, fileDup, null, null],
      ),
    );
    const [dupRow] = await t.asAdmin((q) =>
      q<{ status: string; check_reason: string; duplicate_of: string; capture_mode: string | null }>(
        `SELECT status, check_reason, duplicate_of::text, capture_mode FROM public.inbox_items WHERE id = $1::uuid`,
        [itemDup!.id],
      ),
    );
    expect(dupRow).toEqual({ status: 'needs_check', check_reason: 'duplicate', duplicate_of: item1!.id, capture_mode: null });

    // Pre-download quota check is 'ok' before hitting 30/hr
    const [qOk] = await asAuth((q) =>
      q<{ s: string }>('SELECT auth.whatsapp_check_quota($1::uuid, $2::uuid) AS s', [
        a.co.companyId,
        a.co.userIds.ventes,
      ]),
    );
    expect(qOk?.s).toBe('ok');

    // 1584: whatsapp_pending_media durable queue lifecycle + whatsapp_status + whatsapp_has_any_link
    const [st] = await t.asUser(a.as('ventes'), (q) => q<{ ok: boolean }>('SELECT app.whatsapp_status() AS ok'));
    expect(st?.ok).toBe(true);
    await expect(asAi(a.as('ventes'), (q) => q('SELECT app.whatsapp_status()'))).rejects.toThrow(
      /ai_channel_denied|forbidden_role/,
    );
    const [hasLinkRevoked] = await asAuth((q) =>
      q<{ has: boolean }>('SELECT auth.whatsapp_has_any_link($1::text) AS has', [senderPhone]),
    );
    expect(hasLinkRevoked?.has).toBe(true);
    const [hasLinkUnknown] = await asAuth((q) =>
      q<{ has: boolean }>('SELECT auth.whatsapp_has_any_link($1::text) AS has', ['+212699000999']),
    );
    expect(hasLinkUnknown?.has).toBe(false);

    const qMsgId = 'wamid.queue.db.1';
    const [enqOk] = await asAuth((q) =>
      q<{ e: boolean }>(
        'SELECT auth.whatsapp_enqueue_media($1::text, $2::text, $3::text, $4::text, $5::text) AS e',
        [qMsgId, senderPhone, 'mid-1', 'Facture', 'invoice'],
      ),
    );
    expect(enqOk?.e).toBe(true);
    // Duplicate enqueue is idempotent (false)
    const [enqDup] = await asAuth((q) =>
      q<{ e: boolean }>(
        'SELECT auth.whatsapp_enqueue_media($1::text, $2::text, $3::text, $4::text, $5::text) AS e',
        [qMsgId, senderPhone, 'mid-1', 'Facture', 'invoice'],
      ),
    );
    expect(enqDup?.e).toBe(false);
    // Unknown sender is ignored (false)
    const [enqUnk] = await asAuth((q) =>
      q<{ e: boolean }>(
        'SELECT auth.whatsapp_enqueue_media($1::text, $2::text, $3::text, $4::text, $5::text) AS e',
        ['wamid.queue.unk', '+212699000999', 'mid-x', null, 'handwritten'],
      ),
    );
    expect(enqUnk?.e).toBe(false);

    const claimedRows = await asAuth((q) =>
      q<{ provider_message_id: string; attempts: number; mode: string }>(
        'SELECT provider_message_id, attempts, mode FROM auth.whatsapp_claim_pending_media(10)',
      ),
    );
    expect(claimedRows).toEqual([{ provider_message_id: qMsgId, attempts: 1, mode: 'invoice' }]);
    const [firstLease] = await t.asAdmin((q) =>
      q<{ lease_sec: number }>(
        `SELECT extract(epoch FROM (next_retry_at - now()))::double precision AS lease_sec
           FROM public.whatsapp_pending_media
          WHERE provider_message_id = $1::text`,
        [qMsgId],
      ),
    );
    // First lease MUST be >= 2 minutes (120 seconds)
    expect(firstLease!.lease_sec).toBeGreaterThanOrEqual(115);
    expect(firstLease!.lease_sec).toBeLessThanOrEqual(130);

    await asAuth((q) => q('SELECT auth.whatsapp_fail_pending_media($1::text, $2::text, false)', [qMsgId, 'upstream_error']));
    const [stillThere] = await t.asAdmin((q) =>
      q<{ status: string; attempts: number; last_error: string }>(
        'SELECT status, attempts, last_error FROM public.whatsapp_pending_media WHERE provider_message_id = $1::text',
        [qMsgId],
      ),
    );
    expect(stillThere).toEqual({ status: 'pending', attempts: 1, last_error: 'upstream_error' });

    await asAuth((q) => q('SELECT auth.whatsapp_complete_pending_media($1::text)', [qMsgId]));
    const [afterComplete] = await t.asAdmin((q) =>
      q<{ cnt: number }>(
        'SELECT count(*)::int AS cnt FROM public.whatsapp_pending_media WHERE provider_message_id = $1::text',
        [qMsgId],
      ),
    );
    expect(afterComplete?.cnt).toBe(0);

    // Permanent failure KEEPS row with status = 'failed', scrubs caption = NULL, sets failed_at
    const qPermId = 'wamid.queue.perm.1';
    await asAuth((q) =>
      q('SELECT auth.whatsapp_enqueue_media($1::text, $2::text, $3::text, $4::text, $5::text)', [
        qPermId,
        senderPhone,
        'mid-p',
        'sensitive permanent caption',
        'handwritten',
      ]),
    );
    await asAuth((q) => q('SELECT auth.whatsapp_fail_pending_media($1::text, $2::text, true)', [qPermId, 'infected_file']));
    const [afterPerm] = await t.asAdmin((q) =>
      q<{ status: string; last_error: string; caption: string | null; failed_at: string | null }>(
        'SELECT status, last_error, caption, failed_at::text FROM public.whatsapp_pending_media WHERE provider_message_id = $1::text',
        [qPermId],
      ),
    );
    expect(afterPerm?.status).toBe('failed');
    expect(afterPerm?.last_error).toBe('infected_file');
    expect(afterPerm?.caption).toBeNull();
    expect(afterPerm?.failed_at).not.toBeNull();

    // Multi-hour backoff curve across all 10 attempts:
    // 9 waits before attempt 10 = 2m+5m+15m+30m+1h+2h+4h+4h+6h = 17h 52m (>16h!)
    const qBackoffId = 'wamid.queue.backoff.1';
    await asAuth((q) =>
      q('SELECT auth.whatsapp_enqueue_media($1::text, $2::text, $3::text, $4::text, $5::text)', [
        qBackoffId,
        senderPhone,
        'mid-b',
        'sensitive transient caption',
        'invoice',
      ]),
    );
    const expectedLeasesSec = [120, 300, 900, 1800, 3600, 7200, 14400, 14400, 21600, 21600];
    const waitsBeforeAttempt10 = expectedLeasesSec.slice(0, 9).reduce((acc, s) => acc + s, 0);
    expect(waitsBeforeAttempt10).toBe(17 * 3600 + 52 * 60);
    expect(waitsBeforeAttempt10).toBeGreaterThanOrEqual(16 * 3600);
    for (let i = 0; i < expectedLeasesSec.length; i += 1) {
      await t.asAdmin((q) =>
        q(`UPDATE public.whatsapp_pending_media SET next_retry_at = now() - interval '1 second' WHERE provider_message_id = $1::text`, [
          qBackoffId,
        ]),
      );
      const [c] = await asAuth((q) =>
        q<{ provider_message_id: string; attempts: number }>(
          'SELECT provider_message_id, attempts FROM auth.whatsapp_claim_pending_media(10)',
        ),
      );
      expect(c?.provider_message_id).toBe(qBackoffId);
      expect(c?.attempts).toBe(i + 1);
      const [leaseRow] = await t.asAdmin((q) =>
        q<{ lease_sec: number }>(
          `SELECT extract(epoch FROM (next_retry_at - now()))::double precision AS lease_sec
             FROM public.whatsapp_pending_media
            WHERE provider_message_id = $1::text`,
          [qBackoffId],
        ),
      );
      expect(leaseRow!.lease_sec).toBeGreaterThanOrEqual(expectedLeasesSec[i]! - 5);
      expect(leaseRow!.lease_sec).toBeLessThanOrEqual(expectedLeasesSec[i]! + 10);
    }
    // Failing after 10th attempt transitions to status = 'failed', clears caption, sets failed_at, KEEPS row
    await asAuth((q) => q('SELECT auth.whatsapp_fail_pending_media($1::text, $2::text, false)', [qBackoffId, 'timeout']));
    const [afterMax] = await t.asAdmin((q) =>
      q<{ status: string; attempts: number; last_error: string; caption: string | null; failed_at: string | null }>(
        'SELECT status, attempts, last_error, caption, failed_at::text FROM public.whatsapp_pending_media WHERE provider_message_id = $1::text',
        [qBackoffId],
      ),
    );
    expect(afterMax?.status).toBe('failed');
    expect(afterMax?.attempts).toBe(10);
    expect(afterMax?.last_error).toBe('timeout');
    expect(afterMax?.caption).toBeNull();
    expect(afterMax?.failed_at).not.toBeNull();

    // Non-permanent failure call on an already-failed row never flips it back to pending or overwrites last_error
    await asAuth((q) => q('SELECT auth.whatsapp_fail_pending_media($1::text, $2::text, false)', [qPermId, 'late_err']));
    const [stillFailed] = await t.asAdmin((q) =>
      q<{ status: string; last_error: string }>(
        'SELECT status, last_error FROM public.whatsapp_pending_media WHERE provider_message_id = $1::text',
        [qPermId],
      ),
    );
    expect(stillFailed).toEqual({ status: 'failed', last_error: 'infected_file' });

    // Stuck row cleanup via auth.whatsapp_expire_stuck_media(): crashed worker leaving status='pending' with attempts >= 10
    const qStuckId = 'wamid.queue.stuck.1';
    const qStuckErrId = 'wamid.queue.stuck.2';
    await asAuth((q) =>
      q('SELECT auth.whatsapp_enqueue_media($1::text, $2::text, $3::text, $4::text, $5::text)', [
        qStuckId,
        senderPhone,
        'mid-s1',
        'stuck caption 1',
        'receipt',
      ]),
    );
    await asAuth((q) =>
      q('SELECT auth.whatsapp_enqueue_media($1::text, $2::text, $3::text, $4::text, $5::text)', [
        qStuckErrId,
        senderPhone,
        'mid-s2',
        'stuck caption 2',
        'receipt',
      ]),
    );
    await t.asAdmin((q) =>
      q(
        `UPDATE public.whatsapp_pending_media
            SET attempts = 10,
                next_retry_at = now() - interval '1 minute',
                last_error = CASE WHEN provider_message_id = $1::text THEN NULL ELSE 'prev_err' END,
                created_at = CASE WHEN provider_message_id = $1::text THEN now() - interval '2 hours' ELSE now() - interval '26 hours' END
          WHERE provider_message_id IN ($1::text, $2::text)`,
        [qStuckId, qStuckErrId],
      ),
    );
    const expired = await asAuth((q) =>
      q<{ provider_message_id: string; last_error: string; sender_phone_e164: string | null; within_24h: boolean }>(
        `SELECT provider_message_id, last_error, sender_phone_e164, within_24h
           FROM auth.whatsapp_expire_stuck_media()
          ORDER BY provider_message_id`,
      ),
    );
    expect(expired).toEqual([
      { provider_message_id: qStuckId, last_error: 'max_attempts_exceeded', sender_phone_e164: senderPhone, within_24h: true },
      { provider_message_id: qStuckErrId, last_error: 'prev_err', sender_phone_e164: senderPhone, within_24h: false },
    ]);
    // Calling expire a second time returns nothing
    const expiredAgain = await asAuth((q) => q('SELECT * FROM auth.whatsapp_expire_stuck_media()'));
    expect(expiredAgain).toEqual([]);
    const stuckRows = await t.asAdmin((q) =>
      q<{ provider_message_id: string; status: string; last_error: string; caption: string | null; failed_at: string | null }>(
        `SELECT provider_message_id, status, last_error, caption, failed_at::text
           FROM public.whatsapp_pending_media
          WHERE provider_message_id IN ($1::text, $2::text)
          ORDER BY provider_message_id`,
        [qStuckId, qStuckErrId],
      ),
    );
    expect(stuckRows.map((r) => ({ id: r.provider_message_id, status: r.status, err: r.last_error, cap: r.caption }))).toEqual([
      { id: qStuckId, status: 'failed', err: 'max_attempts_exceeded', cap: null },
      { id: qStuckErrId, status: 'failed', err: 'prev_err', cap: null },
    ]);
    expect(stuckRows.every((r) => r.failed_at !== null)).toBe(true);

    // Notification target + mark notified
    const [targetBefore] = await asAuth((q) =>
      q<{ status: string; last_error: string; sender_phone_e164: string; within_24h: boolean; already_notified: boolean }>(
        'SELECT status, last_error, sender_phone_e164, within_24h, already_notified FROM auth.whatsapp_failed_notification_target($1::text)',
        [qStuckId],
      ),
    );
    expect(targetBefore).toEqual({
      status: 'failed',
      last_error: 'max_attempts_exceeded',
      sender_phone_e164: senderPhone,
      within_24h: true,
      already_notified: false,
    });
    await asAuth((q) => q('SELECT auth.whatsapp_mark_sender_notified($1::text)', [qStuckId]));
    const [targetAfter] = await asAuth((q) =>
      q<{ already_notified: boolean }>(
        'SELECT already_notified FROM auth.whatsapp_failed_notification_target($1::text)',
        [qStuckId],
      ),
    );
    expect(targetAfter?.already_notified).toBe(true);

    // SHOULD #3: claim_pending_media MUST NOT silently flip stuck attempts >= 10 rows to failed;
    // leave them strictly to auth.whatsapp_expire_stuck_media() so alerts/notices always fire.
    const qStuckClaimId = 'wamid.queue.stuck.claim';
    await asAuth((q) =>
      q('SELECT auth.whatsapp_enqueue_media($1::text, $2::text, $3::text, $4::text, $5::text)', [
        qStuckClaimId,
        senderPhone,
        'mid-sc',
        'claim scrub caption',
        'receipt',
      ]),
    );
    await t.asAdmin((q) =>
      q(
        `UPDATE public.whatsapp_pending_media
            SET attempts = 10, next_retry_at = now() - interval '1 minute', last_error = NULL
          WHERE provider_message_id = $1::text`,
        [qStuckClaimId],
      ),
    );
    const stuckClaim = await asAuth((q) =>
      q<{ provider_message_id: string }>('SELECT provider_message_id FROM auth.whatsapp_claim_pending_media(10)'),
    );
    expect(stuckClaim).toEqual([]);
    const [stuckStillPending] = await t.asAdmin((q) =>
      q<{ status: string; caption: string | null; failed_at: string | null }>(
        'SELECT status, caption, failed_at::text FROM public.whatsapp_pending_media WHERE provider_message_id = $1::text',
        [qStuckClaimId],
      ),
    );
    expect(stuckStillPending).toEqual({
      status: 'pending',
      caption: 'claim scrub caption',
      failed_at: null,
    });
    const expiredClaim = await asAuth((q) =>
      q<{ provider_message_id: string; last_error: string; sender_phone_e164: string | null }>(
        'SELECT provider_message_id, last_error, sender_phone_e164 FROM auth.whatsapp_expire_stuck_media()',
      ),
    );
    expect(expiredClaim).toEqual([
      { provider_message_id: qStuckClaimId, last_error: 'max_attempts_exceeded', sender_phone_e164: senderPhone },
    ]);

    // SHOULD #4: when a user has 2+ active verified links, sender_phone_e164 MUST be NULL
    // so failure notices are never sent to the wrong phone number.
    const secondPhone = '+212611223355';
    await linkAndVerify(a.as('ventes'), a.co.userIds.ventes, secondPhone);
    const [multiTarget] = await asAuth((q) =>
      q<{ sender_phone_e164: string | null }>(
        'SELECT sender_phone_e164 FROM auth.whatsapp_failed_notification_target($1::text)',
        [qStuckClaimId],
      ),
    );
    expect(multiTarget?.sender_phone_e164).toBeNull();
    const qMultiStuckId = 'wamid.queue.stuck.multi';
    await asAuth((q) =>
      q('SELECT auth.whatsapp_enqueue_media($1::text, $2::text, $3::text, NULL, $4::text)', [
        qMultiStuckId,
        secondPhone,
        'mid-sm',
        'receipt',
      ]),
    );
    await t.asAdmin((q) =>
      q(
        `UPDATE public.whatsapp_pending_media
            SET attempts = 10, next_retry_at = now() - interval '1 minute', last_error = NULL
          WHERE provider_message_id = $1::text`,
        [qMultiStuckId],
      ),
    );
    const multiExpired = await asAuth((q) =>
      q<{ provider_message_id: string; sender_phone_e164: string | null }>(
        'SELECT provider_message_id, sender_phone_e164 FROM auth.whatsapp_expire_stuck_media()',
      ),
    );
    expect(multiExpired).toEqual([{ provider_message_id: qMultiStuckId, sender_phone_e164: null }]);
    // Revoke the second link so single-link resolution works again for subsequent assertions
    await t.asUser(a.as('ventes'), (q) =>
      q('SELECT app.whatsapp_sender_link_revoke($1::uuid, $2::text)', [a.co.userIds.ventes, secondPhone]),
    );
    const [singleAgain] = await asAuth((q) =>
      q<{ sender_phone_e164: string | null }>(
        'SELECT sender_phone_e164 FROM auth.whatsapp_failed_notification_target($1::text)',
        [qStuckClaimId],
      ),
    );
    expect(singleAgain?.sender_phone_e164).toBe(senderPhone);

    // SHOULD #1 + #2: Requeue always skips infected_file and clears matching drop rows (inbox_item_id IS NULL)
    await asAuth((q) => q('SELECT auth.whatsapp_record_drop($1::text, $2::uuid)', [qStuckId, a.co.companyId]));
    const [dropBeforeRequeue] = await asAuth((q) =>
      q<{ s: boolean }>('SELECT auth.whatsapp_message_seen($1::text) AS s', [qStuckId]),
    );
    expect(dropBeforeRequeue?.s).toBe(true);
    const [requeuedBlank] = await asAuth((q) =>
      q<{ n: number }>(`SELECT auth.whatsapp_requeue_failed_media('   ') AS n`),
    );
    expect(requeuedBlank?.n).toBe(0);
    const [requeuedNonInfected] = await asAuth((q) =>
      q<{ n: number }>('SELECT auth.whatsapp_requeue_failed_media(NULL) AS n'),
    );
    expect(requeuedNonInfected?.n).toBe(5); // backoff + stuck1 + stuck2 + stuckClaim + multiStuck; qPermId (infected_file) skipped
    const [dropAfterRequeue] = await asAuth((q) =>
      q<{ s: boolean }>('SELECT auth.whatsapp_message_seen($1::text) AS s', [qStuckId]),
    );
    expect(dropAfterRequeue?.s).toBe(false);
    const [permStillFailed] = await t.asAdmin((q) =>
      q<{ status: string }>('SELECT status FROM public.whatsapp_pending_media WHERE provider_message_id = $1::text', [
        qPermId,
      ]),
    );
    expect(permStillFailed?.status).toBe('failed');
    const [requeuedReset] = await t.asAdmin((q) =>
      q<{ status: string; attempts: number; last_error: string | null; failed_at: string | null; sender_notified_at: string | null }>(
        'SELECT status, attempts, last_error, failed_at::text, sender_notified_at::text FROM public.whatsapp_pending_media WHERE provider_message_id = $1::text',
        [qStuckId],
      ),
    );
    expect(requeuedReset).toEqual({
      status: 'pending',
      attempts: 0,
      last_error: null,
      failed_at: null,
      sender_notified_at: null,
    });
    const [requeuedInfected] = await asAuth((q) =>
      q<{ n: number }>('SELECT auth.whatsapp_requeue_failed_media($1::text) AS n', [qPermId]),
    );
    expect(requeuedInfected?.n).toBe(0);
    const [permStillFailedById] = await t.asAdmin((q) =>
      q<{ status: string }>('SELECT status FROM public.whatsapp_pending_media WHERE provider_message_id = $1::text', [
        qPermId,
      ]),
    );
    expect(permStillFailedById?.status).toBe('failed');

    // Retention purge: deletes failed > 30 days, keeps < 30 days and pending rows, respects dry run
    const qOldFailed = 'wamid.queue.purge.old';
    const qFreshFailed = 'wamid.queue.purge.fresh';
    const qOldPending = 'wamid.queue.purge.pending';
    for (const [id, mid] of [[qOldFailed, 'mp1'], [qFreshFailed, 'mp2'], [qOldPending, 'mp3']] as const) {
      await asAuth((q) =>
        q('SELECT auth.whatsapp_enqueue_media($1::text, $2::text, $3::text, NULL, $4::text)', [id, senderPhone, mid, 'receipt']),
      );
    }
    await asAuth((q) => q('SELECT auth.whatsapp_fail_pending_media($1::text, $2::text, true)', [qOldFailed, 'timeout']));
    await asAuth((q) => q('SELECT auth.whatsapp_fail_pending_media($1::text, $2::text, true)', [qFreshFailed, 'timeout']));
    await t.asAdmin((q) =>
      q(
        `UPDATE public.whatsapp_pending_media
            SET failed_at = CASE
                  WHEN provider_message_id = $1::text THEN now() - interval '31 days'
                  WHEN provider_message_id = $2::text THEN now() - interval '10 days'
                  ELSE failed_at
                END,
                created_at = CASE
                  WHEN provider_message_id = $3::text THEN now() - interval '40 days'
                  ELSE created_at
                END
          WHERE provider_message_id IN ($1::text, $2::text, $3::text)`,
        [qOldFailed, qFreshFailed, qOldPending],
      ),
    );
    const [dryPurge] = await asAuth((q) => q<{ n: number }>('SELECT auth.whatsapp_purge_failed_media(30, true) AS n'));
    expect(dryPurge?.n).toBe(1);
    const [realPurge] = await asAuth((q) => q<{ n: number }>('SELECT auth.whatsapp_purge_failed_media(30, false) AS n'));
    expect(realPurge?.n).toBe(1);
    const remainingPurgeRows = await t.asAdmin((q) =>
      q<{ provider_message_id: string }>(
        'SELECT provider_message_id FROM public.whatsapp_pending_media WHERE provider_message_id IN ($1::text, $2::text, $3::text) ORDER BY provider_message_id',
        [qOldFailed, qFreshFailed, qOldPending],
      ),
    );
    expect(remainingPurgeRows.map((r) => r.provider_message_id)).toEqual([qFreshFailed, qOldPending]);
    // Clean up queue rows created in this test section
    await t.asAdmin((q) =>
      q(
        `DELETE FROM public.whatsapp_pending_media
          WHERE provider_message_id IN ($1::text, $2::text, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text, $9::text)`,
        [qPermId, qBackoffId, qStuckId, qStuckErrId, qStuckClaimId, qMultiStuckId, qOldFailed, qFreshFailed, qOldPending],
      ),
    );

    // Rate limit: 30 captures/hour per user (we already have 2 items in the last hour -> add 28 more -> 31st fails)
    await t.asAdmin((q) =>
      q(
        `INSERT INTO public.inbox_items (company_id, channel, sender_user_id, external, client_event_id, status, next_attempt_at, hr_gate, received_at)
         SELECT $1::uuid, 'whatsapp', $2::uuid, false, gen_random_uuid(), 'received', now(), 'pending', now()
           FROM generate_series(1, 28)`,
        [a.co.companyId, a.co.userIds.ventes],
      ),
    );
    const [qUser] = await asAuth((q) =>
      q<{ s: string }>('SELECT auth.whatsapp_check_quota($1::uuid, $2::uuid) AS s', [
        a.co.companyId,
        a.co.userIds.ventes,
      ]),
    );
    expect(qUser?.s).toBe('user_hour_limit');
    await asAuth((q) => q('SELECT auth.whatsapp_record_drop($1::text, $2::uuid)', ['wamid.drop.031', a.co.companyId]));
    const [dropSeen] = await asAuth((q) =>
      q<{ s: boolean }>('SELECT auth.whatsapp_message_seen($1::text) AS s', ['wamid.drop.031']),
    );
    expect(dropSeen?.s).toBe(true);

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
    await linkAndVerify(a.as('owner'), a.co.userIds.owner, '+212655443322');
    const [qCo] = await asAuth((q) =>
      q<{ s: string }>('SELECT auth.whatsapp_check_quota($1::uuid, $2::uuid) AS s', [
        a.co.companyId,
        a.co.userIds.owner,
      ]),
    );
    expect(qCo?.s).toBe('company_day_limit');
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
