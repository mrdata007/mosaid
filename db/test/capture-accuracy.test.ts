// 1582: DB tests for app.capture_accuracy_stats(p_days).
// Covers:
//   - Supplier invoices: unchanged, edited (amount, ref, date, manual match, line diff),
//     rejected (inbox & draft bill), pendingDraft, unlinked open invoice excluded;
//   - Receipt: unchanged, edited, rejected;
//   - Handwritten: unchanged, edited (target & line), rejected;
//   - Stock photo: unchanged, edited, rejected;
//   - HR-gated (pending / unknown / hr) exclusion;
//   - Cross-company isolation; p_days window filter & bounds check;
//   - forbidden_role without inbox.view; empty company unchangedPct = null.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

interface Bucket {
  approvedUnchanged: number;
  approvedEdited: number;
  rejected: number;
  pendingDraft: number;
  totalDecided: number;
  unchangedPct: number | null;
}

interface Stats {
  windowDays: number | null;
  supplierInvoices: Bucket;
  byMode: {
    invoice: Bucket;
    receipt: Bucket;
    handwritten: Bucket;
    stock_photo: Bucket;
  };
  total: Bucket;
}

let t: TestDb;
let C: InvoicingCo;
let Z: InvoicingCo;
let supplierId: string;
let supplier2Id: string;
let supplierZ: string;
let nextBillNo = 1;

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
const stats = (who: UserCtx, days: number | null = null) =>
  val<Stats>(who, `SELECT app.capture_accuracy_stats($1::integer) AS v`, [days]);
const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toThrow(new RegExp(`^${code}$`));

async function key(who: UserCtx): Promise<string> {
  return val<string>(who, `SELECT key_id::text AS v FROM app.inbox_upload_key(gen_random_uuid(), $1)`, [`k1:${'A'.repeat(80)}`]);
}
async function page(who: UserCtx): Promise<string> {
  const id = randomUUID();
  await val(who, `SELECT app.register_inbox_file($1, 'image/jpeg', 1234, $2, $3::uuid)::text AS v`, [id, sha(randomUUID()), await key(who)]);
  return id;
}
const upload = (who: UserCtx, files: string[], mode: string) =>
  val<string>(who, `SELECT app.capture_upload_once(gen_random_uuid(), $1::uuid[], NULL, $2)::text AS v`, [files, mode]);

