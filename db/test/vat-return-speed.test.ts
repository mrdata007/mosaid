// 1616: the VAT return with many supplier bills (same figures as before, one calculation per page), the day of an undone
// settlement in the books, and the least that was withheld in excess when the payments had different rates.
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/migrate.js';
import { createTestDb, expectLedgerClean, MIGRATIONS_DIR, type TestDb } from '../src/testing.js';
import { day, line, world, type World } from './fixtures/vat-world.js';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.db.close();
});

const lock = (w: World, month: number) => w.owner('SELECT app.lock_period_once($1,2026,$2)', [randomUUID(), month]);
const works = (w: World, doc: string, gross: number, on: string) =>
  w.pay(doc, gross - Math.round(gross / 6), on, { fiscal: { gross_centimes: gross, certificate_ref: 'R1' } });
type Entry = { id: string; day: string; event: string; total: number };
const settlements = (w: World) =>
  w.admin<Entry>("SELECT id,entry_date::text AS day,source_event AS event,total_centimes::int AS total FROM ledger_entries WHERE company_id=$1 AND source_type='fiscal_allocation' ORDER BY seq", [w.company]);
const pending = async (w: World) => (await w.admin<{ n: number }>('SELECT count(*)::int AS n FROM app._ledger_pending_events($1)', [w.company]))[0]!.n;

/** Bills with and without credit notes, over the cash limit, withheld, released and cancelled; a change of prorata; August declared. */
async function mixed(w: World) {
  await w.owner('SELECT app.save_ledger_settings($1::jsonb)', [JSON.stringify({ cash_deduction_mode: 'excess', cash_deduction_day_limit_centimes: 500_000, cash_deduction_month_limit_centimes: 900_000 })]);
  for (let i = 0; i < 4; i++) {
    const id = await w.bill([line(480_000, 2000), line(110_000, 1000)], day(8, 2 + i));
    await w.pay(id, 300_000, day(8, 10), { cash: true });
    if (i % 2) await w.bill([line(120_000, 2000)], day(9, 5), id);
    const second = await w.pay(id, 150_000, day(9, 10 + (i >> 1)), { cash: i !== 2 });
    if (i === 3) await w.release(second);
    if (i === 0) await w.cancel(second, day(9, 20));
  }
  const held = await w.bill([line(1_200_000, 2000)], day(8, 6), undefined, 'EQUIPMENT_WORKS');
  await works(w, held, 600_000, day(8, 12));
  await w.declare(8);
  await w.setProrata(8000);
  await works(w, held, 600_000, day(9, 12));
}
const reads = async (w: World) => {
  const out = [];
  for (const month of [8, 9, 10]) {
    out.push(
      await w.owner("SELECT app.ledger_vat_review(2026,$1,'monthly') AS v", [month]),
      await w.owner('SELECT * FROM app.ledger_vat_return(2026,$1)', [month]),
      await w.owner('SELECT * FROM app.ledger_vat_deductions(2026,$1)', [month]),
      await w.admin('SELECT to_jsonb(x) AS v FROM app._ledger_vat_historical_state($1,(make_date(2026,$2,1)+interval \'1 month -1 day\')::date) x', [w.company, month]));
  }
  return out;
};

describe('the return with many bills', () => {
  it('one calculation for the page, none per payment or per line', async () => {
    const w = await world(db);
    await mixed(w);
    const owner = w.c.as('owner');
    const calls = await db.asAdmin(async (q) => {
      await q("SELECT set_config('track_functions','all',true),set_config('app.user_id',$1,true),set_config('app.company_id',$2,true)", [owner.userId, owner.companyId]);
      await q("SELECT app.ledger_vat_review(2026,9,'monthly')");
      return q<{ name: string; calls: number }>('SELECT funcname AS name,calls::int AS calls FROM pg_stat_xact_user_functions');
    });
    const count = (name: string) => calls.find((x) => x.name === name)?.calls ?? 0;
    expect(count('_ledger_vat_compute')).toBe(1);
    expect(count('_ledger_vat_cash_over')).toBe(0);
    expect(count('_ledger_posted_bill_vat_slices')).toBe(0);
  });

  it('the page shows what the return and the list of deductions give', async () => {
    const w = await world(db);
    await mixed(w);
    for (const month of [8, 9]) {
      const [page] = await w.owner<{ v: { deductions: { vat_centimes: number }[] } }>("SELECT app.ledger_vat_review(2026,$1,'monthly') AS v", [month]);
      const list = await w.owner<{ vat: number }>('SELECT vat_centimes::int AS vat FROM app.ledger_vat_deductions(2026,$1)', [month]);
      expect(list.length).toBeGreaterThan(0);
      expect(page!.v.deductions.map((x) => Number(x.vat_centimes))).toEqual(list.map((x) => x.vat));
    }
  });
});

