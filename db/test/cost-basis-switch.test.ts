// 0728-0730 (W3-A5, GA-01 phase 2): controlled switch of a TTC company to HT stock valuation,
// per-item / per-receipt actual VAT justification report, 6114/6124 vs 6588 prior-year routing,
// owner 3455 recovery question ("yes" / "no" / "unknown"), bill confirmation on basis at receipt,
// and project cost restatement & markers (closed TTC vs open restated vs created after switch).
// Invented data only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, type Role, type SeededCatalog, type SeededCompany, type SeededPartners } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { useSeedCostBasis as useSeedBasisForSwitch } from '../src/seed.js';

// The TTC -> HT switch needs an outside-VAT (ttc) company to start from; seeds are ht since S4 (#85).
useSeedBasisForSwitch('ttc');

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

interface Co {
  co: SeededCompany;
  cat: SeededCatalog;
  p: SeededPartners;
  as: (role: Role) => UserCtx;
}

let seq = 0;
async function freshTtc(label: string): Promise<Co> {
  seq += 1;
  const co = await seedCompany(t, `${label} ${seq}`);
  const cat = await seedCatalog(t, co.companyId);
  const p = await seedPartners(t, co);
  const as = (role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
  // Ensure 20 %, 10 %, 0 % VAT rates exist for observed-rate matching
  await t.asAdmin(async (q) => {
    for (const [bp, name] of [
      [2000, 'TVA 20 %'],
      [1000, 'TVA 10 %'],
      [0, 'Exonéré'],
    ] as const) {
      await q(
        `INSERT INTO vat_rates (company_id, rate_bp, label, active) VALUES ($1, $2, $3, true) ON CONFLICT DO NOTHING`,
        [co.companyId, bp, name],
      );
    }
  });
  return { co, cat, p, as };
}

const errOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
};

interface SwitchReport {
  dryRun: boolean;
  switchId: string | null;
  switchedAt: string | null;
  switchedOn: string;
  vatAlreadyRecovered: 'yes' | 'no' | 'unknown';
  needsAccountantVatStamp: boolean;
  itemsRevalued: number;
  valueBeforeCentimes: number;
  valueAfterCentimes: number;
  deltaCentimes: number;
  currentYearVatCentimes: number;
  priorYearVatCentimes: number;
  estimatedValueCentimes: number;
  estimatedVatCentimes: number;
  estimatedLineCount: number;
  uncoveredItemsCount: number;
  uncoveredValueCentimes: number;
  projectsRestated: number;
  projectDeltaCentimes: number;
  items: {
    itemId: string;
    itemCode: string;
    itemName: string;
    unitCode: string;
    qtyOnHand: string;
    valueBeforeCentimes: number;
    valueAfterCentimes: number;
    deltaCentimes: number;
    currentYearVatCentimes: number;
    priorYearVatCentimes: number;
    basisStatus: 'actual' | 'estimated' | 'uncovered';
    estimatedValueCentimes: number;
    estimatedVatCentimes: number;
    uncoveredQty: string;
    uncoveredValueCentimes: number;
  }[];
  byRate: { rateBp: number; vatRemovedCentimes: number }[];
  byYear: { fiscalYear: number; isPriorYear: boolean; accountHint: string; vatRemovedCentimes: number }[];
  projects: {
    projectId: string;
    projectNumber: number;
    projectYear: number;
    projectName: string;
    materialsVatCentimes: number;
    otherVatCentimes: number;
    totalVatCentimes: number;
  }[];
  lines: {
    lineNo: number;
    itemId: string;
    itemCode: string;
    stockMovementId: string | null;
    movementType: string | null;
    basisKind: 'actual' | 'estimated' | 'uncovered';
    receiptRef: string | null;
    receiptDate: string;
    qtyAttributed: string;
    qtyReceived: string;
    attributedValueCentimes: number;
    movementValueCentimes: number;
    movementVatCentimes: number;
    observedRateBp: number | null;
    vatRemovedCentimes: number;
    fiscalYear: number;
    isPriorYear: boolean;
  }[];
}

async function preview(who: UserCtx, vatRecovered: string = 'unknown'): Promise<SwitchReport> {
  const rows = await t.asUser(who, (q) =>
    q<{ r: SwitchReport }>('SELECT app.switch_cost_basis_to_ht(true, $1) AS r', [vatRecovered]),
  );
  return rows[0]!.r;
}

async function switchOnce(who: UserCtx, event: string, vatRecovered: string): Promise<string> {
  const rows = await t.asUser(who, (q) =>
    q<{ id: string }>('SELECT app.switch_cost_basis_to_ht_once($1::uuid, $2)::text AS id', [event, vatRecovered]),
  );
  return rows[0]!.id;
}

async function latestReport(who: UserCtx): Promise<SwitchReport | null> {
  const rows = await t.asUser(who, (q) => q<{ r: SwitchReport | null }>('SELECT app.cost_basis_switch_latest() AS r'));
  return rows[0]!.r;
}

