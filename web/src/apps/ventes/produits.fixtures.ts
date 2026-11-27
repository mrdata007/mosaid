// Invented products (stock items) for tests and Playwright (no company data). stock.items is answered the way
// the API does it (active / archived OR-ed, in_stock, search name / code contains, sort code / name / qty,
// page, groups per unit); items.list gives every item; items.save changes the list in memory and records what
// the web sent. The first three are the quote fixtures' items (same ids, codes and names), so the quote form's
// item picker keeps working when this server replaces the sales server's items.list.
import { itemsGet, itemsList, itemsSave, stockItems, type OpInput, type OpOutput } from '@erp/contract';
import { fixture, type FixtureEntry } from '../../api/transport';
import { searchFold, searchMatch } from '../../lib/search-fold';
import { DEMO_ITEMS, DEMO_UNITS } from './fixtures';

export type DemoProduct = OpOutput<typeof stockItems>['rows'][number];

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const THINGS = ['Table', 'Chaise', 'Lampe', 'Plateau', 'Miroir', 'Coffre', 'Tabouret', 'Étagère', 'Vase', 'Pouf', 'Banc', 'Lanterne'];
const MATERIALS = ['en noyer', 'en cèdre', 'en cuivre', 'en laiton', 'en fer forgé', 'en zellige', 'en cuir', 'en osier'];

/** `count` products; every 9th archived, every 4th without stock, the 2nd in m² (the quote fixtures' units). */
export function demoProducts(count = 40): DemoProduct[] {
  return Array.from({ length: count }, (_, i) => {
    const first = i < DEMO_ITEMS.length;
    const unit = i === 1 || i % 11 === 6 ? DEMO_UNITS[1]! : DEMO_UNITS[0]!;
    const qty = i % 4 === 3 ? 0 : 2 + ((i * 7) % 40);
    return {
      id: first ? DEMO_ITEMS[i]!.id : uuid(2000 + i),
      code: first ? DEMO_ITEMS[i]!.code : `IT-${String(i + 1).padStart(4, '0')}`,
      name: first ? DEMO_ITEMS[i]!.name : `${THINGS[i % THINGS.length]} ${MATERIALS[(i * 5) % MATERIALS.length]} ${i}`,
      // the imported catalogue has placeholders; no photo file is served by the fixtures
      photoPath: 'placeholder:odoo-import',
      unitId: unit.id,
      unitCode: unit.code,
      active: first || i % 9 !== 8,
      tracksBatches: i % 6 === 2,
      minQtyBase: i % 5 === 0 ? '5.000' : null,
      qtyBase: qty.toFixed(3),
      usableQtyBase: qty.toFixed(3),
      belowMin: i % 5 === 0 && qty < 5,
      // as the API sends it to a caller with stock_value.view (CMUP total), else null
      valueCentimes: qty === 0 ? 0 : qty * (1500 + ((i * 1371) % 90000)),
      // CMUP, as the API sends it with costs.view AND stock_value.view; null when nothing is in stock
      unitCostCentimes: qty === 0 ? null : 1500 + ((i * 1371) % 90000),
      // as the API sends it with sale_prices.view (company's current mode); every 3rd product has none
      salePriceCentimes: i % 3 === 2 ? null : 2500 + ((i * 2113) % 150000),
      saleVatRateBp: i % 3 === 2 ? null : 2000,
      // 0077: the default policy; every 7th product invoiced on delivered quantities
      invoicePolicy: i % 7 === 5 ? ('delivery' as const) : ('order' as const),
    };
  });
}

type Query = OpInput<typeof stockItems>;

