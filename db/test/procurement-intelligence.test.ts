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
        q("SELECT app.post_stock_movement_once(NULL, $1,$2,NULL,'receipt',10,$3,'test',NULL,NULL,$4::timestamptz,0)", [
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
  it('rejects malformed award dates and lots before saving or reserving the event', async () => {
    const pub = { key: { ref_consultation: '9002', org_acronyme: 'essai' }, lot: '1', award_date: '2024-02-29', pv_sha256: 'c'.repeat(64) };
    const event = randomUUID();
    const save = (body: object) => t.asUser(a.as('owner'), (q) =>
      q<{ receipt: { persistence: string } }>('SELECT app.procurement_record_pv($1,$2) AS receipt', [event, JSON.stringify(body)]));
    for (const fields of [
      { lot: undefined }, { lot: '0' }, { lot: '1.5' }, { lot: '9999999999' },
      { award_date: null }, { award_date: '2026-02-29' }, { award_date: 'infinity' }, { award_date: '01/03/2026' },
    ]) {
      await expect(save({ ...pub, ...fields })).rejects.toThrow('invalid_event');
    }
    expect((await save(pub))[0]?.receipt.persistence).toBe('CREATED');
  });
  it('links a normalized portal identity to the most recently read notice, breaking ties by ID', async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID()].sort();
    for (const [index, org] of ['Essai', 'ESSAI', 'essai'].entries()) {
      await t.asAdmin((q) => q(`INSERT INTO public.tender_notices(id,portal_ref,portal_org,official_url,parse_status,read_at)
        VALUES ($1,'9003',$2,$3,'illisible',$4)`, [ids[index], org,
        'https://www.marchespublics.gov.ma/?refConsultation=9003&orgAcronyme=' + org,
        index === 0 ? '2026-01-01' : '2026-02-01']));
    }
    const pub = { key: { ref_consultation: '9003', org_acronyme: 'essai' }, lot: '1', award_date: '2026-03-01', pv_sha256: 'd'.repeat(64) };
    const [row] = await t.asUser(a.as('owner'), (q) =>
      q<{ id: string }>("SELECT app.procurement_record_pv($1,$2)->>'id' AS id", [randomUUID(), JSON.stringify(pub)]));
    const [saved] = await t.asAdmin((q) => q<{ notice_id: string }>('SELECT notice_id FROM public.tender_pv_revisions WHERE id=$1', [row!.id]));
    expect(saved?.notice_id).toBe(ids[1]);
  });
});
describe('UBL reads native invoice evidence', () => {
  it('projects legacy zero-rate notes verbatim and leaves an unrecorded article empty', async () => {
    const id = await createInvoice(t, a.as('office'), a.p.customer, [
      serviceLine(10000, 'Formation', { vat_rate_bp: 0, vat_exemption_note: 'Attestation sur la facture originale' }),
      serviceLine(5000, 'Livraison', { vat_rate_bp: 0 }),
    ]);
    const [source] = await t.asUser(a.as('office'), (q) =>
      q<{ doc: { lines: object[] } }>('SELECT app.invoice_ubl_source($1) AS doc', [id]));
    expect(source?.doc.lines).toMatchObject([
      { vatRateBp: 0, vatExemptionCode: null, vatExemptionNote: 'Attestation sur la facture originale' },
      { vatRateBp: 0, vatExemptionCode: null, vatExemptionNote: null },
    ]);
  });
  it('freezes the approved article and reference on the sale and its linked credit', async () => {
    const sale = await createInvoice(t, a.as('office'), a.p.customer, [serviceLine(10000, 'Formation', { vat_rate_bp: 0 })]);
    const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id FROM invoice_lines WHERE invoice_id=$1',[sale])))[0]!.id;
    const update = (reference: string) => t.asUser(a.as('office'), (q) => q("SELECT app.update_invoice_draft($1,'{}',NULL,$2)",
      [sale,JSON.stringify([{line_id:line,article:'91',reference}])]));
    await expect(approveInvoiceText(t,a,sale)).rejects.toThrow('vat_exemption_required');
    await update('Attestation A');
    await approveInvoiceText(t,a,sale);
    await update('Attestation B');
    await expect(postInvoice(t,a.as('owner'),sale)).rejects.toThrow('check_required');
    await approveInvoiceText(t,a,sale);
    const checked = await t.asAdmin((q) => q<{ evidence: string }>(
      "SELECT snapshot #>> '{lines,0,vat_exemption_reference}' evidence FROM text_checks WHERE subject_id=$1 AND status='approved' ORDER BY subject_rev DESC LIMIT 1",[sale]));
    expect(checked[0]?.evidence).toBe('Attestation B');
    await postInvoice(t,a.as('owner'),sale);
    await expect(update('Later')).rejects.toThrow('already_decided');
    const [credit] = await t.asUser(a.as('office'), (q) => q<{ id: string }>('SELECT app.create_credit_note($1,$2,NULL) AS id',
      [sale, JSON.stringify([{invoice_line_id:line,qty:1}])]));
    for (const id of [sale,credit!.id]) {
      const [snapshot] = await t.asUser(a.as('office'), (q) => q<{ doc: { lines: object[] } }>('SELECT app.invoice_ubl_source($1) doc',[id]));
      expect(snapshot?.doc.lines[0]).toMatchObject({vatRateBp:0,vatExemptionCode:'CGI-91',vatExemptionNote:'Attestation B'});
    }
  });
  it('reads the issued taxable line without adding exemption evidence', async () => {
    const id = await createInvoice(t, a.as('office'), a.p.customer, [serviceLine(10000, 'Formation')]);
    await approveInvoiceText(t, a, id);
    await postInvoice(t, a.as('owner'), id);
    const snapshot = await t.asUser(a.as('office'), (q) =>
      q<{ v: { lines: unknown[] } }>('SELECT app.invoice_ubl_source($1) AS v', [id]),
    );
    expect(snapshot[0]?.v.lines[0]).toMatchObject({ vatExemptionCode: null, vatExemptionNote: null });
  });
});