async function postMove(
  who: UserCtx,
  itemId: string,
  locId: string,
  type: 'opening' | 'receipt' | 'issue_production' | 'production_output' | 'customer_return' | 'adjustment' | 'delivery',
  qty: number,
  value: number | null,
  vat = 0,
  projectId: string | null = null,
  occurredAt?: string,
): Promise<string> {
  if (type === 'production_output' || type === 'customer_return' || type === 'delivery') {
    const rows = await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_owner');
      await q(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`, [who.companyId, who.userId]);
      return q<{ id: string }>(
        `SELECT app._post_stock_movement($1, $2, NULL, $3::app.movement_type, $4::numeric, $5::bigint, 'test', NULL,
                                         $6::uuid, coalesce($7::timestamptz, now()), $8::bigint)::text AS id`,
        [itemId, locId, type, qty, value, projectId, occurredAt ?? null, vat],
      );
    });
    return rows[0]!.id;
  }
  const rows = await t.asUser(who, (q) =>
    q<{ id: string }>(
      `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, $3::app.movement_type, $4::numeric, $5::bigint, 'test', NULL,
                                      $6::uuid, coalesce($7::timestamptz, now()), $8::bigint)::text AS id`,
      [itemId, locId, type, qty, value, projectId, occurredAt ?? null, vat],
    ),
  );
  return rows[0]!.id;
}

async function itemCost(itemId: string): Promise<{ qty: number; value: number }> {
  const rows = await t.asAdmin((q) =>
    q<{ q: string; v: string }>('SELECT total_qty_base::text AS q, total_value_centimes::text AS v FROM item_costs WHERE item_id = $1', [itemId]),
  );
  return { qty: Number(rows[0]!.q), value: Number(rows[0]!.v) };
}

async function basisOf(companyId: string): Promise<string> {
  const rows = await t.asAdmin((q) => q<{ b: string }>('SELECT cost_basis::text AS b FROM companies WHERE id = $1', [companyId]));
  return rows[0]!.b;
}

async function dbToday(): Promise<string> {
  const rows = await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d'));
  return rows[0]!.d;
}

describe('0728: per-item actual VAT switch (mixed rates, partial quantities, exempt, reversed, dry run)', () => {
  it('removes actual VAT newest-first (mixed 20%/exempt partial qty + 10% + reversed ignored + zero stock untouched)', async () => {
    const c = await freshTtc('Switch Mixte');
    const owner = c.as('owner');
    const office = c.as('office');
    const today = await dbToday();

    // Extra item with zero remaining stock (should be untouched)
    const zeroItem = (
      await t.asAdmin((q) =>
        q<{ id: string }>(
          `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'ZERO', 'Épuisé', 'test/z.jpg', $2) RETURNING id::text AS id`,
          [c.co.companyId, c.cat.piece],
        ),
      )
    )[0]!.id;

    // WOOD: 100 @ 120000 TTC (20000 VAT, 20%) older, then 50 @ 50000 TTC (0 VAT, exempt) newer; issue 90 -> 60 on hand.
    // Newest-first attribution of 60 on hand: 50 from exempt (0 VAT) + 10 from 20% receipt (round(20000*10/100) = 2000 VAT).
    // (An average method would have removed 60/150*20000 = 8000, or uniform 20% would have removed 11333.)
    const woodR1 = await postMove(office, c.cat.wood, c.cat.warehouse, 'receipt', 100, 120000, 20000, null, `${today}T08:00:00Z`);
    const woodR2 = await postMove(office, c.cat.wood, c.cat.warehouse, 'receipt', 50, 50000, 0, null, `${today}T09:00:00Z`);
    await postMove(office, c.cat.wood, c.cat.warehouse, 'issue_production', 90, null, 0, null, `${today}T10:00:00Z`);
    const woodBefore = await itemCost(c.cat.wood);
    expect(woodBefore).toEqual({ qty: 60, value: 68000 });

    // SCREW: 20 @ 22000 TTC (2000 VAT, 10%), plus a 20% receipt that was REVERSED (must be ignored).
    const screwR1 = await postMove(office, c.cat.screw, c.cat.warehouse, 'receipt', 20, 22000, 2000, null, `${today}T08:30:00Z`);
    const screwRevOrig = await postMove(office, c.cat.screw, c.cat.warehouse, 'receipt', 20, 24000, 4000, null, `${today}T09:30:00Z`);
    await t.asUser(owner, (q) => q(`SELECT app.reverse_stock_movement_once($1, $2, 'erreur')`, [randomUUID(), screwRevOrig]));
    const screwBefore = await itemCost(c.cat.screw);
    expect(screwBefore).toEqual({ qty: 20, value: 22000 });

    // ZERO item: 10 in, 10 out -> 0 on hand
    await postMove(office, zeroItem, c.cat.warehouse, 'receipt', 10, 12000, 2000, null, `${today}T08:00:00Z`);
    await postMove(office, zeroItem, c.cat.warehouse, 'issue_production', 10, null, 0, null, `${today}T09:00:00Z`);

    // Latest report is NULL before any switch
    expect(await latestReport(owner)).toBeNull();

    // Dry run works even inside a READ ONLY transaction and writes nothing
    const dry = await t.asUser(owner, async (q) => {
      await q('SET TRANSACTION READ ONLY');
      const rows = await q<{ r: SwitchReport }>(`SELECT app.switch_cost_basis_to_ht(true, 'yes') AS r`);
      return rows[0]!.r;
    });
    expect(dry.dryRun).toBe(true);
    expect(dry.switchId).toBeNull();
    expect(dry.vatAlreadyRecovered).toBe('yes');
    expect(dry.needsAccountantVatStamp).toBe(false);
    expect(dry.itemsRevalued).toBe(2);
    expect(dry.valueBeforeCentimes).toBe(68000 + 22000);
    expect(dry.valueAfterCentimes).toBe(66000 + 20000);
    expect(dry.deltaCentimes).toBe(-4000);
    expect(dry.currentYearVatCentimes).toBe(4000);
    expect(dry.priorYearVatCentimes).toBe(0);
    expect(dry.byRate).toEqual([
      { rateBp: 2000, vatRemovedCentimes: 2000 },
      { rateBp: 1000, vatRemovedCentimes: 2000 },
      { rateBp: 0, vatRemovedCentimes: 0 },
    ]);
    expect(dry.lines.map((l) => [l.stockMovementId, Number(l.qtyAttributed), l.observedRateBp, l.vatRemovedCentimes])).toEqual([
      [screwR1, 20, 1000, 2000],
      [woodR2, 50, 0, 0],
      [woodR1, 10, 2000, 2000],
    ]);
    expect(dry.items.find((i) => i.itemId === zeroItem)).toBeUndefined();
    // Dry run touched nothing
    expect(await basisOf(c.co.companyId)).toBe('ttc');
    expect(await itemCost(c.cat.wood)).toEqual(woodBefore);
    expect(await itemCost(c.cat.screw)).toEqual(screwBefore);
    expect(await latestReport(owner)).toBeNull();

    // Confirm the switch (replay-safe)
    const ev = randomUUID();
    const switchId = await switchOnce(owner, ev, 'yes');
    expect(switchId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await basisOf(c.co.companyId)).toBe('ht');

    // New values match dry run to the centime; history movements untouched
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 60, value: 66000 });
    expect(await itemCost(c.cat.screw)).toEqual({ qty: 20, value: 20000 });
    const origVals = await t.asAdmin((q) =>
      q<{ id: string; v: string }>('SELECT id::text, value_centimes::text AS v FROM stock_movements WHERE id = ANY($1::uuid[]) ORDER BY seq', [
        [woodR1, woodR2, screwR1],
      ]),
    );
    expect(origVals.map((r) => [r.id, Number(r.v)])).toEqual([
      [woodR1, 120000],
      [woodR2, 50000],
      [screwR1, 22000],
    ]);

    // Exactly one revaluation movement per revalued item
    const revals = await t.asAdmin((q) =>
      q<{ item_id: string; v: string; reason: string; src: string; sid: string }>(
        `SELECT item_id::text, value_centimes::text AS v, reason, source_type AS src, source_id::text AS sid
           FROM stock_movements WHERE company_id = $1 AND movement_type = 'revaluation' ORDER BY seq`,
        [c.co.companyId],
      ),
    );
    expect(revals).toEqual([
      { item_id: c.cat.screw, v: '-2000', reason: 'cost_basis_switch', src: 'cost_basis_switch', sid: switchId },
      { item_id: c.cat.wood, v: '-2000', reason: 'cost_basis_switch', src: 'cost_basis_switch', sid: switchId },
    ]);

    // Stored justification report matches sum of lines and change in stock value
    const stored = await latestReport(owner);
    expect(stored).not.toBeNull();
    expect(stored!.dryRun).toBe(false);
    expect(stored!.switchId).toBe(switchId);
    expect(stored!.deltaCentimes).toBe(-4000);
    expect(stored!.lines).toHaveLength(3);
    const sumLines = stored!.lines.reduce((acc, l) => acc + l.vatRemovedCentimes, 0);
    expect(sumLines).toBe(-stored!.deltaCentimes);

    // Replay safety: same event + same answer -> same switchId; same event + different answer -> invalid_event; new event -> already_decided
    expect(await switchOnce(owner, ev, 'yes')).toBe(switchId);
    expect(await errOf(switchOnce(owner, ev, 'no'))).toBe('invalid_event');
    expect(await errOf(switchOnce(owner, randomUUID(), 'yes'))).toBe('already_decided');
    expect(await errOf(preview(owner, 'yes'))).toBe('already_decided');
  });

  it('caps VAT removed at current item value when an item was manually written down', async () => {
    const c = await freshTtc('Switch Cap');
    const owner = c.as('owner');
    await postMove(c.as('office'), c.cat.wood, c.cat.warehouse, 'receipt', 10, 12000, 2000);
    // Write item down to 1000 centimes
    await t.asUser(owner, (q) => q(`SELECT app.revalue_item_once($1, $2, 12000, 1000, 'dépréciation')`, [randomUUID(), c.cat.wood]));
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 10, value: 1000 });

    const dry = await preview(owner, 'yes');
    expect(dry.deltaCentimes).toBe(-1000);
    expect(dry.valueAfterCentimes).toBe(0);

    await switchOnce(owner, randomUUID(), 'yes');
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 10, value: 0 });
  });
});

describe('0728 + 0730: current year vs closed / prior fiscal year (6114/6124 vs 6588)', () => {
  it('splits revaluations by fiscal year and routes prior-year movement to stock_correction_prior_years (6588)', async () => {
    const c = await freshTtc('Switch Exercices');
    const owner = c.as('owner');
    const today = await dbToday();
    const curYear = Number(today.slice(0, 4));
    const prevYear = curYear - 1;

    // Older receipt in previous fiscal year: 10 units @ 12000 TTC (2000 VAT, 20%)
    await postMove(c.as('office'), c.cat.wood, c.cat.warehouse, 'receipt', 10, 12000, 2000, null, `${prevYear}-06-15T10:00:00Z`);
    // Newer receipt in current fiscal year: 10 units @ 11000 TTC (1000 VAT, 10%)
    await postMove(c.as('office'), c.cat.wood, c.cat.warehouse, 'receipt', 10, 11000, 1000, null, `${today}T10:00:00Z`);

    const dry = await preview(owner, 'yes');
    expect(dry.currentYearVatCentimes).toBe(1000);
    expect(dry.priorYearVatCentimes).toBe(2000);
    expect(dry.deltaCentimes).toBe(-3000);
    expect(dry.byYear).toEqual([
      { fiscalYear: prevYear, isPriorYear: true, accountHint: 'prior_year_6588', vatRemovedCentimes: 2000 },
      { fiscalYear: curYear, isPriorYear: false, accountHint: 'stock_variation', vatRemovedCentimes: 1000 },
    ]);

    await switchOnce(owner, randomUUID(), 'yes');
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 20, value: 20000 });

    const revals = await t.asAdmin((q) =>
      q<{ id: string; reason: string; v: string }>(
        `SELECT id::text, reason, value_centimes::text AS v
           FROM stock_movements WHERE company_id = $1 AND movement_type = 'revaluation' ORDER BY seq`,
        [c.co.companyId],
      ),
    );
    expect(revals.map((r) => [r.reason, Number(r.v)])).toEqual([
      ['cost_basis_switch', -1000],
      ['cost_basis_switch_prior_year', -2000],
    ]);

    // Check pure ledger posting lines for both revaluation movements (6114 vs 6588)
    const curMoveId = revals[0]!.id;
    const priMoveId = revals[1]!.id;
    const acctCodes = async (moveId: string) => {
      const payload = (
        await t.asAdmin((q) => q<{ p: { journal: string; lines: { account_id: string; debit?: number; credit?: number }[] } }>(
          'SELECT app._ledger_lines_stock_movement($1) AS p',
          [moveId],
        ))
      )[0]!.p;
      const resolved = await Promise.all(
        payload.lines.map(async (l) => {
          const code = (
            await t.asAdmin((q) => q<{ code: string }>('SELECT code FROM ledger_accounts WHERE id = $1', [l.account_id]))
          )[0]!.code;
          return { code, debit: l.debit ?? 0, credit: l.credit ?? 0 };
        }),
      );
      return { journal: payload.journal, lines: resolved };
    };

    expect(await acctCodes(curMoveId)).toEqual({
      journal: 'ST',
      lines: [
        { code: '6114', debit: 1000, credit: 0 },
        { code: '3111', debit: 0, credit: 1000 },
      ],
    });
    expect(await acctCodes(priMoveId)).toEqual({
      journal: 'ST',
      lines: [
        { code: '6588', debit: 2000, credit: 0 },
        { code: '3111', debit: 0, credit: 2000 },
      ],
    });
  });
});

describe('0728: guards, 3455 "non / je ne sais pas" path, immutability, RLS', () => {
  it('owner only, invalid answer refused, ledger live or paused -> ledger_live_basis', async () => {
    const c = await freshTtc('Switch Gardes');
    const B = await freshTtc('Switch Autre');
    for (const role of ['admin', 'finance', 'office'] as const) {
      expect(await errOf(preview(c.as(role), 'yes'))).toBe('forbidden_role');
      expect(await errOf(switchOnce(c.as(role), randomUUID(), 'yes'))).toBe('forbidden_role');
    }
    expect(await errOf(switchOnce({ userId: B.co.userIds.owner, companyId: c.co.companyId }, randomUUID(), 'yes'))).toBe('not_member');
    expect(await errOf(preview(c.as('owner'), 'maybe'))).toBe('invalid_event');
    expect(await errOf(switchOnce(c.as('owner'), randomUUID(), 'maybe'))).toBe('invalid_event');

    // Ledger ever switched on (even paused: live = false, activation row present) -> ledger_live_basis
    await t.asAdmin((q) =>
      q(
        `INSERT INTO ledger_activations (company_id, books_start, recovers_vat, result, by) VALUES ($1, '2026-01-01', true, '{}'::jsonb, $2)`,
        [c.co.companyId, c.co.userIds.owner],
      ),
    );
    const ev = randomUUID();
    expect(await errOf(preview(c.as('owner'), 'yes'))).toBe('ledger_live_basis');
    expect(await errOf(switchOnce(c.as('owner'), ev, 'yes'))).toBe('ledger_live_basis');
    expect(await basisOf(c.co.companyId)).toBe('ttc');
    const kept = await t.asAdmin((q) => q('SELECT 1 FROM client_events WHERE company_id = $1 AND client_event_id = $2', [c.co.companyId, ev]));
    expect(kept).toEqual([]);
  });

  it('answer "no" / "unknown": switches stock to HT, flags report for accountant stamp, posts NO VAT entry', async () => {
    for (const answer of ['no', 'unknown'] as const) {
      const c = await freshTtc(`Switch Non ${answer}`);
      const owner = c.as('owner');
      await postMove(c.as('office'), c.cat.wood, c.cat.warehouse, 'receipt', 10, 12000, 2000);
      await switchOnce(owner, randomUUID(), answer);
      expect(await basisOf(c.co.companyId)).toBe('ht');
      expect(await itemCost(c.cat.wood)).toEqual({ qty: 10, value: 10000 });
      const rep = await latestReport(owner);
      expect(rep!.vatAlreadyRecovered).toBe(answer);
      expect(rep!.needsAccountantVatStamp).toBe(true);
      const ledgerCount = (
        await t.asAdmin((q) => q<{ n: string }>('SELECT count(*)::text AS n FROM ledger_entries WHERE company_id = $1', [c.co.companyId]))
      )[0]!.n;
      expect(ledgerCount).toBe('0');
    }
  });

  it('immutability and RLS isolation on switch report tables', async () => {
    const A = await freshTtc('Switch Iso A');
    const B = await freshTtc('Switch Iso B');
    await postMove(A.as('office'), A.cat.wood, A.cat.warehouse, 'receipt', 10, 12000, 2000);
    await switchOnce(A.as('owner'), randomUUID(), 'yes');

    // Office (no costs.view) cannot read switch tables or RPC
    expect(await errOf(latestReport(A.as('office')))).toBe('forbidden_role');
    for (const tbl of ['cost_basis_switches', 'cost_basis_switch_lines', 'cost_basis_switch_project_adjustments']) {
      expect(await t.asUser(A.as('office'), (q) => q(`SELECT 1 FROM ${tbl}`))).toEqual([]);
      expect(await t.asUser(B.as('owner'), (q) => q(`SELECT 1 FROM ${tbl}`))).toEqual([]);
    }
    // Immutable even for app_owner
    await expect(
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        return q(`UPDATE cost_basis_switches SET vat_already_recovered = 'no' WHERE company_id = $1`, [A.co.companyId]);
      }),
    ).rejects.toThrow('immutable_row');
    await expect(
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        return q(`DELETE FROM cost_basis_switch_lines WHERE company_id = $1`, [A.co.companyId]);
      }),
    ).rejects.toThrow('immutable_row');
  });
});

describe('0729: confirm_supplier_invoice compares on the basis in force at the receipt', () => {
  const postPricedReceipt = async (
    c: Co,
    today: string,
    line: { item_id: string; unit_id: string; qty: number; line_total_centimes: number; vat_centimes: number },
  ): Promise<string> => {
    const admin = c.as('admin');
    const rc = (
      await t.asUser(admin, (q) =>
        q<{ id: string }>(`SELECT app.draft_receipt($1, $2, 'test/bl.jpg', NULL, $3::jsonb, NULL)::text AS id`, [
          randomUUID(),
          c.p.supplier,
          JSON.stringify([{ item_id: line.item_id, unit_id: line.unit_id, qty: line.qty }]),
        ]),
      )
    )[0]!.id;
    await t.asUser(admin, (q) =>
      q(`SELECT app.update_receipt_draft($1, $2::jsonb, $3::jsonb)`, [rc, JSON.stringify({ receipt_date: today }), JSON.stringify([line])]),
    );
    await t.asUser(admin, (q) => q('SELECT app.post_receipt($1)', [rc]));
    return (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM receipt_lines WHERE receipt_id = $1 ORDER BY position LIMIT 1', [rc])))[0]!.id;
  };

  const proposeBill = (c: Co, ref: string, date: string, total: number, vat: number, lines: object[]) =>
    t
      .asUser(c.as('admin'), (q) =>
        q<{ id: string }>(
          `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice'::app.payable_kind)::text AS id`,
          [
            randomUUID(),
            JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: ref, invoice_date: date, total_centimes: total, vat_centimes: vat }),
            JSON.stringify(lines),
          ],
        ),
      )
      .then((r) => r[0]!.id);

  it('pre-switch receipt billed after switch: same price -> 0 diff (no double VAT subtraction); real price change -> only the real diff; post-switch receipt -> compared HT', async () => {
    const c = await freshTtc('Switch Facture');
    const admin = c.as('admin');
    const owner = c.as('owner');
    const today = await dbToday();

    // Receipt A (wood): posted BEFORE switch on TTC (10 @ 120000 TTC, 20000 VAT -> stored 120000)
    const rlA = await postPricedReceipt(c, today, { item_id: c.cat.wood, unit_id: c.cat.piece, qty: 10, line_total_centimes: 120000, vat_centimes: 20000 });

    // Receipt B (screw): posted BEFORE switch on TTC (10 @ 12000 TTC, 2000 VAT -> stored 12000)
    const rlB = await postPricedReceipt(c, today, { item_id: c.cat.screw, unit_id: c.cat.piece, qty: 10, line_total_centimes: 12000, vat_centimes: 2000 });

    // Switch TTC -> HT: wood 120000 -> 100000, screw 12000 -> 10000
    await switchOnce(owner, randomUUID(), 'yes');
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 10, value: 100000 });
    expect(await itemCost(c.cat.screw)).toEqual({ qty: 10, value: 10000 });

    // Bill A confirmed AFTER switch at the exact same price (120000 TTC / 20000 VAT)
    const billA = await proposeBill(c, 'FA-A', today, 120000, 20000, [
      { item_id: c.cat.wood, unit_id: c.cat.piece, qty: 10, line_total_centimes: 120000, vat_centimes: 20000, receipt_line_id: rlA },
    ]);
    await t.asUser(admin, (q) => q('SELECT app.confirm_supplier_invoice($1)', [billA]));
    const lineA = (
      await t.asAdmin((q) =>
        q<{ diff: string; move: string | null }>(
          'SELECT price_diff_centimes::text AS diff, stock_movement_id::text AS move FROM supplier_invoice_lines WHERE supplier_invoice_id = $1',
          [billA],
        ),
      )
    )[0]!;
    expect(lineA).toEqual({ diff: '0', move: null });
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 10, value: 100000 }); // NOT 80000!

    // Bill B confirmed AFTER switch with a real price increase (+1200 TTC -> 13200 TTC / 2200 VAT):
    // Fable fix #5: scaled by HT/TTC -> +1000 HT (not +1200 TTC), bringing stock to 11000 HT.
    const billB = await proposeBill(c, 'FA-B', today, 13200, 2200, [
      { item_id: c.cat.screw, unit_id: c.cat.piece, qty: 10, line_total_centimes: 13200, vat_centimes: 2200, receipt_line_id: rlB },
    ]);
    await t.asUser(admin, (q) => q('SELECT app.confirm_supplier_invoice($1)', [billB]));
    const lineB = (
      await t.asAdmin((q) =>
        q<{ diff: string; move: string | null }>(
          'SELECT price_diff_centimes::text AS diff, stock_movement_id::text AS move FROM supplier_invoice_lines WHERE supplier_invoice_id = $1',
          [billB],
        ),
      )
    )[0]!;
    expect(lineB.diff).toBe('1000');
    expect(lineB.move).not.toBeNull();
    expect(await itemCost(c.cat.screw)).toEqual({ qty: 10, value: 11000 });

    // Exact example from Fable review: receipt 1200 TTC (vat 200), bill 1320 TTC (vat 220) -> +100 HT, not +120;
    // and bill 1080 TTC (vat 180) -> -100 HT.
    const c2 = await freshTtc('Switch Facture Delta');
    const rlUp = await postPricedReceipt(c2, today, { item_id: c2.cat.wood, unit_id: c2.cat.piece, qty: 1, line_total_centimes: 1200, vat_centimes: 200 });
    const rlDn = await postPricedReceipt(c2, today, { item_id: c2.cat.screw, unit_id: c2.cat.piece, qty: 1, line_total_centimes: 1200, vat_centimes: 200 });
    await switchOnce(c2.as('owner'), randomUUID(), 'yes');
    expect(await itemCost(c2.cat.wood)).toEqual({ qty: 1, value: 1000 });
    expect(await itemCost(c2.cat.screw)).toEqual({ qty: 1, value: 1000 });

    const bUp = await proposeBill(c2, 'FA-UP', today, 1320, 220, [
      { item_id: c2.cat.wood, unit_id: c2.cat.piece, qty: 1, line_total_centimes: 1320, vat_centimes: 220, receipt_line_id: rlUp },
    ]);
    await t.asUser(c2.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [bUp]));
    expect(await itemCost(c2.cat.wood)).toEqual({ qty: 1, value: 1100 });
    const diffUp = (await t.asAdmin((q) => q<{ d: string }>('SELECT price_diff_centimes::text AS d FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [bUp])))[0]!.d;
    expect(diffUp).toBe('100');

    const bDn = await proposeBill(c2, 'FA-DN', today, 1080, 180, [
      { item_id: c2.cat.screw, unit_id: c2.cat.piece, qty: 1, line_total_centimes: 1080, vat_centimes: 180, receipt_line_id: rlDn },
    ]);
    await t.asUser(c2.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [bDn]));
    expect(await itemCost(c2.cat.screw)).toEqual({ qty: 1, value: 900 });
    const diffDn = (await t.asAdmin((q) => q<{ d: string }>('SELECT price_diff_centimes::text AS d FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [bDn])))[0]!.d;
    expect(diffDn).toBe('-100');

    // Receipt C (wood): posted AFTER switch on HT (10 @ 120000 TTC, 20000 VAT -> stored 100000 HT)
    const rlC = await postPricedReceipt(c, today, { item_id: c.cat.wood, unit_id: c.cat.piece, qty: 10, line_total_centimes: 120000, vat_centimes: 20000 });
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 20, value: 200000 });

    const billC = await proposeBill(c, 'FA-C', today, 120000, 20000, [
      { item_id: c.cat.wood, unit_id: c.cat.piece, qty: 10, line_total_centimes: 120000, vat_centimes: 20000, receipt_line_id: rlC },
    ]);
    await t.asUser(admin, (q) => q('SELECT app.confirm_supplier_invoice($1)', [billC]));
    const lineC = (
      await t.asAdmin((q) =>
        q<{ diff: string; move: string | null }>(
          'SELECT price_diff_centimes::text AS diff, stock_movement_id::text AS move FROM supplier_invoice_lines WHERE supplier_invoice_id = $1',
          [billC],
        ),
      )
    )[0]!;
    expect(lineC).toEqual({ diff: '0', move: null });
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 20, value: 200000 });
  });
});

