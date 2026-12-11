// Realistic volume for the function test of Comptabilité / Achats / Inventaire (2026-12-11).
// Everything goes through the REAL API ops (a second Fastify app on the same database, fake sessions, no HTTP), never
// through the browser. Only the things no op can make (second warehouse, plan, legal details) are admin SQL.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { InvoicingCo } from '../../../db/test/fixtures/invoicing.js';
import type { TestDb } from '../../../db/src/testing.js';
import type { Role } from '../../../db/src/seed.js';

export interface Seeded {
  customers: { id: string; name: string }[];
  suppliers: { id: string; name: string }[];
  items: { id: string; name: string; code: string; stocked: boolean; lot: boolean; cost: number; price: number }[];
  warehouse2: string;
  invoices: { id: string; customerId: string; ttc: number; state: string }[];
  stats: Record<string, number>;
  failures: string[];
}

type Call = (role: Role, name: string, input?: object) => Promise<{ status: number; data: any; code?: string }>;

const LONG = 'Société Marocaine de Fournitures Industrielles et de Matériaux de Construction du Grand Casablanca';
const FIRST = ['Atlas', 'Maroc', 'Sahara', 'Rif', 'Souss', 'Tanger', 'Fès', 'Agadir', 'Oujda', 'Kenitra', 'Meknès', 'Tétouan', 'Safi', 'Nador', 'Béni Mellal'];
const KIND = ['Menuiserie', 'Quincaillerie', 'Bois & Dérivés', 'Matériaux', 'Aluminium', 'Peinture', 'Électricité', 'Plomberie', 'Négoce', 'Bâtiment'];
const CITIES = ['Casablanca', 'Rabat', 'Marrakech', 'Fès', 'Tanger', 'Agadir', 'Kénitra', 'Meknès'];
const iceOf = (n: number) => String(100000000000000 + n * 7919).padStart(15, '0');
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => ymd(new Date(Date.now() - n * 86_400_000));

