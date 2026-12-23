// Invented Inventaire "server" for tests and Playwright (no company data): depots, a van, the scrap location and
// one site store, items with their stock levels, receipts and delivery notes in every state, the stock ledger,
// internal transfers and scraps. Every answer goes through the op's output schema (fixture() / the transport),
// so it cannot drift from the contract. What it derives (levels after a post, the ledger rows) stands in for the
// database in tests only: the screens never compute stock. Writes with a clientEventId replay as the database does
// (0052 / 0054: same id + same content -> the first answer; same id + other content -> invalid_event).
import {
  deliveriesCancel,
  deliveriesCreate,
  deliveriesGet,
  deliveriesList,
  deliveriesPost,
  deliveriesSetLocation,
  deliveryReturnsCancel,
  deliveryReturnsCreate,
  deliveryReturnsGet,
  deliveryReturnsList,
  deliveryReturnsPost,
  deliveryReturnsUpdate,
  itemsGet,
  itemsList,
  locationsList,
  locationsSave,
  receiptsCancel,
  receiptsDraft,
  receiptsGet,
  receiptsList,
  receiptsPost,
  receiptsUpdate,
  stockByLocation,
  stockItems,
  stockMoves,
  stockOnHand,
  stockFirstCountProgress,
  stockReorder,
  stockScrap,
  stockTransfer,
  stockTransferBatch,
  suppliersList,
  transfersGet,
  transfersList,
  unitsList,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { fixture, type Answer, type FixtureEntry } from '../../api/transport';

const id = (block: string, n: number) => `00000000-0000-4000-${block}-${String(n).padStart(12, '0')}`;
export const locId = (n: number) => id('8060', n);
export const invItemId = (n: number) => id('8061', n);
export const invUnitId = (n: number) => id('8062', n);
export const invReceiptId = (n: number) => id('8063', n);
export const invDeliveryId = (n: number) => id('8064', n);
export const moveId = (n: number) => id('8065', n);
export const transferId = (n: number) => id('8066', n);
export const invSupplierId = (n: number) => id('8067', n);
export const invCustomerId = (n: number) => id('8068', n);
export const invDeliveryLineId = (note: number, position: number) => id('8069', note * 100 + position);
export const invReturnId = (n: number) => id('8070', n);

export type Location = OpOutput<typeof locationsList>[number];
export type Receipt = NonNullable<OpOutput<typeof receiptsGet>>;
export type Delivery = NonNullable<OpOutput<typeof deliveriesGet>>;
export type DeliveryReturn = NonNullable<OpOutput<typeof deliveryReturnsGet>>;
type Move = OpOutput<typeof stockMoves>['rows'][number];
type Transfer = OpOutput<typeof transfersList>['rows'][number];

export const INV_UNITS = [
  { id: invUnitId(1), code: 'Unité', icon: null },
  { id: invUnitId(2), code: 'm²', icon: null },
  { id: invUnitId(3), code: 'kg', icon: null },
];

export const INV_ITEMS = [
  { id: invItemId(1), code: 'IT-0101', name: 'Carreau 60x60 gris', unit: 1, min: 50, batches: false },
  { id: invItemId(2), code: 'IT-0102', name: 'Ciment CPJ 45', unit: 3, min: null, batches: false },
  { id: invItemId(3), code: 'IT-0103', name: 'Robinet mitigeur', unit: 1, min: 10, batches: false },
  { id: invItemId(4), code: 'IT-0104', name: 'Plinthe chêne', unit: 2, min: null, batches: false },
] as const;

/** The places the demo company keeps stock (the site store is shown only when the server sends it). */
export const INV_LOCATIONS: Location[] = [
  { id: locId(1), kind: 'warehouse', name: 'Dépôt principal', photoPath: null, isDefault: true, active: true },
  { id: locId(2), kind: 'warehouse', name: 'Dépôt Ain Sebaâ', photoPath: null, isDefault: false, active: true },
  { id: locId(3), kind: 'vehicle', name: 'Camion 1', photoPath: null, isDefault: false, active: true },
  { id: locId(4), kind: 'damaged', name: 'Rebut', photoPath: null, isDefault: false, active: true },
  { id: locId(5), kind: 'site', name: 'Chantier Villa Anfa', photoPath: null, isDefault: false, active: true },
];

const SUPPLIERS = ['Céramique du Souss', 'Matériaux Derb Omar', 'Robinetterie Fès'];
const CUSTOMERS = ['Promotion Al Amal', 'Riad Tamesna', 'Atelier Hay Hassani'];

/** The receipts the screens open (one per state). */
export const INV_RECEIPTS = { draft: invReceiptId(1), posted: invReceiptId(2), cancelled: invReceiptId(3), draftNoPo: invReceiptId(4) } as const;
export const INV_DELIVERIES = { draft: invDeliveryId(1), posted: invDeliveryId(2), cancelled: invDeliveryId(3), postedTen: invDeliveryId(4) } as const;
/** GW5 bons de retour of the demo: a posted one and a draft one, both on BL-2026-0211 (INV_DELIVERIES.posted). */
export const INV_RETURNS = { posted: invReturnId(1), draft: invReturnId(2) } as const;

const dec = (n: number) => n.toFixed(3);
const data = (d: unknown): Answer => ({ status: 200, body: { data: d } });
const fail = (status: number, code: string): Answer => ({ status, body: { code } });
const itemOf = (itemId: string) => INV_ITEMS.find((i) => i.id === itemId);
const unitCodeOf = (itemId: string) => INV_UNITS[(itemOf(itemId)?.unit ?? 1) - 1]!.code;

type ListIn = { filters: string[]; groupBy: string | null; search: { field: string; text: string } | null; sort: { field: string; dir: 'asc' | 'desc' }; offset: number; limit: number; groupKey?: { value: string | null } | null };

/**
 * A page as the list ops answer it: filtered by `keep`, searched by `searchOf`, sorted by `sortOf`, grouped by
 * `groupOf` (count only: these lists have no amounts), cut at offset / limit.
 */
function pageOf<R>(all: R[], q: ListIn, f: { keep?: (r: R, filters: string[]) => boolean; searchOf: (r: R, field: string) => string; sortOf: (r: R, field: string) => string | number; groupOf?: (r: R, by: string) => { key: string | null; label: string | null } }) {
  let rows = all.filter((r) => (f.keep ? f.keep(r, q.filters) : true));
  if (q.search) {
    const t = q.search.text.toLowerCase();
    rows = rows.filter((r) => f.searchOf(r, q.search!.field).toLowerCase().includes(t));
  }
  const groups: { key: string | null; label: string | null; count: number; htCentimes: null; ttcCentimes: null }[] = [];
  if (q.groupBy && f.groupOf) {
    for (const r of rows) {
      const g = f.groupOf(r, q.groupBy);
      const found = groups.find((x) => x.key === g.key);
      if (found) found.count += 1;
      else groups.push({ ...g, count: 1, htCentimes: null, ttcCentimes: null });
    }
    if (q.groupKey) rows = rows.filter((r) => f.groupOf!(r, q.groupBy!).key === q.groupKey!.value);
  }
  const dir = q.sort.dir === 'asc' ? 1 : -1;
  rows = [...rows].sort((a, b) => {
    const x = f.sortOf(a, q.sort.field);
    const y = f.sortOf(b, q.sort.field);
    return dir * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'fr'));
  });
  return { rows: rows.slice(q.offset, q.offset + q.limit), total: rows.length, groups, totals: null };
}