async function seedInvoiceCapture(opts: {
  co: InvoicingCo;
  supId: string;
  hrGate?: 'clear' | 'pending' | 'unknown' | 'hr';
  matchBasis?: 'ice' | 'name' | 'manual';
  extracted: Record<string, unknown>;
  inboxStatus?: 'needs_check' | 'drafted' | 'done' | 'rejected';
  billStatus?: 'proposed' | 'needs_check' | 'confirmed' | 'rejected' | 'none';
  bill?: {
    supplierId?: string;
    ref?: string;
    date?: string;
    dueDate?: string | null;
    total?: number;
    vat?: number;
    lines?: Array<{ description: string; qty: number; total: number }>;
  };
  decidedAtSql?: string;
}): Promise<{ itemId: string; billId: string | null }> {
  const itemId = randomUUID();
  const billId = opts.billStatus && opts.billStatus !== 'none' ? randomUUID() : null;
  const decidedAt = opts.decidedAtSql ?? 'now()';
  const hrGate = opts.hrGate ?? 'clear';
  const inboxStatus = opts.inboxStatus ?? (billId ? 'drafted' : 'needs_check');
  const matchBasis = opts.matchBasis ?? 'ice';

  if (billId) {
    const b = opts.bill ?? {};
    const status = opts.billStatus!;
    const number = status === 'confirmed' ? nextBillNo++ : null;
    const year = status === 'confirmed' ? 2026 : null;
    const insertStatus = status === 'needs_check' ? 'needs_check' : 'proposed';
    await admin(
      `INSERT INTO public.supplier_invoices (
         id, company_id, kind, supplier_id, supplier_ref, invoice_date, due_date,
         total_centimes, vat_centimes, status, check_reason, photo_path, proposed_by
       ) VALUES (
         $1, $2, 'invoice', $3, $4, $5::date, $6::date,
         $7, $8, $9::app.proposal_doc_status, $10, 'file:test', $11
       )`,
      [
        billId,
        opts.co.co.companyId,
        b.supplierId ?? opts.supId,
        b.ref ?? (opts.extracted.reference as string) ?? 'REF-DEFAULT',
        b.date ?? (opts.extracted.documentDate as string) ?? '2026-12-01',
        b.dueDate !== undefined ? b.dueDate : ((opts.extracted.dueDate as string | null) ?? null),
        b.total ?? (opts.extracted.totalCentimes as number) ?? 120000,
        b.vat ?? (opts.extracted.vatCentimes as number) ?? 0,
        insertStatus,
        insertStatus === 'needs_check' ? 'missing_field' : null,
        opts.co.co.userIds.owner,
      ],
    );
    const lines =
      b.lines ??
      ((opts.extracted.lines as Array<{ description: string; qty: number; totalCentimes: number }> | undefined)?.map((l) => ({
        description: l.description,
        qty: l.qty,
        total: l.totalCentimes,
      })) ?? []);
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]!;
      await admin(
        `INSERT INTO public.supplier_invoice_lines (company_id, supplier_invoice_id, position, description, qty, line_total_centimes, vat_centimes)
         VALUES ($1, $2, $3, $4, $5, $6, 0)`,
        [opts.co.co.companyId, billId, i + 1, l.description, l.qty, l.total],
      );
    }
    if (status === 'confirmed' || status === 'rejected') {
      await admin(
        `UPDATE public.supplier_invoices
            SET status = $2::app.proposal_doc_status,
                number = $3,
                year = $4,
                decided_by = $5,
                decided_at = ${decidedAt}
          WHERE id = $1`,
        [billId, status, number, year, opts.co.co.userIds.owner],
      );
    }
  }

  const isTerminal = inboxStatus === 'done' || inboxStatus === 'rejected';
  await admin(
    `INSERT INTO public.inbox_items (
       id, company_id, client_event_id, channel, sender_user_id, class, status, check_reason,
       hr_gate, hr_gate_reason, capture_mode, extracted, partner_type, partner_id, match_basis,
       linked_type, linked_id, next_attempt_at, decided_by, decided_at, created_at
     ) VALUES (
       $1, $2, gen_random_uuid(), 'upload', $3, 'supplier_invoice', $4, $5,
       $6, $7, 'invoice', $8::jsonb, $9, $10, $11,
       $12, $13, NULL, $14, ${isTerminal ? decidedAt : 'NULL'}, ${decidedAt}
     )`,
    [
      itemId,
      opts.co.co.companyId,
      opts.co.co.userIds.owner,
      inboxStatus,
      inboxStatus === 'needs_check' ? 'capture_review' : null,
      hrGate,
      hrGate === 'clear' ? 'test' : null,
      JSON.stringify(opts.extracted),
      billId ? 'supplier' : null,
      billId ? opts.supId : null,
      billId ? matchBasis : null,
      billId ? 'supplier_invoice' : null,
      billId,
      isTerminal ? opts.co.co.userIds.owner : null,
    ],
  );
  return { itemId, billId };
}