describe('0730: project costs & markers across the TTC -> HT switch (Addendum C)', () => {
  it('closed project keeps TTC figures + marker; open project restated with one "Passage en hors taxe" line + marker; post-switch project reads HT with no marker', async () => {
    const c = await freshTtc('Switch Projets');
    const owner = c.as('owner');
    const office = c.as('office');
    const admin = c.as('admin');
    const today = await dbToday();

    // Cash register + expense category for expenses
    const reg = (await t.asUser(admin, (q) => q<{ id: string }>(`SELECT app.create_cash_register('Caisse')::text AS id`)))[0]!.id;
    await t.asUser(admin, (q) => q(`SELECT app.post_cash_movement($1, 'opening', 500000, '2025-01-01')`, [reg]));
    const expCat = (
      await t.asUser(admin, (q) =>
        q<{ id: string }>(`INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Transport', 'icons/t.svg') RETURNING id::text AS id`, [
          c.co.companyId,
        ]),
      )
    )[0]!.id;

    const addExpense = async (projectId: string, total: number, vat: number) => {
      const id = (
        await t.asUser(office, (q) =>
          q<{ id: string }>(`SELECT app.propose_expense($1, 'test/t.jpg', NULL, $2::jsonb)::text AS id`, [
            randomUUID(),
            JSON.stringify({ total_centimes: total, vat_centimes: vat }),
          ]),
        )
      )[0]!.id;
      await t.asUser(admin, (q) =>
        q('SELECT app.confirm_expense($1, $2::jsonb)', [
          id,
          JSON.stringify({ expense_date: today, category_id: expCat, paid_from: 'cash', cash_register_id: reg, project_id: projectId }),
        ]),
      );
      return id;
    };

    const actualsOf = async (projectId: string) => {
      const r = (
        await t.asUser(owner, (q) =>
          q<{ m: string; o: string; tot: string }>(
            'SELECT materials_centimes::text AS m, other_centimes::text AS o, total_cost_centimes::text AS tot FROM app.project_actuals($1)',
            [projectId],
          ),
        )
      )[0]!;
      return { materials: Number(r.m), other: Number(r.o), total: Number(r.tot) };
    };

    const otherByKindSum = async (projectId: string) => {
      const rows = await t.asUser(owner, (q) => q<{ a: string }>('SELECT amount_centimes::text AS a FROM app.project_other_by_kind($1)', [projectId]));
      return rows.reduce((s, r) => s + Number(r.a), 0);
    };

    const costLinesOf = (projectId: string) =>
      t.asUser(owner, (q) =>
        q<{ source: string; kind: string; label: string; amount: string; doc_date: string }>(
          'SELECT source, kind, label, amount_centimes::text AS amount, doc_date::text AS doc_date FROM app.project_cost_lines($1)',
          [projectId],
        ),
      );

    const markersOf = (ids: string[]) =>
      t.asUser(office, (q) =>
        q<{ project_id: string; marker: string | null; switch_date: string | null }>(
          'SELECT project_id::text, marker, switch_date::text FROM app.project_cost_basis_markers($1::uuid[]) ORDER BY project_id',
          [ids],
        ),
      );

    // Stock receipt of 20 WOOD @ 24000 TTC (4000 VAT -> 1200 TTC / 1000 HT per unit)
    await postMove(office, c.cat.wood, c.cat.warehouse, 'receipt', 20, 24000, 4000);

    // 1. P_CLOSED: issued 5 wood (6000 TTC) + expense 12000 TTC (2000 VAT), then closed BEFORE switch
    const pClosed = (await t.asUser(office, (q) => q<{ id: string }>(`SELECT app.create_project('Projet Clos', 'test/p1.jpg')::text AS id`)))[0]!.id;
    await t.asUser(office, (q) => q('SELECT app.accept_project($1, 60000, 10000)', [pClosed]));
    await postMove(office, c.cat.wood, c.cat.warehouse, 'issue_production', 5, null, 0, pClosed);
    await addExpense(pClosed, 12000, 2000);
    await t.asUser(owner, (q) => q('SELECT app.close_project($1)', [pClosed]));
    expect(await actualsOf(pClosed)).toEqual({ materials: 6000, other: 12000, total: 18000 });

    // 2. P_OPEN: issued 5 wood (6000 TTC, VAT 1000) + expense 12000 TTC (VAT 2000) + non-stock bill line 6600 TTC (VAT 600)
    const pOpen = (await t.asUser(office, (q) => q<{ id: string }>(`SELECT app.create_project('Projet Ouvert', 'test/p2.jpg')::text AS id`)))[0]!.id;
    await t.asUser(office, (q) => q('SELECT app.accept_project($1, 60000, 10000)', [pOpen]));
    await postMove(office, c.cat.wood, c.cat.warehouse, 'issue_production', 5, null, 0, pOpen);
    await addExpense(pOpen, 12000, 2000);
    const billId = (
      await t.asUser(admin, (q) =>
        q<{ id: string }>(
          `SELECT app.propose_supplier_invoice($1, 'test/b.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice'::app.payable_kind)::text AS id`,
          [
            randomUUID(),
            JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: 'F-P-1', invoice_date: today, total_centimes: 6600, vat_centimes: 600 }),
            JSON.stringify([{ description: 'Sous-traitance', line_total_centimes: 6600, vat_centimes: 600, project_id: pOpen }]),
          ],
        ),
      )
    )[0]!.id;
    await t.asUser(admin, (q) => q('SELECT app.confirm_supplier_invoice($1)', [billId]));
    expect(await actualsOf(pOpen)).toEqual({ materials: 6000, other: 18600, total: 24600 });

    // Before switch: no markers
    expect(await markersOf([pClosed, pOpen])).toEqual([]);

    // Dry run shows P_OPEN restated (-3600: -1000 materials, -2600 other), P_CLOSED untouched
    const dry = await preview(owner, 'yes');
    expect(dry.projectsRestated).toBe(1);
    expect(dry.projectDeltaCentimes).toBe(-3600);
    expect(dry.projects).toEqual([
      {
        projectId: pOpen,
        projectNumber: expect.any(Number),
        projectYear: expect.any(Number),
        projectName: 'Projet Ouvert',
        materialsVatCentimes: 1000,
        otherVatCentimes: 2600,
        totalVatCentimes: 3600,
      },
    ]);

    // Execute switch
    await switchOnce(owner, randomUUID(), 'yes');

    // P_CLOSED: figures UNCHANGED, no switch cost line, marker = 'ttc_before_switch'
    expect(await actualsOf(pClosed)).toEqual({ materials: 6000, other: 12000, total: 18000 });
    expect(await otherByKindSum(pClosed)).toBe(12000);
    expect((await costLinesOf(pClosed)).filter((l) => l.source === 'cost_basis_switch')).toEqual([]);

    // P_OPEN: restated to HT, sum(otherByKind) = other_centimes, split "Passage en hors taxe" cost lines (materials + other)
    expect(await actualsOf(pOpen)).toEqual({ materials: 5000, other: 16000, total: 21000 });
    expect(await otherByKindSum(pOpen)).toBe(16000);
    const openLines = await costLinesOf(pOpen);
    const switchLines = openLines.filter((l) => l.source === 'cost_basis_switch');
    expect(switchLines).toEqual([
      { source: 'cost_basis_switch', kind: 'materials', label: 'Passage en hors taxe', amount: '-1000', doc_date: today },
      { source: 'cost_basis_switch', kind: 'other', label: 'Passage en hors taxe', amount: '-2600', doc_date: today },
    ]);
    // otherByKind matches the non-materials lines per kind
    const byKindRows = await t.asUser(owner, (q) =>
      q<{ kind: string; a: string }>('SELECT kind, amount_centimes::text AS a FROM app.project_other_by_kind($1)', [pOpen]),
    );
    for (const r of byKindRows) {
      const lineSum = openLines.filter((l) => l.kind === r.kind).reduce((s, l) => s + Number(l.amount), 0);
      expect(Number(r.a)).toBe(lineSum);
    }

    // New post-switch expense on P_OPEN reads HT (+10000, not +12000)
    await addExpense(pOpen, 12000, 2000);
    expect(await actualsOf(pOpen)).toEqual({ materials: 5000, other: 26000, total: 31000 });
    expect(await otherByKindSum(pOpen)).toBe(26000);

    // 3. P_AFTER: created after the switch -> reads HT, NULL marker
    const pAfter = (await t.asUser(office, (q) => q<{ id: string }>(`SELECT app.create_project('Projet Après', 'test/p3.jpg')::text AS id`)))[0]!.id;
    await t.asUser(office, (q) => q('SELECT app.accept_project($1, 60000, 10000)', [pAfter]));
    await addExpense(pAfter, 12000, 2000);
    expect(await actualsOf(pAfter)).toEqual({ materials: 0, other: 10000, total: 10000 });

    // Close P_OPEN after switch: its marker stays 'restated_at_switch'
    await t.asUser(owner, (q) => q('SELECT app.close_project($1)', [pOpen]));

    const mk = new Map((await markersOf([pClosed, pOpen, pAfter])).map((r) => [r.project_id, { marker: r.marker, date: r.switch_date }]));
    expect(mk.get(pClosed)).toEqual({ marker: 'ttc_before_switch', date: today });
    expect(mk.get(pOpen)).toEqual({ marker: 'restated_at_switch', date: today });
    expect(mk.get(pAfter)).toEqual({ marker: null, date: null });
  });
});

