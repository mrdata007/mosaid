// 0088 (wholesale G1): packagings = the item's unit conversions with a label and sale / purchase flags,
// barcodes per item and per packaging, weight, app.find_item_by_code. All written through app.save_item
// (catalog.edit). Test values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let c: InvoicingCo;
let other: InvoicingCo;

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Grossiste G1');
  other = await seedInvoicing(t, 'Grossiste Voisin');
});
afterAll(async () => {
  await t.db.close();
});

async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(who, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const saveItem = (p: object, who: UserCtx = c.as('owner')) => val<string>(who, 'SELECT app.save_item($1::jsonb)::text AS v', [JSON.stringify(p)]);
const conversions = (item: string) =>
  t.asAdmin((q) =>
    q<{ unit_id: string; factor: string; label: string | null; for_sale: boolean; for_purchase: boolean }>(
      `SELECT unit_id::text, factor_to_base::text AS factor, label, for_sale, for_purchase
         FROM item_unit_conversions WHERE item_id = $1 ORDER BY factor_to_base`,
      [item],
    ),
  );
const barcodes = (item: string) =>
  t.asAdmin((q) => q<{ code: string; unit_id: string | null }>('SELECT code, unit_id::text FROM item_barcodes WHERE item_id = $1 ORDER BY code', [item]));
const find = (code: string, who: UserCtx = c.as('owner')) =>
  t.asUser(who, (q) => q<{ item_id: string; unit_id: string; factor: string }>(
    'SELECT item_id::text, unit_id::text, factor_to_base::numeric(18,6)::text AS factor FROM app.find_item_by_code($1)',
    [code],
  ));

describe('packagings (item_unit_conversions through save_item)', () => {
  it('adds a carton of 12 with its label and flags; read back; a second save changes the label only', async () => {
    const id = await saveItem({
      name: 'Carreau 60x60',
      base_unit_id: c.cat.piece,
      packagings: [{ unit_id: c.cat.box, factor_to_base: 12, label: 'Carton de 12', for_purchase: false }],
    });
    expect(await conversions(id)).toEqual([{ unit_id: c.cat.box, factor: '12.000000', label: 'Carton de 12', for_sale: true, for_purchase: false }]);
    await saveItem({ id, packagings: [{ unit_id: c.cat.box, factor_to_base: 12, label: 'Carton' }] });
    expect(await conversions(id)).toEqual([{ unit_id: c.cat.box, factor: '12.000000', label: 'Carton', for_sale: true, for_purchase: false }]);
    // an empty list removes it
    await saveItem({ id, packagings: [] });
    expect(await conversions(id)).toEqual([]);
  });

  it('refuses the base unit, a unit twice, a factor <= 0, a bad flag (invalid_event); another company unit (not_found)', async () => {
    const id = await saveItem({ name: 'Plinthe', base_unit_id: c.cat.piece });
    const bad = [
      [{ unit_id: c.cat.piece, factor_to_base: 2 }],
      [{ unit_id: c.cat.box, factor_to_base: 2 }, { unit_id: c.cat.box, factor_to_base: 3 }],
      [{ unit_id: c.cat.box, factor_to_base: 0 }],
      [{ unit_id: c.cat.box, factor_to_base: -1 }],
      [{ unit_id: c.cat.box, factor_to_base: 2, for_sale: 'yes' }],
      [{ unit_id: c.cat.box, factor_to_base: 2, extra: 1 }],
    ];
    for (const p of bad) await expect(saveItem({ id, packagings: p }), JSON.stringify(p)).rejects.toThrow('invalid_event');
    await expect(saveItem({ id, packagings: [{ unit_id: other.cat.box, factor_to_base: 2 }] })).rejects.toThrow('not_found');
    expect(await conversions(id)).toEqual([]);
  });

  it('a unit used by a document line: factor change or removal -> document_linked; label / flags still change', async () => {
    const id = await saveItem({ name: 'Colle', base_unit_id: c.cat.piece, packagings: [{ unit_id: c.cat.box, factor_to_base: 10 }] });
    await val(c.as('owner'), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [
      c.p.customer,
      JSON.stringify([{ item_id: id, unit_id: c.cat.box, qty: 1, unit_price_centimes: 100, vat_rate_bp: 2000 }]),
    ]);
    await expect(saveItem({ id, packagings: [{ unit_id: c.cat.box, factor_to_base: 12 }] })).rejects.toThrow('document_linked');
    await expect(saveItem({ id, packagings: [] })).rejects.toThrow('document_linked');
    await saveItem({ id, packagings: [{ unit_id: c.cat.box, factor_to_base: 10, label: 'Seau de 10', for_sale: false }] });
    expect(await conversions(id)).toEqual([{ unit_id: c.cat.box, factor: '10.000000', label: 'Seau de 10', for_sale: false, for_purchase: true }]);
  });

  it('weight_grams: set, cleared with null, negative -> invalid_event', async () => {
    const id = await saveItem({ name: 'Sac ciment', base_unit_id: c.cat.piece, weight_grams: 25000 });
    const w = async () => (await t.asAdmin((q) => q<{ w: number | null }>('SELECT weight_grams AS w FROM items WHERE id = $1', [id])))[0]!.w;
    expect(await w()).toBe(25000);
    await saveItem({ id, weight_grams: null });
    expect(await w()).toBeNull();
    await expect(saveItem({ id, weight_grams: -1 })).rejects.toThrow('invalid_event');
    await expect(saveItem({ id, weight_grams: 1.5 })).rejects.toThrow('invalid_event');
  });

  it('conversions are audited (insert / update / delete)', async () => {
    const id = await saveItem({ name: 'Joint', base_unit_id: c.cat.piece, packagings: [{ unit_id: c.cat.box, factor_to_base: 6 }] });
    await saveItem({ id, packagings: [{ unit_id: c.cat.box, factor_to_base: 6, label: 'Pack de 6' }] });
    await saveItem({ id, packagings: [] });
    const rows = await t.asAdmin((q) =>
      q<{ action: string }>(`SELECT action FROM audit_log WHERE table_name = 'item_unit_conversions' AND row_id LIKE $1 ORDER BY id`, [`${id}:%`]),
    );
    expect(rows.map((r) => r.action)).toEqual(['insert', 'update', 'delete']);
  });
});

describe('barcodes', () => {
  let item = '';
  beforeAll(async () => {
    item = await saveItem({
      name: 'Carreau 30x30',
      base_unit_id: c.cat.piece,
      packagings: [{ unit_id: c.cat.box, factor_to_base: 12 }],
      barcodes: [{ code: '6111000000017' }, { code: 'ZZTEST0012', unit_id: c.cat.box }],
    });
  });

  it('saved per unit; the base unit sent explicitly is stored as null; lookup gives item, unit and factor', async () => {
    expect(await barcodes(item)).toEqual([
      { code: '6111000000017', unit_id: null },
      { code: 'ZZTEST0012', unit_id: c.cat.box },
    ]);
    expect(await find('6111000000017')).toEqual([{ item_id: item, unit_id: c.cat.piece, factor: '1.000000' }]);
    expect(await find(' ZZTEST0012 ')).toEqual([{ item_id: item, unit_id: c.cat.box, factor: '12.000000' }]);
    // every member reads it (the worker / shop role too)
    expect(await find('ZZTEST0012', c.as('worker'))).toHaveLength(1);
    const again = await saveItem({ name: 'Carreau 40x40', base_unit_id: c.cat.piece, barcodes: [{ code: 'BASE-1', unit_id: c.cat.piece }] });
    expect(await barcodes(again)).toEqual([{ code: 'BASE-1', unit_id: null }]);
  });

  it('unknown code, another company code, an archived item -> not_found', async () => {
    await expect(find('NOPE')).rejects.toThrow('not_found');
    const gone = await saveItem({ name: 'Ancien', base_unit_id: c.cat.piece, barcodes: [{ code: 'OLD-1' }] });
    expect(await find('OLD-1')).toHaveLength(1);
    await saveItem({ id: gone, active: false });
    await expect(find('OLD-1')).rejects.toThrow('not_found');
    await expect(find('ZZTEST0012', other.as('owner'))).rejects.toThrow('not_found');
  });

  it('a code of another item -> code_taken; a bad code / twice in the list -> invalid_event; a unit not packaged -> no_conversion', async () => {
    const id = await saveItem({ name: 'Autre', base_unit_id: c.cat.piece });
    await expect(saveItem({ id, barcodes: [{ code: 'ZZTEST0012' }] })).rejects.toThrow('code_taken');
    for (const code of ['with space', '', 'x'.repeat(65), 'é']) {
      await expect(saveItem({ id, barcodes: [{ code }] }), code).rejects.toThrow('invalid_event');
    }
    await expect(saveItem({ id, barcodes: [{ code: 'A1' }, { code: 'A1' }] })).rejects.toThrow('invalid_event');
    await expect(saveItem({ id, barcodes: [{ code: 'A2', unit_id: c.cat.box }] })).rejects.toThrow('no_conversion');
    expect(await barcodes(id)).toEqual([]);
    // the same code in another company is fine
    const o = await saveItem({ name: 'Voisin', base_unit_id: other.cat.piece, barcodes: [{ code: 'ZZTEST0012' }] }, other.as('owner'));
    expect(await barcodes(o)).toEqual([{ code: 'ZZTEST0012', unit_id: null }]);
  });

  it('the list replaces: a code left out goes, a code moved to another unit moves; removing the packaging removes its codes', async () => {
    await saveItem({ id: item, barcodes: [{ code: 'ZZTEST0012' }, { code: 'NEW-CARTON', unit_id: c.cat.box }] });
    expect(await barcodes(item)).toEqual([
      { code: 'NEW-CARTON', unit_id: c.cat.box },
      { code: 'ZZTEST0012', unit_id: null },
    ]);
    await saveItem({ id: item, packagings: [] });
    expect(await barcodes(item)).toEqual([{ code: 'ZZTEST0012', unit_id: null }]);
  });

  it('rights: catalog.edit (checker refused, nothing written); no direct write; audited', async () => {
    await expect(saveItem({ id: item, barcodes: [] }, c.as('checker'))).rejects.toThrow('forbidden_role');
    await expect(
      t.asUser(c.as('owner'), (q) => q(`INSERT INTO item_barcodes (company_id, item_id, code, created_by) VALUES ($1, $2, 'X', $3)`, [
        c.co.companyId,
        item,
        c.co.userIds.owner,
      ])),
    ).rejects.toThrow();
    expect(await barcodes(item)).toEqual([{ code: 'ZZTEST0012', unit_id: null }]);
    const n = await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'item_barcodes'`));
    expect(n[0]!.n).toBeGreaterThan(0);
  });

  it('another company cannot read our barcodes (RLS)', async () => {
    const n = await t.asUser(other.as('owner'), (q) => q<{ n: number }>('SELECT count(*)::int AS n FROM item_barcodes WHERE item_id = $1', [item]));
    expect(n[0]!.n).toBe(0);
  });
});

describe('meta', () => {
  it('_item_unit_in_use covers every public table holding both item_id and unit_id', async () => {
    const tables = await t.asAdmin((q) =>
      q<{ t: string }>(`
        SELECT c1.table_name AS t FROM information_schema.columns c1
          JOIN information_schema.columns c2 ON c2.table_schema = c1.table_schema AND c2.table_name = c1.table_name AND c2.column_name = 'unit_id'
         WHERE c1.table_schema = 'public' AND c1.column_name = 'item_id'
         ORDER BY 1`),
    );
    const body = (await t.asAdmin((q) => q<{ src: string }>(`SELECT prosrc AS src FROM pg_proc WHERE proname = '_item_unit_in_use'`)))[0]!.src;
    // delivery_return_lines (0168) copy the item and unit of the delivery note line they name (FK), and
    // delivery_note_lines is already in the body: the pair is in use whenever a return line exists.
    const ignored = new Set(['item_unit_conversions', 'item_barcodes', 'delivery_return_lines']);
    for (const { t: name } of tables) {
      if (ignored.has(name)) continue;
      expect(body, name).toContain(`public.${name} `);
    }
  });
});
