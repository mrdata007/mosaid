// Invented wholesale data for tests and Playwright (no company data): one item sold by the piece and by
// the carton of 10, its barcodes, one default price list "Revendeurs" with a rule "from 10 units: 10 %",
// a customer price, the discount limits. The server's price function is IMITATED here only so the screens
// can be driven (I-100: 3 cartons of 10 reach the "from 10 units" rule); the real one is the database's.
// quotes.create / update answer discount_over_limit as the API does (net under proposal x (1 - limit)).
import {
  barcodesList,
  customerPricesDelete,
  customerPricesList,
  customerPricesSave,
  customersSetPriceList,
  discountLimitsList,
  discountLimitsSet,
  itemsFindByCode,
  itemsPackaging,
  packagingsList,
  priceListRulesDelete,
  priceListRulesSave,
  priceListsArchive,
  priceListsGet,
  priceListsList,
  priceListsPreview,
  priceListsSave,
  pricesForLine,
  quotesCreate,
  quotesUpdate,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { fixture, type FixtureEntry } from '../../../api/transport';
import { DEMO_CUSTOMERS, DEMO_ITEMS, DEMO_UNITS } from '../fixtures';
import { netOf } from './pricing';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const CARTON = { id: uuid(802), code: 'Carton' };
export const TABLE = DEMO_ITEMS[0]!;
export const CHAISE = DEMO_ITEMS[1]!;
export const TABLE_CARTON_CODE = '6111000000017';
export const TABLE_UNIT_CODE = '6111000000024';
/** Sale price per base unit (HT). */
export const SALE_PRICES: Record<string, number> = { [TABLE.id]: 10000, [CHAISE.id]: 6500 };
export const LIST_ID = uuid(3100);
export const RULE_ID = uuid(3200);
export const VENTES_ROLE = uuid(3300);
export const ADMIN_ROLE = uuid(3301);

type Rule = NonNullable<OpOutput<typeof priceListsGet>>['rules'][number];
type List = OpOutput<typeof priceListsList>[number];
type CustomerPrice = { id: string; customerId: string; itemId: string; unitId: string | null; priceCentimes: number; validTo: string | null };
type QuoteIn = OpInput<typeof quotesCreate>['lines'][number];

export interface WholesaleOptions {
  /** The caller's own limit (bp; 10000 = owner). Default: the ventes role's. */
  ownLimitBp?: number;
  companyPricesIncludeVat?: boolean;
}

export function wholesaleServer(delegate: { create: FixtureEntry; update: FixtureEntry }, opts: WholesaleOptions = {}) {
  const packagings = [{ unitId: CARTON.id, unitCode: CARTON.code, factorToBase: '10.000000', label: 'Carton de 10', forSale: true, forPurchase: true }];
  const barcodes = [
    { code: TABLE_CARTON_CODE, unitId: CARTON.id as string | null },
    { code: TABLE_UNIT_CODE, unitId: null as string | null },
  ];
  let weight: number | null = 12000;
  const lists: List[] = [
    { id: LIST_ID, name: 'Revendeurs', active: true, isDefault: true, pricesIncludeVat: false, validFrom: null, validTo: null, ruleCount: 1 },
    { id: uuid(3101), name: 'Ancienne liste', active: false, isDefault: false, pricesIncludeVat: false, validFrom: null, validTo: '2026-06-30', ruleCount: 0 },
  ];
  const rules = new Map<string, Rule[]>([
    [LIST_ID, [{ id: RULE_ID, itemId: TABLE.id, itemName: TABLE.name, unitId: null, unitCode: null, minQty: '10.000', fixedPriceCentimes: null, discountBp: 1000, validFrom: null, validTo: null, position: 1 }]],
  ]);
  const customerPrices: CustomerPrice[] = [{ id: uuid(3400), customerId: DEMO_CUSTOMERS[1]!.id, itemId: CHAISE.id, unitId: null, priceCentimes: 6000, validTo: null }];
  const customerList = new Map<string, string | null>();
  const roles = [
    { roleId: ADMIN_ROLE, roleName: 'Admin', maxDiscountBp: 10000 as number | null },
    { roleId: VENTES_ROLE, roleName: 'Ventes', maxDiscountBp: null as number | null },
    // built-in roles are stored under their English key (BUG-008): the screen must say their name
    { roleId: uuid(3300), roleName: 'checker', maxDiscountBp: null as number | null },
  ];
  const people = [
    { userId: uuid(3500), name: 'Samir Démo', roleId: ADMIN_ROLE, maxDiscountBp: null as number | null },
    { userId: uuid(3501), name: 'Nadia Bureau', roleId: VENTES_ROLE, maxDiscountBp: null as number | null },
  ];
  let next = 3600;
  const effective = (p: (typeof people)[number]) => p.maxDiscountBp ?? roles.find((r) => r.roleId === p.roleId)?.maxDiscountBp ?? 0;
  const myLimit = () => opts.ownLimitBp ?? roles.find((r) => r.roleId === VENTES_ROLE)!.maxDiscountBp ?? 0;
  const factor = (unitId: string | null) => (unitId === CARTON.id ? 10 : 1);
  const itemOf = (id: string) => DEMO_ITEMS.find((x) => x.id === id);
  const live = (listId: string) => rules.get(listId) ?? [];
  const refreshCount = () => lists.forEach((l) => (l.ruleCount = live(l.id).length));

  /** The imitation of app._price_resolve (customer price > list rule > item price). */
  function propose(customerId: string | null, itemId: string, unitId: string | null, qty: number) {
    const unit = unitId ?? DEMO_UNITS[0]!.id;
    const f = factor(unitId);
    const sale = SALE_PRICES[itemId] ?? null;
    const base = { itemId, unitId: unit, qty: qty.toFixed(3), vatRateBp: 2000, vatModeSkipped: false, priceListId: null as string | null };
    const own = customerPrices.find((c) => c.customerId === customerId && c.itemId === itemId && (c.unitId ?? DEMO_UNITS[0]!.id) === unit);
    if (own) return { ...base, priceCentimes: own.priceCentimes, listPriceCentimes: own.priceCentimes, discountBp: null, source: 'customer' as const, priceRuleId: null };
    const listId = (customerId && customerList.get(customerId)) || lists.find((l) => l.isDefault && l.active)?.id || null;
    const rule = listId ? live(listId).filter((r) => (r.itemId === null || r.itemId === itemId) && qty * f >= Number(r.minQty) && (r.unitId === null || r.unitId === unitId)).sort((a, b) => Number(b.minQty) - Number(a.minQty))[0] : undefined;
    if (rule && rule.fixedPriceCentimes !== null) return { ...base, priceListId: listId, priceCentimes: rule.fixedPriceCentimes * (rule.unitId ? 1 : f), listPriceCentimes: rule.fixedPriceCentimes * (rule.unitId ? 1 : f), discountBp: null, source: 'rule' as const, priceRuleId: rule.id };
    if (rule && sale !== null) return { ...base, priceListId: listId, priceCentimes: netOf(sale * f, rule.discountBp), listPriceCentimes: sale * f, discountBp: rule.discountBp, source: 'rule' as const, priceRuleId: rule.id };
    if (sale !== null) return { ...base, priceCentimes: sale * f, listPriceCentimes: sale * f, discountBp: null, source: 'item' as const, priceRuleId: null };
    return { ...base, priceCentimes: null, listPriceCentimes: null, discountBp: null, source: null, priceRuleId: null };
  }

  const overLimit = (customerId: string | null, lines: QuoteIn[]) => {
    const limit = myLimit();
    return lines.some((l) => {
      if (!l.itemId || l.unitPriceCentimes === undefined || limit >= 10000) return false;
      const p = propose(customerId, l.itemId, l.unitId ?? null, l.qty).priceCentimes;
      return p !== null && l.unitPriceCentimes * 10000 < p * (10000 - limit);
    });
  };
  const refused = { status: 400, body: { code: 'discount_over_limit' } };
  const seen: { quotes: QuoteIn[][] } = { quotes: [] };

  const entries: FixtureEntry[] = [
    {
      op: quotesCreate,
      answer: (input) => {
        const i = input as OpInput<typeof quotesCreate>;
        seen.quotes.push(i.lines);
        return overLimit(i.customerId, i.lines) ? refused : delegate.create.answer(input);
      },
    },
    {
      op: quotesUpdate,
      answer: (input) => {
        const i = input as OpInput<typeof quotesUpdate>;
        if (!i.lines) return delegate.update.answer(input);
        seen.quotes.push(i.lines);
        return overLimit(null, i.lines) ? refused : delegate.update.answer(input);
      },
    },
    fixture(itemsPackaging, (i) => (i.itemId === TABLE.id ? { itemId: TABLE.id, baseUnitId: DEMO_UNITS[0]!.id, baseUnitCode: DEMO_UNITS[0]!.code, weightGrams: weight, packagings, barcodes } : itemOf(i.itemId) ? { itemId: i.itemId, baseUnitId: DEMO_UNITS[0]!.id, baseUnitCode: DEMO_UNITS[0]!.code, weightGrams: null, packagings: [], barcodes: [] } : null)),
    fixture(packagingsList, () => packagings.map((p) => ({ ...p, itemId: TABLE.id, itemCode: TABLE.code, itemName: TABLE.name, barcodes: barcodes.filter((b) => b.unitId === p.unitId).map((b) => b.code) }))),
    fixture(barcodesList, () => barcodes.map((b) => ({ code: b.code, itemId: TABLE.id, itemCode: TABLE.code, itemName: TABLE.name, unitId: b.unitId, unitCode: b.unitId ? CARTON.code : DEMO_UNITS[0]!.code }))),
    {
      op: itemsFindByCode,
      answer: (input) => {
        const b = barcodes.find((x) => x.code === (input as { code: string }).code);
        if (!b) return { status: 404, body: { code: 'not_found' } };
        const unit = b.unitId ? { unitId: CARTON.id, unitCode: CARTON.code, factorToBase: '10.000000' } : { unitId: DEMO_UNITS[0]!.id, unitCode: DEMO_UNITS[0]!.code, factorToBase: '1.000000' };
        return { status: 200, body: { data: { itemId: TABLE.id, itemCode: TABLE.code, itemName: TABLE.name, photoPath: 'placeholder:odoo-import', ...unit } } };
      },
    },
    fixture(priceListsList, () => (refreshCount(), lists.map((l) => ({ ...l })))),
    fixture(priceListsGet, (i) => {
      refreshCount();
      const l = lists.find((x) => x.id === i.id);
      return l ? { ...l, rules: live(l.id) } : null;
    }),
    fixture(priceListsSave, (i) => {
      let l = i.id ? lists.find((x) => x.id === i.id) : undefined;
      if (!l) {
        l = { id: uuid(next++), name: i.name ?? '', active: true, isDefault: false, pricesIncludeVat: false, validFrom: null, validTo: null, ruleCount: 0 };
        lists.push(l);
      }
      if (i.isDefault) lists.forEach((x) => (x.isDefault = false));
      Object.assign(l, Object.fromEntries(Object.entries(i).filter(([key, v]) => key !== 'id' && v !== undefined)));
      return { id: l.id };
    }),
    fixture(priceListsArchive, (i) => {
      const l = lists.find((x) => x.id === i.id);
      if (l) Object.assign(l, { active: false, isDefault: false });
      return { ok: true as const };
    }),
    fixture(priceListsPreview, (i) =>
      live(i.id).map((r) => {
        const f = factor(r.unitId);
        const sale = r.itemId ? (SALE_PRICES[r.itemId] ?? null) : null;
        const item = sale === null ? null : sale * f;
        const price = !r.itemId ? null : r.fixedPriceCentimes !== null ? r.fixedPriceCentimes : item === null ? null : netOf(item, r.discountBp);
        return { ruleId: r.id, itemId: r.itemId, unitId: r.unitId, minQty: r.minQty, fixedPriceCentimes: r.fixedPriceCentimes, discountBp: r.discountBp, validFrom: r.validFrom, validTo: r.validTo, itemPriceCentimes: item, priceCentimes: price };
      }),
    ),
    {
      op: priceListRulesSave,
      answer: (input) => {
        const i = input as OpInput<typeof priceListRulesSave>;
        if ((i.fixedPriceCentimes ?? null) === null && (i.discountBp ?? null) === null) return { status: 400, body: { code: 'invalid_event' } };
        if (i.fixedPriceCentimes != null && !i.itemId) return { status: 400, body: { code: 'invalid_event' } };
        const listId = i.priceListId ?? [...rules.entries()].find(([, rs]) => rs.some((r) => r.id === i.id))?.[0] ?? LIST_ID;
        const rs = live(listId).filter((r) => r.id !== i.id);
        const minQty = (i.minQty ?? 0).toFixed(3);
        if (rs.some((r) => r.itemId === (i.itemId ?? null) && r.unitId === (i.unitId ?? null) && r.minQty === minQty)) return { status: 409, body: { code: 'duplicate_rule' } };
        const item = i.itemId ? itemOf(i.itemId) : undefined;
        const id = i.id ?? uuid(next++);
        rs.push({ id, itemId: i.itemId ?? null, itemName: item?.name ?? null, unitId: i.unitId ?? null, unitCode: i.unitId === CARTON.id ? CARTON.code : null, minQty, fixedPriceCentimes: i.fixedPriceCentimes ?? null, discountBp: i.discountBp ?? null, validFrom: i.validFrom ?? null, validTo: i.validTo ?? null, position: rs.length + 1 });
        rules.set(listId, rs);
        return { status: 200, body: { data: { id } } };
      },
    },
    fixture(priceListRulesDelete, (i) => {
      for (const [id, rs] of rules) rules.set(id, rs.filter((r) => r.id !== i.id));
      return { ok: true as const };
    }),
    fixture(customerPricesList, (i) => {
      const listId = customerList.get(i.customerId) ?? null;
      return {
        customerId: i.customerId,
        priceListId: listId,
        priceListName: lists.find((l) => l.id === listId)?.name ?? null,
        prices: customerPrices
          .filter((c) => c.customerId === i.customerId)
          .map((c) => ({ id: c.id, itemId: c.itemId, itemName: itemOf(c.itemId)?.name ?? '', unitId: c.unitId, unitCode: c.unitId === CARTON.id ? CARTON.code : DEMO_UNITS[0]!.code, priceCentimes: c.priceCentimes, validTo: c.validTo, updatedAt: '2026-11-18T09:00:00Z' })),
      };
    }),
    fixture(customerPricesSave, (i) => {
      const id = i.id ?? uuid(next++);
      customerPrices.push({ id, customerId: i.customerId!, itemId: i.itemId!, unitId: i.unitId ?? null, priceCentimes: i.priceCentimes!, validTo: i.validTo ?? null });
      return { id };
    }),
    fixture(customerPricesDelete, (i) => {
      const at = customerPrices.findIndex((c) => c.id === i.id);
      if (at >= 0) customerPrices.splice(at, 1);
      return { ok: true as const };
    }),
    fixture(customersSetPriceList, (i) => (customerList.set(i.customerId, i.priceListId), { ok: true as const })),
    fixture(pricesForLine, (i) => ({
      maxDiscountBp: myLimit(),
      lines: i.lines.map(l => {
        const p = propose(i.customerId, l.itemId, l.unitId ?? null, l.qty);
        if (!(i.pricesIncludeVat ?? opts.companyPricesIncludeVat)) return p;
        const inclusive = (v: number | null) => v === null ? null : Math.round(v * (10000 + p.vatRateBp) / 10000);
        return { ...p, priceCentimes: inclusive(p.priceCentimes), listPriceCentimes: inclusive(p.listPriceCentimes) };
      }),
    })),
    fixture(discountLimitsList, () => ({ roles: roles.map((r) => ({ ...r })), people: people.map((p) => ({ ...p, effectiveBp: effective(p) })) })),
    {
      op: discountLimitsSet,
      answer: (input) => {
        const i = input as { roleId?: string | null; userId?: string | null; maxDiscountBp: number | null };
        if (i.userId === people[0]!.userId || i.roleId === ADMIN_ROLE) return { status: 403, body: { code: 'forbidden' } };
        const r = roles.find((x) => x.roleId === i.roleId);
        const p = people.find((x) => x.userId === i.userId);
        if (r) r.maxDiscountBp = i.maxDiscountBp;
        else if (p) p.maxDiscountBp = i.maxDiscountBp;
        else return { status: 404, body: { code: 'not_found' } };
        return { status: 200, body: { data: { ok: true } } };
      },
    },
  ];
  return { entries, seen, roles, rules, lists, setWeight: (g: number | null) => (weight = g) };
}
