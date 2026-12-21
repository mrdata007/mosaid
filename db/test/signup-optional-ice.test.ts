import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';

let db: TestDb;

async function asAuth<T extends object>(text: string, params: unknown[] = []): Promise<T[]> {
  await db.db.exec('BEGIN');
  try {
    await db.db.exec('SET LOCAL ROLE app_auth');
    const rows = await db.db.query<T>(text, params);
    await db.db.exec('COMMIT');
    return rows;
  } catch (e) {
    await db.db.exec('ROLLBACK');
    throw e;
  }
}

beforeAll(async () => {
  db = await createTestDb();
}, 120_000);

afterAll(async () => {
  await db?.db.close();
});

const randHash = () => randomBytes(32).toString('hex');
const SEALED = Buffer.from('a'.repeat(256)).toString('base64');

describe('1590: optional ICE at public self-signup', () => {
  it('accepts NULL/empty ICE, routes to pending, and creates the company on verify', async () => {
    const tokenHash = randHash();
    const [sub] = await asAuth<{ outcome: string; reason: string | null; signup_id: string | null }>(
      `SELECT outcome, reason, signup_id::text
         FROM auth.submit_self_signup_plan($1, $2, 'negoce', 'Casablanca', 'Test Owner', $3, $4, 'fr', true, $5, $6, 20, 200, NULL, NULL, NULL, NULL, 'pro')`,
      [
        'Atlas Sans ICE',
        null,
        'noice@example.test',
        '+212611223344',
        tokenHash,
        'https://mosaid.ma/inscription/#v=' + 'a'.repeat(32),
      ],
    );
    expect(sub?.outcome).toBe('pending');
    expect(sub?.signup_id).toBeTruthy();

    // Stored with ice IS NULL and status = 'pending' (not 'to_review').
    const [row] = await db.asAdmin((q) =>
      q<{ ice: string | null; status: string }>(
        'SELECT ice, status FROM auth.self_signups WHERE id = $1',
        [sub!.signup_id],
      ),
    );
    expect(row).toEqual({ ice: null, status: 'pending' });

    // A second signup with NULL ICE and DIFFERENT email/phone must NOT collide on ice_taken.
    const [sub2] = await asAuth<{ outcome: string; reason: string | null }>(
      `SELECT outcome, reason
         FROM auth.submit_self_signup_plan($1, $2, 'services', 'Rabat', 'Other Owner', $3, $4, 'fr', true, $5, $6, 20, 200, NULL, NULL, NULL, NULL, 'pro')`,
      [
        'Second Sans ICE',
        '',
        'noice2@example.test',
        '+212611223355',
        randHash(),
        'https://mosaid.ma/inscription/#v=' + 'b'.repeat(32),
      ],
    );
    expect(sub2?.outcome).toBe('pending');

    // Verify first NULL-ICE signup succeeds and creates company.
    const [ver] = await asAuth<{ outcome: string; company_id: string | null }>(
      `SELECT outcome, company_id::text
         FROM auth.verify_self_signup($1, $2, $3, 7, 20)`,
      [tokenHash, randHash(), SEALED],
    );
    expect(ver?.outcome).toBe('verified');
    expect(ver?.company_id).toBeTruthy();
  });

  it('still rejects malformed non-empty ICE and routes bad mod-97 ICE to to_review', async () => {
    await expect(
      asAuth(
        `SELECT * FROM auth.submit_self_signup_plan('Bad ICE', '12345', 'negoce', 'Casablanca', 'Bad', 'bad@example.test', '+212611223366', 'fr', true, $1, $2, 20, 200, NULL, NULL, NULL, NULL, 'pro')`,
        [randHash(), 'https://mosaid.ma/inscription/#v=' + 'c'.repeat(32)],
      ),
    ).rejects.toThrow('invalid_input');

    const [badMod] = await asAuth<{ outcome: string; signup_id: string }>(
      `SELECT outcome, signup_id::text
         FROM auth.submit_self_signup_plan('Bad Mod97', '003189472000054', 'negoce', 'Casablanca', 'Mod', 'mod@example.test', '+212611223377', 'fr', true, $1, $2, 20, 200, NULL, NULL, NULL, NULL, 'pro')`,
      [randHash(), 'https://mosaid.ma/inscription/#v=' + 'd'.repeat(32)],
    );
    expect(badMod?.outcome).toBe('pending');
    const [row] = await db.asAdmin((q) =>
      q<{ status: string }>('SELECT status FROM auth.self_signups WHERE id = $1', [badMod!.signup_id]),
    );
    expect(row?.status).toBe('to_review');
  });

  it('keeps self_signups_trade_check intact and rejects invalid trade values', async () => {
    const cons = await db.asAdmin((q) =>
      q<{ conname: string }>(
        `SELECT c.conname
           FROM pg_constraint c
           JOIN pg_class t ON t.oid = c.conrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = 'auth'
            AND t.relname = 'self_signups'
            AND c.contype = 'c'
            AND c.conname IN ('self_signups_ice_check', 'self_signups_trade_check')
          ORDER BY c.conname`,
      ),
    );
    expect(cons.map((r) => r.conname)).toEqual(['self_signups_ice_check', 'self_signups_trade_check']);

    // Direct INSERT violating trade CHECK must fail with the constraint name.
    await expect(
      db.asAdmin((q) =>
        q(
          `INSERT INTO auth.self_signups (
             company_name, ice, trade, city, owner_name, owner_email, owner_phone, token_hash, expires_at
           ) VALUES ('Bad Trade Co', NULL, 'invalid_trade', 'Rabat', 'Owner', 'badtrade@example.test', '+212611223388', $1, now() + interval '1 day')`,
          [randHash()],
        ),
      ),
    ).rejects.toThrow(/self_signups_trade_check/);
  });

  it('blocks invoices.post with missing_mentions for a company created via NULL-ICE signup', async () => {
    const tokenHash = randHash();
    const [sub] = await asAuth<{ outcome: string; signup_id: string | null }>(
      `SELECT outcome, signup_id::text
         FROM auth.submit_self_signup_plan($1, NULL, 'negoce', 'Casablanca', 'Invoice Owner', $2, $3, 'fr', true, $4, $5, 20, 200, NULL, NULL, NULL, NULL, 'pro')`,
      [
        'Sans ICE Facture SARL',
        'noice-inv@example.test',
        '+212611223399',
        tokenHash,
        'https://mosaid.ma/inscription/#v=' + 'e'.repeat(32),
      ],
    );
    expect(sub?.outcome).toBe('pending');

    const [ver] = await asAuth<{ outcome: string; company_id: string; owner_user_id: string }>(
      `SELECT outcome, company_id::text, owner_user_id::text
         FROM auth.verify_self_signup($1, $2, $3, 7, 20)`,
      [tokenHash, randHash(), SEALED],
    );
    expect(ver?.outcome).toBe('verified');
    const owner = { userId: ver!.owner_user_id, companyId: ver!.company_id };

    // Confirm no seller ICE exists yet on the newly created company.
    const legalBefore = await db.asAdmin((q) =>
      q<{ ice: string | null }>('SELECT ice FROM public.company_legal_details WHERE company_id = $1', [ver!.company_id]),
    );
    expect(legalBefore[0]?.ice ?? null).toBeNull();

    // Create a checker user and populate all required seller/buyer mentions EXCEPT seller ICE.
    const { checkerId, customerId } = await db.asAdmin(async (q) => {
      const roleRows = await q<{ id: string }>(
        `SELECT id::text AS id FROM public.company_roles WHERE company_id = $1 AND template_key = 'checker'`,
        [ver!.company_id],
      );
      let checkerRoleId = roleRows[0]?.id;
      if (!checkerRoleId) {
        await q('SELECT app.create_template_roles($1)', [ver!.company_id]);
        checkerRoleId = (
          await q<{ id: string }>(
            `SELECT id::text AS id FROM public.company_roles WHERE company_id = $1 AND template_key = 'checker'`,
            [ver!.company_id],
          )
        )[0]!.id;
      }
      const u = await q<{ id: string }>(
        `INSERT INTO public.users (display_name) VALUES ('Checker') RETURNING id::text AS id`,
      );
      const cid = u[0]!.id;
      await q(
        `INSERT INTO public.memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`,
        [ver!.company_id, cid, checkerRoleId],
      );
      await q(
        `INSERT INTO public.company_legal_details (
           company_id, legal_name, ice, legal_form, capital_text, tax_id, trade_register,
           professional_tax, cnss_number, address, city, legal_rev, updated_by
         )
         VALUES (
           $1, 'Sans ICE Facture SARL', NULL, 'SARL', '100 000 DH', 'IF-TEST', 'RC-TEST',
           'TP-TEST', 'CNSS-TEST', '1 rue Test', 'Casablanca', 1, $2
         )
         ON CONFLICT (company_id) DO UPDATE
           SET legal_name = EXCLUDED.legal_name, ice = NULL, legal_form = EXCLUDED.legal_form,
               capital_text = EXCLUDED.capital_text, tax_id = EXCLUDED.tax_id, trade_register = EXCLUDED.trade_register,
               professional_tax = EXCLUDED.professional_tax, cnss_number = EXCLUDED.cnss_number,
               address = EXCLUDED.address, city = EXCLUDED.city, legal_rev = 1, updated_by = EXCLUDED.updated_by`,
        [ver!.company_id, ver!.owner_user_id],
      );
      await q(
        `INSERT INTO public.text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at)
         VALUES ($1, 'company_legal', $1, 1, '{"legal_name":"Sans ICE Facture SARL"}'::jsonb, 'approved', $2, $3, now())`,
        [ver!.company_id, ver!.owner_user_id, cid],
      );
      await q('UPDATE public.companies SET invoicing_live = true WHERE id = $1', [ver!.company_id]);
      const cust = await q<{ id: string }>(
        `INSERT INTO public.customers (company_id, name, photo_path, legal_name, ice, address, city, payment_terms_days, legal_rev, created_by)
         VALUES ($1, 'Client Test SA', 'test/partner.jpg', 'Client Test SA', '001234567000089', '2 rue Client', 'Casablanca', 30, 1, $2)
         RETURNING id::text AS id`,
        [ver!.company_id, ver!.owner_user_id],
      );
      await q(
        `INSERT INTO public.text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at)
         VALUES ($1, 'customer', $2, 1, '{"legal_name":"Client Test SA"}'::jsonb, 'approved', $3, $4, now())`,
        [ver!.company_id, cust[0]!.id, ver!.owner_user_id, cid],
      );
      await q(
        `INSERT INTO public.vat_rates (company_id, rate_bp, label) VALUES ($1, 2000, 'test') ON CONFLICT (company_id, rate_bp) DO NOTHING`,
        [ver!.company_id],
      );
      return { checkerId: cid, customerId: cust[0]!.id };
    });
    const checker = { userId: checkerId, companyId: ver!.company_id };

    const [inv] = await db.asUser(owner, (q) =>
      q<{ id: string }>(
        `SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, NULL)::text AS id`,
        [customerId, JSON.stringify([{ description: 'Prestation', qty: 1, unit_price_centimes: 10000, vat_rate_bp: 2000 }])],
      ),
    );

    const [missing] = await db.asUser(owner, (q) =>
      q<{ m: string[] }>('SELECT app.invoice_missing_mentions($1) AS m', [inv!.id]),
    );
    expect(missing?.m).toEqual(['seller.ice']);

    const [chk] = await db.asUser(owner, (q) =>
      q<{ id: string }>('SELECT app.request_invoice_check($1)::text AS id', [inv!.id]),
    );
    await db.asUser(checker, (q) => q('SELECT app.decide_text_check($1, true)', [chk!.id]));

    await expect(
      db.asUser(owner, (q) => q('SELECT app.post_invoice($1, NULL)', [inv!.id])),
    ).rejects.toThrow('missing_mentions');
  });
});