async function seedOtherCapture(opts: {
  co: InvoicingCo;
  mode: 'receipt' | 'handwritten' | 'stock_photo';
  hrGate?: 'clear' | 'pending' | 'unknown' | 'hr';
  reading: Record<string, unknown>;
  status: 'pending' | 'approved' | 'rejected';
  target?: 'expense' | 'note' | 'stock_suggestion' | null;
  approved?: Record<string, unknown> | null;
  decidedAtSql?: string;
}) {
  const itemId = randomUUID();
  const decidedAt = opts.decidedAtSql ?? 'now()';
  const hrGate = opts.hrGate ?? 'clear';
  const inboxStatus = opts.status === 'approved' ? 'done' : opts.status === 'rejected' ? 'rejected' : 'needs_check';
  let expenseId: string | null = null;
  if (opts.status === 'approved' && opts.target === 'expense') {
    expenseId = randomUUID();
    await admin(
      `INSERT INTO public.expenses (id, company_id, client_event_id, photo_path, total_centimes, vat_centimes, status, proposed_by)
       VALUES ($1, $2, gen_random_uuid(), 'file:test', $3, $4, 'proposed', $5)`,
      [
        expenseId,
        opts.co.co.companyId,
        (opts.approved?.total_centimes as number) ?? 10000,
        (opts.approved?.vat_centimes as number) ?? 0,
        opts.co.co.userIds.owner,
      ],
    );
  }
  await admin(
    `INSERT INTO public.inbox_items (
       id, company_id, client_event_id, channel, sender_user_id, class, status, check_reason,
       hr_gate, hr_gate_reason, capture_mode, next_attempt_at, decided_by, decided_at, created_at
     ) VALUES (
       $1, $2, gen_random_uuid(), 'upload', $3, 'other', $4, $5,
       $6, $7, $8, NULL, $9, ${opts.status === 'pending' ? 'NULL' : decidedAt}, ${decidedAt}
     )`,
    [
      itemId,
      opts.co.co.companyId,
      opts.co.co.userIds.owner,
      inboxStatus,
      inboxStatus === 'needs_check' ? 'capture_review' : null,
      hrGate,
      hrGate === 'clear' ? 'test' : null,
      opts.mode,
      opts.status === 'pending' ? null : opts.co.co.userIds.owner,
    ],
  );
  await admin(
    `INSERT INTO public.capture_results (
       company_id, item_id, mode, reading, status, target, approved, linked_expense_id, decided_by, decided_at, created_at
     ) VALUES (
       $1, $2, $3, $4::jsonb, $5, $6, $7::jsonb, $8, $9, ${opts.status === 'pending' ? 'NULL' : decidedAt}, ${decidedAt}
     )`,
    [
      opts.co.co.companyId,
      itemId,
      opts.mode,
      JSON.stringify(opts.reading),
      opts.status,
      opts.status === 'approved' ? opts.target : null,
      opts.status === 'approved' ? JSON.stringify(opts.approved ?? {}) : null,
      expenseId,
      opts.status === 'pending' ? null : opts.co.co.userIds.owner,
    ],
  );
  return itemId;
}

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Accuracy Co');
  Z = await seedInvoicing(t, 'Accuracy Other');
  await admin(
    `INSERT INTO role_permissions (company_id, role_id, permission_code)
     SELECT r.company_id, r.id, tp.permission_code FROM company_roles r
       JOIN template_role_permissions tp ON tp.template_key = r.template_key AND tp.permission_code LIKE 'inbox.%'
      WHERE r.company_id IN ($1, $2) ON CONFLICT DO NOTHING`,
    [C.co.companyId, Z.co.companyId],
  );
  await val(C.as('owner'), `SELECT app.set_company_capture(true) AS v`);
  await val(Z.as('owner'), `SELECT app.set_company_capture(true) AS v`);
  supplierId = (await admin<{ id: string }>(`SELECT id::text AS id FROM public.suppliers WHERE company_id = $1 LIMIT 1`, [C.co.companyId]))[0]!.id;
  supplier2Id = (
    await admin<{ id: string }>(
      `INSERT INTO public.suppliers (company_id, name, photo_path, legal_name, city, legal_rev, created_by)
       VALUES ($1, 'Supplier Swap Test', 'file:test', 'Supplier Swap Test SARL', 'Casablanca', 1, $2)
       RETURNING id::text AS id`,
      [C.co.companyId, C.co.userIds.owner],
    )
  )[0]!.id;
  supplierZ = (await admin<{ id: string }>(`SELECT id::text AS id FROM public.suppliers WHERE company_id = $1 LIMIT 1`, [Z.co.companyId]))[0]!.id;
});

afterAll(async () => {
  await t.db.close();
});