function receipt(n: number, s: { status: Receipt['status']; supplier: number | null; number?: number; date: string | null; po?: boolean; ref?: string; lines: [number, number][]; location?: number; needsCheck?: boolean }): Receipt {
  return {
    id: invReceiptId(n),
    number: s.number ?? null,
    year: s.number ? 2026 : null,
    displayNumber: s.number ? `BRF-2026-${String(s.number).padStart(4, '0')}` : null,
    status: s.status,
    receiptDate: s.date,
    supplierId: s.supplier ? invSupplierId(s.supplier) : null,
    supplierName: s.supplier ? SUPPLIERS[s.supplier - 1]! : null,
    supplierRef: s.ref ?? null,
    purchaseOrderId: s.po ? id('8030', n) : null,
    needsCheck: s.needsCheck ?? false,
    locationId: locId(s.location ?? 1),
    lines: s.lines.map(([item, qty], i) => ({
      position: i + 1,
      itemId: invItemId(item),
      // the line's own text (a receipt typed on a phone keeps the item's name)
      description: INV_ITEMS[item - 1]!.name,
      unitId: invUnitId(INV_ITEMS[item - 1]!.unit),
      qty: dec(qty),
      batchNumber: null,
      expiryDate: null,
      lineTotalCentimes: null,
      vatCentimes: null,
      poLineId: s.po ? id('8031', n * 100 + i + 1) : null,
      overQtyBase: s.po ? dec(0) : null,
      openDrafts: [],
    })),
  };
}

function delivery(n: number, s: { status: Delivery['status']; customer: number; number?: number; date: string; order?: boolean; lines: [number, number][]; location?: number }): Delivery {
  return {
    id: invDeliveryId(n),
    number: s.number ?? null,
    year: s.number ? 2026 : null,
    displayNumber: s.number ? `BL-2026-${String(s.number).padStart(4, '0')}` : null,
    status: s.status,
    deliveryDate: s.date,
    customerId: invCustomerId(s.customer),
    customerName: CUSTOMERS[s.customer - 1]!,
    salesOrderId: s.order ? id('8020', n) : null,
    salesOrderDisplayNumber: s.order ? `BC-2026-${String(n).padStart(4, '0')}` : null,
    toInvoice: s.status === 'posted',
    createdAt: `${s.date}T09:00:00Z`,
    // 0220: no note of these fixtures is on an invoice yet (posted ones are "à facturer")
    invoices: [],
    locationId: locId(s.location ?? 1),
    lines: s.lines.map(([item, qty], i) => ({
      id: invDeliveryLineId(n, i + 1),
      position: i + 1,
      itemId: invItemId(item),
      description: INV_ITEMS[item - 1]!.name,
      unitId: invUnitId(INV_ITEMS[item - 1]!.unit),
      qty: dec(qty),
      salesOrderLineId: null,
      // the server's figures from the returns (inventaireServer's deliveries.get answers them live)
      returnedQty: dec(0),
      draftReturnQty: dec(0),
    })),
    returns: [],
  };
}

export function demoReceipts(): Receipt[] {
  return [
    receipt(1, { status: 'draft', supplier: 1, date: '2026-11-17', po: true, lines: [[1, 120], [4, 30]] }),
    receipt(2, { status: 'posted', supplier: 2, number: 41, date: '2026-11-12', po: true, ref: 'BL-7781', lines: [[2, 500]] }),
    receipt(3, { status: 'cancelled', supplier: 3, number: 40, date: '2026-11-10', lines: [[3, 12]] }),
    receipt(4, { status: 'draft', supplier: null, date: '2026-11-18', lines: [[3, 6]], needsCheck: true }),
    receipt(5, { status: 'posted', supplier: 1, number: 39, date: '2026-11-05', po: true, lines: [[1, 200]], location: 2 }),
  ];
}

export function demoDeliveries(): Delivery[] {
  return [
    delivery(1, { status: 'draft', customer: 1, date: '2026-11-18', order: true, lines: [[1, 40], [3, 4]] }),
    delivery(2, { status: 'posted', customer: 2, number: 211, date: '2026-11-14', order: true, lines: [[2, 50]] }),
    delivery(3, { status: 'cancelled', customer: 3, number: 210, date: '2026-11-11', lines: [[4, 10]] }),
    // GW5: a posted note of 10 + 4 with no return yet (the e2e "Retourner 3 of 10")
    delivery(4, { status: 'posted', customer: 1, number: 209, date: '2026-11-10', lines: [[1, 10], [3, 4]] }),
  ];
}

/** A bon de retour as the database keeps it (the delivered / returned figures are derived in delivery_returns.get). */
export interface StoredReturn {
  id: string;
  number: number | null;
  status: DeliveryReturn['status'];
  reason: DeliveryReturn['reason'];
  returnDate: string;
  deliveryNoteId: string;
  locationId: string;
  note: string | null;
  createdAt: string;
  createdBy: 'me' | 'other';
  lines: { deliveryNoteLineId: string; qty: number; returnTo: 'stock' | 'damaged'; batchId: string | null }[];
}

export function demoReturns(): StoredReturn[] {
  const note = invDeliveryId(2);
  return [
    { id: invReturnId(1), number: 7, status: 'posted', reason: 'refus', returnDate: '2026-11-15', deliveryNoteId: note, locationId: locId(1), note: null, createdAt: '2026-11-15T10:00:00Z', createdBy: 'other', lines: [{ deliveryNoteLineId: invDeliveryLineId(2, 1), qty: 5, returnTo: 'stock', batchId: null }] },
    { id: invReturnId(2), number: null, status: 'draft', reason: 'abime', returnDate: '2026-11-17', deliveryNoteId: note, locationId: locId(1), note: 'Deux cartons écrasés', createdAt: '2026-11-17T11:00:00Z', createdBy: 'me', lines: [{ deliveryNoteLineId: invDeliveryLineId(2, 1), qty: 2, returnTo: 'damaged', batchId: null }] },
  ];
}

