// 0201 (automatic e-mails, design 2026-11-20): a customer's e-mail, language and opt-out.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let customer = '';

const ctx = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
const as = <T = Record<string, unknown>>(c: UserCtx, sql: string, params: unknown[] = []) => t.asUser(c, (q: Db['query']) => q<T>(sql, params));
const setMail = (c: UserCtx, id: string, email: string | null, lang = 'fr', optout = false) =>
  as(c, 'SELECT app.set_customer_mail($1, $2, $3, $4)', [id, email, lang, optout]);
const row = async () =>
  (
    await t.asAdmin((q) =>
      q<{ email: string | null; preferred_language: string; email_optout_at: string | null; legal_rev: number }>(
        'SELECT email, preferred_language, email_optout_at, legal_rev FROM public.customers WHERE id = $1',
        [customer],
      ),
    )
  )[0]!;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  customer = (await seedPartners(t, A)).customer;
});
afterAll(async () => {
  await t.db.close();
});

describe('0201 customer mail fields', () => {
  it('defaults: no e-mail, French, not opted out', async () => {
    expect(await row()).toMatchObject({ email: null, preferred_language: 'fr', email_optout_at: null });
  });

  it('a seller (partners.edit) sets e-mail and language; the legal revision does not move; audited', async () => {
    const before = (await row()).legal_rev;
    await setMail(ctx(A, 'ventes'), customer, 'Client.Invente@Exemple.ma', 'ar');
    const r = await row();
    expect(r.email).toBe('client.invente@exemple.ma');
    expect(r.preferred_language).toBe('ar');
    expect(r.legal_rev).toBe(before);
    const audit = await as<{ n: number }>(ctx(A, 'owner'), `SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'customers' AND row_id = $1 AND action = 'update' AND new_row ->> 'email' = 'client.invente@exemple.ma'`, [customer]);
    expect(audit[0]!.n).toBe(1);
  });

  it('a bad address or language is refused as invalid_input', async () => {
    await expect(setMail(ctx(A, 'owner'), customer, 'not an email')).rejects.toThrow('invalid_input');
    await expect(setMail(ctx(A, 'owner'), customer, 'a@b')).rejects.toThrow('invalid_input');
    await expect(setMail(ctx(A, 'owner'), customer, `${'x'.repeat(250)}@b.ma`)).rejects.toThrow('invalid_input');
    await expect(setMail(ctx(A, 'owner'), customer, 'a@b.ma', 'en')).rejects.toThrow('invalid_input');
  });

  it('opt-out sets the time once; false clears it; null e-mail clears the address', async () => {
    await setMail(ctx(A, 'owner'), customer, 'a@b.ma', 'fr', true);
    const first = (await row()).email_optout_at;
    expect(first).not.toBeNull();
    await setMail(ctx(A, 'owner'), customer, 'a@b.ma', 'fr', true);
    expect((await row()).email_optout_at).toEqual(first);
    await setMail(ctx(A, 'owner'), customer, null, 'fr', false);
    expect(await row()).toMatchObject({ email: null, email_optout_at: null });
  });

  it('without partners.edit: forbidden_role; another company: not_found', async () => {
    await expect(setMail(ctx(A, 'worker'), customer, 'a@b.ma')).rejects.toThrow('forbidden_role');
    await expect(setMail(ctx(B, 'owner'), customer, 'a@b.ma')).rejects.toThrow('not_found');
  });

  it('app_user cannot write the columns directly', async () => {
    await expect(as(ctx(A, 'owner'), `UPDATE public.customers SET email = 'x@y.ma' WHERE id = $1`, [customer])).rejects.toThrow(/permission denied/);
  });

  it('customer_mail(id) reads the three fields (partners.view), never another company', async () => {
    await setMail(ctx(A, 'owner'), customer, 'lu@exemple.ma', 'fr', false);
    const r = await as<{ v: Record<string, unknown> }>(ctx(A, 'ventes'), 'SELECT app.customer_mail($1) AS v', [customer]);
    expect(r[0]!.v).toEqual({ email: 'lu@exemple.ma', language: 'fr', optedOut: false });
    await expect(as(ctx(B, 'owner'), 'SELECT app.customer_mail($1)', [customer])).rejects.toThrow('not_found');
  });
});
