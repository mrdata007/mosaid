// W5-3 Debt collection reminders DB tests (migrations 1200-1203, spec §3.7).
// Verifies: settings & step validation, live switch, queue ordering (biggest debt first),
// prepare live recomputation via document_open, paid & in_payment exclusion, paid-between-queue-and-send,
// customer & invoice pauses/resume, automatic step firing once per invoice/step (UNIQUE index),
// opt-out handling, C1 handover (mail_c1_due silent when enabled), customer_late_status (sales.view-only,
// no invoice list leak, bounced cheque red alert), and cross-company isolation.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let A: InvoicingCo;
let B: InvoicingCo;

function addDaysIso(iso: string, delta: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

let iceSeq = 10;
async function createCustomer(
  co: InvoicingCo,
  name: string,
  opts: { email?: string | null; lang?: 'fr' | 'ar'; optOut?: boolean } = {},
): Promise<string> {
  const ice = `0012345670000${++iceSeq}`;
  const rows = await t.asUser(co.as('owner'), (q) =>
    q<{ id: string }>(
      `SELECT app.create_customer($1, 'customers/placeholder.jpg', $2::jsonb)::text AS id`,
      [
        name,
        JSON.stringify({
          legal_name: `${name} SARL`,
          address: '10 Rue Test',
          city: 'Casablanca',
          ice,
          payment_terms_days: 30,
        }),
      ],
    ),
  );
  const id = rows[0]!.id;
  const checks = await t.asAdmin((q) =>
    q<{ id: string }>(
      `SELECT id::text FROM public.text_checks WHERE company_id = $1 AND subject_type = 'customer' AND subject_id = $2 AND status = 'waiting'`,
      [co.co.companyId, id],
    ),
  );
  for (const ch of checks) {
    await t.asUser(co.as('checker'), (q) => q('SELECT app.decide_text_check($1, true, NULL)', [ch.id]));
  }
  if (opts.email !== undefined || opts.lang !== undefined || opts.optOut !== undefined) {
    await t.asUser(co.as('owner'), (q) =>
      q('SELECT app.set_customer_mail($1, $2, $3, $4)', [id, opts.email ?? null, opts.lang ?? 'fr', opts.optOut ?? false]),
    );
  }
  return id;
}

async function postInvoice(
  co: InvoicingCo,
  customerId: string,
  unitPriceCentimes: number,
  invoiceDate: string,
  dueDate: string,
): Promise<string> {
  const lines = JSON.stringify([
    { description: 'Prestation test', qty: 1, unit_price_centimes: unitPriceCentimes, vat_rate_bp: 2000 },
  ]);
  const created = await t.asUser(co.as('owner'), (q) =>
    q<{ id: string }>('SELECT app.create_invoice($1, $2::jsonb, $3::date, $4::date, NULL)::text AS id', [
      customerId,
      lines,
      invoiceDate,
      dueDate,
    ]),
  );
  const id = created[0]!.id;
  // First invoice of a customer requires text check approval before posting.
  await t.asUser(co.as('owner'), (q) => q('SELECT app.request_invoice_check($1)', [id]));
  const checks = await t.asAdmin((q) =>
    q<{ id: string }>(
      `SELECT id::text FROM public.text_checks WHERE company_id = $1 AND subject_type = 'invoice' AND subject_id = $2 AND status = 'waiting'`,
      [co.co.companyId, id],
    ),
  );
  for (const ch of checks) {
    await t.asUser(co.as('checker'), (q) => q('SELECT app.decide_text_check($1, true, NULL)', [ch.id]));
  }
  await t.asUser(co.as('owner'), (q) => q('SELECT app.post_invoice($1)', [id]));
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Societe Relance A', { live: true });
  B = await seedInvoicing(t, 'Societe Relance B', { live: true });
  await t.asUser(A.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  await t.asUser(B.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
}, 180_000);

afterAll(async () => {
  await t.db.close();
});

describe('W5-3a settings, steps validation, permissions & live switch', () => {
  it('defaults to enabled / prepare / {7,30,60} / attachPdf=true / warnAfterDays=7; owner-only writes', async () => {
    const def = (await t.asUser(A.as('owner'), (q) => q<{ v: Record<string, unknown> }>('SELECT app.collection_settings_get() AS v')))[0]!.v;
    expect(def).toEqual({
      enabled: true,
      mode: 'prepare',
      steps: [7, 30, 60],
      attachPdf: true,
      warnAfterDays: 7,
      isOwner: true,
    });
    const enabled = (await t.asUser(A.as('owner'), (q) => q<{ v: boolean }>('SELECT app.collection_enabled() AS v')))[0]!.v;
    expect(enabled).toBe(true);

    // Non-owner with collection.view (finance/office) can read settings, cannot write them
    const fin = (await t.asUser(A.as('finance'), (q) => q<{ v: Record<string, unknown> }>('SELECT app.collection_settings_get() AS v')))[0]!.v;
    expect(fin.isOwner).toBe(false);
    await expect(
      t.asUser(A.as('finance'), (q) => q(`SELECT app.collection_settings_set('{"enabled":true}'::jsonb)`)),
    ).rejects.toThrow('forbidden_role');

    // Role without collection.view (checker) cannot read settings or queue
    await expect(t.asUser(A.as('checker'), (q) => q('SELECT app.collection_settings_get()'))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(A.as('checker'), (q) => q('SELECT * FROM app.collection_queue()'))).rejects.toThrow('forbidden_role');

    // Relances is on by default (1451): switch it off first, the guards below are about the off state
    await t.asUser(A.as('owner'), (q) => q(`SELECT app.collection_settings_set('{"enabled":false}'::jsonb)`));
    // S3: While collection is disabled, collection_log and collection_manual_email_claim raise not_ready
    const custDisabled = await createCustomer(A, 'Client Off Guard', { email: 'off@example.ma', lang: 'fr' });
    const today0 = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
    const invDisabled = await postInvoice(A, custDisabled, 10_000, addDaysIso(today0, -50), addDaysIso(today0, -10));
    await expect(
      t.asUser(A.as('finance'), (q) => q(`SELECT app.collection_log($1::uuid, 'share', ARRAY[$2::uuid])`, [custDisabled, invDisabled])),
    ).rejects.toThrow('not_ready');
    await expect(
      t.asUser(A.as('finance'), (q) => q(`SELECT app.collection_manual_email_claim($1::uuid, ARRAY[$2::uuid])`, [custDisabled, invDisabled])),
    ).rejects.toThrow('not_ready');
    // Pay it off so it doesn't pollute later tests on company A
    await t.asUser(A.as('owner'), (q) =>
      q(`SELECT app.record_customer_payment($1::uuid, 'transfer', 12000, $2::date, '{}'::jsonb, NULL, $3::jsonb)`, [
        custDisabled,
        today0,
        JSON.stringify([{ document_id: invDisabled, amount_centimes: 12000 }]),
      ]),
    );

    // Step validation: empty, >5, non-ascending, >365 rejected
    for (const bad of [
      { steps: [] },
      { steps: [7, 14, 21, 30, 45, 60] },
      { steps: [30, 7, 60] },
      { steps: [7, 7, 60] },
      { steps: [0, 30, 60] },
      { steps: [7, 30, 366] },
      { mode: 'whatsapp' },
    ]) {
      await expect(
        t.asUser(A.as('owner'), (q) => q('SELECT app.collection_settings_set($1::jsonb)', [JSON.stringify(bad)])),
      ).rejects.toThrow('invalid_input');
    }

    // Valid update flips live app.collection_enabled()
    await t.asUser(A.as('owner'), (q) =>
      q(`SELECT app.collection_settings_set('{"enabled":true,"steps":[7,30,60],"warnAfterDays":7}'::jsonb)`),
    );
    const onNow = (await t.asUser(A.as('owner'), (q) => q<{ v: boolean }>('SELECT app.collection_enabled() AS v')))[0]!.v;
    expect(onNow).toBe(true);
  });
});

describe('W5-3b/e queue, prepare, log, pause, in_payment/paid exclusion, auto steps & C1 handover', () => {
  it('orders queue biggest debt first, excludes paid and in_payment, handles pause/resume and paid-before-send', async () => {
    const today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
    const invDate = addDaysIso(today, -45);
    const dueLate15 = addDaysIso(today, -15);
    const dueLate10 = addDaysIso(today, -10);

    const custBig = await createCustomer(A, 'Client Gros Retard', { email: 'gros@example.ma', lang: 'fr' });
    const custSmall = await createCustomer(A, 'Client Petit Retard', { email: 'petit@example.ma', lang: 'ar' });
    const custInPay = await createCustomer(A, 'Client Cheque En Cours', { email: 'cheque@example.ma', lang: 'fr' });

    // 100 000 HT -> 120 000 TTC; 25 000 HT -> 30 000 TTC
    const invBig = await postInvoice(A, custBig, 100_000, invDate, dueLate15);
    const invSmall = await postInvoice(A, custSmall, 25_000, invDate, dueLate10);
    const invCheque = await postInvoice(A, custInPay, 50_000, invDate, dueLate15);

    // Record a pending cheque covering invCheque completely -> state = 'in_payment'
    await t.asUser(A.as('owner'), (q) =>
      q<{ id: string }>(
        `SELECT app.record_customer_payment($1::uuid, 'cheque', 60000, $2::date, $3::jsonb, NULL, $4::jsonb)::text AS id`,
        [
          custInPay,
          today,
          JSON.stringify({ number: 'CHQ-100', bank_name: 'BMCE', due_date: today }),
          JSON.stringify([{ document_id: invCheque, amount_centimes: 60000 }]),
        ],
      ),
    );

    // Queue: biggest debt first; custInPay excluded because invoice is in_payment
    const queue = await t.asUser(A.as('finance'), (q) =>
      q<{ customer_id: string; total_open_centimes: string; on_account_centimes: string; oldest_days_late: number; preferred_language: string }>(
        'SELECT customer_id::text, total_open_centimes::text, on_account_centimes::text, oldest_days_late, preferred_language FROM app.collection_queue()',
      ),
    );
    expect(queue.map((r) => r.customer_id)).toEqual([custBig, custSmall]);
    expect(Number(queue[0]!.total_open_centimes)).toBe(120_000);
    expect(Number(queue[0]!.on_account_centimes)).toBe(0);
    expect(queue[0]!.oldest_days_late).toBe(15);
    expect(Number(queue[1]!.total_open_centimes)).toBe(30_000);
    expect(queue[1]!.preferred_language).toBe('ar');

    // Cross-company isolation: company B sees 0 rows
    const queueB = await t.asUser(B.as('owner'), (q) => q('SELECT * FROM app.collection_queue()'));
    expect(queueB).toEqual([]);

    // Prepare returns structured fields only (no prose sentence)
    const prep = (
      await t.asUser(A.as('finance'), (q) =>
        q<{ v: Record<string, unknown> }>('SELECT app.collection_prepare($1::uuid, NULL) AS v', [custBig]),
      )
    )[0]!.v;
    expect(prep).toMatchObject({
      customerId: custBig,
      customerName: 'Client Gros Retard',
      language: 'fr',
      onAccountCentimes: 0,
      totalOpenCentimes: 120_000,
      oldestDaysLate: 15,
      paused: false,
    });
    expect(prep).not.toHaveProperty('text');
    expect(prep).not.toHaveProperty('body');

    // Pause customer -> excluded from prepare & collection_log raises not_ready
    const pauseId = (
      await t.asUser(A.as('finance'), (q) =>
        q<{ id: string }>(`SELECT app.collection_pause('customer', $1::uuid, 'Accord oral', $2::date)::text AS id`, [
          custBig,
          addDaysIso(today, 5),
        ]),
      )
    )[0]!.id;
    const prepPaused = (
      await t.asUser(A.as('finance'), (q) =>
        q<{ v: { paused: boolean; invoices: unknown[] } }>('SELECT app.collection_prepare($1::uuid, NULL) AS v', [custBig]),
      )
    )[0]!.v;
    expect(prepPaused.paused).toBe(true);
    expect(prepPaused.invoices).toEqual([]);
    await expect(
      t.asUser(A.as('finance'), (q) =>
        q(`SELECT app.collection_log($1::uuid, 'share', ARRAY[$2::uuid], NULL)`, [custBig, invBig]),
      ),
    ).rejects.toThrow('not_ready');

    // Resume -> log share succeeds
    await t.asUser(A.as('finance'), (q) => q('SELECT app.collection_resume($1::uuid)', [pauseId]));
    const remId = (
      await t.asUser(A.as('finance'), (q) =>
        q<{ id: string }>(`SELECT app.collection_log($1::uuid, 'share', ARRAY[$2::uuid], NULL)::text AS id`, [
          custBig,
          invBig,
        ]),
      )
    )[0]!.id;
    expect(remId).toBeTruthy();

    // Paid between queue and send: pay invSmall via bank transfer -> prepare empty and collection_log raises not_ready
    await t.asUser(A.as('owner'), (q) =>
      q<{ id: string }>(
        `SELECT app.record_customer_payment($1::uuid, 'transfer', 30000, $2::date, '{}'::jsonb, NULL, $3::jsonb)::text AS id`,
        [custSmall, today, JSON.stringify([{ document_id: invSmall, amount_centimes: 30000 }])],
      ),
    );

    const prepAfterPay = (
      await t.asUser(A.as('finance'), (q) =>
        q<{ v: { invoices: unknown[]; totalOpenCentimes: number } }>('SELECT app.collection_prepare($1::uuid, NULL) AS v', [
          custSmall,
        ]),
      )
    )[0]!.v;
    expect(prepAfterPay.invoices).toEqual([]);
    expect(prepAfterPay.totalOpenCentimes).toBe(0);
    await expect(
      t.asUser(A.as('finance'), (q) =>
        q(`SELECT app.collection_log($1::uuid, 'copy', ARRAY[$2::uuid], NULL)`, [custSmall, invSmall]),
      ),
    ).rejects.toThrow('not_ready');
    // S1: app_user functions accept NO caller asOf parameter (cannot resurrect paid invoice with a past date)
    await expect(
      t.asUser(A.as('finance'), (q) => q('SELECT app.collection_prepare($1::uuid, NULL, $2::date)', [custSmall, addDaysIso(today, -1)])),
    ).rejects.toThrow(/does not exist/);
  });

  it('fires each automatic step once per invoice ever, respects opt-out, master_on, on_account credit, and silences C1 when collection is enabled', async () => {
    const today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
    const invDate = addDaysIso(today, -40);
    const due8Ago = addDaysIso(today, -8);

    const custAuto = await createCustomer(B, 'Client Auto Step', { email: 'auto@example.ma', lang: 'fr' });
    const custOptOut = await createCustomer(B, 'Client OptOut', { email: 'optout@example.ma', lang: 'fr', optOut: true });
    const custCredit = await createCustomer(B, 'Client Acompte', { email: 'acompte@example.ma', lang: 'fr' });
    const invAuto = await postInvoice(B, custAuto, 40_000, invDate, due8Ago);
    await postInvoice(B, custOptOut, 20_000, invDate, due8Ago);
    const invCredit = await postInvoice(B, custCredit, 30_000, invDate, due8Ago);

    // Record an unallocated payment on custCredit (15 000 c on account, not allocated to invCredit)
    await t.asUser(B.as('owner'), (q) =>
      q(`SELECT app.record_customer_payment($1::uuid, 'transfer', 15000, $2::date, '{}'::jsonb, NULL, '[]'::jsonb)`, [
        custCredit,
        today,
      ]),
    );

    // Relances is on by default (1451): switch B off so the legacy C1 check below sees the old behaviour
    await t.asUser(B.as('owner'), (q) => q(`SELECT app.collection_settings_set('{"enabled":false}'::jsonb)`));
    // Before enabling W5-3 collection on B: legacy C1 mail_c1_due returns custAuto + custCredit (not opted out)
    const c1Before = await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_mailer');
      return q<{ customer_id: string }>(`SELECT customer_id::text FROM app.mail_c1_due($1::uuid, '2026-W48', $2::date)`, [
        B.co.companyId,
        today,
      ]);
    });
    expect(c1Before.map((r) => r.customer_id)).toContain(custAuto);

    // Enable W5-3 collection in auto_email mode on B, while mail_settings.master_on is STILL false
    await t.asUser(B.as('owner'), (q) =>
      q(`SELECT app.collection_settings_set('{"enabled":true,"mode":"auto_email","steps":[7,30,60]}'::jsonb)`),
    );

    // S3: master_on = false -> collection_due returns 0 rows and collection_auto_claim returns NULL!
    const dueMasterOff = await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_mailer');
      return q('SELECT * FROM app.collection_due($1::date) WHERE company_id = $2::uuid', [today, B.co.companyId]);
    });
    expect(dueMasterOff).toEqual([]);
    const claimMasterOff = (
      await t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_mailer');
        return q<{ v: unknown }>(
          `SELECT app.collection_auto_claim($1::uuid, $2::uuid, $3::date, ARRAY[$4::uuid], 'sending') AS v`,
          [B.co.companyId, custAuto, today, invAuto],
        );
      })
    )[0]!.v;
    expect(claimMasterOff).toBeNull();

    // Now turn mail_settings.master_on = true on B
    await t.asUser(B.as('owner'), (q) => q(`SELECT app.mail_settings_set('{"masterOn":true}'::jsonb)`));

    // Legacy C1 MUST now return 0 rows (no duplicate reminders!)
    const c1After = await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_mailer');
      return q<{ customer_id: string }>(`SELECT customer_id::text FROM app.mail_c1_due($1::uuid, '2026-W48', $2::date)`, [
        B.co.companyId,
        today,
      ]);
    });
    expect(c1After).toEqual([]);

    // S2: custCredit has on_account_centimes = 15000 -> surfaced in queue & prepare, SKIPPED in collection_due & collection_auto_claim!
    const queueB = await t.asUser(B.as('finance'), (q) =>
      q<{ customer_id: string; on_account_centimes: string }>('SELECT customer_id::text, on_account_centimes::text FROM app.collection_queue()'),
    );
    const creditRow = queueB.find((r) => r.customer_id === custCredit);
    expect(creditRow).toBeDefined();
    expect(Number(creditRow!.on_account_centimes)).toBe(15_000);
    const prepCredit = (
      await t.asUser(B.as('finance'), (q) =>
        q<{ v: { onAccountCentimes: number } }>('SELECT app.collection_prepare($1::uuid, NULL) AS v', [custCredit]),
      )
    )[0]!.v;
    expect(prepCredit.onAccountCentimes).toBe(15_000);
    const claimCredit = (
      await t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_mailer');
        return q<{ v: unknown }>(
          `SELECT app.collection_auto_claim($1::uuid, $2::uuid, $3::date, ARRAY[$4::uuid], 'sending') AS v`,
          [B.co.companyId, custCredit, today, invCredit],
        );
      })
    )[0]!.v;
    expect(claimCredit).toBeNull();

    // collection_due returns ONLY custAuto at step 7 (excludes opted-out custOptOut AND unallocated-credit custCredit)
    const dueDay8 = await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_mailer');
      return q<{ customer_id: string; invoices: { invoiceId: string; stepDays: number; openCentimes: number; daysLate: number }[] }>(
        'SELECT customer_id::text, invoices FROM app.collection_due($1::date) WHERE company_id = $2::uuid',
        [today, B.co.companyId],
      );
    });
    expect(dueDay8).toHaveLength(1);
    expect(dueDay8[0]!.customer_id).toBe(custAuto);
    expect(dueDay8[0]!.invoices[0]).toMatchObject({ invoiceId: invAuto, stepDays: 7, openCentimes: 48_000, daysLate: 8 });

    // Claim and finish step 7 automatic send
    const claimed = (
      await t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_mailer');
        return q<{ v: { outboxId: string; language: string; invoices: unknown[] } }>(
          `SELECT app.collection_auto_claim($1::uuid, $2::uuid, $3::date, ARRAY[$4::uuid], 'sending') AS v`,
          [B.co.companyId, custAuto, today, invAuto],
        );
      })
    )[0]!.v;
    expect(claimed.outboxId).toBeTruthy();

    const remId = (
      await t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_mailer');
        return q<{ id: string }>(
          `SELECT app.collection_auto_finish($1::uuid, $2::uuid, $3::uuid, $4, $5::jsonb, 'sent', NULL)::text AS id`,
          [B.co.companyId, claimed.outboxId, custAuto, claimed.language, JSON.stringify(claimed.invoices)],
        );
      })
    )[0]!.id;
    expect(remId).toBeTruthy();

    // Next day (day 9): step 7 MUST NOT fire again!
    const dueDay9 = await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_mailer');
      return q('SELECT * FROM app.collection_due($1::date) WHERE company_id = $2::uuid', [addDaysIso(today, 1), B.co.companyId]);
    });
    expect(dueDay9).toEqual([]);

    // DB partial UNIQUE index rejects any duplicate automatic row for (company_id, invoice_id, step_days=7)
    await expect(
      t.asAdmin((q) =>
        q(
          `INSERT INTO public.collection_reminder_invoices (reminder_id, company_id, invoice_id, step_days, open_centimes, days_late, is_automatic)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 7, 48000, 9, true)`,
          [remId, B.co.companyId, invAuto],
        ),
      ),
    ).rejects.toThrow(/unique|duplicate/);

    // At day 30 (today + 22): step 30 becomes due!
    const dueDay30 = await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_mailer');
      return q<{ invoices: { stepDays: number }[] }>(
        'SELECT invoices FROM app.collection_due($1::date) WHERE company_id = $2::uuid',
        [addDaysIso(today, 22), B.co.companyId],
      );
    });
    expect(dueDay30).toHaveLength(1);
    expect(dueDay30[0]!.invoices[0]!.stepDays).toBe(30);
  });

  it('customer_late_status works for sales.view-only role without leaking any invoice list, and turns red on bounced cheque', async () => {
    const today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
    const custBounced = await createCustomer(B, 'Client Cheque Impaye');
    const invId = await postInvoice(B, custBounced, 10_000, today, addDaysIso(today, 30));

    // Not overdue, no bounced -> green, warn=false
    const okStatus = (
      await t.asUser(B.as('checker'), (q) =>
        q<{ v: Record<string, unknown> }>('SELECT app.customer_late_status($1::uuid) AS v', [custBounced]),
      )
    )[0]!.v;
    expect(Object.keys(okStatus).sort()).toEqual([
      'bouncedUnsettled',
      'colour',
      'oldestDaysLate',
      'totalLateCentimes',
      'warn',
      'warnAfterDays',
    ]);
    expect(okStatus).toMatchObject({ colour: 'green', warn: false, bouncedUnsettled: false, totalLateCentimes: 0 });

    // Record a cheque, allocate to invoice, then bounce it -> red + warn=true even at 0 days late!
    const chqId = (
      await t.asUser(B.as('owner'), (q) =>
        q<{ id: string }>(
          `SELECT app.record_customer_payment($1::uuid, 'cheque', 12000, $2::date, $3::jsonb, NULL, $4::jsonb)::text AS id`,
          [
            custBounced,
            today,
            JSON.stringify({ number: 'CHQ-BOUNCE', bank_name: 'BMCE', due_date: today }),
            JSON.stringify([{ document_id: invId, amount_centimes: 12000 }]),
          ],
        ),
      )
    )[0]!.id;
    await t.asUser(B.as('owner'), (q) =>
      q(`SELECT app.set_payment_status($1::uuid, 'bounced', $2::date)`, [chqId, today]),
    );

    // Checker has sales.view ONLY (no payments.view, no collection.view)
    const redStatus = (
      await t.asUser(B.as('checker'), (q) =>
        q<{ v: Record<string, unknown> }>('SELECT app.customer_late_status($1::uuid) AS v', [custBounced]),
      )
    )[0]!.v;
    expect(redStatus).toEqual({
      colour: 'red',
      oldestDaysLate: 0,
      totalLateCentimes: 0,
      bouncedUnsettled: true,
      warn: true,
      warnAfterDays: 7,
    });
    expect(JSON.stringify(redStatus)).not.toContain(invId);
  });

  it('S3: collection_manual_email_finish commits mail_outbox=sent with NULL reminder_id if invoice is paid in flight', async () => {
    const today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
    const custRace = await createCustomer(A, 'Client Pay In Flight', { email: 'race@example.ma', lang: 'fr' });
    const invRace = await postInvoice(A, custRace, 20_000, addDaysIso(today, -40), addDaysIso(today, -10));

    // Claim manual email -> mail_outbox row created with status='sending'
    const claimed = (
      await t.asUser(A.as('finance'), (q) =>
        q<{ v: { outboxId: string } }>('SELECT app.collection_manual_email_claim($1::uuid, ARRAY[$2::uuid]) AS v', [
          custRace,
          invRace,
        ]),
      )
    )[0]!.v;
    expect(claimed.outboxId).toBeTruthy();

    // Invoice is paid in full while the SMTP/Brevo HTTP request is in flight!
    await t.asUser(A.as('owner'), (q) =>
      q(`SELECT app.record_customer_payment($1::uuid, 'transfer', 24000, $2::date, '{}'::jsonb, NULL, $3::jsonb)`, [
        custRace,
        today,
        JSON.stringify([{ document_id: invRace, amount_centimes: 24000 }]),
      ]),
    );

    // Finish reports 'sent' -> catches collection_log's not_ready, returns NULL reminder_id, leaves mail_outbox='sent'
    const finishRow = (
      await t.asUser(A.as('finance'), (q) =>
        q<{ id: string | null }>(
          `SELECT app.collection_manual_email_finish($1::uuid, $2::uuid, ARRAY[$3::uuid], 'sent', NULL)::text AS id`,
          [claimed.outboxId, custRace, invRace],
        ),
      )
    )[0]!;
    expect(finishRow.id).toBeNull();

    const outbox = (
      await t.asAdmin((q) =>
        q<{ status: string; sent_at: string | null }>('SELECT status, sent_at::text FROM public.mail_outbox WHERE id = $1::uuid', [
          claimed.outboxId,
        ]),
      )
    )[0]!;
    expect(outbox.status).toBe('sent');
    expect(outbox.sent_at).not.toBeNull();
  });
});

