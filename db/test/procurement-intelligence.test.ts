import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import {
  approveInvoiceText,
  createInvoice,
  postInvoice,
  seedInvoicing,
  serviceLine,
  type InvoicingCo,
} from './fixtures/invoicing.js';

let t: TestDb;
let a: InvoicingCo, b: InvoicingCo;
beforeAll(async () => {
  t = await createTestDb();
  a = await seedInvoicing(t, 'Procurement A');
  b = await seedInvoicing(t, 'Procurement B');
});
afterAll(async () => {
  await t?.db.close();
});

describe('company-scoped intelligence projections', () => {
  it('reads book value at the Casablanca cutoff and denies the reader any write', async () => {
    const item = a.cat.wood;
    await t.asAdmin((q) => q("UPDATE companies SET cost_basis='ht' WHERE id=$1", [a.co.companyId]));
    await t.asAdmin((q) => q("INSERT INTO products(company_id, name, photo_path, stock_item_id) VALUES ($1,'Bois menuiserie calibré','fixture/bois.jpg',$2)", [a.co.companyId, item]));
    for (const [day, cents] of [
      ['2026-03-01', 12345],
      ['2026-03-04', 54321],
    ] as const) {
      await t.asUser(a.as('owner'), (q) =>
        q("SELECT app.post_stock_movement($1,$2,NULL,'receipt',10,$3,'test',NULL,NULL,$4::timestamptz,0)", [
          item,
          a.cat.warehouse,
          cents,
          day + 'T12:00:00Z',
        ]),
      );
    }
    const rows = await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_procurement_reader');
      await q("SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true)", [
        a.co.companyId,
        a.co.userIds.owner,
      ]);
      return q<{ cost: string; designation: string }>('SELECT unit_cost_centimes::text AS cost, designation FROM app.procurement_catalog($1,$2)', [
        '2026-03-02',
        [item, b.cat.wood],
      ]);
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.designation).toContain('Bois menuiserie calibré');
    expect(Number(rows[0]!.cost)).toBe(1234.5);
    const rights = await t.asAdmin((q) =>
      q<{ ok: boolean }>(`SELECT NOT has_table_privilege('app_procurement_reader','public.stock_movements','INSERT')
      AND NOT has_function_privilege('app_procurement_reader','app.procurement_record_pv(uuid,jsonb)','EXECUTE') AS ok`),
    );
    expect(rights[0]?.ok).toBe(true);
  });
  it('replays each PV event once, versions corrections and keeps tenant training data private', async () => {
    const pub = {
      key: { ref_consultation: '9001', org_acronyme: 'essai' },
      lot: '1',
      award_date: '2026-03-01',
      pv_sha256: 'a'.repeat(64),
    };
    const save = (event: string, body: unknown) =>
      t.asUser(a.as('owner'), (q) =>
        q<{ r: { id: string; persistence: string } }>('SELECT app.procurement_record_pv($1,$2) r', [event, JSON.stringify(body)]),
      );
    const event = randomUUID();
    const first = (await save(event, pub))[0]!.r;
    expect(first.persistence).toBe('CREATED');
    expect((await save(event, pub))[0]!.r).toEqual({ ...first, persistence: 'UNCHANGED' });
    const changed = { ...pub, pv_sha256: 'b'.repeat(64) };
    await expect(save(event, changed)).rejects.toThrow('invalid_event');
    expect((await save(randomUUID(), changed))[0]!.r.persistence).toBe('UPDATED');
    for (const co of [a, b]) {
      const rows = await t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_procurement_reader');
        await q("SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true)", [
          co.co.companyId,
          co.co.userIds.owner,
        ]);
        return q<{ p: unknown }>("SELECT app.procurement_publications('2026-03-02') AS p");
      });
      expect(rows.map((x) => x.p)).toEqual(co === a ? [changed] : []);
    }
  });
});
describe('Art. 145 sales documents', () => {
  it('allows drafting an exempt line, enforces both fields on confirmation, and freezes them in the export', async () => {
    const id = await createInvoice(t, a.as('office'), a.p.customer, [serviceLine(10000, 'Formation', { vat_rate_bp: 0 })]);
    await approveInvoiceText(t, a, id);
    await expect(postInvoice(t, a.as('owner'), id)).rejects.toThrow('vat_exemption_required');
    const [line] = await t.asAdmin((q) => q<{ id: string }>('SELECT id FROM public.invoice_lines WHERE invoice_id=$1', [id]));
    const set = (reason: string | null) =>
      t.asUser(a.as('office'), (q) =>
        q("SELECT app.update_invoice_exemptions($1,'{}',NULL,$2)", [
          id,
          JSON.stringify([{ lineId: line!.id, code: 'CGI-91', reason }]),
        ]),
      );
    await set(null);
    await approveInvoiceText(t, a, id);
    await expect(postInvoice(t, a.as('owner'), id)).rejects.toThrow('vat_exemption_required');
    await set('Article 91 CGI');
    await approveInvoiceText(t, a, id);
    await postInvoice(t, a.as('owner'), id);
    const snapshot = await t.asUser(a.as('office'), (q) =>
      q<{ v: { lines: unknown[] } }>('SELECT app.invoice_ubl_source($1) AS v', [id]),
    );
    expect(snapshot[0]?.v.lines[0]).toMatchObject({
      vatRateBp: 0,
      vatExemptionCode: 'CGI-91',
      vatExemptionNote: 'Article 91 CGI',
    });
    await expect(set('Revised')).rejects.toThrow('already_decided');
  });
});
