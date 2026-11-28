// 0742: official invoicing switches on by itself when the OWNER's complete legal details are approved (by the
// Checker, or by the owner himself), never past the mentions gate or the Checker; non-owners' saves never
// trigger it; an explicit off by the owner is kept. Test data only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;

const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const saveLegal = (who: UserCtx, details: object) => val<number>(who, 'SELECT app.set_company_legal_details($1::jsonb) AS v', [JSON.stringify(details)]);
const waitingCheck = async (c: InvoicingCo) =>
  (await admin<{ id: string }>(`SELECT id::text FROM text_checks WHERE company_id = $1 AND subject_type = 'company_legal' AND status = 'waiting'`, [c.co.companyId]))[0]!.id;
const decide = (who: UserCtx, check: string, approve = true) => t.asUser(who, (q) => q('SELECT app.decide_text_check($1, $2)', [check, approve]));
const company = async (c: InvoicingCo) =>
  (await admin<{ live: boolean; auto_on: string | null; seen: string | null; off: string | null }>(
    `SELECT invoicing_live AS live, invoicing_auto_on_at::text AS auto_on, invoicing_auto_notice_seen_at::text AS seen,
            invoicing_switched_off_at::text AS off FROM companies WHERE id = $1`, [c.co.companyId]))[0]!;
const setLive = (who: UserCtx, on: boolean) => t.asUser(who, (q) => q('SELECT app.set_invoicing_live($1)', [on]));

let n = 0;
/** A company with complete legal details, approved, official invoicing off (as before 0742's switch). */
async function fresh(): Promise<InvoicingCo> {
  n += 1;
  return seedInvoicing(t, `Auto live ${n}`, { live: false });
}

beforeAll(async () => {
  t = await createTestDb();
  // Every required mention rule verified (shipped since 0630; restated so this file does not depend on it).
  await admin('UPDATE invoice_mention_rules SET verified = true WHERE required');
}, 120_000);
afterAll(async () => {
  await t.db.close();
});

describe('official invoicing switches on by itself', () => {
  it('owner saves complete details, the Checker approves -> live, the owner gets the notice and closes it', async () => {
    const c = await fresh();
    expect((await company(c)).live).toBe(false);
    await saveLegal(c.as('owner'), { phone: '0522000000' });
    // Waiting for the Checker: still off.
    expect((await company(c)).live).toBe(false);
    await decide(c.as('checker'), await waitingCheck(c));
    const after = await company(c);
    expect([after.live, after.auto_on !== null, after.seen]).toEqual([true, true, null]);
    // The switch is audited under the approver.
    const audit = await admin<{ user_id: string }>(
      `SELECT user_id::text FROM audit_log WHERE company_id = $1 AND table_name = 'companies'
          AND old_row ->> 'invoicing_live' = 'false' AND new_row ->> 'invoicing_live' = 'true'`, [c.co.companyId]);
    expect(audit.map((a) => a.user_id)).toEqual([c.co.userIds.checker]);
    // The notice: owner only.
    const notice = (who: UserCtx) => val<boolean>(who, 'SELECT app.invoicing_auto_notice() AS v');
    expect([await notice(c.as('owner')), await notice(c.as('admin'))]).toEqual([true, false]);
    await expect(t.asUser(c.as('admin'), (q) => q('SELECT app.ack_invoicing_auto_notice()'))).rejects.toThrow('forbidden_role');
    await t.asUser(c.as('owner'), (q) => q('SELECT app.ack_invoicing_auto_notice()'));
    expect((await company(c)).seen).not.toBeNull();
    expect(await notice(c.as('owner'))).toBe(false);
  });

  it('owner self-approval switches it on too', async () => {
    const c = await fresh();
    await saveLegal(c.as('owner'), { phone: '0522000001' });
    await decide(c.as('owner'), await waitingCheck(c));
    expect((await company(c)).live).toBe(true);
  });

  it('a non-owner saving the details: approved, but invoicing stays off', async () => {
    const c = await fresh();
    await saveLegal(c.as('admin'), { phone: '0522000002' });
    await decide(c.as('checker'), await waitingCheck(c));
    expect((await company(c)).live).toBe(false);
  });

  it('rejected, incomplete details, or an unverified mention rule: stays off (the same gate as the switch)', async () => {
    const c = await fresh();
    await saveLegal(c.as('owner'), { phone: '0522000003' });
    await decide(c.as('checker'), await waitingCheck(c), false);
    expect((await company(c)).live).toBe(false);
    // A required seller mention emptied by the owner: approved but missing_mentions -> off.
    await saveLegal(c.as('owner'), { tax_id: null });
    await decide(c.as('checker'), await waitingCheck(c));
    expect((await company(c)).live).toBe(false);
    await expect(setLive(c.as('owner'), true)).rejects.toThrow('missing_mentions');
    // Mention rules unverified: off as well.
    await admin(`UPDATE invoice_mention_rules SET verified = false WHERE key = 'seller.ice'`);
    try {
      await saveLegal(c.as('owner'), { tax_id: 'IF-TEST' });
      await decide(c.as('checker'), await waitingCheck(c));
      expect((await company(c)).live).toBe(false);
    } finally {
      await admin('UPDATE invoice_mention_rules SET verified = true WHERE required');
    }
    // The next approval with everything right switches it on.
    await saveLegal(c.as('owner'), { phone: '0522000004' });
    await decide(c.as('checker'), await waitingCheck(c));
    expect((await company(c)).live).toBe(true);
  });

  it('the owner switched it off himself: an approval never forces it back on; his own switch on clears that', async () => {
    const c = await fresh();
    await setLive(c.as('owner'), true);
    await setLive(c.as('owner'), false);
    expect((await company(c)).off).not.toBeNull();
    await saveLegal(c.as('owner'), { phone: '0522000005' });
    await decide(c.as('checker'), await waitingCheck(c));
    expect((await company(c)).live).toBe(false);
    await setLive(c.as('owner'), true);
    const on = await company(c);
    expect([on.live, on.off, on.auto_on]).toEqual([true, null, null]);
  });

  it('an approval of a revision that is no longer the current one never switches it on', async () => {
    const c = await fresh();
    await saveLegal(c.as('owner'), { phone: '0522000007' });
    const check = await waitingCheck(c);
    // a newer save landed (its revision) while the check was still waiting
    await admin('UPDATE company_legal_details SET legal_rev = legal_rev + 1 WHERE company_id = $1', [c.co.companyId]);
    await decide(c.as('checker'), check);
    expect((await company(c)).live).toBe(false);
  });

  it('already live: nothing changes (no notice)', async () => {
    const c = await fresh();
    await setLive(c.as('owner'), true);
    await saveLegal(c.as('owner'), { phone: '0522000006' });
    await decide(c.as('checker'), await waitingCheck(c));
    expect(await company(c)).toMatchObject({ live: true, auto_on: null });
  });
});