/** Levels: item x location -> quantity (base unit). */
function demoLevels(): Map<string, number> {
  const m = new Map<string, number>();
  const put = (item: number, loc: number, q: number) => m.set(`${invItemId(item)}|${locId(loc)}`, q);
  put(1, 1, 320);
  put(1, 2, 200);
  put(2, 1, 480);
  put(3, 1, 8);
  put(3, 3, 2);
  put(4, 1, 0);
  put(1, 4, 6);
  put(2, 5, 40);
  return m;
}

export interface InventaireOptions {
  /** The site store's rows are left out (a person who may not see that site: the server's row rule). */
  hideSites?: boolean;
  /** stock_value.view: values in stock.items / stock.by_location; else null. */
  valueView?: boolean;
  /** costs.view: unitCostCentimes in stock.items / stock.by_location (also requires valueView); defaults to valueView. */
  costView?: boolean;
  /** GW5: notes whose lines are on an invoice already (delivery_returns.post answers return_invoiced). */
  invoicedNotes?: string[];
  /** W3-D (GA-08): open confirmed PO quantities by itemId for stock.reorder. */
  onOrder?: Record<string, number>;
  /** C4: value in damaged / scrap stores (shown as "dont au rebut : X DH" when > 0). */
  damagedValueCentimes?: number;
}