describe('app.capture_accuracy_stats', () => {
  it('enforces inbox.view / owner guard, p_days range, and returns nulls when empty', async () => {
    await fails(stats(C.as('driver')), 'forbidden_role');
    await fails(stats(C.as('owner'), 0), 'invalid_input');
    await fails(stats(C.as('owner'), 3651), 'invalid_input');

    const empty = await stats(C.as('owner'), null);
    expect(empty).toEqual({
      windowDays: null,
      supplierInvoices: { approvedUnchanged: 0, approvedEdited: 0, rejected: 0, pendingDraft: 0, totalDecided: 0, unchangedPct: null },
      byMode: {
        invoice: { approvedUnchanged: 0, approvedEdited: 0, rejected: 0, pendingDraft: 0, totalDecided: 0, unchangedPct: null },
        receipt: { approvedUnchanged: 0, approvedEdited: 0, rejected: 0, pendingDraft: 0, totalDecided: 0, unchangedPct: null },
        handwritten: { approvedUnchanged: 0, approvedEdited: 0, rejected: 0, pendingDraft: 0, totalDecided: 0, unchangedPct: null },
        stock_photo: { approvedUnchanged: 0, approvedEdited: 0, rejected: 0, pendingDraft: 0, totalDecided: 0, unchangedPct: null },
      },
      total: { approvedUnchanged: 0, approvedEdited: 0, rejected: 0, pendingDraft: 0, totalDecided: 0, unchangedPct: null },
    });
  });

  it('classifies supplier invoices, receipts, handwritten, stock_photo, excludes HR & other companies, and filters by p_days', async () => {
    const baseLines = [
      { description: 'Ciment CPJ45', qty: 10, totalCentimes: 75000 },
      { description: 'Sable', qty: 2.5, totalCentimes: 25000 },
    ];
    const baseExt = {
      reference: 'FA-001',
      documentDate: '2026-12-01',
      dueDate: '2026-12-31',
      totalCentimes: 120000,
      vatCentimes: 20000,
      lines: baseLines,
    };

    // 1. Invoice UNCHANGED (recent)
    await seedInvoiceCapture({ co: C, supId: supplierId, extracted: baseExt, billStatus: 'confirmed' });

    // 2. Invoice UNCHANGED (old: 60 days ago -> excluded from 30d window, included in all-time)
    await seedInvoiceCapture({
      co: C,
      supId: supplierId,
      extracted: { ...baseExt, reference: 'FA-OLD' },
      billStatus: 'confirmed',
      decidedAtSql: `now() - interval '60 days'`,
    });

    // 3. Invoice EDITED: amount diff
    await seedInvoiceCapture({
      co: C,
      supId: supplierId,
      extracted: { ...baseExt, reference: 'FA-AMT' },
      billStatus: 'confirmed',
      bill: { total: 125000 },
    });

    // 4. Invoice EDITED: ref diff
    await seedInvoiceCapture({
      co: C,
      supId: supplierId,
      extracted: { ...baseExt, reference: 'FA-REF-AI' },
      billStatus: 'confirmed',
      bill: { ref: 'FA-REF-EDITED' },
    });

    // 5. Invoice EDITED: date diff
    await seedInvoiceCapture({
      co: C,
      supId: supplierId,
      extracted: { ...baseExt, reference: 'FA-DATE' },
      billStatus: 'confirmed',
      bill: { date: '2026-12-02' },
    });

    // 6. Invoice EDITED: manual supplier match
    await seedInvoiceCapture({
      co: C,
      supId: supplierId,
      matchBasis: 'manual',
      extracted: { ...baseExt, reference: 'FA-MANUAL' },
      billStatus: 'confirmed',
    });

    // 7. Invoice EDITED: line diff (qty changed)
    await seedInvoiceCapture({
      co: C,
      supId: supplierId,
      extracted: { ...baseExt, reference: 'FA-LINE' },
      billStatus: 'confirmed',
      bill: {
        lines: [
          { description: 'Ciment CPJ45', qty: 11, total: 75000 },
          { description: 'Sable', qty: 2.5, total: 25000 },
        ],
      },
    });

    // 7a. Invoice EDITED: supplier_id swapped on draft bill
    await seedInvoiceCapture({
      co: C,
      supId: supplierId,
      extracted: { ...baseExt, reference: 'FA-SUP-SWAP' },
      billStatus: 'confirmed',
      bill: { supplierId: supplier2Id },
    });

    // 7b. Invoice EDITED: line manually added when extracted.lines is empty
    await seedInvoiceCapture({
      co: C,
      supId: supplierId,
      extracted: { ...baseExt, reference: 'FA-LINE-ADDED', lines: [] },
      billStatus: 'confirmed',
      bill: {
        lines: [{ description: 'Transport', qty: 1, total: 100000 }],
      },
    });

    // 8. Invoice REJECTED (inbox level)
    await seedInvoiceCapture({
      co: C,
      supId: supplierId,
      extracted: { ...baseExt, reference: 'FA-REJ-INBOX' },
      inboxStatus: 'rejected',
      billStatus: 'none',
    });

    // 9. Invoice REJECTED (draft bill rejected)
    await seedInvoiceCapture({
      co: C,
      supId: supplierId,
      extracted: { ...baseExt, reference: 'FA-REJ-BILL' },
      billStatus: 'rejected',
    });

    // 10. Invoice PENDING DRAFT (proposed) & PENDING DRAFT (needs_check)
    await seedInvoiceCapture({
      co: C,
      supId: supplierId,
      extracted: { ...baseExt, reference: 'FA-PROP' },
      billStatus: 'proposed',
    });
    await seedInvoiceCapture({
      co: C,
      supId: supplierId,
      extracted: { ...baseExt, reference: 'FA-NC' },
      billStatus: 'needs_check',
    });

    // 11. Invoice UNLINKED (not rejected) -> ignored
    await seedInvoiceCapture({
      co: C,
      supId: supplierId,
      extracted: { ...baseExt, reference: 'FA-UNLINKED' },
      inboxStatus: 'needs_check',
      billStatus: 'none',
    });

    // 12. HR-gated invoice rows (pending, unknown, hr) -> MUST BE EXCLUDED
    for (const g of ['pending', 'unknown', 'hr'] as const) {
      await seedInvoiceCapture({
        co: C,
        supId: supplierId,
        hrGate: g,
        extracted: { ...baseExt, reference: `FA-HR-${g}` },
        billStatus: 'confirmed',
      });
    }

    // 13. Non-capture inbox item (capture_mode IS NULL) -> MUST BE EXCLUDED
    await admin(
      `INSERT INTO public.inbox_items (company_id, client_event_id, channel, sender_user_id, status, hr_gate, capture_mode, next_attempt_at, decided_by, decided_at)
       VALUES ($1, gen_random_uuid(), 'upload', $2, 'rejected', 'clear', NULL, NULL, $2, now())`,
      [C.co.companyId, C.co.userIds.owner],
    );

    // 14. Receipt: unchanged, edited, rejected
    const rReading = { mode: 'receipt', date: '2026-12-10', ttcCentimes: 65000, vatCentimes: 5909, vatRateBp: 1000, lines: [], confidence: {} };
    await seedOtherCapture({
      co: C,
      mode: 'receipt',
      reading: rReading,
      status: 'approved',
      target: 'expense',
      approved: { total_centimes: 65000, vat_centimes: 5909, vat_rate_bp: 1000, expense_date: '2026-12-10' },
    });
    await seedOtherCapture({
      co: C,
      mode: 'receipt',
      reading: rReading,
      status: 'approved',
      target: 'expense',
      approved: { total_centimes: 68000, vat_centimes: 5909, vat_rate_bp: 1000, expense_date: '2026-12-10' },
    });
    await seedOtherCapture({
      co: C,
      mode: 'receipt',
      reading: rReading,
      status: 'rejected',
    });

    // 15. Handwritten: unchanged, edited (target change), edited (line change), rejected
    const hwReading = {
      mode: 'handwritten',
      title: 'Chantier Anfa',
      date: '2026-12-12',
      noteText: 'Texte note',
      suggestedTarget: 'note',
      lines: [{ text: 'Ciment', qty: 12, unit: 'sacs', amountCentimes: 90000, confidence: 0.9 }],
      confidence: {},
    };
    await seedOtherCapture({
      co: C,
      mode: 'handwritten',
      reading: hwReading,
      status: 'approved',
      target: 'note',
      approved: { title: 'Chantier Anfa', date: '2026-12-12', note_text: 'Texte note', lines: [{ text: 'Ciment', qty: 12, unit: 'sacs', amount_centimes: 90000 }] },
    });
    await seedOtherCapture({
      co: C,
      mode: 'handwritten',
      reading: hwReading,
      status: 'approved',
      target: 'stock_suggestion',
      approved: { title: 'Chantier Anfa', date: '2026-12-12', note_text: 'Texte note', lines: [{ text: 'Ciment', qty: 12, unit: 'sacs', amount_centimes: 90000 }] },
    });
    await seedOtherCapture({
      co: C,
      mode: 'handwritten',
      reading: hwReading,
      status: 'approved',
      target: 'note',
      approved: { title: 'Chantier Anfa', date: '2026-12-12', note_text: 'Texte note', lines: [{ text: 'Ciment', qty: 15, unit: 'sacs', amount_centimes: 90000 }] },
    });
    await seedOtherCapture({ co: C, mode: 'handwritten', reading: hwReading, status: 'rejected' });

    // 16. Stock photo: unchanged, edited, rejected + HR-gated excluded
    const spReading = {
      mode: 'stock_photo',
      locationHint: 'Allée B',
      disclaimerCode: 'visual_estimate_only',
      items: [{ label: 'Cartons', estimate: 24, min: 22, max: 26, unit: 'cartons', confidence: 0.9 }],
      confidence: {},
    };
    await seedOtherCapture({
      co: C,
      mode: 'stock_photo',
      reading: spReading,
      status: 'approved',
      target: 'stock_suggestion',
      approved: { location_hint: 'Allée B', items: [{ label: 'Cartons', estimate: 24, min: 22, max: 26, unit: 'cartons' }] },
    });
    await seedOtherCapture({
      co: C,
      mode: 'stock_photo',
      reading: spReading,
      status: 'approved',
      target: 'stock_suggestion',
      approved: { location_hint: 'Allée B', items: [{ label: 'Cartons', estimate: 25, min: 22, max: 26, unit: 'cartons' }] },
    });
    await seedOtherCapture({ co: C, mode: 'stock_photo', reading: spReading, status: 'rejected' });
    await seedOtherCapture({
      co: C,
      mode: 'stock_photo',
      hrGate: 'unknown',
      reading: spReading,
      status: 'approved',
      target: 'stock_suggestion',
      approved: { location_hint: 'Allée B', items: [{ label: 'Cartons', estimate: 24, min: 22, max: 26, unit: 'cartons' }] },
    });

    // 17. Other company Z rows -> MUST NOT leak into C
    await seedInvoiceCapture({ co: Z, supId: supplierZ, extracted: { ...baseExt, reference: 'FA-Z' }, billStatus: 'confirmed' });

    // All-time stats for C
    const all = await stats(C.as('owner'), null);
    expect(all.windowDays).toBeNull();
    expect(all.supplierInvoices).toEqual({
      approvedUnchanged: 2, // recent + 60d old
      approvedEdited: 7, // amount, ref, date, manual, line, supplier swap, added line on empty lines
      rejected: 2, // inbox + draft bill
      pendingDraft: 2, // proposed + needs_check
      totalDecided: 11,
      unchangedPct: 18, // round(200/11)
    });
    expect(all.byMode.invoice).toEqual(all.supplierInvoices);
    expect(all.byMode.receipt).toEqual({
      approvedUnchanged: 1,
      approvedEdited: 1,
      rejected: 1,
      pendingDraft: 0,
      totalDecided: 3,
      unchangedPct: 33,
    });
    expect(all.byMode.handwritten).toEqual({
      approvedUnchanged: 1,
      approvedEdited: 2,
      rejected: 1,
      pendingDraft: 0,
      totalDecided: 4,
      unchangedPct: 25,
    });
    expect(all.byMode.stock_photo).toEqual({
      approvedUnchanged: 1,
      approvedEdited: 1,
      rejected: 1,
      pendingDraft: 0,
      totalDecided: 3,
      unchangedPct: 33,
    });
    expect(all.total).toEqual({
      approvedUnchanged: 5,
      approvedEdited: 11,
      rejected: 5,
      pendingDraft: 2,
      totalDecided: 21,
      unchangedPct: 24, // round(500/21)
    });

    // 30-day window excludes the 60d old unchanged invoice
    const d30 = await stats(C.as('owner'), 30);
    expect(d30.windowDays).toBe(30);
    expect(d30.supplierInvoices).toEqual({
      approvedUnchanged: 1,
      approvedEdited: 7,
      rejected: 2,
      pendingDraft: 2,
      totalDecided: 10,
      unchangedPct: 10, // round(100/10)
    });
    expect(d30.total.totalDecided).toBe(20);

    // Company Z only sees its own 1 unchanged invoice
    const zStats = await stats(Z.as('owner'), null);
    expect(zStats.supplierInvoices).toEqual({
      approvedUnchanged: 1,
      approvedEdited: 0,
      rejected: 0,
      pendingDraft: 0,
      totalDecided: 1,
      unchangedPct: 100,
    });
  });

  it('grants capture_accuracy_stats strictly via SECURITY DEFINER (not raw capture_results)', async () => {
    const f = await page(C.as('owner'));
    const id = await upload(C.as('owner'), [f], 'receipt');
    const row = (await admin<{ hr_gate: string }>(`SELECT hr_gate FROM public.inbox_items WHERE id = $1`, [id]))[0]!;
    expect(row.hr_gate).toBe('pending');
    // Direct SELECT on public.capture_results as app_user must be denied
    await expect(t.asUser(C.as('owner'), (q) => q(`SELECT * FROM public.capture_results`))).rejects.toThrow(/permission denied/);
    // Still callable by inbox.view owner and excludes pending item cleanly
    const res = await stats(C.as('owner'), 7);
    expect(res.windowDays).toBe(7);
  });
});
