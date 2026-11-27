// Wholesale G1 (0088) + G2 (0089): the contract side. Op names, shop flags, bounded inputs.
import { describe, expect, it } from 'vitest';
import {
  ALL_OPS,
  DB_CODES,
  WHOLESALE_OPS,
  discountLimitsSet,
  itemsFindByCode,
  itemsNames,
  itemsPick,
  itemsSave,
  pricesForLine,
  priceListRulesSave,
  quotesCreate,
} from '../src/index.js';

const ID = '7d1b2c3e-0000-4000-8000-000000000001';

describe('wholesale contract', () => {
  it('20 ops, all in ALL_OPS; only discount_limits.set is step-up (Ali 2026-11-21: price edits are routine); only the G1 reads (and the W3-C picker reads) are for the shop phone', () => {
    expect(WHOLESALE_OPS.length).toBe(20);
    for (const o of WHOLESALE_OPS) {
      expect(ALL_OPS).toContain(o);
    }
    expect(WHOLESALE_OPS.filter((o) => o.stepUp).map((o) => o.name).sort()).toEqual(['discount_limits.set']);
    expect(WHOLESALE_OPS.filter((o) => o.shop).map((o) => o.name).sort()).toEqual(
      ['barcodes.list', 'items.find_by_code', 'items.names', 'items.packaging', 'items.pick', 'packagings.list'].sort(),
    );
    expect(new Set(ALL_OPS.map((o) => o.name)).size).toBe(ALL_OPS.length);
    expect(DB_CODES).toContain('discount_over_limit');
    expect(DB_CODES).toContain('duplicate_rule');
  });

  it('W3-C items.pick: text up to 100 characters (empty = the first items), limit 1..50 (20 by default); items.names 1..200 ids', () => {
    expect(itemsPick.input.parse({})).toEqual({ text: '', limit: 20 });
    expect(itemsPick.input.parse({ text: '  tige  ', limit: 5 })).toEqual({ text: 'tige', limit: 5 });
    expect(itemsPick.input.safeParse({ text: 'x'.repeat(101) }).success).toBe(false);
    expect(itemsPick.input.safeParse({ limit: 51 }).success).toBe(false);
    expect(itemsPick.input.safeParse({ limit: 0 }).success).toBe(false);
    expect(itemsNames.input.safeParse({ ids: [] }).success).toBe(false);
    expect(itemsNames.input.safeParse({ ids: Array.from({ length: 201 }, () => ID) }).success).toBe(false);
    expect(itemsNames.input.safeParse({ ids: [ID] }).success).toBe(true);
  });

  it('items.save: packagings and barcodes bounded; a scanner code is printable ASCII without space', () => {
    expect(
      itemsSave.input.parse({ id: ID, weightGrams: 25000, packagings: [{ unitId: ID, factorToBase: 12, label: 'Carton de 12' }], barcodes: [{ code: '6111000000017' }] }),
    ).toMatchObject({ weightGrams: 25000 });
    expect(itemsSave.input.safeParse({ id: ID, packagings: [{ unitId: ID, factorToBase: 0 }] }).success).toBe(false);
    expect(itemsSave.input.safeParse({ id: ID, barcodes: [{ code: 'a b' }] }).success).toBe(false);
    expect(itemsSave.input.safeParse({ id: ID, weightGrams: -1 }).success).toBe(false);
    expect(itemsFindByCode.input.safeParse({ code: 'x'.repeat(65) }).success).toBe(false);
  });

  it('quote lines take listPrice / discount / rule; discount 0..10000', () => {
    const line = { itemId: ID, qty: 10, unitPriceCentimes: 10200, vatRateBp: 2000, listPriceCentimes: 12000, discountBp: 1500, priceRuleId: ID };
    expect(quotesCreate.input.parse({ customerId: ID, lines: [line] }).lines[0]).toMatchObject({ discountBp: 1500 });
    expect(quotesCreate.input.safeParse({ customerId: ID, lines: [{ ...line, discountBp: 10001 }] }).success).toBe(false);
  });

  it('prices.for_line defaults; a rule takes a fixed price or a discount; discount_limits.set needs exactly one target', () => {
    expect(pricesForLine.input.parse({ customerId: null, lines: [{ itemId: ID, qty: 1 }] })).toEqual({
      customerId: null,
      date: null,
      lines: [{ itemId: ID, unitId: null, qty: 1 }],
    });
    expect(pricesForLine.input.safeParse({ customerId: null, lines: [] }).success).toBe(false);
    expect(priceListRulesSave.input.safeParse({ priceListId: ID, discountBp: 20000 }).success).toBe(false);
    expect(discountLimitsSet.input.safeParse({ roleId: ID, maxDiscountBp: 500 }).success).toBe(true);
    expect(discountLimitsSet.input.safeParse({ roleId: ID, userId: ID, maxDiscountBp: 500 }).success).toBe(false);
    expect(discountLimitsSet.input.safeParse({ maxDiscountBp: 500 }).success).toBe(false);
  });
});