describe('F22 opening reminders', () => {
  it('keeps the imported reference in every reminder path, retaining the fallback for lump sums', async () => {
    const c = await seedInvoicing(t, 'TEST opening reminders', { live: true });
    const customer = await createCustomer(c, 'TEST source', { email: 'source@example.invalid' });
    const today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
    const date = addDaysIso(today, -45);
    const due = addDaysIso(today, -15);
    const ref = 'TEST/2026/00041';
    const id = (await t.asUser(c.as('ventes'), (q) => q<{ id: string }>(
      'SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, $2, 12550, $3, $4)::text AS id', [customer, ref, date, due],
    )))[0]!.id;
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.set_customer_opening_balance($1, 50000, $2)', [c.p.customer, due]));
    const rows = await t.asUser(c.as('finance'), (q) => q<{ customer_id: string; invoices: unknown[] }>('SELECT customer_id, invoices FROM app.collection_queue()'));
    const line = { invoiceId: id, number: ref, openCentimes: 12550 };
    expect(rows.find((r) => r.customer_id === customer)?.invoices[0]).toMatchObject(line);
    expect(rows.find((r) => r.customer_id === c.p.customer)?.invoices[0]).toMatchObject({ number: 'Solde antérieur' });
    const prep = await t.asUser(c.as('finance'), (q) => q<{ v: { invoices: unknown[] } }>(
      'SELECT app.collection_prepare($1, NULL) AS v', [customer],
    ));
    expect(prep[0]!.v.invoices[0]).toMatchObject(line);
    const mail = (sql: string, args: string[]) => t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_mailer');
      return q<{ invoices: unknown[] }>(sql, args);
    });
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.collection_settings_set('{"enabled":false}'::jsonb)`));
    for (const [fn, period] of [['mail_c1_due', '2026-W48'], ['mail_c3_due', date.slice(0, 7)]] as const) {
      const out = await mail(`SELECT invoices FROM app.${fn}($1,$2,$3) WHERE customer_id = $4`, [c.co.companyId, period, today, customer]);
      expect(out[0]?.invoices[0]).toMatchObject({ number: ref });
    }
    await t.asUser(c.as('owner'), async (q) => {
      await q(`SELECT app.collection_settings_set('{"enabled":true,"mode":"auto_email"}'::jsonb)`);
      await q(`SELECT app.mail_settings_set('{"masterOn":true}'::jsonb)`);
    });
    const job = await mail('SELECT invoices FROM app.collection_due($1) WHERE company_id = $2 AND customer_id = $3', [today, c.co.companyId, customer]);
    expect(job[0]?.invoices[0]).toMatchObject(line);
    const claim = await mail(`SELECT app.collection_auto_claim($1,$2,$3,ARRAY[$4::uuid],'sending')->'invoices' AS invoices`, [c.co.companyId, customer, today, id]);
    expect(claim[0]?.invoices[0]).toMatchObject(line);
  });
});

describe('1451 Relances on by default: suggestions only, nothing sent', () => {
  const outboxCount = async (companyId: string) =>
    Number((await t.asAdmin((q) => q<{ n: string }>('SELECT count(*)::text AS n FROM public.mail_outbox WHERE company_id = $1', [companyId])))[0]!.n);

  it('a company with no settings row is ON, creates no outbox row, keeps legacy C1 silenced; the migration UPDATE flips prepare rows only', async () => {
    const C = await seedInvoicing(t, 'Societe Relance C', { live: true });
    const D = await seedInvoicing(t, 'Societe Relance D', { live: true });
    const today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;

    // No row in collection_settings: counts as ON, mode prepare
    const rows = await t.asAdmin((q) => q('SELECT 1 FROM public.collection_settings WHERE company_id = $1', [C.co.companyId]));
    expect(rows).toHaveLength(0);
    const on = (await t.asUser(C.as('owner'), (q) => q<{ v: boolean }>('SELECT app.collection_enabled() AS v')))[0]!.v;
    expect(on).toBe(true);
    const got = (await t.asUser(C.as('owner'), (q) => q<{ v: Record<string, unknown> }>('SELECT app.collection_settings_get() AS v')))[0]!.v;
    expect(got).toMatchObject({ enabled: true, mode: 'prepare' });

    // A late invoice, mail master switch on: still no automatic e-mail
    const cust = await createCustomer(C, 'Client Defaut', { email: 'defaut@example.ma', lang: 'fr' });
    await postInvoice(C, cust, 40_000, addDaysIso(today, -40), addDaysIso(today, -8));
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.mail_settings_set('{"masterOn":true}'::jsonb)`));
    const due = await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_mailer');
      return q('SELECT * FROM app.collection_due($1::date) WHERE company_id = $2::uuid', [today, C.co.companyId]);
    });
    expect(due).toEqual([]);
    const c1 = async () =>
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_mailer');
        return q<{ customer_id: string }>(`SELECT customer_id::text FROM app.mail_c1_due($1::uuid, '2026-W48', $2::date)`, [C.co.companyId, today]);
      });
    expect(await c1()).toEqual([]); // enabled (in prepare mode): C1 stays silenced
    expect(await outboxCount(C.co.companyId)).toBe(0);

    // Owner switches it off: C1 is back (control that the check above really tests the silence)
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.collection_settings_set('{"enabled":false}'::jsonb)`));
    expect((await c1()).map((r) => r.customer_id)).toContain(cust);

    // The migration UPDATE: prepare rows that are off switch on, auto_email rows are untouched, no outbox row
    await t.asAdmin((q) =>
      q(`INSERT INTO public.collection_settings (company_id, enabled, mode) VALUES ($1, false, 'auto_email')`, [D.co.companyId]),
    );
    const sql = readFileSync(new URL('../migrations/1451_collection_on_by_default.sql', import.meta.url), 'utf8');
    const update = /UPDATE public\.collection_settings[^;]*;/.exec(sql)![0];
    await t.asAdmin((q) => q(update));
    const cRow = (await t.asAdmin((q) => q<{ enabled: boolean; mode: string }>('SELECT enabled, mode FROM public.collection_settings WHERE company_id = $1', [C.co.companyId])))[0]!;
    expect(cRow).toEqual({ enabled: true, mode: 'prepare' });
    const dRow = (await t.asAdmin((q) => q<{ enabled: boolean; mode: string }>('SELECT enabled, mode FROM public.collection_settings WHERE company_id = $1', [D.co.companyId])))[0]!;
    expect(dRow).toEqual({ enabled: false, mode: 'auto_email' });
    expect(await outboxCount(C.co.companyId)).toBe(0);
    expect(await outboxCount(D.co.companyId)).toBe(0);
    expect(await c1()).toEqual([]); // back on in prepare mode: C1 silenced again, nothing sent
  }, 240_000);
});
