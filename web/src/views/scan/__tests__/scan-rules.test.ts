// Camera scan rules (views/scan): the same code held in view counts once, the camera's refusals in words, a
// scan into a document's lines (+1 in the code's unit, + factor on a base-unit line, a new base-unit line), the
// count sheet's line choice, the delivery picking check, the code lookup and "Associer à un article". Fictitious data.
import { itemsFindByCode, itemsPackaging, itemsSave } from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { failure, fixture, fixtureTransport } from '../../../api/transport';
import { addedInUnit, countScan, pickScan, scanIntoBaseLines, scanIntoUnitLines } from '../lines';
import { linkCode, lookupCode, qtyText, type ScanHit } from '../resolve';
import { cameraErrorStatus, CodeDebounce, SAME_CODE_MS } from '../useBarcodeScan';

const ITEM = '00000000-0000-4000-8061-000000000001';
const OTHER = '00000000-0000-4000-8061-000000000002';
const PIECE = '00000000-0000-4000-8062-000000000001';
const CARTON = '00000000-0000-4000-8062-000000000009';
const PACK = '00000000-0000-4000-8062-000000000008';

const hit = (o: Partial<ScanHit> = {}): ScanHit => ({
  code: '6111000000017', itemId: ITEM, itemCode: 'IT-0101', itemName: 'Carreau 60x60 gris', unitId: PIECE, unitCode: 'Unité', factor: 1,
  baseUnitId: PIECE, baseUnitCode: 'Unité', factors: { [PIECE]: 1, [CARTON]: 12, [PACK]: 6 }, ...o,
});
const carton = hit({ code: '6111000000024', unitId: CARTON, unitCode: 'Carton', factor: 12 });

type Line = { key: string; item: { value: string; label: string } | null; qty: string; unitId: string | null; batch?: string | null };
let n = 0;
const blank = (): Line => ({ key: `n${++n}`, item: null, qty: '', unitId: null, batch: null });
const lineOf = (item: string, qty: string, unitId: string | null = null, batch: string | null = null): Line => ({ key: `l${++n}`, item: { value: item, label: '' }, qty, unitId, batch });

describe('the same code in view counts once', () => {
  it('a code seen again within 1.5 s is the same scan; held still it stays one; away 1.5 s it counts again', () => {
    const d = new CodeDebounce();
    expect(d.accept('A', 0)).toBe(true);
    expect(d.accept('A', 500)).toBe(false);
    expect(d.accept('A', 1900)).toBe(false); // seen at 500: the window moved on
    expect(d.accept('A', 1900 + SAME_CODE_MS)).toBe(true);
    // another code is a new scan at once, and the first one too after it
    expect(d.accept('B', 3500)).toBe(true);
    expect(d.accept('A', 3600)).toBe(true);
    d.reset();
    expect(d.accept('A', 3700)).toBe(true);
  });

  it("the camera's refusals in words", () => {
    expect(cameraErrorStatus({ name: 'NotAllowedError' })).toBe('denied');
    expect(cameraErrorStatus({ name: 'SecurityError' })).toBe('denied');
    expect(cameraErrorStatus({ name: 'NotFoundError' })).toBe('nocamera');
    expect(cameraErrorStatus({ name: 'OverconstrainedError' })).toBe('nocamera');
    expect(cameraErrorStatus(new Error('x'))).toBe('error');
  });
});

describe('a scan on lines with a unit (receipt)', () => {
  it('+1 on the line in the code unit, + factor on a base-unit line, never a fraction of a packaging', () => {
    expect(addedInUnit(hit(), null, 1)).toBe(1);
    expect(addedInUnit(carton, null, 1)).toBe(12);
    expect(addedInUnit(carton, PIECE, 2)).toBe(24);
    expect(addedInUnit(carton, CARTON, 1)).toBe(1);
    expect(addedInUnit(hit(), CARTON, 1)).toBeNull();
    expect(addedInUnit(carton, PACK, 1)).toBeNull();
  });

  it('adds to the last line of the item that takes the unit; else fills the empty line; else a new base-unit line', () => {
    const lines = [lineOf(OTHER, '3'), lineOf(ITEM, '2'), blank()];
    const a = scanIntoUnitLines(lines, carton, 1, blank);
    expect(a.lines).toHaveLength(3);
    expect(a.lines[1]!.qty).toBe('14');
    expect(a.total).toBe(14);
    const b = scanIntoUnitLines([lineOf(ITEM, '1', CARTON)], carton, 1, blank);
    expect(b.lines[0]!.qty).toBe('2');
    expect(b.unitId).toBe(CARTON);
    // a piece on a carton line: a new line in pieces, not 1/12 carton
    const c = scanIntoUnitLines([lineOf(ITEM, '1', CARTON)], hit(), 1, blank);
    expect(c.lines).toHaveLength(2);
    expect(c.lines[1]).toMatchObject({ item: { value: ITEM }, qty: '1', unitId: null });
    // the empty line of a new document is filled first
    const d = scanIntoUnitLines([blank()], carton, 2, blank);
    expect(d.lines).toHaveLength(1);
    expect(d.lines[0]).toMatchObject({ item: { value: ITEM, label: 'Carreau 60x60 gris' }, qty: '24', unitId: null });
  });
});