export function answerProducts(all: DemoProduct[], q: Partial<Query>): OpOutput<typeof stockItems> {
  const f = q.filters ?? [];
  const has = (x: string) => f.includes(x as never);
  let rows = all.filter(
    (p) =>
      (!(has('active') || has('archived')) || (has('active') && p.active) || (has('archived') && !p.active)) &&
      (!has('in_stock') || Number(p.qtyBase) > 0) &&
      (!has('below_min') || p.belowMin) &&
      (!has('tracks_batches') || p.tracksBatches),
  );
  const s = q.search;
  if (s) {
    // as the server (0721): accents and case ignored; 'all' = every word in the code or the name
    const t = searchFold(s.text);
    rows = rows.filter((p) => (s.field === 'all' ? searchMatch(`${p.code} ${p.name}`, s.text) : searchFold(s.field === 'code' ? p.code : p.name).includes(t)));
  }
  const sort = q.sort ?? { field: 'code', dir: 'asc' };
  const key = (p: DemoProduct): string | number => (sort.field === 'qty' ? Number(p.qtyBase) : sort.field === 'value' ? (p.valueCentimes ?? 0) : sort.field === 'name' ? p.name.toLowerCase() : p.code.toLowerCase());
  rows = [...rows].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.code < b.code ? -1 : 1) * (sort.dir === 'asc' ? 1 : -1));
  const groups =
    q.groupBy === 'unit'
      ? [...new Set(rows.map((p) => p.unitId))].map((k) => ({ key: k, label: rows.find((p) => p.unitId === k)!.unitCode, count: rows.filter((p) => p.unitId === k).length, htCentimes: null, ttcCentimes: null }))
      : [];
  if (q.groupBy === 'unit' && q.groupKey) rows = rows.filter((p) => p.unitId === q.groupKey!.value);
  const offset = q.offset ?? 0;
  const limit = q.limit ?? 80;
  return { rows: rows.slice(offset, offset + limit), total: rows.length, groups, totals: { count: rows.length, htCentimes: null, ttcCentimes: null } };
}

/** stock.items / items.list / items.save over one in-memory list; `saves` records what the web sent. */
export function productsServer(all = demoProducts()): { entries: FixtureEntry[]; products: DemoProduct[]; saves: unknown[] } {
  const products = all.map((p) => ({ ...p }));
  const saves: unknown[] = [];
  const entries: FixtureEntry[] = [
    fixture(stockItems, (q) => answerProducts(products, q)),
    fixture(itemsGet, ({ itemId }) => {
      const item = products.find((p) => p.id === itemId);
      // items.get also carries the catalogue cost / category / type (costs.view shows the cost; the form hides it otherwise)
      return item ? { ...item, costCentimes: item.unitCostCentimes === null ? 34759 : 12345, category: 'Ameublement', itemType: 'consumable' as const, movesIn: null, movesOut: null, qtySold: null } : null;
    }),
    fixture(itemsList, () =>
      products.map((p) => ({ id: p.id, code: p.code, name: p.name, photoPath: p.photoPath, baseUnitId: p.unitId, minQtyBase: p.minQtyBase, tracksBatches: p.tracksBatches, active: p.active, qtyBase: p.qtyBase, salePriceCentimes: p.salePriceCentimes, saleVatRateBp: p.saleVatRateBp, invoicePolicy: p.invoicePolicy })),
    ),
    {
      op: itemsSave,
      answer: (input) => {
        const i = input as OpInput<typeof itemsSave>;
        // a new item (no id): recorded, answered with a fresh id (EPI-001: the first save carries its price)
        if (!i.id) {
          saves.push(i);
          return { status: 200, body: { data: { id: '00000000-0000-4000-8000-00000000ce01' } } };
        }
        const p = products.find((x) => x.id === i.id);
        if (!p) return { status: 404, body: { code: 'not_found' } };
        saves.push(i);
        if (i.name !== undefined) p.name = i.name;
        if (i.code !== undefined) p.code = i.code;
        if (i.active !== undefined) p.active = i.active;
        if (i.tracksBatches !== undefined) p.tracksBatches = i.tracksBatches;
        if (i.invoicePolicy !== undefined) p.invoicePolicy = i.invoicePolicy;
        if (i.minQtyBase !== undefined) p.minQtyBase = i.minQtyBase === null ? null : i.minQtyBase.toFixed(3);
        if (i.baseUnitId !== undefined) {
          const u = DEMO_UNITS.find((x) => x.id === i.baseUnitId);
          if (u) {
            p.unitId = u.id;
            p.unitCode = u.code;
          }
        }
        return { status: 200, body: { data: { id: p.id } } };
      },
    },
  ];
  return { entries, products, saves };
}