describe('a settlement undone at a date before its own entry', () => {
  const scene = async () => {
    const w = await world(db);
    const id = await w.bill([line(1_200_000, 2000)], day(8, 2), undefined, 'EQUIPMENT_WORKS');
    await w.release(await works(w, id, 600_000, day(8, 10))); // from today on, the bill's entries are dated today
    return { w, id };
  };

  it('the two entries have the same day; the months are declared and locked', async () => {
    const { w, id } = await scene();
    await w.cancel(await works(w, id, 600_000, day(9, 10)), day(9, 28));
    const [record, release] = (await settlements(w)).slice(-2);
    expect([record!.event, release!.event]).toEqual(['record', 'release']);
    expect(release!.day).toBe(record!.day);
    expect(await pending(w)).toBe(0);
    for (const month of [8, 9]) {
      await w.declare(month);
      await lock(w, month);
    }
    await expectLedgerClean(db, w.c.as('owner'));
  });

  it('paid before the date of the bill, cancelled before it too', async () => {
    const w = await world(db);
    const id = await w.bill([line(1_200_000, 2000)], day(9, 20), undefined, 'EQUIPMENT_WORKS');
    await w.cancel(await works(w, id, 600_000, day(9, 1)), day(9, 5));
    expect(new Set((await settlements(w)).map((e) => e.day))).toEqual(new Set([day(9, 20)]));
    await w.declare(8);
    await w.declare(9);
    await expectLedgerClean(db, w.c.as('owner'));
  });
});

describe('withheld at different rates', () => {
  const said = async (w: World, id: string, role: 'owner' | 'office' = 'owner') =>
    (await db.asUser(w.c.as(role), (q) => q<{ exact: number; least: number }>('SELECT app.bill_withheld_excess($1)::int AS exact,app.bill_withheld_excess_min($1)::int AS least', [id])))[0]!;

  it('says the least of it: what was withheld beyond the whole VAT left', async () => {
    const w = await world(db);
    await w.admin('UPDATE suppliers SET is_company=false WHERE id=$1', [w.c.p.supplier]);
    const id = await w.bill([line(1_200_000, 2000)], day(8, 2), undefined, 'LISTED_SERVICE');
    await w.pay(id, 500_000, day(8, 10), { fiscal: { gross_centimes: 600_000, certificate_ref: 'R1' } }); // 100 %: 1 000 DH
    await w.owner("SELECT app.set_cgi_party('supplier',$1,'PRIVATE_ASSUJETTI',true,NULL,'2026-09-01')", [w.c.p.supplier]);
    await w.pay(id, 525_000, day(9, 10), { fiscal: { gross_centimes: 600_000, certificate_ref: 'R2' } }); // 75 %: 750 DH
    expect(await said(w, id)).toEqual({ exact: 0, least: 0 });
    await w.bill([line(900_000, 2000)], day(10, 5), id); // 500 DH of VAT left
    expect(await said(w, id)).toEqual({ exact: 0, least: 125_000 });
    expect(await said(w, id, 'office')).toEqual({ exact: 0, least: 0 });
  });

  it('one rate: the exact figure only', async () => {
    const w = await world(db);
    const id = await w.bill([line(1_200_000, 2000)], day(8, 2), undefined, 'EQUIPMENT_WORKS');
    await works(w, id, 1_200_000, day(8, 10));
    await w.bill([line(600_000, 2000)], day(9, 5), id);
    expect(await said(w, id)).toEqual({ exact: 100_000, least: 0 });
  });
});

it('upgrade: same return, same rows; the settlements already undone get their day in the open months only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vat-return-speed-'));
  let t: TestDb | undefined;
  try {
    const file = readdirSync(MIGRATIONS_DIR).find((f) => f.startsWith('1616_'))!;
    for (const f of readdirSync(MIGRATIONS_DIR)) if (/^\d{4}_.*\.sql$/.test(f) && f < file) copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
    t = await createTestDb(dir);
    const [same, open, closed] = [await world(t), await world(t), await world(t)];
    await mixed(same);
    const undone = async (w: World, cash: boolean) => {
      const id = await w.bill([line(1_200_000, 2000)], day(8, 2), undefined, cash ? 'GOODS' : 'EQUIPMENT_WORKS');
      const pay = (on: string) => (cash ? w.pay(id, 600_000, on, { cash: true }) : works(w, id, 600_000, on));
      await w.release(await pay(day(8, 10)));
      await w.cancel(await pay(day(9, 10)), day(9, 28));
    };
    await undone(open, false);
    await undone(closed, true);
    for (const month of [8, 9]) {
      await closed.declare(month);
      await lock(closed, month);
    }
    const before = { reads: await reads(same), entries: [await settlements(same), await settlements(open), await settlements(closed)] };

    copyFileSync(join(MIGRATIONS_DIR, file), join(dir, file));
    expect(await migrate(t.db, dir)).toEqual(['1616']);

    expect(await reads(same)).toEqual(before.reads);
    expect(await settlements(same)).toEqual(before.entries[0]);
    expect(await settlements(closed)).toEqual(before.entries[2]); // declared and locked: untouched
    const now = await settlements(open);
    const old = before.entries[1]!;
    expect(now.slice(0, old.length)).toEqual(old);
    const record = old.filter((e) => e.event === 'record').at(-1)!;
    expect(now.slice(old.length).map((e) => [e.event, e.day])).toEqual([['release:undo', day(9, 28)], ['release:again', record.day]]);
    for (const w of [same, open, closed]) expect(await pending(w)).toBe(0);
    for (const month of [8, 9]) {
      await open.declare(month);
      await lock(open, month);
    }
    await expectLedgerClean(t, open.c.as('owner'));
    expect(await migrate(t.db, dir)).toEqual([]);
  } finally {
    await t?.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
