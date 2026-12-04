// Chantiers (0079): the contract side. 21 ops; only the three
// request reads / draft are meant for a site phone; the stock moves ask for a PIN; inputs refuse extra keys and a site kind on locations.save.
import { describe, expect, it } from 'vitest';
import {
  ALL_OPS,
  chantiersCostsByLot,
  chantiersCreate,
  chantiersUpdate,
  DEFAULT_SITE_LOTS,
  DRIVE_SYSTEM_KEYS,
  LocationKind,
  locationsSave,
  projectLotsSave,
  siteRequestsDecide,
  siteRequestsDraft,
  SITES_OPS,
  siteStockCount,
} from '../src/index.js';

const ID = '7d1b2c3e-0000-4000-8000-000000000001';

describe('chantiers contract', () => {
  it('21 ops in ALL_OPS; shop: site_requests list / get / draft only; step-up: transfer, use, count, cancel direct receipt', () => {
    expect(SITES_OPS.length).toBe(21);
    for (const o of SITES_OPS) {
      expect(ALL_OPS).toContain(o);
      expect(o.name).toMatch(/^(chantiers|project_lots|site_requests|site_stock)\.[a-z_]+$/);
    }
    expect(SITES_OPS.filter((o) => o.shop).map((o) => o.name).sort()).toEqual(['site_requests.draft', 'site_requests.get', 'site_requests.list']);
    // PIN reduction 2026-12-04: daily site work asks no PIN; a site count above 5 000 DH asks it in the database
    expect(SITES_OPS.filter((o) => o.stepUp).map((o) => o.name).sort()).toEqual([
      'site_stock.cancel_direct_receipt',
    ]);
    expect(SITES_OPS.filter((o) => o.pinGate).map((o) => [o.name, o.pinGate])).toEqual([['site_stock.count', 'amount']]);
  });

  it('create: defaults (direct store, the nine lots), extra keys refused', () => {
    expect(chantiersCreate.input.parse({ clientEventId: ID, name: 'Villa' })).toEqual({
      clientEventId: ID,
      projectId: null,
      name: 'Villa',
      photoPath: null,
      details: {},
      siteMode: 'direct',
      lots: [...DEFAULT_SITE_LOTS],
    });
    expect(DEFAULT_SITE_LOTS).toHaveLength(9);
    expect(chantiersCreate.input.safeParse({ clientEventId: ID, name: 'Villa', price: 1 }).success).toBe(false);
    expect(chantiersCreate.input.safeParse({ clientEventId: ID, name: 'Villa', details: { siteMode: 'suivi' } }).success).toBe(false);
    expect(chantiersUpdate.input.safeParse({ projectId: ID, fields: { siteMode: 'suivi', archived: true } }).success).toBe(true);
  });

  it('lots: plannedAmountCentimes absent stays absent (no costs.view needed), present may be null', () => {
    expect(projectLotsSave.input.parse({ projectId: ID, name: 'GO' })).toEqual({ projectId: ID, id: null, name: 'GO' });
    expect(projectLotsSave.input.parse({ projectId: ID, id: ID, plannedAmountCentimes: null })).toMatchObject({ plannedAmountCentimes: null });
  });

  it('lot costs are a human read with signed amounts and optional planned amounts per lot', () => {
    expect(chantiersCostsByLot.name).toBe('chantiers.costs_by_lot');
    expect(chantiersCostsByLot.shop).toBeFalsy();
    expect(chantiersCostsByLot.stepUp).toBeFalsy();
    expect(chantiersCostsByLot.input.parse({ projectId: ID })).toEqual({ projectId: ID });
    expect(chantiersCostsByLot.input.safeParse({ projectId: ID, includeHidden: true }).success).toBe(false);
    const output = {
      lots: [{ lotId: ID, name: 'Gros œuvre', plannedAmountCentimes: null, actualCentimes: -1 }],
      unassignedCentimes: -2,
      totalCentimes: -3,
    };
    expect(chantiersCostsByLot.output.parse(output)).toEqual(output);
    expect(chantiersCostsByLot.output.safeParse({ ...output, financialBp: 20 }).success).toBe(false);
  });

  it('requests: 1..100 lines; decide = refuse with a reason; count: 0 allowed, negative refused', () => {
    expect(siteRequestsDraft.input.safeParse({ clientEventId: ID, projectId: ID, lines: [] }).success).toBe(false);
    expect(siteRequestsDraft.input.parse({ clientEventId: ID, projectId: ID, lines: [{ text: 'Ciment', qty: 2 }] }).lines[0]).toEqual({
      itemId: null,
      text: 'Ciment',
      photoPath: null,
      qty: 2,
      unitId: null,
    });
    expect(siteRequestsDecide.input.safeParse({ requestId: ID, decision: 'accept', note: 'x' }).success).toBe(false);
    expect(siteRequestsDecide.input.safeParse({ requestId: ID, decision: 'refuse', note: ' ' }).success).toBe(false);
    expect(siteStockCount.input.safeParse({ clientEventId: ID, projectId: ID, itemId: ID, countedQtyBase: 0 }).success).toBe(true);
    expect(siteStockCount.input.safeParse({ clientEventId: ID, projectId: ID, itemId: ID, countedQtyBase: -1 }).success).toBe(false);
  });

  it("location kind 'site' is read, never saved; Drive system key 'chantiers'", () => {
    expect(LocationKind.options).toContain('site');
    expect(locationsSave.input.safeParse({ kind: 'site', name: 'X' }).success).toBe(false);
    expect(DRIVE_SYSTEM_KEYS).toContain('chantiers');
  });
});