export function inventaireServer(opts: InventaireOptions = {}) {
  const locations = INV_LOCATIONS.filter((l) => !(opts.hideSites && l.kind === 'site')).map((l) => ({ ...l }));
  const locName = (lid: string) => locations.find((l) => l.id === lid)?.name ?? '';
  const locKind = (lid: string) => locations.find((l) => l.id === lid)?.kind ?? 'warehouse';
  const visible = (lid: string) => locations.some((l) => l.id === lid);
  const levels = demoLevels();
  const receipts = new Map(demoReceipts().map((r) => [r.id, r]));
  const deliveries = new Map(demoDeliveries().map((d) => [d.id, d]));
  const returns = new Map(demoReturns().map((r) => [r.id, r]));
  let nextReturn = 50;
  let nextReturnNumber = 8;
  const moves: Move[] = [];
  const transfers: Transfer[] = [];
  const events = new Map<string, { content: string; answer: unknown }>();
  let nextMove = 1;
  let nextTransfer = 1;
  let nextReceipt = 50;
  let nextReceiptNumber = 42;
  let nextDelivery = 50;
  let nextDeliveryNumber = 212;
  const costView = opts.costView ?? opts.valueView ?? false;
  let clock = Date.UTC(2026, 10, 18, 9, 0);

  const qtyAt = (item: string, loc: string) => levels.get(`${item}|${loc}`) ?? 0;
  const add = (item: string, loc: string, q: number) => levels.set(`${item}|${loc}`, qtyAt(item, loc) + q);
  function ledger(type: Move['type'], item: string, loc: string, qty: number, extra: Partial<Move> = {}) {
    const it = itemOf(item)!;
    moves.push({
      id: moveId(nextMove++),
      occurredAt: new Date((clock += 60_000)).toISOString(),
      type,
      itemId: item,
      itemCode: it.code,
      itemName: it.name,
      unitCode: unitCodeOf(item),
      locationId: loc,
      locationName: locName(loc),
      batchId: null,
      batchNumber: null,
      qtyBase: dec(qty),
      sourceType: 'manual',
      sourceId: null,
      transferId: null,
      projectId: null,
      reversesId: null,
      reason: null,
      valueCentimes: null,
      receiptId: null,
      ...extra,
    });
  }
  // the ledger of the posted demo documents (older first)
  for (const r of [...receipts.values()].filter((x) => x.status === 'posted')) for (const l of r.lines) ledger('receipt', l.itemId!, r.locationId!, Number(l.qty), { sourceType: 'receipt', sourceId: r.id, receiptId: r.id });
  for (const d of [...deliveries.values()].filter((x) => x.status === 'posted')) for (const l of d.lines) ledger('delivery', l.itemId, d.locationId, -Number(l.qty), { sourceType: 'delivery_note', sourceId: d.id });

  /** Replay as the database: the same id with the same content -> the first answer; other content -> invalid_event. */
  function once(eventId: string, content: unknown, run: () => Answer): Answer {
    const c = JSON.stringify(content);
    const seen = events.get(eventId);
    if (seen) return seen.content === c ? data(seen.answer) : fail(400, 'invalid_event');
    const a = run();
    if (a.status === 200) events.set(eventId, { content: c, answer: (a.body as { data: unknown }).data });
    return a;
  }

  function move(item: string, from: string, to: string | null, qty: number, reason: string | null, pv?: Transfer['pv']): Answer {
    if (!visible(from) || (to !== null && !visible(to)) || !itemOf(item)) return fail(404, 'not_found');
    if (from === to) return fail(400, 'invalid_movement');
    if (qtyAt(item, from) < qty) return fail(409, 'insufficient_stock');
    const tid = to === null ? moveId(nextMove) : transferId(nextTransfer++);
    const toDamaged = to === null || locKind(to) === 'damaged';
    add(item, from, -qty);
    if (to === null) {
      ledger('adjustment', item, from, -qty, { destructionId: tid, sourceType: 'stock_destruction', reason });
    } else {
      add(item, to, qty);
      ledger(toDamaged ? 'to_damaged' : 'transfer_out', item, from, -qty, { transferId: tid, reason });
      ledger(toDamaged ? 'to_damaged' : 'transfer_in', item, to, qty, { transferId: tid, reason });
    }
    const it = itemOf(item)!;
    transfers.push({
      id: tid,
      occurredAt: new Date(clock).toISOString(),
      toDamaged,
      itemId: item,
      itemCode: it.code,
      itemName: it.name,
      unitCode: unitCodeOf(item),
      fromLocationId: from,
      fromLocationName: locName(from),
      toLocationId: to,
      toLocationName: to === null ? '' : locName(to),
      batchId: null,
      batchNumber: null,
      qtyBase: dec(qty),
      reason,
      ...(pv ? { pv } : {}),
    });
    return data({ transferId: tid });
  }
  // one demo internal transfer and one demo scrap
  move(invItemId(1), locId(1), locId(3), 20, null);
  move(invItemId(1), locId(1), locId(4), 6, 'Carreaux cassés au déchargement');
  add(invItemId(1), locId(4), -6); // the demo level of the scrap location already counts them

  const onHandRows = () =>
    [...levels.entries()]
      .map(([k, q]) => {
        const [item, loc] = k.split('|') as [string, string];
        const it = itemOf(item)!;
        return { itemId: item, itemCode: it.code, itemName: it.name, unitCode: unitCodeOf(item), locationId: loc, locationName: locName(loc), locationKind: locKind(loc), batchId: null, batchNumber: null, expiryDate: null, qtyBase: dec(q) };
      })
      .filter((r) => visible(r.locationId));

  const stockRow = (it: (typeof INV_ITEMS)[number]) => {
    const all = onHandRows().filter((r) => r.itemId === it.id);
    const qty = all.reduce((a, r) => a + Number(r.qtyBase), 0);
    const usable = all.filter((r) => r.locationKind !== 'damaged').reduce((a, r) => a + Number(r.qtyBase), 0);
    const value = opts.valueView ? Math.round(qty * 4500) : null;
    return {
      id: it.id,
      code: it.code,
      name: it.name,
      photoPath: 'file:00000000-0000-4000-8000-000000000999',
      unitId: invUnitId(it.unit),
      unitCode: unitCodeOf(it.id),
      active: true,
      tracksBatches: it.batches,
      minQtyBase: it.min === null ? null : dec(it.min),
      qtyBase: dec(qty),
      usableQtyBase: dec(usable),
      belowMin: it.min !== null && usable < it.min,
      valueCentimes: value,
      unitCostCentimes: opts.valueView && costView && qty > 0 ? 4500 : null,
      salePriceCentimes: null,
      saleVatRateBp: null,
      invoicePolicy: 'order' as const,
    };
  };

  const receiptRow = (r: Receipt) => {
    const { locationId: _l, lines: _x, ...row } = r;
    return row;
  };
  const deliveryRow = (d: Delivery) => {
    const { locationId: _l, lines: _x, returns: _r, ...row } = d;
    return row;
  };

  // ---- GW5 bons de retour: the figures the database derives (0168) -----------------------------------
  const brNumber = (r: StoredReturn) => (r.number === null ? null : `BR-2026-${String(r.number).padStart(4, '0')}`);
  const noteLineOf = (lineId: string) => {
    for (const d of deliveries.values()) {
      const l = d.lines.find((x) => x.id === lineId);
      if (l) return { note: d, line: l };
    }
    return null;
  };
  const returnedOf = (lineId: string, status: 'posted' | 'draft') =>
    [...returns.values()].filter((r) => r.status === status).reduce((a, r) => a + r.lines.filter((l) => l.deliveryNoteLineId === lineId).reduce((b, l) => b + l.qty, 0), 0);
  const noteOut = (d: Delivery): Delivery => ({
    ...structuredClone(d),
    lines: d.lines.map((l) => ({ ...l, returnedQty: dec(returnedOf(l.id, 'posted')), draftReturnQty: dec(returnedOf(l.id, 'draft')) })),
    returns: [...returns.values()]
      .filter((r) => r.deliveryNoteId === d.id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((r) => ({ id: r.id, displayNumber: brNumber(r), status: r.status, returnDate: r.returnDate })),
  });
  const returnRow = (r: StoredReturn) => {
    const d = deliveries.get(r.deliveryNoteId)!;
    return {
      id: r.id,
      number: r.number,
      year: r.number === null ? null : 2026,
      displayNumber: brNumber(r),
      status: r.status,
      reason: r.reason,
      returnDate: r.returnDate,
      deliveryNoteId: d.id,
      deliveryNoteNumber: d.displayNumber,
      customerId: d.customerId,
      customerName: d.customerName,
      createdAt: r.createdAt,
    };
  };
  const returnOut = (r: StoredReturn): DeliveryReturn => ({
    ...returnRow(r),
    locationId: r.locationId,
    note: r.note,
    lines: r.lines.map((l, k) => {
      const nl = noteLineOf(l.deliveryNoteLineId)!.line;
      return { position: k + 1, deliveryNoteLineId: l.deliveryNoteLineId, itemId: nl.itemId, description: nl.description, unitId: nl.unitId, qty: dec(l.qty), returnTo: l.returnTo, batchId: l.batchId, deliveredQty: nl.qty, returnedQty: dec(returnedOf(nl.id, 'posted')) };
    }),
  });
  type ReturnIn = OpInput<typeof deliveryReturnsCreate>;
  type ReturnContent = Pick<StoredReturn, 'reason' | 'returnDate' | 'locationId' | 'note' | 'lines'>;
  /** The header and lines of a create / update, checked as 0168 does (a line of another note, more than the note line). */
  function returnContent(noteId: string, i: Omit<ReturnIn, 'clientEventId' | 'deliveryNoteId'>): { refused: Answer } | { content: ReturnContent } {
    const d = deliveries.get(noteId)!;
    const lines: StoredReturn['lines'] = [];
    for (const l of i.lines) {
      const nl = d.lines.find((x) => x.id === l.deliveryNoteLineId);
      if (!nl) return { refused: fail(400, 'invalid_event') };
      if (l.qty > Number(nl.qty)) return { refused: fail(400, 'over_returned') };
      lines.push({ deliveryNoteLineId: nl.id, qty: l.qty, returnTo: l.returnTo, batchId: l.batchId ?? null });
    }
    if (i.locationId && locKind(i.locationId) === 'damaged') return { refused: fail(400, 'invalid_event') };
    const date = i.returnDate ?? '2026-11-18';
    if (date > '2026-11-18' || date < d.deliveryDate) return { refused: fail(400, 'invalid_date') };
    return { content: { reason: i.reason, returnDate: date, locationId: i.locationId ?? d.locationId, note: i.note ?? null, lines } };
  }

  const entries: FixtureEntry[] = [
    fixture(unitsList, INV_UNITS),
    fixture(itemsList, () =>
      INV_ITEMS.map((it) => ({ id: it.id, code: it.code, name: it.name, photoPath: 'file:00000000-0000-4000-8000-000000000999', baseUnitId: invUnitId(it.unit), minQtyBase: it.min === null ? null : dec(it.min), tracksBatches: it.batches, active: true, qtyBase: stockRow(it).qtyBase, salePriceCentimes: null, saleVatRateBp: null, invoicePolicy: 'order' as const })),
    ),
    fixture(locationsList, () => locations.map((l) => ({ ...l }))),
    {
      op: locationsSave,
      answer: (raw) => {
        const i = raw as OpInput<typeof locationsSave>;
        if (i.id) {
          const l = locations.find((x) => x.id === i.id);
          if (!l) return fail(404, 'not_found');
          if (i.name !== undefined) l.name = i.name;
          if (i.kind !== undefined) l.kind = i.kind;
          if (i.active !== undefined) l.active = i.active;
          if (i.isDefault) for (const x of locations) x.isDefault = x.id === l.id;
          return data({ id: l.id });
        }
        const nl: Location = { id: locId(100 + locations.length), kind: i.kind ?? 'warehouse', name: i.name ?? '', photoPath: null, isDefault: false, active: i.active ?? true };
        locations.push(nl);
        return data({ id: nl.id });
      },
    },
    fixture(suppliersList, (q) =>
      pageOf(
        SUPPLIERS.map((name, i) => ({ id: invSupplierId(i + 1), name, photoPath: 'file:00000000-0000-4000-8000-000000000999', legalName: null, ice: null, city: null, phone: null, active: true })),
        q as ListIn,
        { searchOf: (r) => r.name, sortOf: (r) => r.name },
      ),
    ),
    // ---- reads -------------------------------------------------------------------------------------
    fixture(stockOnHand, (q) =>
      pageOf(onHandRows(), q as ListIn, {
        keep: (r, f) => {
          const kinds = f.filter((x) => x !== 'in_stock');
          return (kinds.length === 0 || kinds.includes(r.locationKind)) && (!f.includes('in_stock') || Number(r.qtyBase) > 0);
        },
        searchOf: (r, field) => (field === 'location' ? r.locationName : field === 'batch' ? (r.batchNumber ?? '') : `${r.itemCode} ${r.itemName}`),
        sortOf: (r, field) => (field === 'location' ? r.locationName : field === 'qty' ? Number(r.qtyBase) : field === 'expiry' ? (r.expiryDate ?? '') : r.itemName),
        groupOf: (r, by) => (by === 'location' ? { key: r.locationId, label: r.locationName } : { key: r.itemId, label: r.itemName }),
      }),
    ),
    fixture(stockByLocation, (q) => {
      const wanted = new Set(q.itemIds);
      return onHandRows()
        .filter((r) => wanted.has(r.itemId) && Number(r.qtyBase) > 0)
        .map((r) => {
          const loc = locations.find((l) => l.id === r.locationId)!;
          const qty = Number(r.qtyBase);
          return {
            itemId: r.itemId,
            locationId: r.locationId,
            locationName: r.locationName,
            locationKind: r.locationKind,
            isDefault: loc.isDefault,
            active: loc.active,
            qtyBase: r.qtyBase,
            valueCentimes: opts.valueView ? Math.round(qty * 4500) : null,
            unitCostCentimes: opts.valueView && costView ? 4500 : null,
          };
        })
        .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.locationName.localeCompare(b.locationName, 'fr'));
    }),
    fixture(stockItems, (q) =>
      pageOf(INV_ITEMS.map(stockRow), q as ListIn, {
        keep: (r, f) => (!f.includes('in_stock') || Number(r.qtyBase) > 0) && (!f.includes('below_min') || r.belowMin) && (!f.includes('archived') || !r.active),
        searchOf: (r, field) => (field === 'code' ? r.code : field === 'all' ? `${r.code} ${r.name}` : r.name),
        sortOf: (r, field) => (field === 'qty' ? Number(r.qtyBase) : field === 'value' ? (r.valueCentimes ?? 0) : field === 'name' ? r.name : r.code),
        groupOf: (r) => ({ key: r.unitId, label: r.unitCode }),
      }),
    ),
    fixture(itemsGet, (q) => {
      const it = INV_ITEMS.find((x) => x.id === q.itemId);
      if (!it) return null;
      const mine = moves.filter((m) => m.itemId === it.id);
      return { ...stockRow(it), movesIn: mine.filter((m) => Number(m.qtyBase) > 0).length, movesOut: mine.filter((m) => Number(m.qtyBase) < 0).length, qtySold: null };
    }),
    // 0741 / 0777: the Inventaire header: 3 of the 4 demo items counted on a posted sheet, usable & damaged values with stock_value.view
    fixture(stockFirstCountProgress, () => ({
      countedItems: 3,
      totalItems: INV_ITEMS.length,
      valueCentimes: opts.valueView ? INV_ITEMS.map(stockRow).reduce((a, r) => a + (r.valueCentimes ?? 0), 0) : null,
      damagedValueCentimes: opts.valueView ? (opts.damagedValueCentimes ?? 0) : null,
    })),
    fixture(stockReorder, () =>
      INV_ITEMS.map(stockRow)
        .filter((r) => r.belowMin)
        .map((r) => {
          const onOrder = opts.onOrder?.[r.id] ?? 0;
          const suggested = Math.max(Math.round((Number(r.minQtyBase!) - (Number(r.usableQtyBase) + onOrder)) * 1000) / 1000, 0);
          return {
            itemId: r.id,
            code: r.code,
            name: r.name,
            unitCode: r.unitCode,
            qtyBase: r.usableQtyBase,
            minQtyBase: r.minQtyBase!,
            onOrderQtyBase: dec(onOrder),
            suggestedQtyBase: dec(suggested),
          };
        }),
    ),
    fixture(stockMoves, (q) =>
      pageOf(moves, q as ListIn, {
        keep: (r, f) => {
          const kinds: Record<string, string[]> = {
            receipts: ['opening', 'receipt', 'supplier_return'],
            deliveries: ['delivery', 'customer_return'],
            production: ['issue_production', 'return_production', 'production_output'],
            transfers: ['transfer_out', 'transfer_in', 'to_damaged'],
            corrections: ['adjustment', 'revaluation', 'reversal'],
          };
          const groups = f.filter((x) => x in kinds);
          const inGroup = groups.length === 0 || groups.some((g) => kinds[g]!.includes(r.type));
          const q2 = Number(r.qtyBase);
          return inGroup && (!f.includes('incoming') || q2 > 0) && (!f.includes('outgoing') || q2 < 0);
        },
        searchOf: (r, field) => (field === 'location' ? (r.locationName ?? '') : field === 'reason' ? (r.reason ?? '') : field === 'batch' ? (r.batchNumber ?? '') : `${r.itemCode} ${r.itemName}`),
        sortOf: (r, field) => (field === 'qty' ? Number(r.qtyBase) : field === 'item' ? r.itemName : field === 'type' ? r.type : r.occurredAt),
        groupOf: (r, by) => (by === 'location' ? { key: r.locationId, label: r.locationName } : by === 'type' ? { key: r.type, label: r.type } : { key: r.itemId, label: r.itemName }),
      }),
    ),
    fixture(transfersList, (q) =>
      pageOf(transfers.filter((t) => visible(t.fromLocationId) && (t.toLocationId === null || visible(t.toLocationId))), q as ListIn, {
        keep: (r, f) => (f.length === 0 ? true : (f.includes('internal') && !r.toDamaged) || (f.includes('to_damaged') && r.toDamaged)),
        searchOf: (r, field) => (field === 'location' ? `${r.fromLocationName} ${r.toLocationName}` : `${r.itemCode} ${r.itemName}`),
        sortOf: (r, field) => (field === 'qty' ? Number(r.qtyBase ?? 0) : field === 'item' ? r.itemName : r.occurredAt),
        groupOf: (r, by) => (by === 'from_location' ? { key: r.fromLocationId, label: r.fromLocationName } : by === 'to_location' ? { key: r.toLocationId, label: r.toLocationName } : { key: r.itemId, label: r.itemName }),
      }),
    ),
    fixture(transfersGet, (q) => transfers.find((t) => t.id === q.transferId && visible(t.fromLocationId) && (t.toLocationId === null || visible(t.toLocationId))) ?? null),
    fixture(receiptsList, (q) =>
      pageOf([...receipts.values()].map(receiptRow), q as ListIn, {
        keep: (r, f) => {
          const st = f.filter((x) => x !== 'needs_check');
          return (st.length === 0 || st.includes(r.status)) && (!f.includes('needs_check') || r.needsCheck);
        },
        searchOf: (r, field) => (field === 'number' ? String(r.number ?? '') : field === 'reference' ? (r.supplierRef ?? '') : (r.supplierName ?? '')),
        sortOf: (r, field) => (field === 'number' ? (r.number ?? 0) : field === 'supplier' ? (r.supplierName ?? '') : field === 'status' ? r.status : (r.receiptDate ?? '')),
        groupOf: (r, by) => (by === 'status' ? { key: r.status, label: r.status } : { key: r.supplierId, label: r.supplierName }),
      }),
    ),
    fixture(receiptsGet, (q) => structuredClone(receipts.get(q.receiptId) ?? null)),
    fixture(deliveriesList, (q) =>
      pageOf([...deliveries.values()].map(deliveryRow), q as ListIn, {
        keep: (r, f) => {
          const st = f.filter((x) => ['draft', 'posted', 'cancelled'].includes(x));
          return (st.length === 0 || st.includes(r.status)) && (!f.includes('to_invoice') || r.toInvoice);
        },
        searchOf: (r, field) => (field === 'number' ? (r.displayNumber ?? '') : r.customerName),
        sortOf: (r, field) => (field === 'number' ? (r.number ?? 0) : field === 'customer' ? r.customerName : field === 'status' ? r.status : r.deliveryDate),
        groupOf: (r, by) => (by === 'status' ? { key: r.status, label: r.status } : { key: r.customerId, label: r.customerName }),
      }),
    ),
    fixture(deliveriesGet, (q) => {
      const d = deliveries.get(q.deliveryNoteId);
      return d ? noteOut(d) : null;
    }),
    fixture(deliveryReturnsList, (q) => {
      const page = pageOf(
        [...returns.values()].map((r) => ({ row: returnRow(r), mine: r.createdBy === 'me' })),
        q as ListIn,
        {
          keep: (r, f) => {
            const st = f.filter((x) => ['draft', 'posted', 'cancelled'].includes(x));
            return (st.length === 0 || st.includes(r.row.status)) && (!f.includes('mine') || r.mine);
          },
          searchOf: (r, field) => (field === 'number' ? (r.row.displayNumber ?? '') : r.row.customerName),
          sortOf: (r, field) => (field === 'number' ? (r.row.number ?? 0) : field === 'customer' ? r.row.customerName : field === 'status' ? r.row.status : r.row.returnDate),
          groupOf: (r, by) => (by === 'status' ? { key: r.row.status, label: r.row.status } : by === 'reason' ? { key: r.row.reason, label: r.row.reason } : { key: r.row.customerId, label: r.row.customerName }),
        },
      );
      return { ...page, rows: page.rows.map((r) => r.row) };
    }),
    fixture(deliveryReturnsGet, (q) => {
      const r = returns.get(q.deliveryReturnId);
      return r ? returnOut(r) : null;
    }),
    // ---- writes ------------------------------------------------------------------------------------
    {
      op: receiptsDraft,
      answer: (raw) => {
        const i = raw as OpInput<typeof receiptsDraft>;
        // the database replays the same clientEventId: the same receipt, whatever the content
        const seen = events.get(i.clientEventId);
        if (seen) return data(seen.answer);
        const r = receipt(nextReceipt++, { status: 'draft', supplier: null, date: '2026-11-18', lines: [] });
        const sup = i.supplierId ? SUPPLIERS[[1, 2, 3].findIndex((n) => invSupplierId(n) === i.supplierId)] : undefined;
        r.supplierId = i.supplierId ?? null;
        r.supplierName = sup ?? null;
        r.lines = (i.lines ?? []).map((l, k) => ({ position: k + 1, itemId: l.itemId, description: null, unitId: l.unitId ?? invUnitId(itemOf(l.itemId)?.unit ?? 1), qty: dec(l.qty), batchNumber: null, expiryDate: null, lineTotalCentimes: null, vatCentimes: null, poLineId: null, overQtyBase: null, openDrafts: [] }));
        receipts.set(r.id, r);
        events.set(i.clientEventId, { content: '', answer: { id: r.id } });
        return data({ id: r.id });
      },
    },
    {
      op: receiptsUpdate,
      answer: (raw) => {
        const i = raw as OpInput<typeof receiptsUpdate>;
        return once(i.clientEventId, { k: 'update', i: { ...i, clientEventId: undefined } }, () => {
          const r = receipts.get(i.receiptId);
          if (!r) return fail(404, 'not_found');
          if (r.status !== 'draft') return fail(409, 'already_decided');
          // 1498: a line of the order keeps the product ordered, else nothing is written
          if (i.lines?.some((l) => l.poLineId !== null && r.lines.find((x) => x.poLineId === l.poLineId)?.itemId !== l.itemId)) return fail(400, 'invalid_event');
          if (i.header?.locationId !== undefined) r.locationId = i.header.locationId ?? INV_LOCATIONS.find((l) => l.isDefault)!.id;
          if (i.lines)
            r.lines = i.lines.map((l, k) => ({
              ...(r.lines[k] ?? {
                position: k + 1,
                itemId: l.itemId,
                description: null,
                unitId: l.unitId ?? invUnitId(itemOf(l.itemId)?.unit ?? 1),
                qty: dec(l.qty),
                batchNumber: null,
                expiryDate: null,
                lineTotalCentimes: null,
                vatCentimes: null,
                poLineId: null,
                overQtyBase: null,
                openDrafts: [],
              }),
              position: k + 1,
              itemId: l.itemId,
              unitId: l.unitId,
              qty: dec(l.qty),
              batchNumber: l.batchNumber ?? null,
              expiryDate: l.expiryDate ?? null,
              lineTotalCentimes: l.lineTotalCentimes ?? null,
              vatCentimes: l.vatCentimes ?? null,
              poLineId: l.poLineId,
            }));
          r.needsCheck = false;
          return data({ ok: true });
        });
      },
    },
    {
      op: receiptsPost,
      answer: (raw) => {
        const i = raw as OpInput<typeof receiptsPost>;
        return once(i.clientEventId, { k: 'post', id: i.receiptId }, () => {
          const r = receipts.get(i.receiptId);
          if (!r) return fail(404, 'not_found');
          if (r.status !== 'draft') return fail(409, 'already_decided');
          if (r.lines.length === 0) return fail(400, 'empty_document');
          // 0732 (GA-03): a line beyond its order line without the yes -> refused, nothing written (the event's content
          // stays the receipt: the yes comes back on the same id, as the database's hash)
          if (!i.confirmOver && r.lines.some((l) => l.overQtyBase !== null && Number(l.overQtyBase) > 0)) return fail(409, 'over_receipt_unconfirmed');
          r.status = 'posted';
          r.number = nextReceiptNumber++;
          r.year = 2026;
          for (const l of r.lines) {
            add(l.itemId!, r.locationId!, Number(l.qty));
            ledger('receipt', l.itemId!, r.locationId!, Number(l.qty), { sourceType: 'receipt', sourceId: r.id });
          }
          return data({ number: r.number });
        });
      },
    },
    {
      op: receiptsCancel,
      answer: (raw) => {
        const i = raw as OpInput<typeof receiptsCancel>;
        return once(i.clientEventId, { k: 'cancel', id: i.receiptId, reason: i.reason }, () => {
          const r = receipts.get(i.receiptId);
          if (!r) return fail(404, 'not_found');
          if (r.status === 'cancelled') return fail(409, 'already_decided');
          if (r.status === 'posted') {
            if (r.lines.some((l) => qtyAt(l.itemId!, r.locationId!) < Number(l.qty))) return fail(409, 'insufficient_stock');
            for (const l of r.lines) {
              add(l.itemId!, r.locationId!, -Number(l.qty));
              ledger('reversal', l.itemId!, r.locationId!, -Number(l.qty), { reason: i.reason });
            }
          }
          r.status = 'cancelled';
          return data({ ok: true });
        });
      },
    },
    {
      op: deliveriesCreate,
      answer: (raw) => {
        const i = raw as OpInput<typeof deliveriesCreate>;
        const run = () => {
          const loc = i.locationId
            ? locations.find((l) => l.id === i.locationId)
            : locations.find((l) => l.isDefault && l.active);
          if (!loc) return fail(404, i.locationId ? 'not_found' : 'no_default_location');
          if (!loc.active || loc.kind === 'damaged') return fail(400, 'invalid_movement');
          const n = nextDelivery++;
          const note = delivery(n, {
            status: 'draft',
            customer: 1,
            date: '2026-11-18',
            lines: i.lines.map((l) => [Math.max(1, INV_ITEMS.findIndex((it) => it.id === l.itemId) + 1), l.qty] as [number, number]),
          });
          note.customerId = i.customerId;
          note.salesOrderId = i.salesOrderId ?? null;
          note.locationId = loc.id;
          deliveries.set(note.id, note);
          return data({ id: note.id });
        };
        return i.clientEventId ? once(i.clientEventId, { k: 'dn-create', ...i, clientEventId: undefined }, run) : run();
      },
    },
    {
      op: deliveriesSetLocation,
      answer: (raw) => {
        const i = raw as OpInput<typeof deliveriesSetLocation>;
        const d = deliveries.get(i.deliveryNoteId);
        if (!d) return fail(404, 'not_found');
        if (d.status !== 'draft') return fail(409, 'already_decided');
        const loc = i.locationId
          ? locations.find((l) => l.id === i.locationId)
          : locations.find((l) => l.isDefault && l.active);
        if (!loc) return fail(404, i.locationId ? 'not_found' : 'no_default_location');
        if (!loc.active || loc.kind === 'damaged') return fail(400, 'invalid_movement');
        d.locationId = loc.id;
        return data({ ok: true });
      },
    },
    {
      op: deliveriesPost,
      answer: (raw) => {
        const i = raw as OpInput<typeof deliveriesPost>;
        const d = deliveries.get(i.deliveryNoteId);
        if (!d) return fail(404, 'not_found');
        if (d.status !== 'draft') return fail(409, 'already_decided');
        if (d.lines.some((l) => qtyAt(l.itemId, d.locationId) < Number(l.qty))) return fail(409, 'insufficient_stock');
        for (const l of d.lines) {
          add(l.itemId, d.locationId, -Number(l.qty));
          ledger('delivery', l.itemId, d.locationId, -Number(l.qty), { sourceType: 'delivery_note', sourceId: d.id });
        }
        d.status = 'posted';
        d.number = nextDeliveryNumber++;
        d.year = 2026;
        d.displayNumber = `BL-2026-${String(d.number).padStart(4, '0')}`;
        d.toInvoice = true;
        return data({ number: d.number });
      },
    },
    {
      op: deliveriesCancel,
      answer: (raw) => {
        const i = raw as OpInput<typeof deliveriesCancel>;
        const d = deliveries.get(i.deliveryNoteId);
        if (!d) return fail(404, 'not_found');
        if (d.status === 'cancelled') return fail(409, 'already_decided');
        // 0168: a note with a posted bon de retour cannot be cancelled
        if ([...returns.values()].some((r) => r.deliveryNoteId === d.id && r.status === 'posted')) return fail(409, 'document_linked');
        if (d.status === 'posted') {
          for (const l of d.lines) {
            add(l.itemId, d.locationId, Number(l.qty));
            ledger('reversal', l.itemId, d.locationId, Number(l.qty), { reason: i.reason });
          }
        }
        d.status = 'cancelled';
        d.toInvoice = false;
        return data({ ok: true });
      },
    },
    // ---- GW5 bons de retour (0168) -------------------------------------------------------------------
    {
      op: deliveryReturnsCreate,
      answer: (raw) => {
        const i = raw as ReturnIn;
        const { clientEventId: _e, ...input } = i;
        return once(i.clientEventId, { k: 'return-create', ...input }, () => {
          const d = deliveries.get(i.deliveryNoteId);
          if (!d) return fail(404, 'not_found');
          if (d.status !== 'posted') return fail(409, 'invalid_transition');
          const c = returnContent(d.id, i);
          if ('refused' in c) return c.refused;
          const r: StoredReturn = { id: invReturnId(nextReturn++), number: null, status: 'draft', deliveryNoteId: d.id, createdAt: new Date((clock += 60_000)).toISOString(), createdBy: 'me', ...c.content };
          returns.set(r.id, r);
          return data({ id: r.id });
        });
      },
    },
    {
      op: deliveryReturnsUpdate,
      answer: (raw) => {
        const i = raw as OpInput<typeof deliveryReturnsUpdate>;
        const r = returns.get(i.deliveryReturnId);
        if (!r) return fail(404, 'not_found');
        if (r.status !== 'draft') return fail(409, 'invalid_transition');
        const c = returnContent(r.deliveryNoteId, i);
        if ('refused' in c) return c.refused;
        Object.assign(r, c.content);
        return data({ ok: true });
      },
    },
    {
      op: deliveryReturnsPost,
      answer: (raw) => {
        const i = raw as OpInput<typeof deliveryReturnsPost>;
        return once(i.clientEventId, { k: 'return-post', id: i.deliveryReturnId }, () => {
          const r = returns.get(i.deliveryReturnId);
          if (!r) return fail(404, 'not_found');
          if (r.status !== 'draft') return fail(409, 'invalid_transition');
          for (const l of r.lines) {
            const nl = noteLineOf(l.deliveryNoteLineId)!.line;
            if (returnedOf(nl.id, 'posted') + l.qty > Number(nl.qty)) return fail(400, 'over_returned');
          }
          if (opts.invoicedNotes?.includes(r.deliveryNoteId)) return fail(409, 'return_invoiced');
          const damaged = locations.find((x) => x.kind === 'damaged');
          for (const l of r.lines) {
            const nl = noteLineOf(l.deliveryNoteLineId)!.line;
            const to = l.returnTo === 'damaged' && damaged ? damaged.id : r.locationId;
            add(nl.itemId, to, l.qty);
            ledger('customer_return', nl.itemId, to, l.qty, { sourceType: 'delivery_return', sourceId: r.id });
          }
          r.status = 'posted';
          r.number = nextReturnNumber++;
          return data({ number: r.number });
        });
      },
    },
    {
      op: deliveryReturnsCancel,
      answer: (raw) => {
        const i = raw as OpInput<typeof deliveryReturnsCancel>;
        return once(i.clientEventId, { k: 'return-cancel', id: i.deliveryReturnId }, () => {
          const r = returns.get(i.deliveryReturnId);
          if (!r) return fail(404, 'not_found');
          if (r.status !== 'draft') return fail(409, 'invalid_transition');
          r.status = 'cancelled';
          return data({ ok: true });
        });
      },
    },
    {
      op: stockTransfer,
      answer: (raw) => {
        const i = raw as OpInput<typeof stockTransfer>;
        return once(i.clientEventId, { k: 'transfer', ...i, clientEventId: undefined }, () => move(i.itemId, i.fromLocationId, i.toLocationId, i.qtyBase, null));
      },
    },
    {
      op: stockTransferBatch,
      answer: (raw) => {
        const i = raw as OpInput<typeof stockTransferBatch>;
        return once(i.clientEventId, { k: 'transfer-batch', ...i, clientEventId: undefined }, () => {
          if (!visible(i.fromLocationId) || !visible(i.toLocationId)) return fail(404, 'not_found');
          if (i.fromLocationId === i.toLocationId || locKind(i.toLocationId) === 'damaged') return fail(400, 'invalid_movement');
          const needed = new Map<string, number>();
          for (const l of i.lines) {
            if (!itemOf(l.itemId)) return fail(400, 'invalid_movement');
            needed.set(l.itemId, (needed.get(l.itemId) ?? 0) + l.qtyBase);
          }
          for (const [itemId, qty] of needed) {
            if (qtyAt(itemId, i.fromLocationId) < qty) return fail(409, 'insufficient_stock');
          }
          const tid = transferId(nextTransfer++);
          const outLines: NonNullable<Transfer['lines']> = [];
          i.lines.forEach((l, idx) => {
            const it = itemOf(l.itemId)!;
            add(l.itemId, i.fromLocationId, -l.qtyBase);
            add(l.itemId, i.toLocationId, l.qtyBase);
            const movTid = transferId(nextTransfer++);
            ledger('transfer_out', l.itemId, i.fromLocationId, -l.qtyBase, { transferId: movTid });
            ledger('transfer_in', l.itemId, i.toLocationId, l.qtyBase, { transferId: movTid });
            outLines.push({
              position: idx + 1,
              itemId: l.itemId,
              itemCode: it.code,
              itemName: it.name,
              unitCode: unitCodeOf(l.itemId),
              batchId: l.batchId ?? null,
              batchNumber: null,
              qtyBase: dec(l.qtyBase),
            });
          });
          const first = outLines[0]!;
          transfers.push({
            id: tid,
            occurredAt: new Date(clock).toISOString(),
            toDamaged: false,
            itemId: first.itemId,
            itemCode: first.itemCode,
            itemName: first.itemName,
            unitCode: outLines.length === 1 ? first.unitCode : null,
            fromLocationId: i.fromLocationId,
            fromLocationName: locName(i.fromLocationId),
            toLocationId: i.toLocationId,
            toLocationName: locName(i.toLocationId),
            batchId: outLines.length === 1 ? first.batchId : null,
            batchNumber: outLines.length === 1 ? first.batchNumber : null,
            qtyBase: outLines.length === 1 ? first.qtyBase : null,
            reason: null,
            lineCount: outLines.length,
            note: i.note ?? null,
            lines: outLines,
          });
          return data({ transferId: tid });
        });
      },
    },
    {
      op: stockScrap,
      answer: (raw) => {
        const i = raw as OpInput<typeof stockScrap>;
        return once(i.clientEventId, { k: 'scrap', ...i, clientEventId: undefined }, () => {
          if (i.kind === 'destruction') return move(i.itemId, i.fromLocationId, null, i.qtyBase, i.reason, i.pv);
          const damaged = locations.find((l) => l.kind === 'damaged');
          if (!damaged) return fail(404, 'not_found');
          return move(i.itemId, i.fromLocationId, damaged.id, i.qtyBase, i.reason);
        });
      },
    },
  ];
  return { entries, receipts, deliveries, returns, levels, moves, transfers, locations, qtyAt };
}

/** The entries of `mine` whose op no entry of `existing` answers (a shared fixture list keeps its own answers). */
export function onlyMissing(mine: readonly FixtureEntry[], existing: readonly FixtureEntry[]): FixtureEntry[] {
  const have = new Set(existing.map((e) => e.op.name));
  return mine.filter((e) => !have.has(e.op.name));
}

/** A shared fixture list plus the Inventaire answers for the ops it does not answer yet (replica gates). */
export function withInventaire(existing: FixtureEntry[], opts?: InventaireOptions): FixtureEntry[] {
  return [...existing, ...onlyMissing(inventaireServer(opts).entries, existing)];
}