describe('a scan on base-unit lines (transfer)', () => {
  it('+ factor, the screen rule on a changed quantity (lot dropped), a new line otherwise', () => {
    const drop = (l: Line) => ({ ...l, batch: null });
    const a = scanIntoBaseLines([lineOf(ITEM, '1,5', null, 'LOT-1')], carton, 1, blank, drop);
    expect(a.lines[0]).toMatchObject({ qty: '13,5', batch: null });
    const b = scanIntoBaseLines([lineOf(OTHER, '1')], hit(), 1, blank, drop);
    expect(b.lines).toHaveLength(2);
    expect(b.lines[1]).toMatchObject({ item: { value: ITEM }, qty: '1' });
  });
});

describe('a scan on a count sheet', () => {
  const l = (id: string, item: string, counted: string | null) => ({ id, itemId: item, countedQtyBase: counted });
  it('+1 (an uncounted line starts at 0), + factor for a packaging, several lots -> choose, absent -> missing', () => {
    expect(countScan([l('a', ITEM, null)], hit(), 1)).toEqual({ kind: 'add', lineId: 'a', total: 1 });
    expect(countScan([l('a', ITEM, '4.000')], carton, 1)).toEqual({ kind: 'add', lineId: 'a', total: 16 });
    expect(countScan([l('a', ITEM, '4.000')], hit(), 2.5)).toEqual({ kind: 'add', lineId: 'a', total: 6.5 });
    expect(countScan([l('a', ITEM, null), l('b', ITEM, null)], hit(), 1)).toEqual({ kind: 'choose' });
    expect(countScan([l('a', OTHER, null)], hit(), 1)).toEqual({ kind: 'missing' });
  });
});

describe('a delivery picking check', () => {
  const lines = [
    { key: 'k1', itemId: ITEM, unitId: CARTON, qty: '2' },
    { key: 'k2', itemId: ITEM, unitId: PIECE, qty: '5' },
  ];
  it('ticks the open line in its own unit; over is still counted; not on the note -> null', () => {
    expect(pickScan(lines, {}, carton, 1)).toEqual({ key: 'k1', picked: 1, wanted: 2 });
    // the carton line is complete: the carton goes to the open piece line (12 pieces)
    expect(pickScan(lines, { k1: 2 }, carton, 1)).toEqual({ key: 'k2', picked: 12, wanted: 5 });
    // every line complete: the scan is still counted (over, said in red by the screen)
    expect(pickScan([lines[0]!], { k1: 2 }, carton, 1)).toEqual({ key: 'k1', picked: 3, wanted: 2 });
    expect(pickScan(lines, { k1: 2 }, hit(), 1)).toEqual({ key: 'k2', picked: 1, wanted: 5 });
    expect(pickScan(lines, {}, hit({ itemId: OTHER }), 1)).toBeNull();
    expect(pickScan([{ key: 'k3', itemId: ITEM, unitId: PACK, qty: '1' }], {}, carton, 1)).toBeNull();
  });
  it('quantities read as people write them', () => {
    expect(qtyText(13.5)).toBe('13,5');
    expect(qtyText(0.1 + 0.2)).toBe('0,3');
    expect(qtyText(12)).toBe('12');
  });
});

describe('looking a code up', () => {
  const found = { itemId: ITEM, itemCode: 'IT-0101', itemName: 'Carreau 60x60 gris', photoPath: 'placeholder:item', unitId: CARTON, unitCode: 'Carton', factorToBase: '12.000000' };
  const pack = {
    itemId: ITEM, baseUnitId: PIECE, baseUnitCode: 'Unité', weightGrams: null,
    packagings: [{ unitId: CARTON, unitCode: 'Carton', factorToBase: '12.000000', label: 'Carton de 12', forSale: true, forPurchase: true }],
    barcodes: [{ code: '6111000000024', unitId: CARTON }],
  };

  it('a packaging code gives its factor and the base unit; unknown -> unknown; a QR text -> notACode', async () => {
    const t = fixtureTransport([fixture(itemsFindByCode, found), fixture(itemsPackaging, pack)]);
    const client = createClient(t);
    const r = await lookupCode(client, ' 6111000000024 ');
    expect(r).toMatchObject({ kind: 'hit', hit: { code: '6111000000024', itemId: ITEM, unitId: CARTON, factor: 12, baseUnitId: PIECE, baseUnitCode: 'Unité' } });
    expect(r.kind === 'hit' && r.hit.factors).toEqual({ [PIECE]: 1, [CARTON]: 12 });
    expect(await lookupCode(client, 'https://exemple.ma/a b')).toEqual({ kind: 'notACode', code: 'https://exemple.ma/a b' });
    const u = createClient(fixtureTransport([failure(itemsFindByCode, 404, 'not_found')]));
    expect(await lookupCode(u, '4006381333931')).toEqual({ kind: 'unknown', code: '4006381333931' });
    const f = createClient(fixtureTransport([failure(itemsFindByCode, 500, 'internal')]));
    expect((await lookupCode(f, '4006381333931')).kind).toBe('failed');
  });

  it('Associer à un article: the item keeps its codes and gains the new one (items.save barcodes, the whole list)', async () => {
    const t = fixtureTransport([fixture(itemsPackaging, pack), fixture(itemsSave, { id: ITEM })]);
    await linkCode(createClient(t), ITEM, '4006381333931');
    const save = t.calls.find((c) => c.name === 'items.save');
    expect(save?.input).toEqual({ id: ITEM, barcodes: [{ code: '6111000000024', unitId: CARTON }, { code: '4006381333931', unitId: null }] });
    // a code the item already has: nothing to save
    const again = fixtureTransport([fixture(itemsPackaging, pack), fixture(itemsSave, { id: ITEM })]);
    await linkCode(createClient(again), ITEM, '6111000000024');
    expect(again.calls.some((c) => c.name === 'items.save')).toBe(false);
  });
});