describe('0728: reversing pre-switch movements after the switch (Fable blocker #2)', () => {
  it('cancels one of two pre-switch receipts net of vat_removed (2x1200 -> switch 2000 -> cancel 1 -> 1000, not 800)', async () => {
    const c = await freshTtc('Rev Two Receipts');
    const owner = c.as('owner');
    const office = c.as('office');
    const r1 = await postMove(office, c.cat.wood, c.cat.warehouse, 'receipt', 100, 1200, 200);
    await postMove(office, c.cat.wood, c.cat.warehouse, 'receipt', 100, 1200, 200);
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 200, value: 2400 });

    await switchOnce(owner, randomUUID(), 'yes');
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 200, value: 2000 });

    const revId = (
      await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.reverse_stock_movement_once($1, $2, 'annulation')::text AS id`, [randomUUID(), r1]))
    )[0]!.id;
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 100, value: 1000 });
    const revRow = (await t.asAdmin((q) => q<{ q: string; v: string }>('SELECT qty_base::text AS q, value_centimes::text AS v FROM stock_movements WHERE id = $1', [revId])))[0]!;
    expect({ q: Number(revRow.q), v: Number(revRow.v) }).toEqual({ q: -100, v: -1000 });
  });

  it('cancels a single pre-switch receipt via cancel_receipt (as admin without costs.view) -> 0 / 0 instead of reversal_not_possible', async () => {
    const c = await freshTtc('Rev Single Receipt');
    const admin = c.as('admin');
    const owner = c.as('owner');
    const today = await dbToday();

    const rc = (
      await t.asUser(admin, (q) =>
        q<{ id: string }>(`SELECT app.draft_receipt($1, $2, 'test/r.jpg', NULL, $3::jsonb, NULL)::text AS id`, [
          randomUUID(),
          c.p.supplier,
          JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 100 }]),
        ]),
      )
    )[0]!.id;
    await t.asUser(admin, (q) =>
      q(`SELECT app.update_receipt_draft($1, $2::jsonb, $3::jsonb)`, [
        rc,
        JSON.stringify({ receipt_date: today }),
        JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 100, line_total_centimes: 1200, vat_centimes: 200 }]),
      ]),
    );
    await t.asUser(admin, (q) => q('SELECT app.post_receipt($1)', [rc]));
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 100, value: 1200 });

    await switchOnce(owner, randomUUID(), 'yes');
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 100, value: 1000 });

    // Previously refused with reversal_not_possible (1000 - 1200 < 0); now reverses at -1000 -> 0 / 0.
    await t.asUser(admin, (q) => q(`SELECT app.cancel_receipt_once(gen_random_uuid(), $1, 'erreur réception')`, [rc]));
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 0, value: 0 });
  });

  it('reverses a non-receipt pre-switch movement scaled by (valueAfter / valueBefore) rounded half away from zero', async () => {
    const c = await freshTtc('Rev NonReceipt');
    const owner = c.as('owner');
    const office = c.as('office');
    // Receipt 100 @ 1200 TTC (vat 200), issue 40 (-480 TTC) -> 60 @ 720 TTC
    await postMove(office, c.cat.wood, c.cat.warehouse, 'receipt', 100, 1200, 200);
    const issueId = await postMove(office, c.cat.wood, c.cat.warehouse, 'issue_production', 40, null, 0);
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 60, value: 720 });

    // Half-away-from-zero tie check: 6 units @ 6 TTC (vat 1) -> issue 3 (-3 TTC) -> 3 @ 3 TTC;
    // Actually test 2 units @ 6 TTC (vat 1) -> 6 before, 5 after; issue 1 (-3 TTC) -> ratio 5/6 -> -3*5/6 = -2.5 -> -3!
    // Put 2 receipts: 3 u @ 9 TTC (vat 1) then issue 1 (-3) -> 2 @ 6 TTC; wait: use exact 12 u @ 12 TTC (vat 2):
    // 12 u @ 12 TTC (vat 2), issue 6 (-6) -> 6 @ 6 TTC; switch removes 1 VAT -> 6 before, 5 after.
    // Reversing issue (-6): -6 * 5 / 6 = -5. Let's test half-tie with -3: issue 3 (-3), then issue 3 (-3) -> 6 @ 6 -> switch -> 5!
    await postMove(office, c.cat.screw, c.cat.warehouse, 'receipt', 12, 12, 2);
    const tieIssue = await postMove(office, c.cat.screw, c.cat.warehouse, 'issue_production', 3, null, 0);
    await postMove(office, c.cat.screw, c.cat.warehouse, 'issue_production', 3, null, 0);
    expect(await itemCost(c.cat.screw)).toEqual({ qty: 6, value: 6 });

    await switchOnce(owner, randomUUID(), 'yes');
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 60, value: 600 });
    expect(await itemCost(c.cat.screw)).toEqual({ qty: 6, value: 5 });

    // Reverse WOOD issue (-480 TTC): -480 * (600 / 720) = -400 -> adds +400 HT -> 100 @ 1000 HT
    const revWood = (
      await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.reverse_stock_movement_once($1, $2, 'retour')::text AS id`, [randomUUID(), issueId]))
    )[0]!.id;
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 100, value: 1000 });
    const revWoodVal = (await t.asAdmin((q) => q<{ v: string }>('SELECT value_centimes::text AS v FROM stock_movements WHERE id = $1', [revWood])))[0]!.v;
    expect(revWoodVal).toBe('400');

    // Reverse SCREW issue (-3 TTC): -3 * (5 / 6) = -2.5 -> half away from zero = -3 -> adds +3 -> 9 @ 8
    const revScrew = (
      await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.reverse_stock_movement_once($1, $2, 'retour tie')::text AS id`, [randomUUID(), tieIssue]))
    )[0]!.id;
    expect(await itemCost(c.cat.screw)).toEqual({ qty: 9, value: 8 });
    const revScrewVal = (await t.asAdmin((q) => q<{ v: string }>('SELECT value_centimes::text AS v FROM stock_movements WHERE id = $1', [revScrew])))[0]!.v;
    expect(revScrewVal).toBe('3');
  });

  it('reverses an unattributed and a partly attributed pre-switch receipt at value - own VAT (round-2 fix #1)', async () => {
    const c = await freshTtc('Rev Partial Unattr');
    const owner = c.as('owner');
    const office = c.as('office');
    const today = await dbToday();

    // Case A (Fable's example): R1 and R2 = 100 u @ 1200 TTC (VAT 200 each); 100 u sold -> switch attributes R2 -> value 1000.
    // Buy 100 more @ 1000 HT -> 200 u @ 2000 HT; cancel R1 -> 100 u @ 1000 HT (not 800!).
    const r1 = await postMove(office, c.cat.wood, c.cat.warehouse, 'receipt', 100, 1200, 200, null, `${today}T08:00:00Z`);
    await postMove(office, c.cat.wood, c.cat.warehouse, 'receipt', 100, 1200, 200, null, `${today}T09:00:00Z`);
    await postMove(office, c.cat.wood, c.cat.warehouse, 'delivery', 100, null, 0, null, `${today}T09:30:00Z`);
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 100, value: 1200 });

    // Case B (partly attributed receipt): R_part = 100 u @ 1200 TTC (VAT 200); 40 u issued -> 60 u @ 720 TTC on hand.
    // Switch attributes 60/100 of R_part (vat_removed = 120) -> 60 u @ 600 HT.
    // Post-switch buy 40 u @ 400 HT -> 100 u @ 1000 HT; cancel R_part -> 0 u @ 0 (not reversal_not_possible!).
    const rPart = await postMove(office, c.cat.screw, c.cat.warehouse, 'receipt', 100, 1200, 200, null, `${today}T08:00:00Z`);
    await postMove(office, c.cat.screw, c.cat.warehouse, 'issue_production', 40, null, 0, null, `${today}T09:00:00Z`);
    expect(await itemCost(c.cat.screw)).toEqual({ qty: 60, value: 720 });

    await switchOnce(owner, randomUUID(), 'yes');
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 100, value: 1000 });
    expect(await itemCost(c.cat.screw)).toEqual({ qty: 60, value: 600 });

    // Post-switch HT purchases (post_stock_movement takes TTC + VAT and books HT when company cost_basis = 'ht')
    await postMove(office, c.cat.wood, c.cat.warehouse, 'receipt', 100, 1200, 200);
    await postMove(office, c.cat.screw, c.cat.warehouse, 'receipt', 40, 480, 80);
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 200, value: 2000 });
    expect(await itemCost(c.cat.screw)).toEqual({ qty: 100, value: 1000 });

    // Cancel unattributed R1 -> reverses at 1200 - 200 = 1000 -> remaining 100 u @ 1000
    await t.asUser(owner, (q) => q(`SELECT app.reverse_stock_movement_once($1, $2, 'annul R1')`, [randomUUID(), r1]));
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 100, value: 1000 });

    // Cancel partly attributed R_part -> reverses at 1200 - 200 = 1000 -> remaining 0 u @ 0
    await t.asUser(owner, (q) => q(`SELECT app.reverse_stock_movement_once($1, $2, 'annul R_part')`, [randomUUID(), rPart]));
    expect(await itemCost(c.cat.screw)).toEqual({ qty: 0, value: 0 });
  });

  it('cancelling a pre-switch delivery on an item with zero stock at the switch removes VAT via purchase rate (round-2 fix #3)', async () => {
    const c = await freshTtc('Rev Zero Stock');
    const owner = c.as('owner');
    const office = c.as('office');
    const today = await dbToday();

    // WOOD: bought 100 u @ 1200 TTC (20% VAT), delivered all 100 u -> 0 stock at switch.
    await postMove(office, c.cat.wood, c.cat.warehouse, 'receipt', 100, 1200, 200, null, `${today}T08:00:00Z`);
    const delWood = await postMove(office, c.cat.wood, c.cat.warehouse, 'delivery', 100, null, 0, null, `${today}T09:00:00Z`);
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 0, value: 0 });

    // SCREW: VAT-0 opening 100 u @ 1200 (no purchase rate), delivered all 100 u -> 0 stock at switch.
    await postMove(office, c.cat.screw, c.cat.warehouse, 'opening', 100, 1200, 0, null, `${today}T08:00:00Z`);
    const delScrew = await postMove(office, c.cat.screw, c.cat.warehouse, 'delivery', 100, null, 0, null, `${today}T09:00:00Z`);
    expect(await itemCost(c.cat.screw)).toEqual({ qty: 0, value: 0 });

    await switchOnce(owner, randomUUID(), 'yes');
    const stored = await latestReport(owner);
    expect(stored!.items).toEqual([]); // neither item was on hand at switch

    // Cancel WOOD pre-switch delivery (-1200 TTC) -> purchase rate 20% removes 200 VAT -> +1000 HT
    const revWood = (
      await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.reverse_stock_movement_once($1, $2, 'annul BL')::text AS id`, [randomUUID(), delWood]))
    )[0]!.id;
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 100, value: 1000 });
    expect((await t.asAdmin((q) => q<{ v: string }>('SELECT value_centimes::text AS v FROM stock_movements WHERE id = $1', [revWood])))[0]!.v).toBe('1000');

    // Cancel SCREW pre-switch delivery (-1200, no purchase rate) -> reverses at original value +1200
    await t.asUser(owner, (q) => q(`SELECT app.reverse_stock_movement_once($1, $2, 'annul BL sans taux')`, [randomUUID(), delScrew]));
    expect(await itemCost(c.cat.screw)).toEqual({ qty: 100, value: 1200 });
  });
});

