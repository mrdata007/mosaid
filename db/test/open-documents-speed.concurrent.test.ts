// What a customer owes, read over 1 000 to 12 000 cheques of one customer beside thirteen small companies, on real PostgreSQL 16.
// There a function written in SQL is planned without its values (a general plan), so the planner expects the size of an average
// company. app._document_open_rows_for (1622) must not depend on that: the same rows as before 1622 (the text of 1621 is made
// again here under another name), and never slower than it. The figures are printed. PGlite is several times slower: skipped there.
import { describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

/** The part of app._document_open_rows_for replaced by 1622, as 1621 had it. */
const BEFORE = `    st AS (
      SELECT DISTINCT ON (x.payment_id) x.payment_id, x.status
        FROM app._payment_status_live x, co
       WHERE x.company_id = co.id AND x.on_day <= p_as_of AND x.payment_id IN (SELECT al.payment_id FROM al)
       ORDER BY x.payment_id, x.on_day DESC, x.seq DESC
    ),
    pays AS (
      SELECT p.id, st.status
        FROM public.payments p
        CROSS JOIN co
        JOIN st ON st.payment_id = p.id
       WHERE p.company_id = co.id AND p.direction = p_direction AND p.paid_on <= p_as_of
         AND st.status NOT IN ('bounced', 'cancelled')
    ),
    sums AS (
      SELECT al.doc, sum(al.amount_centimes) AS paid,
             coalesce(sum(al.net) FILTER (WHERE p.status IN ('recorded', 'deposited')), 0) AS pending
        FROM al JOIN pays p ON p.id = al.payment_id
       GROUP BY al.doc
    ),
`;
/** The same for the part of app._credit_rows (the credit in use) that looks for the open invoices of a paper come back. */
const BEFORE_CREDIT = `             EXISTS (SELECT 1 FROM public.payment_allocations a WHERE a.company_id = (SELECT co.id FROM co) AND a.payment_id = pay.id) AS was_allocated,
             EXISTS (SELECT 1 FROM public.payment_allocations a JOIN docs ON docs.document_id = a.invoice_id
                      WHERE a.company_id = (SELECT co.id FROM co) AND a.payment_id = pay.id AND docs.open_centimes > 0) AS invoice_open
        FROM pay WHERE pay.status = 'bounced'
`;
const ON = '2025-09-15';

/** n opening invoices of 1 000,00, each with a cheque of 400,00, and as many cheques to a supplier: one in ten came back, one in seven still held, one in fifty undone. */
async function fill(t: TestDb, c: InvoicingCo, n: number): Promise<void> {
  const [company, user] = [c.co.companyId, c.co.userIds.owner];
  await t.asAdmin(async (q) => {
    await q("SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true)", [company, user]);
    await q(`INSERT INTO invoices (id,company_id,kind,status,customer_id,invoice_date,due_date,prices_include_vat,ht_centimes,vat_centimes,ttc_centimes,created_by,posted_by,posted_at,opening_ref)
      SELECT md5($1::uuid||'inv'||g)::uuid,$1::uuid,'opening','posted',$2,DATE '2025-01-01'+(g%150),DATE '2025-02-01'+(g%150),true,100000,0,100000,$3,$3,now(),'VOL-'||g FROM generate_series(1,$4::int) g`, [company, c.p.customer, user, n]);
    for (const [direction, partner, id] of [['in', 'customer_id', c.p.customer], ['out', 'supplier_id', c.p.supplier]] as const) {
      await q(`INSERT INTO payments (id,company_id,direction,number,year,${partner},method,instrument_number,amount_centimes,paid_on,status,status_changed_on,created_by)
        SELECT md5($1::uuid||$5||g)::uuid,$1::uuid,$5,g,2025,$2,'cheque','C-'||g,40000,DATE '2025-03-01'+(g%200),'recorded',DATE '2025-03-01'+(g%200),$3 FROM generate_series(1,$4::int) g`, [company, id, user, n, direction]);
    }
    await q(`INSERT INTO payment_allocations (company_id,payment_id,direction,invoice_id,amount_centimes,created_by)
      SELECT $1::uuid,md5($1::uuid||'in'||g)::uuid,'in',md5($1::uuid||'inv'||g)::uuid,40000,$2 FROM generate_series(1,$3::int) g`, [company, user, n]);
  });
  await t.db.exec('ANALYZE');
  for (const [status, day, which] of [['deposited', 1, 'g%7<>0'], ['cleared', 3, 'g%10<>0 AND g%7<>0'], ['deposited', 3, 'g%50=1 AND g%7<>0'], ['cleared', 3, 'g%50=1 AND g%7<>0'], ['bounced', 4, 'g%10=0']] as const) {
    for (let done = 0; done < n; done += 500) {
      await t.asAdmin(async (q) => {
        await q("SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true)", [company, user]);
        await q(`UPDATE payments p SET status=$4::app.payment_status,status_changed_on=DATE '2025-03-01'+(g%200)+$5::int FROM generate_series($2::int+1,$3::int) g
          WHERE p.company_id=$1::uuid AND p.id IN (md5($1::uuid||'in'||g)::uuid,md5($1::uuid||'out'||g)::uuid) AND ${which}`, [company, done, Math.min(done + 500, n), status, day]);
      });
    }
  }
}

describe.skipIf(!process.env.TEST_DATABASE_URL)('the open documents of a customer with many cheques (real Postgres)', () => {
  it.each([1000, 2000, 4000, 12_000])('%i cheques: the rows of 1621, no slower with a general plan', async (n) => {
    const t = await createTestDb();
    try {
      const c = await seedInvoicing(t, 'Grande');
      await fill(t, c, n);
      for (let i = 0; i < 13; i++) await fill(t, await seedInvoicing(t, `Petite ${i}`), 150);
      await t.db.exec('ANALYZE');
      /** A function as it is now, under another name, with one part put back as it was and its calls renamed. */
      const copy = async (signature: string, name: string, part: [string, string, string] | null, calls: Record<string, string> = {}) => {
        let text = (await t.asAdmin((q) => q<{ v: string }>('SELECT pg_get_functiondef($1::regprocedure) AS v', [signature])))[0]!.v;
        if (part) {
          const [from, to] = [text.indexOf(part[0]), text.indexOf(part[1])];
          expect(from > 0 && to > from).toBe(true);
          text = text.slice(0, from) + part[2] + text.slice(to);
        }
        for (const [called, by] of Object.entries({ [signature.slice(0, signature.indexOf('(') + 1)]: `${name}(`, ...calls })) {
          expect(text).toContain(called);
          text = text.replace(called, by);
        }
        await t.db.exec(text);
      };
      await copy('app._document_open_rows_for(uuid,text,uuid,uuid[],date)', 'app.open_rows_for_1621', ['    -- 1622: ', '    -- 1601: given back', BEFORE]);
      await copy('app._document_open_rows(text,uuid[],date)', 'app.open_rows_1621', null, { 'app._document_open_rows_for(': 'app.open_rows_for_1621(' });
      await copy('app._credit_rows(uuid[],uuid)', 'app.credit_rows_1621', ['             x.payment_id IS NOT NULL AS was_allocated', '    ),\n    bt AS (', BEFORE_CREDIT], { 'app._document_open_rows(': 'app.open_rows_1621(' });

      /** The middle of several calls on one connection, and the answer. */
      const timed = async (sql: string, args: unknown[], times = 7) => t.asAdmin(async (q) => {
        await q("SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true),set_config('plan_cache_mode','force_generic_plan',true)", [c.co.companyId, c.co.userIds.owner]);
        const ms: number[] = [];
        let v = '';
        for (let i = 0; i < times; i++) {
          const start = performance.now();
          v = (await q<{ v: string }>(sql, args))[0]!.v;
          ms.push(performance.now() - start);
        }
        return { ms: Math.round(ms.sort((a, b) => a - b)[times >> 1]!), v };
      });
      const rows = (fn: string, customer: string | null) => timed(`SELECT count(*)||' '||md5(string_agg(r::text,',' ORDER BY r.document_id)) AS v FROM app.${fn}($1,'in',$2,NULL,$3) r`, [c.co.companyId, customer, ON]);
      const [was, is] = [await rows('open_rows_for_1621', null), await rows('_document_open_rows_for', null)];
      const [wasOne, isOne] = [await rows('open_rows_for_1621', c.p.customer), await rows('_document_open_rows_for', c.p.customer)];
      const credit = (fn: string) => timed(`SELECT r::text AS v FROM app.${fn}(ARRAY[$1::uuid],NULL) r`, [c.p.customer]);
      const [wasCredit, isCredit] = [await credit('credit_rows_1621'), await credit('_credit_rows')];
      const exposure = await timed('SELECT exposure_centimes::text AS v FROM app.customer_exposure($1)', [c.p.customer], 12);
      const [version] = await t.asAdmin((q) => q<{ v: string }>("SELECT current_setting('server_version') AS v"));
      process.stdout.write(`PostgreSQL ${version!.v}, ${n} cheques: open documents ${was.ms} -> ${is.ms} ms, of one customer ${wasOne.ms} -> ${isOne.ms} ms, credit in use ${wasCredit.ms} -> ${isCredit.ms} ms (asked by a person: ${exposure.ms} ms)\n`);
      expect(is.v.startsWith(`${n} `)).toBe(true);
      expect([is.v, isOne.v, isCredit.v]).toEqual([was.v, wasOne.v, wasCredit.v]);
      // generous: a busy machine may double a figure, a plan that goes row by row multiplies it
      expect(is.ms).toBeLessThan(was.ms * 2 + 50);
      expect(isOne.ms).toBeLessThan(wasOne.ms * 2 + 50);
      expect(isCredit.ms).toBeLessThan(wasCredit.ms * 2 + 50);
      expect(is.ms).toBeLessThan(200 + n / 5);
      expect(exposure.ms).toBeLessThan(400 + n / 2.5);
    } finally {
      await t.db.close();
    }
  }, 300_000);
});
