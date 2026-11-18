// Chantiers (0079): the contract side. 20 ops (0104: site_stock.cancel_direct_receipt); the three
// request reads / draft and chantiers.list (0104) are meant for a site phone; the stock moves ask for a PIN; inputs refuse extra keys and a site kind on locations.save.
import { describe, expect, it } from 'vitest';
import {
  ALL_OPS,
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
  it('20 ops in ALL_OPS; shop: site_requests list / get / draft and chantiers.list; step-up: transfer, use, count, cancel direct receipt', () => {
    expect(SITES_OPS.length).toBe(20);
    for (const o of SITES_OPS) {
      expect(ALL_OPS).toContain(o);
      expect(o.name).toMatch(/^(chantiers|project_lots|site_requests|site_stock)\.[a-z_]+$/);
    }
    expect(SITES_OPS.filter((o) => o.shop).map((o) => o.name).sort()).toEqual(['chantiers.list', 'site_requests.draft', 'site_requests.get', 'site_requests.list']);
    expect(SITES_OPS.filter((o) => o.stepUp).map((o) => o.name).sort()).toEqual([
      'site_requests.to_transfer',
      'site_stock.cancel_direct_receipt',
      'site_stock.count',
      'site_stock.use',
    ]);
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