describe('0728: stock with no VAT info — estimated and uncovered (Fable blocker #3 + round-2 fix #2)', () => {
  it('uses purchase rate only (no sale-VAT fallback), estimates 0% after VAT-free purchase, leaves production_output without purchase history uncovered', async () => {
    const c = await freshTtc('Switch NoVat');
    const owner = c.as('owner');
    const admin = c.as('admin');
    const office = c.as('office');
    const today = await dbToday();

    const makeItem = async (code: string, name: string) =>
      (
        await t.asAdmin((q) =>
          q<{ id: string }>(
            `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, $2, $3, 'test/i.jpg', $4) RETURNING id::text AS id`,
            [c.co.companyId, code, name, c.cat.piece],
          ),
        )
      )[0]!.id;

    const addSentPoRate = async (itemId: string, lineTotal: number, vat: number) => {
      const po = (
        await t.asUser(admin, (q) =>
          q<{ id: string }>('SELECT app.create_purchase_order($1, $2::jsonb)::text AS id', [
            c.p.supplier,
            JSON.stringify([{ item_id: itemId, unit_id: c.cat.piece, qty: 1, line_total_centimes: lineTotal, vat_centimes: vat }]),
          ]),
        )
      )[0]!.id;
      await t.asUser(admin, (q) => q('SELECT app.send_purchase_order($1)', [po]));
    };

    const itemOpen = await makeItem('OPEN-0', 'Stock initial sans TVA');
    const itemProdPurchased = await makeItem('PROD-P', 'Produit avec taux achat');
    const itemProdNoPurch = await makeItem('PROD-N', 'Produit fini sans achat');
    const itemVatFree = await makeItem('EXEMPT', 'Acheté sans TVA + ouverture');
    const itemRet = await makeItem('RET-0', 'Article retour client');
    const itemRound = await makeItem('RND-0', 'Double ouverture arrondi');
    const itemNoRate = await makeItem('NORATE', 'Article sans taux');

    // Purchase rates (via sent POs, no stock movements added):
    await addSentPoRate(itemOpen, 12000, 2000); // 20% purchase rate
    await addSentPoRate(itemProdPurchased, 12000, 2000); // 20% purchase rate
    await addSentPoRate(itemRound, 12000, 2000); // 20% purchase rate

    // Deliberately set sale VAT 20% on itemProdNoPurch and itemNoRate to prove sale-VAT fallback is NOT used!
    await t.asUser(owner, (q) =>
      q('SELECT app.save_item($1::jsonb)', [JSON.stringify({ id: itemProdNoPurch, sale_price_centimes: 2000, sale_vat_rate_bp: 2000 })]),
    );
    await t.asAdmin((q) => q('INSERT INTO item_default_sale_vat (company_id, item_id, rate_bp) VALUES ($1, $2, 2000)', [c.co.companyId, itemNoRate]));

    // 1. Opening with VAT 0 (has 20% purchase rate via sent PO): 10 u @ 12000 TTC
    const openMoveId = await postMove(office, itemOpen, c.cat.warehouse, 'opening', 10, 12000, 0, null, `${today}T08:00:00Z`);
    // 2. production_output of an item WITH a 20% purchase rate: 10 u @ 12000 TTC -> estimated 2000 VAT
    await postMove(office, itemProdPurchased, c.cat.warehouse, 'production_output', 10, 12000, 0, null, `${today}T08:10:00Z`);
    // 3. production_output of a finished good with NO purchase history (even with 20% sale VAT): 10 u @ 12000 -> non couvert!
    await postMove(office, itemProdNoPurch, c.cat.warehouse, 'production_output', 10, 12000, 0, null, `${today}T08:12:00Z`);
    // 4. Item bought VAT-free (receipt 5 u @ 5000, VAT 0) + VAT-0 opening (5 u @ 5000, VAT 0): latest receipt has rate 0% -> estimate 0!
    await postMove(office, itemVatFree, c.cat.warehouse, 'opening', 5, 5000, 0, null, `${today}T08:14:00Z`);
    await postMove(office, itemVatFree, c.cat.warehouse, 'receipt', 5, 5000, 0, null, `${today}T08:15:00Z`);
    // 5. Receipt 10 u @ 12000 (vat 2000) + customer_return 5 u @ 6000 (vat 0) -> 15 u @ 18000 (inherits 20% from receipt)
    await postMove(office, itemRet, c.cat.warehouse, 'receipt', 10, 12000, 2000, null, `${today}T08:20:00Z`);
    await postMove(office, itemRet, c.cat.warehouse, 'customer_return', 5, null, 0, null, `${today}T08:30:00Z`);
    expect(await itemCost(itemRet)).toEqual({ qty: 15, value: 18000 });
    // 6. Two VAT-0 openings of 5 u @ 500 each = 1000 TTC at 20%: rounded ONCE per item -> round(1000*2000/12000) = 167 (not 83+83=166)
    await postMove(office, itemRound, c.cat.warehouse, 'opening', 5, 500, 0, null, `${today}T08:40:00Z`);
    await postMove(office, itemRound, c.cat.warehouse, 'opening', 5, 500, 0, null, `${today}T08:45:00Z`);
    // 7. Item without purchase rate (only item_default_sale_vat): opening 10 u @ 12000 (vat 0) -> non couvert!
    await postMove(office, itemNoRate, c.cat.warehouse, 'opening', 10, 12000, 0, null, `${today}T08:50:00Z`);

    const dry = await preview(owner, 'yes');
    // Estimated: itemOpen (12000 -> 2000), itemProdPurchased (12000 -> 2000), itemVatFree opening (5000 -> 0 at 0%),
    //            itemRet customer_return part (6000 -> 1000), itemRound (1000 -> 167)
    // Total estimated value = 36000, estimated VAT = 5167, estimated lines = 6; actual receipt on itemRet = 2000 -> total VAT removed = 7167
    // Uncovered: itemProdNoPurch (12000) + itemNoRate (12000) = 2 items, 24000 value
    expect(dry.estimatedValueCentimes).toBe(36000);
    expect(dry.estimatedVatCentimes).toBe(5167);
    expect(dry.estimatedLineCount).toBe(6);
    expect(dry.uncoveredItemsCount).toBe(2);
    expect(dry.uncoveredValueCentimes).toBe(24000);
    expect(dry.deltaCentimes).toBe(-7167);

    const byItem = new Map(dry.items.map((i) => [i.itemId, i]));
    expect(byItem.get(itemOpen)).toMatchObject({ basisStatus: 'estimated', valueBeforeCentimes: 12000, valueAfterCentimes: 10000, estimatedVatCentimes: 2000 });
    expect(byItem.get(itemProdPurchased)).toMatchObject({ basisStatus: 'estimated', valueBeforeCentimes: 12000, valueAfterCentimes: 10000, estimatedVatCentimes: 2000 });
    expect(byItem.get(itemProdNoPurch)).toMatchObject({
      basisStatus: 'uncovered',
      valueBeforeCentimes: 12000,
      valueAfterCentimes: 12000,
      deltaCentimes: 0,
      uncoveredQty: '10.000',
      uncoveredValueCentimes: 12000,
    });
    expect(byItem.get(itemVatFree)).toMatchObject({
      basisStatus: 'estimated',
      valueBeforeCentimes: 10000,
      valueAfterCentimes: 10000,
      deltaCentimes: 0,
      estimatedValueCentimes: 5000,
      estimatedVatCentimes: 0,
    });
    expect(byItem.get(itemRet)).toMatchObject({ basisStatus: 'estimated', valueBeforeCentimes: 18000, valueAfterCentimes: 15000, estimatedValueCentimes: 6000, estimatedVatCentimes: 1000 });
    expect(byItem.get(itemRound)).toMatchObject({ basisStatus: 'estimated', valueBeforeCentimes: 1000, valueAfterCentimes: 833, estimatedVatCentimes: 167 });
    expect(byItem.get(itemNoRate)).toMatchObject({
      basisStatus: 'uncovered',
      valueBeforeCentimes: 12000,
      valueAfterCentimes: 12000,
      deltaCentimes: 0,
      uncoveredQty: '10.000',
      uncoveredValueCentimes: 12000,
    });

    const retLines = dry.lines.filter((l) => l.itemId === itemRet);
    expect(retLines.map((l) => [l.movementType, l.basisKind, Number(l.qtyAttributed), l.vatRemovedCentimes])).toEqual([
      ['receipt', 'actual', 10, 2000],
      ['customer_return', 'estimated', 5, 1000],
    ]);
    const vatFreeOpenLine = dry.lines.find((l) => l.itemId === itemVatFree && l.movementType === 'opening')!;
    expect(vatFreeOpenLine).toMatchObject({ basisKind: 'estimated', observedRateBp: 0, vatRemovedCentimes: 0, attributedValueCentimes: 5000 });
    const prodNoPurchLine = dry.lines.find((l) => l.itemId === itemProdNoPurch)!;
    expect(prodNoPurchLine).toMatchObject({ basisKind: 'uncovered', observedRateBp: null, vatRemovedCentimes: 0, attributedValueCentimes: 12000 });
    const noRateLine = dry.lines.find((l) => l.itemId === itemNoRate)!;
    expect(noRateLine).toMatchObject({ basisKind: 'uncovered', observedRateBp: null, vatRemovedCentimes: 0, attributedValueCentimes: 12000 });

    // Execute switch and verify persisted values & stored report
    await switchOnce(owner, randomUUID(), 'yes');
    expect(await itemCost(itemOpen)).toEqual({ qty: 10, value: 10000 });
    expect(await itemCost(itemProdPurchased)).toEqual({ qty: 10, value: 10000 });
    expect(await itemCost(itemProdNoPurch)).toEqual({ qty: 10, value: 12000 }); // untouched!
    expect(await itemCost(itemVatFree)).toEqual({ qty: 10, value: 10000 }); // untouched (0% purchase rate)!
    expect(await itemCost(itemRet)).toEqual({ qty: 15, value: 15000 });
    expect(await itemCost(itemRound)).toEqual({ qty: 10, value: 833 });
    expect(await itemCost(itemNoRate)).toEqual({ qty: 10, value: 12000 }); // untouched!

    const untouchedRevals = await t.asAdmin((q) =>
      q('SELECT 1 FROM stock_movements WHERE company_id = $1 AND item_id = ANY($2::uuid[]) AND movement_type = $3', [
        c.co.companyId,
        [itemProdNoPurch, itemVatFree, itemNoRate],
        'revaluation',
      ]),
    );
    expect(untouchedRevals).toEqual([]);

    const stored = await latestReport(owner);
    expect(stored!.estimatedValueCentimes).toBe(36000);
    expect(stored!.estimatedVatCentimes).toBe(5167);
    expect(stored!.uncoveredItemsCount).toBe(2);
    expect(stored!.uncoveredValueCentimes).toBe(24000);
    expect(stored!.lines.find((l) => l.itemId === itemProdPurchased)?.basisKind).toBe('estimated');
    expect(stored!.lines.find((l) => l.itemId === itemProdNoPurch)?.basisKind).toBe('uncovered');
    expect(stored!.lines.find((l) => l.itemId === itemNoRate)?.basisKind).toBe('uncovered');

    // Bonus check (Fix #1 ratio path for VAT-0 opening): reversing the estimated VAT-0 opening after the switch leaves 0 / 0!
    await t.asUser(owner, (q) => q(`SELECT app.reverse_stock_movement_once($1, $2, 'annulation ouverture')`, [randomUUID(), openMoveId]));
    expect(await itemCost(itemOpen)).toEqual({ qty: 0, value: 0 });
  });
});