export async function seedVolume(t: TestDb, c: InvoicingCo, app: FastifyInstance, tokens: Record<string, string>): Promise<Seeded> {
  const failures: string[] = [];
  const stats: Record<string, number> = {};
  const bump = (k: string) => (stats[k] = (stats[k] ?? 0) + 1);
  const call: Call = async (role, name, input = {}) => {
    const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: { authorization: `Bearer ${tokens[role]}` }, payload: input });
    const body = res.json() as { data?: any; code?: string };
    return { status: res.statusCode, data: body.data, code: body.code };
  };
  const ok = async (key: string, role: Role, name: string, input: object): Promise<any | null> => {
    const r = await call(role, name, input);
    if (r.status !== 200) {
      failures.push(`${key}: ${name} ${r.status} ${r.code ?? ''} ${JSON.stringify(input).slice(0, 160)}`);
      return null;
    }
    bump(key);
    return r.data;
  };

  // --- second warehouse (admin: locations.save needs catalog.edit; use the op as owner) ---
  const wh2 = await ok('warehouse', 'owner', 'locations.save', { kind: 'warehouse', name: 'Dépôt Nord', isDefault: false });
  const warehouse2: string = wh2?.id ?? c.cat.vehicle;

  // --- customers (45) and suppliers (42), a few with very long names ---
  const customers: Seeded['customers'] = [];
  const suppliers: Seeded['suppliers'] = [];
  for (let i = 0; i < 45; i++) {
    const name = i < 3 ? `${LONG} ${i + 1}` : `${FIRST[i % FIRST.length]} ${KIND[i % KIND.length]} ${i}`;
    const r = await ok('customer', 'owner', 'customers.create', {
      name,
      legal: { legalName: `${name} SARL`.slice(0, 190), ice: iceOf(i + 100), city: CITIES[i % CITIES.length], address: `${i + 1} Rue Exemple`, paymentTermsDays: 30, isCompany: true, phone: `+2126${String(10000000 + i).padStart(8, '0')}` },
    });
    if (r) customers.push({ id: r.id, name });
  }
  for (let i = 0; i < 42; i++) {
    const name = i < 2 ? `${LONG} Fournisseur ${i + 1}` : `Fourn. ${FIRST[(i + 3) % FIRST.length]} ${KIND[(i + 5) % KIND.length]} ${i}`;
    const r = await ok('supplier', 'owner', 'suppliers.create', {
      name,
      legal: { legalName: `${name} SARL`.slice(0, 190), ice: iceOf(i + 500), city: CITIES[(i + 2) % CITIES.length], address: `${i + 1} Zone Industrielle`, paymentTermsDays: 45, isCompany: true },
    });
    if (r) suppliers.push({ id: r.id, name });
  }
  // The Checker approves every waiting check of partners.
  for (let round = 0; round < 3; round++) {
    const w = await call('checker', 'checks.waiting', {});
    if (w.status !== 200 || !w.data?.length) break;
    for (const ch of w.data as { id: string }[]) await ok('check', 'checker', 'checks.decide', { checkId: ch.id, approve: true });
  }

  // --- 65 products: 40 stocked, 8 lot-tracked, 12 services, 5 consumables ---
  const units = await t.asAdmin((q) => q<{ id: string; code: string }>('SELECT id::text AS id, code FROM units WHERE company_id = $1', [c.co.companyId]));
  const piece = units.find((u) => u.code === 'piece')!.id;
  const items: Seeded['items'] = [
    { id: c.cat.wood, name: 'Planche bois', code: 'WOOD', stocked: true, lot: false, cost: 12000, price: 18000 },
    { id: c.cat.screw, name: 'Vis', code: 'SCREW', stocked: true, lot: false, cost: 50, price: 90 },
  ];
  const WORDS = ['Planche chêne', 'Panneau MDF', 'Contreplaqué', 'Vernis', 'Colle bois', 'Charnière', 'Poignée', 'Rail tiroir', 'Cornière alu', 'Vitre', 'Peinture blanche', 'Câble 2,5', 'Prise', 'Tube PVC', 'Robinet', 'Ciment sac', 'Sable m3', 'Fer à béton', 'Brique', 'Carrelage', 'Serrure', 'Joint silicone', 'Lame de scie', 'Disque meuleuse'];
  for (let i = 0; i < 63; i++) {
    const kind = i < 38 ? 'stockable' : i < 50 ? 'service' : 'consumable';
    const lot = kind === 'stockable' && i % 5 === 0 && i < 40;
    const name = `${WORDS[i % WORDS.length]} ${kind === 'service' ? '(prestation)' : String(i)}`;
    const cost = 1000 + ((i * 3701) % 90000);
    const price = Math.round(cost * 1.4);
    const code = `P${String(i).padStart(3, '0')}`;
    const r = await ok('item', 'owner', 'items.save', {
      code, name, baseUnitId: piece, itemType: kind, costCentimes: kind === 'service' ? 0 : cost,
      salePriceCentimes: price, saleVatRateBp: 2000, defaultSaleVatRateBp: 2000, tracksBatches: lot,
      ...(i % 6 === 0 && kind === 'stockable' ? { minQtyBase: 50 } : {}),
    });
    if (r) items.push({ id: r.id, name, code, stocked: kind !== 'service', lot, cost, price });
  }
  const stocked = items.filter((i) => i.stocked);
  const services = items.filter((i) => !i.stocked);

  // --- purchases: 28 orders -> received (full / partial) into the default warehouse, lots for lot items ---
  const poIds: string[] = [];
  for (let p = 0; p < 28; p++) {
    const sup = suppliers[p % suppliers.length];
    if (!sup) break;
    const picks = [0, 1, 2].map((k) => stocked[(p * 3 + k) % stocked.length]!);
    const lines = picks.map((it, k) => ({ itemId: it.id, unitId: piece, qty: 40 + ((p + k) % 5) * 20, unitPriceCentimes: it.cost, vatRateBp: 2000 }));
    const po = await ok('po', 'achats', 'purchase_orders.create', { clientEventId: randomUUID(), supplierId: sup.id, lines, expectedDate: daysAgo(-5), supplierRef: `CMD-${1000 + p}` });
    if (!po) continue;
    poIds.push(po.id);
    if (p % 7 === 6) continue; // stays a draft (demande de prix)
    await ok('po_send', 'achats', 'purchase_orders.send', { clientEventId: randomUUID(), purchaseOrderId: po.id });
    if (p % 7 === 5) continue; // confirmed, nothing received yet
    const rem = await call('achats', 'purchase_orders.remaining', { purchaseOrderId: po.id });
    const got = await call('achats', 'purchase_orders.get', { purchaseOrderId: po.id });
    const poLines: { poLineId: string; itemId: string; qty: string }[] = got.data?.lines ?? [];
    const partial = p % 4 === 3;
    const rLines = poLines.map((l, k) => {
      const it = items.find((x) => x.id === l.itemId);
      const qty = partial && k === 0 ? Math.floor(Number(l.qty) / 2) : Number(l.qty);
      return { itemId: l.itemId, unitId: piece, qty, poLineId: l.poLineId, ...(it?.lot ? { batchNumber: `LOT-${p}-${k}`, expiryDate: daysAgo(p % 3 === 0 ? 20 : -200) } : {}) };
    });
    void rem;
    const rc = await ok('receipt_draft', 'achats', 'receipts.draft', { clientEventId: randomUUID(), supplierId: sup.id, purchaseOrderId: po.id, lines: rLines });
    if (rc) await ok('receipt_post', 'achats', 'receipts.post', { clientEventId: randomUUID(), receiptId: rc.id, confirmOver: true });
  }
  // opening stock in warehouse 2 for 10 items
  for (const it of stocked.filter((x) => !x.lot).slice(0, 10)) {
    await ok('stock_opening2', 'owner', 'stock.post', { clientEventId: randomUUID(), itemId: it.id, locationId: warehouse2, type: 'opening', qtyBase: 30, totalValueCentimes: it.cost * 30 });
  }

  // --- sales: 70 documents across 6 months ---
  const invoices: Seeded['invoices'] = [];
  const stockedNoLot = stocked.filter((x) => !x.lot);
  for (let i = 0; i < 70; i++) {
    const cust = customers[i % customers.length];
    if (!cust) break;
    const age = 175 - Math.floor((i * 175) / 70); // 175 -> ~3 days ago
    const date = daysAgo(age);
    const useSvc = i % 4 === 0 && services.length > 0;
    const it = stockedNoLot[(i * 7) % stockedNoLot.length]!;
    const sv = services[i % Math.max(1, services.length)];
    const qty = 1 + (i % 6);
    const big = i === 5; // the 1 234 567,89 DH invoice
    const lines = useSvc && sv
      ? [{ itemId: sv.id, unitId: piece, qty, unitPriceCentimes: sv.price || 25000, vatRateBp: 2000 }]
      : big
        ? [{ description: 'Marché de menuiserie, lot complet', qty: 1, unitPriceCentimes: 102_880_657, vatRateBp: 2000 }] // 1 028 806,57 HT => 1 234 567,88 TTC (rounded by DB)
        : [{ itemId: it.id, unitId: piece, qty, unitPriceCentimes: it.price, vatRateBp: i % 9 === 0 ? 1000 : 2000 }, ...(i % 3 === 0 ? [{ description: 'Livraison et pose', qty: 1, unitPriceCentimes: 15000 + i * 100, vatRateBp: 2000 }] : [])];
    const due = daysAgo(age - 30);
    const inv = await ok('invoice_draft', 'ventes', 'invoices.create', { clientEventId: randomUUID(), customerId: cust.id, lines, invoiceDate: date, dueDate: due });
    if (!inv) continue;
    if (i % 17 === 16) { invoices.push({ id: inv.id, customerId: cust.id, ttc: 0, state: 'draft' }); continue; } // stays draft
    if (i % 19 === 18) { await ok('invoice_cancel', 'ventes', 'invoices.cancel_draft', { invoiceId: inv.id }); invoices.push({ id: inv.id, customerId: cust.id, ttc: 0, state: 'cancelled' }); continue; }
    const rc = await call('ventes', 'invoices.request_check', { invoiceId: inv.id });
    if (rc.status === 200) await ok('check', 'checker', 'checks.decide', { checkId: rc.data.checkId, approve: true });
    const posted = await ok('invoice_post', 'owner', 'invoices.post', { invoiceId: inv.id, deliverLocationId: c.cat.warehouse });
    if (!posted) { invoices.push({ id: inv.id, customerId: cust.id, ttc: 0, state: 'failed' }); continue; }
    const g = await call('owner', 'invoices.get', { invoiceId: inv.id });
    const ttc = Number(g.data?.ttcCentimes ?? 0);
    invoices.push({ id: inv.id, customerId: cust.id, ttc, state: 'posted' });
    // payments: 1/3 paid in full (cash / transfer / cheque / LCN), 1/6 partial, rest unpaid (some overdue by date)
    const mode = i % 3;
    if (mode === 0 || i % 6 === 1) {
      const full = mode === 0;
      const amount = full ? ttc : Math.round(ttc * 0.4);
      const method = (['cash', 'transfer', 'cheque', 'lcn'] as const)[i % 4];
      const paidOn = daysAgo(Math.max(1, age - 10));
      const instrument = method === 'cheque' ? { instrumentNumber: String(7000000 + i), bankName: 'Attijariwafa bank', drawerName: cust.name.slice(0, 90) }
        : method === 'lcn' ? { instrumentNumber: String(8000000 + i), bankName: 'BMCE', drawerName: cust.name.slice(0, 90), dueDate: daysAgo(-20) } : {};
      await ok('payment', 'owner', 'payments.record', {
        clientEventId: randomUUID(), customerId: cust.id, method, amountCentimes: amount, paidOn, instrument,
        allocations: [{ documentId: inv.id, amountCentimes: amount }],
      });
    }
  }

  // --- supplier bills: 16 manual bills (HT lines, VAT 20 %), confirmed, some paid / part-paid ---
  for (let b = 0; b < 16; b++) {
    const sup = suppliers[(b * 2) % suppliers.length];
    if (!sup) break;
    const ht = 150_000 + b * 33_333;
    const vat = Math.round(ht * 0.2);
    const age = 150 - b * 8;
    const bill = await ok('bill', 'achats', 'bills.propose', {
      clientEventId: randomUUID(), kind: 'invoice',
      header: { supplierId: sup.id, supplierRef: `FF-${2026}-${100 + b}`, invoiceDate: daysAgo(age), dueDate: daysAgo(age - 45), totalCentimes: ht + vat, vatCentimes: vat, correctsId: null },
      lines: [{ description: `Fournitures diverses ${b}`, qty: 1, lineTotalCentimes: ht + vat, vatCentimes: vat, vatRateBp: 2000 }],
    });
    if (!bill) continue;
    if (b % 8 === 7) continue; // stays proposed
    const rc = await call('achats', 'bills.request_check', { billId: bill.id });
    if (rc.status === 200) await ok('check', 'checker', 'checks.decide', { checkId: rc.data.checkId, approve: true });
    const conf = await ok('bill_confirm', 'owner', 'bills.confirm', { clientEventId: randomUUID(), billId: bill.id, receiveLocationId: null });
    if (conf && b % 3 !== 2) {
      const full = b % 3 === 0;
      const amt = full ? ht + vat : Math.round((ht + vat) * 0.5);
      await ok('supplier_payment', 'owner', 'supplier_payments.record', {
        clientEventId: randomUUID(), supplierId: sup.id, method: (['transfer', 'cheque', 'cash'] as const)[b % 3], amountCentimes: amt, paidOn: daysAgo(Math.max(1, age - 20)),
        instrument: b % 3 === 1 ? { instrumentNumber: String(5000000 + b), bankName: 'CIH', drawerName: 'Atelier' } : {},
        allocations: [{ documentId: bill.id, amountCentimes: amt }],
      });
    }
  }
  return { customers, suppliers, items, warehouse2, invoices, stats, failures };
}