describe('0728: _last_purchase_price returns HT net of vat_removed share (Fable fix #6)', () => {
  it('returns net HT price after switch when stock drops to zero (both switched-with-stock and zero-at-switch receipts)', async () => {
    const c = await freshTtc('Last Purchase Price');
    const owner = c.as('owner');
    const office = c.as('office');

    // WOOD: 10 u @ 12000 TTC (vat 2000) -> switched while on hand -> then issued to 0
    await postMove(office, c.cat.wood, c.cat.warehouse, 'receipt', 10, 12000, 2000);
    // SCREW: 10 u @ 11000 TTC (vat 1000) -> issued to 0 BEFORE switch (no switch line)
    await postMove(office, c.cat.screw, c.cat.warehouse, 'receipt', 10, 11000, 1000);
    await postMove(office, c.cat.screw, c.cat.warehouse, 'issue_production', 10, null, 0);

    // Before switch: TTC prices
    const woodPre = (await t.asUser(owner, (q) => q<{ p: string }>('SELECT app.item_last_purchase_price($1)::text AS p', [c.cat.wood])))[0]!.p;
    expect(Number(woodPre)).toBe(1200);

    await switchOnce(owner, randomUUID(), 'yes');
    // Issue all WOOD -> stock = 0
    await postMove(office, c.cat.wood, c.cat.warehouse, 'issue_production', 10, null, 0);
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 0, value: 0 });

    const woodPost = (await t.asUser(owner, (q) => q<{ p: string }>('SELECT app.item_last_purchase_price($1)::text AS p', [c.cat.wood])))[0]!.p;
    const screwPost = (await t.asUser(owner, (q) => q<{ p: string }>('SELECT app.item_last_purchase_price($1)::text AS p', [c.cat.screw])))[0]!.p;
    expect(Number(woodPost)).toBe(1000);
    expect(Number(screwPost)).toBe(1000);

    // A post-switch customer_return at zero stock uses _last_purchase_price -> 2 u @ 1000 = 2000 HT (not 2400 TTC)
    await postMove(office, c.cat.wood, c.cat.warehouse, 'customer_return', 2, null, 0);
    expect(await itemCost(c.cat.wood)).toEqual({ qty: 2, value: 2000 });
  });
});
