// Invented Comptabilité "server" for tests and Playwright (no company data): the home cards, customer and
// supplier payments (status moves, allocation, release, record), vendor bills (propose / update / attach a
// file once / Checker / confirm / reject) and suppliers. Every answer goes through the op's output schema
// (fixture()), so it cannot drift from the contract. The figures it moves (open amounts after an allocation)
// stand in for the database in tests only: the app never sums.
import {
  accountingDashboard,
  billsAttachFile,
  billsConfirm,
  billsGet,
  billsList,
  billsPropose,
  billsReject,
  billsRequestCheck,
  billsUpdate,
  cashRegisters,
  cashSetDefaultRegister,
  instrumentsRejectionReasons,
  paymentsAllocate,
  paymentsGet,
  paymentsList,
  paymentsRecord,
  paymentsReleaseAllocation,
  paymentsSetStatus,
  supplierPaymentsAllocate,
  supplierPaymentsGet,
  supplierPaymentsList,
  supplierPaymentsRecord,
  paymentsWriteWarning,
  fiscalPurchaseSet,
  fiscalWithholdingAdvice,
  supplierPaymentsReleaseAllocation,
  supplierPaymentsSetStatus,
  suppliersCreate,
  suppliersGet,
  suppliersList,
  suppliersUpdate,
  vatRates,
  vatSaveRate,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { fixture, type Answer, type FixtureEntry, type RouteFixtures } from '../../api/transport';
import { partnerMatches, searchFold } from '../../lib/search-fold';
import { DEMO_CUSTOMERS } from '../ventes/fixtures';
import { isRetiredRate } from '../vat-rates-2026';
import type { DemoInvoice } from '../ventes/factures.fixtures';
import { DEMO_REJECTION_REASONS } from './portfolio.fixtures';

export type DemoDashboard = OpOutput<typeof accountingDashboard>;
export type DemoPayment = NonNullable<OpOutput<typeof paymentsGet>>;
export type DemoBill = NonNullable<OpOutput<typeof billsGet>>;
export type DemoSupplier = NonNullable<OpOutput<typeof suppliersGet>>;
type Allocation = { allocationId: string; paymentId: string; documentId: string; amountCentimes: number; released: boolean };

const id = (block: string, n: number) => `00000000-0000-4000-${block}-${String(n).padStart(12, '0')}`;
export const ledgerInvoiceId = (n: number) => id('8012', n);
export const paymentId = (n: number) => id('8005', n);
export const supplierPaymentId = (n: number) => id('8013', n);
export const billId = (n: number) => id('8010', n);
export const supplierId = (n: number) => id('8011', n);
export const DEMO_FILE_ID = id('8014', 1);

/** accounting.dashboard as the owner sees it (every section); `only` keeps the named sections, the others null. */
export function demoDashboard(only?: ('sales' | 'bills' | 'cash' | 'billsPayments')[]): DemoDashboard {
  const has = (s: 'sales' | 'bills' | 'cash' | 'billsPayments') => !only || only.includes(s);
  return {
    sales: has('sales') ? { draft: { count: 3, centimes: 1_284_000 }, unpaid: { count: 7, centimes: 4_517_550 }, overdue: { count: 2, centimes: 960_000 } } : null,
    bills: has('bills')
      ? { toValidate: { count: 4, centimes: 2_130_400 }, unpaid: has('billsPayments') ? { count: 5, centimes: 3_401_000 } : null, overdue: has('billsPayments') ? { count: 1, centimes: 250_000 } : null }
      : null,
    cash: has('cash') ? { cashCentimes: 1_250_075, bankCentimes: 18_400_000, bankAsOf: '2026-11-15' } : null,
  };
}

export function dashboardFixture(d: DemoDashboard = demoDashboard()): FixtureEntry {
  return fixture(accountingDashboard, d);
}

// ---- customer invoices of the Comptabilité lists (posted, with every payment state) ------------------

const cust = (i: number) => DEMO_CUSTOMERS[i]!;

function ledgerInvoice(n: number, c: number, p: { number: number | null; kind?: 'invoice' | 'credit_note' | 'opening'; openingRef?: string | null; ttc: number; date: string; due: string; open: number | null; state: DemoInvoice['paymentState']; overdue: number | null }): DemoInvoice {
  const ht = Math.round(p.ttc / 1.2);
  const kind = p.kind ?? 'invoice';
  return {
    id: ledgerInvoiceId(n),
    kind,
    status: 'posted',
    number: p.number,
    year: p.number === null ? null : 2026,
    displayNumber: p.number === null ? null : `${kind === 'credit_note' ? 'AV' : 'FA'}-2026-${String(p.number).padStart(4, '0')}`,
    openingRef: p.openingRef ?? null,
    invoiceDate: p.date,
    dueDate: p.due,
    customerId: cust(c).id,
    customerName: cust(c).name,
    salesOrderId: null,
    htCentimes: kind === 'opening' ? p.ttc : ht,
    vatCentimes: kind === 'opening' ? 0 : p.ttc - ht,
    ttcCentimes: p.ttc,
    createdAt: `${p.date}T10:00:00Z`,
    openCentimes: p.open,
    paymentState: p.state,
    overdueDays: p.overdue,
    pricesIncludeVat: false,
    creditCentimes: p.open === null ? null : 0,
    payments: [],
    lines: [
      {
        lineId: id('8015', n),
        position: 1,
        itemId: null,
        description: 'Travaux de menuiserie',
        unitId: null,
        qty: '1.000',
        unitPriceCentimes: ht,
        vatRateBp: 2000,
        htCentimes: ht,
        vatCentimes: p.ttc - ht,
        ttcCentimes: p.ttc,
        deliveryNoteLineId: null,
        salesOrderLineId: null,
      },
    ],
  };
}

/** Posted invoices of every payment state (and one credit note), as the database would give them. */
export function demoLedgerInvoices(): DemoInvoice[] {
  return [
    ledgerInvoice(1, 0, { number: 3, ttc: 600_000, date: '2026-10-02', due: '2026-11-01', open: 0, state: 'paid', overdue: null }),
    ledgerInvoice(2, 1, { number: 5, ttc: 1_200_000, date: '2026-09-20', due: '2026-10-20', open: 1_200_000, state: 'not_paid', overdue: 29 }),
    ledgerInvoice(3, 2, { number: 7, ttc: 960_000, date: '2026-10-25', due: '2026-11-24', open: 0, state: 'in_payment', overdue: null }),
    ledgerInvoice(4, 3, { number: 9, ttc: 480_000, date: '2026-11-10', due: '2026-12-30', open: 480_000, state: 'not_paid', overdue: null }),
    ledgerInvoice(5, 0, { number: 1, kind: 'credit_note', ttc: 120_000, date: '2026-11-05', due: '2026-11-05', open: null, state: null, overdue: null }),
  ];
}

// ---- payments ---------------------------------------------------------------------------------------

function payment(p: Partial<DemoPayment> & Pick<DemoPayment, 'id' | 'method' | 'status' | 'amountCentimes' | 'paidOn' | 'partnerId' | 'partnerName'>, direction: 'in' | 'out'): DemoPayment {
  return {
    number: p.status === 'recorded' && p.method === 'cash' ? null : 10,
    year: 2026,
    allocatedCentimes: 0,
    dueDate: null,
    instrumentNumber: null,
    bankName: null,
    drawerName: null,
    note: null,
    createdAt: `${p.paidOn}T09:00:00Z`,
    allocations: [],
    ...p,
    direction,
  };
}

const SUPPLIERS = ['Bois du Moyen Atlas', 'Quincaillerie Derb Omar', 'Cuivrerie Fès', 'Transports Souss', 'Tissage Azilal'];

export function demoTaxCertificate(taxCertificateDate: string | null): Pick<DemoSupplier, 'taxCertificateDate' | 'taxCertificateExpiresOn' | 'taxCertificateStatus'> {
  if (taxCertificateDate === null) {
    return { taxCertificateDate, taxCertificateExpiresOn: null, taxCertificateStatus: 'missing' };
  }
  // As app.supplier_tax_certificate (1611): six months, or 90 days when issued from 2027-01-01.
  const issued = new Date(`${taxCertificateDate}T00:00:00Z`);
  const expiry = new Date(issued);
  if (taxCertificateDate >= '2027-01-01') {
    expiry.setUTCDate(issued.getUTCDate() + 90);
  } else {
    expiry.setUTCDate(1);
    expiry.setUTCMonth(issued.getUTCMonth() + 7);
    expiry.setUTCDate(0);
    expiry.setUTCDate(Math.min(issued.getUTCDate(), expiry.getUTCDate()));
  }
  const taxCertificateExpiresOn = expiry.toISOString().slice(0, 10);
  return { taxCertificateDate, taxCertificateExpiresOn, taxCertificateStatus: taxCertificateExpiresOn <= '2026-11-20' ? 'expired' : 'valid' };
}

export function demoSuppliers(): DemoSupplier[] {
  return SUPPLIERS.map((name, i) => ({
    id: supplierId(i + 1),
    name,
    photoPath: 'placeholder:web',
    legalName: i === 0 ? 'Bois du Moyen Atlas SARL' : null,
    ice: i === 0 ? '001234567000089' : null,
    taxId: null,
    tradeRegister: null,
    tradeRegisterCity: null,
    professionalTax: null,
    address: null,
    city: ['Azrou', 'Casablanca', 'Fès', 'Agadir', 'Azilal'][i]!,
    phone: i < 2 ? `0522 00 00 0${i}` : null,
    isCompany: true,
    paymentTermsDays: i === 0 ? 30 : null,
    active: i !== 4,
    activityState: i === 1 ? 'today' : 'none',
    checkStatus: i === 0 ? 'approved' : i === 1 ? 'waiting' : 'none',
    ...demoTaxCertificate(i === 0 ? '2024-08-31' : null),
    // the first sends services, the second works: something is withheld on both (their certificates are expired / missing)
    vatWithholding: { worksBp: i === 1 ? 10_000 : 0, servicesBp: i === 0 ? 10_000 : 0, servicesPresumed: false },
    purchaseOrderCount: i === 0 ? 4 : 0,
    billCount: i === 0 ? 2 : i === 1 ? 1 : 0,
  }));
}

// ---- vendor bills -----------------------------------------------------------------------------------

const sup = (i: number) => ({ supplierId: supplierId(i + 1), supplierName: SUPPLIERS[i]! });

function bill(n: number, p: Partial<DemoBill> & Pick<DemoBill, 'status'>): DemoBill {
  const total = p.totalCentimes === undefined ? 360_000 : p.totalCentimes;
  const vat = p.vatCentimes === undefined ? 60_000 : p.vatCentimes;
  return {
    id: billId(n),
    kind: 'invoice',
    number: null,
    year: null,
    ...sup(0),
    supplierRef: `F-22${n}`,
    invoiceDate: '2026-11-12',
    dueDate: '2026-12-12',
    totalCentimes: total,
    vatCentimes: vat,
    withoutFile: false,
    openCentimes: null,
    paymentState: null,
    overdueDays: null,
    checkReason: null,
    photoPath: `file:${id('8016', n)}`,
    creditCentimes: null,
    payments: [],
    madeWithoutFile: false,
    fromPurchaseOrder: false,
    fileCheck: null,
    lines:
      total === null
        ? [{ position: 1, itemId: null, description: 'Planches de noyer', qty: '10.000', lineTotalCentimes: null, vatCentimes: null, vatRateBp: 2000 }]
        : [{ position: 1, itemId: null, description: 'Planches de noyer', qty: '10.000', lineTotalCentimes: total, vatCentimes: vat, vatRateBp: 2000 }],
    ...p,
  };
}

const check = (status: 'waiting' | 'approved' | 'rejected', selfApproved = false) => ({
  checkId: id('8017', 1),
  status,
  requestedBy: id('8018', 1),
  requestedByName: 'Samir Démo',
  requestedAt: '2026-11-12T10:00:00Z',
  decidedBy: status === 'waiting' ? null : id('8018', selfApproved ? 1 : 2),
  decidedByName: status === 'waiting' ? null : selfApproved ? 'Samir Démo' : 'Nadia Vérif',
  decidedAt: status === 'waiting' ? null : '2026-11-13T10:00:00Z',
  selfApproved,
  matchesCurrent: true,
});

/**
 * FW2 (MOS-UX-007 / 016): two open bills of the second supplier carrying the number of its posted bill 2026/0002
 * (bill 7, F-227): a draft with its file (Confirmer answers 409 duplicate_document, as the database) and a bill typed
 * without a file, put "À compléter" for that duplicate (checkReason duplicate_document). Added with
 * comptaServer({ extraBills: duplicateBills() }); the default demo has neither.
 */
export const DUPLICATE_BILLS = { draft: billId(20), needsCheck: billId(21) } as const;
export function duplicateBills(): DemoBill[] {
  return [
    bill(20, { status: 'proposed', ...sup(1), supplierRef: 'F-227', totalCentimes: 240_000, vatCentimes: 40_000, invoiceDate: '2026-11-14' }),
    bill(21, { status: 'needs_check', ...sup(1), supplierRef: 'F-227', totalCentimes: 240_000, vatCentimes: 40_000, invoiceDate: '2026-11-14', photoPath: null, withoutFile: true, madeWithoutFile: true, checkReason: 'duplicate_document' }),
  ];
}

/** 1614: an unpaid bill of services (F-2230, 6 000 DH) from the first supplier, on which 1 000 DH of VAT is withheld. */
export const SERVICE_BILL = billId(30);
export const serviceBill = (): DemoBill =>
  bill(30, { status: 'confirmed', number: 9, year: 2026, totalCentimes: 600_000, vatCentimes: 100_000, openCentimes: 600_000, paymentState: 'not_paid', creditCentimes: 0, fiscalOperation: 'LISTED_SERVICE' });

/** Forms the tests and gates open (invented). */
export const FORM_BILLS = {
  sansPiece: billId(1),
  withFile: billId(2),
  needsCheck: billId(3),
  waiting: billId(4),
  selfApproved: billId(5),
  partial: billId(6),
  overdue: billId(7),
} as const;

export function demoBills(): DemoBill[] {
  const sansPiece = { photoPath: null, withoutFile: true, madeWithoutFile: true };
  return [
    bill(1, { status: 'proposed', ...sansPiece }),
    bill(2, { status: 'proposed', ...sup(1), totalCentimes: 120_000, vatCentimes: 20_000 }),
    bill(3, { status: 'needs_check', ...sup(2), totalCentimes: null, vatCentimes: null, checkReason: 'totals_mismatch' }),
    bill(4, { status: 'proposed', ...sup(3), ...sansPiece, fileCheck: check('waiting') }),
    bill(5, { status: 'proposed', ...sup(0), ...sansPiece, fileCheck: check('approved', true) }),
    bill(6, {
      status: 'confirmed',
      number: 3,
      year: 2026,
      totalCentimes: 800_000,
      vatCentimes: 133_333,
      invoiceDate: '2026-10-28',
      dueDate: '2026-11-27',
      openCentimes: 300_000,
      paymentState: 'partial',
      creditCentimes: 0,
      payments: [{ allocationId: id('8019', 1), paymentId: supplierPaymentId(1), number: 4, year: 2026, method: 'transfer', status: 'cleared', paidOn: '2026-11-10', amountCentimes: 500_000, released: false }],
    }),
    bill(7, { status: 'confirmed', ...sup(1), number: 2, year: 2026, totalCentimes: 240_000, vatCentimes: 40_000, invoiceDate: '2026-10-06', dueDate: '2026-11-06', openCentimes: 240_000, paymentState: 'not_paid', overdueDays: 12, creditCentimes: 0 }),
    bill(8, { status: 'confirmed', kind: 'credit_note', number: 1, year: 2026, totalCentimes: 60_000, vatCentimes: 10_000 }),
    bill(9, { status: 'rejected', ...sup(2) }),
  ];
}

const fail = (status: number, code: string): Answer => ({ status, body: { code } });

/** POST /v1/files as the API answers it (contract files.ts FileUploadAnswer): the id the page made, a PDF. */
export function fileUploadRoute(body: unknown): Answer {
  const b = body as { query?: string; bytes?: number };
  const q = new URLSearchParams(b.query ?? '');
  if (q.get('kind') !== 'document' || !q.get('id')) return fail(400, 'invalid_input');
  return { status: 200, body: { id: q.get('id'), mime: 'application/pdf', bytes: b.bytes ?? 0 } };
}
const data = (d: unknown): Answer => ({ status: 200, body: { data: d } });

type ListQuery = { filters: string[]; search?: { field: string; text: string } | null; offset?: number; limit?: number };
function page<R>(rows: R[], q: ListQuery) {
  const offset = q.offset ?? 0;
  return { rows: rows.slice(offset, offset + (q.limit ?? 80)), total: rows.length, groups: [], totals: null };
}

export interface ComptaOptions {
  /** The invoicing server's invoices: the ledger invoices are added to it, allocations change its open amounts. */
  invoices?: Map<string, DemoInvoice>;
  dashboard?: DemoDashboard;
  /** The caller holds payments.view (default true): the ledger invoices carry their open amounts (else null). */
  paymentsView?: boolean;
  /** The caller holds supplier_payments.view: confirmed bills carry their open amounts (else null). */
  supplierPaymentsView?: boolean;
  /** Today (Casablanca) for the status dates, default 2026-11-18. */
  today?: string;
  /** FW2: bills added to the demo ones (e.g. duplicateBills()). */
  extraBills?: DemoBill[];
}

/** The whole Comptabilité server over one in-memory state (invoices shared with the invoicing server). */
export type Art193Evidence = { cashException?: string; exceptionReference?: string; betweenTraders?: boolean } | undefined;
/** Art. 193 as app._cgi_settlement (0327) decides it; ledger off it warns, ledger on it refuses. */
export function art193Warns(method: string, documentTotalCentimes: number, fiscal: Art193Evidence): boolean {
  const documented = (fiscal?.exceptionReference ?? '').trim() !== '';
  const exception = fiscal?.cashException;
  const excused = documented && (exception === 'RETURNED_CHECK' || exception === 'DEPOT_BANCAIRE_JUSTIFIE' || (exception === 'RAW_AGRI' && !fiscal?.betweenTraders));
  return method === 'cash' && documentTotalCentimes >= 2_000_000 && !excused;
}

export function comptaServer(opts: ComptaOptions = {}) {
  const today = opts.today ?? '2026-11-18';
  const invoices = opts.invoices ?? new Map<string, DemoInvoice>();
  for (const inv of demoLedgerInvoices()) {
    if (opts.paymentsView === false) Object.assign(inv, { openCentimes: null, paymentState: null, overdueDays: null, creditCentimes: null });
    if (!invoices.has(inv.id)) invoices.set(inv.id, inv);
  }
  const bills = new Map([...demoBills(), ...(opts.extraBills ?? [])].map((b) => [b.id, b]));
  if (opts.supplierPaymentsView === false) for (const b of bills.values()) Object.assign(b, { openCentimes: null, paymentState: null, overdueDays: null, creditCentimes: null, payments: [] });
  const suppliers = new Map(demoSuppliers().map((s) => [s.id, s]));
  const allocations = new Map<string, Allocation>();
  const events = new Map<string, { hash: string; answer: Answer }>();
  const attached: string[] = [];
  let seq = 0;

  const posted = [...invoices.values()].find((i) => i.status === 'posted' && i.payments.length > 0 && i.salesOrderId !== null);
  const inPayment = invoices.get(ledgerInvoiceId(3))!;
  const payments = new Map<string, DemoPayment>();
  const addPayment = (p: DemoPayment) => payments.set(p.id, p);
  if (posted) {
    addPayment(payment({ id: paymentId(2), number: 4, method: 'transfer', status: 'cleared', amountCentimes: 1_000_000, allocatedCentimes: 1_000_000, paidOn: '2026-11-17', partnerId: posted.customerId, partnerName: posted.customerName, allocations: [{ documentId: posted.id, displayNumber: posted.displayNumber, amountCentimes: 1_000_000, released: false }] }, 'in'));
    allocations.set(posted.payments[0]!.allocationId, { allocationId: posted.payments[0]!.allocationId, paymentId: paymentId(2), documentId: posted.id, amountCentimes: 1_000_000, released: false });
  }
  addPayment(payment({ id: paymentId(10), number: 5, method: 'cheque', status: 'recorded', amountCentimes: 960_000, allocatedCentimes: 960_000, paidOn: '2026-11-08', dueDate: '2026-11-25', instrumentNumber: 'CHQ 4471', bankName: 'Banque Populaire', drawerName: 'Ferronnerie Zitoune', partnerId: cust(2).id, partnerName: cust(2).name }, 'in'));
  addPayment(payment({ id: paymentId(11), number: 6, method: 'cash', status: 'cleared', amountCentimes: 600_000, allocatedCentimes: 600_000, paidOn: '2026-10-30', partnerId: cust(0).id, partnerName: cust(0).name }, 'in'));
  addPayment(payment({ id: paymentId(12), number: 7, method: 'transfer', status: 'cleared', amountCentimes: 300_000, allocatedCentimes: 0, paidOn: '2026-11-14', partnerId: cust(1).id, partnerName: cust(1).name, note: 'Acompte' }, 'in'));
  addPayment(payment({ id: paymentId(13), number: 8, method: 'lcn', status: 'bounced', amountCentimes: 250_000, paidOn: '2026-10-15', dueDate: '2026-11-01', instrumentNumber: 'LCN 0091', partnerId: cust(3).id, partnerName: cust(3).name }, 'in'));
  addPayment(payment({ id: paymentId(14), number: 9, method: 'cheque', status: 'cancelled', amountCentimes: 150_000, paidOn: '2026-10-01', instrumentNumber: 'CHQ 1200', partnerId: cust(4).id, partnerName: cust(4).name }, 'in'));
  for (const [pid, inv] of [[paymentId(10), inPayment], [paymentId(11), invoices.get(ledgerInvoiceId(1))!]] as const) {
    const p = payments.get(pid)!;
    const allocationId = id('8020', allocations.size + 1);
    allocations.set(allocationId, { allocationId, paymentId: pid, documentId: inv.id, amountCentimes: p.amountCentimes, released: false });
    p.allocations = [{ documentId: inv.id, displayNumber: inv.displayNumber, amountCentimes: p.amountCentimes, released: false }];
    inv.payments = [{ allocationId, paymentId: pid, number: p.number, year: p.year, method: p.method, status: p.status, paidOn: p.paidOn, amountCentimes: p.amountCentimes, released: false }];
  }
  addPayment(payment({ id: supplierPaymentId(1), number: 4, method: 'transfer', status: 'cleared', amountCentimes: 500_000, allocatedCentimes: 500_000, paidOn: '2026-11-10', partnerId: supplierId(1), partnerName: SUPPLIERS[0]!, allocations: [{ documentId: billId(6), displayNumber: null, amountCentimes: 500_000, released: false }] }, 'out'));
  allocations.set(id('8019', 1), { allocationId: id('8019', 1), paymentId: supplierPaymentId(1), documentId: billId(6), amountCentimes: 500_000, released: false });
  addPayment(payment({ id: supplierPaymentId(2), number: 5, method: 'cheque', status: 'recorded', amountCentimes: 200_000, paidOn: '2026-11-16', instrumentNumber: 'CHQ 0042', partnerId: supplierId(2), partnerName: SUPPLIERS[1]! }, 'out'));

  /** One write per clientEventId: the same id and content -> the same answer; other content -> invalid_event. */
  function once(eventId: string, input: unknown, run: () => Answer): Answer {
    const hash = JSON.stringify({ ...(input as object), clientEventId: undefined });
    const seen = events.get(eventId);
    if (seen) return seen.hash === hash ? seen.answer : fail(400, 'invalid_event');
    const answer = run();
    if (answer.status === 200) events.set(eventId, { hash, answer });
    return answer;
  }

  /** The open amount and state of a document after its allocations changed (test stand-in for app.document_open). */
  function refreshInvoice(inv: DemoInvoice) {
    const live = [...allocations.values()].filter((a) => a.documentId === inv.id && !a.released);
    const paid = live.reduce((s, a) => s + a.amountCentimes, 0);
    const pending = live.filter((a) => payments.get(a.paymentId)!.status !== 'cleared').length > 0;
    inv.openCentimes = Math.max(0, inv.ttcCentimes - paid);
    inv.paymentState = paid === 0 ? 'not_paid' : inv.openCentimes > 0 ? 'partial' : pending ? 'in_payment' : 'paid';
    if (inv.openCentimes === 0) inv.overdueDays = null;
    inv.payments = [...allocations.values()]
      .filter((a) => a.documentId === inv.id)
      .map((a) => {
        const p = payments.get(a.paymentId)!;
        return { allocationId: a.allocationId, paymentId: p.id, number: p.number, year: p.year, method: p.method, status: p.status, paidOn: p.paidOn, amountCentimes: a.amountCentimes, released: a.released };
      });
  }
  function refreshBill(b: DemoBill) {
    const live = [...allocations.values()].filter((a) => a.documentId === b.id && !a.released);
    const paid = live.reduce((s, a) => s + a.amountCentimes, 0);
    b.openCentimes = Math.max(0, (b.totalCentimes ?? 0) - paid);
    b.paymentState = paid === 0 ? 'not_paid' : b.openCentimes > 0 ? 'partial' : 'paid';
    b.payments = [...allocations.values()]
      .filter((a) => a.documentId === b.id)
      .map((a) => {
        const p = payments.get(a.paymentId)!;
        return { allocationId: a.allocationId, paymentId: p.id, number: p.number, year: p.year, method: p.method, status: p.status, paidOn: p.paidOn, amountCentimes: a.amountCentimes, released: a.released };
      });
  }
  function refreshPayment(p: DemoPayment) {
    const mine = [...allocations.values()].filter((a) => a.paymentId === p.id);
    p.allocatedCentimes = mine.filter((a) => !a.released).reduce((s, a) => s + a.amountCentimes, 0);
    p.allocations = mine.map((a) => {
      const inv = invoices.get(a.documentId);
      return { documentId: a.documentId, displayNumber: inv?.displayNumber ?? inv?.openingRef ?? null, amountCentimes: a.amountCentimes, released: a.released };
    });
  }
  const refreshDoc = (docId: string) => {
    const inv = invoices.get(docId);
    if (inv) refreshInvoice(inv);
    const b = bills.get(docId);
    if (b) refreshBill(b);
  };

  const listPayments = (direction: 'in' | 'out') => (q: ListQuery) => {
    let rows = [...payments.values()].filter((p) => p.direction === direction);
    const status = q.filters.filter((f) => ['recorded', 'deposited', 'cleared', 'bounced', 'cancelled'].includes(f));
    if (status.length) rows = rows.filter((r) => status.includes(r.status));
    const method = q.filters.filter((f) => ['cash', 'cheque', 'transfer', 'lcn'].includes(f));
    if (method.length) rows = rows.filter((r) => method.includes(r.method));
    if (q.search?.field === 'partner') rows = rows.filter((r) => (r.partnerName ?? '').toLowerCase().includes(q.search!.text.toLowerCase()));
    rows.sort((a, b) => (a.paidOn < b.paidOn ? 1 : a.paidOn > b.paidOn ? -1 : a.id.localeCompare(b.id)));
    return page(
      rows.map(({ direction: _d, bankName: _b, drawerName: _r, note: _n, createdAt: _c, allocations: _a, ...r }) => r),
      q,
    );
  };

  const MOVES: Record<string, string[]> = {
    'cheque:recorded': ['deposited', 'cleared', 'bounced', 'cancelled'],
    'lcn:recorded': ['deposited', 'cleared', 'bounced', 'cancelled'],
    'cheque:deposited': ['cleared', 'bounced'],
    'lcn:deposited': ['cleared', 'bounced'],
    'cheque:cleared': ['bounced'],
    'lcn:cleared': ['bounced'],
    'cash:cleared': ['cancelled'],
    'transfer:cleared': ['cancelled'],
  };
  const setStatus = (direction: 'in' | 'out') => (raw: unknown): Answer => {
    const i = raw as OpInput<typeof paymentsSetStatus>;
    return once(i.clientEventId, i, () => {
      const p = payments.get(i.paymentId);
      if (!p || p.direction !== direction) return fail(404, 'not_found');
      if (!(MOVES[`${p.method}:${p.status}`] ?? []).includes(i.status)) return fail(409, 'invalid_transition');
      if (i.statusOn > today) return fail(400, 'invalid_date');
      p.status = i.status;
      if (i.status === 'bounced' || i.status === 'cancelled') for (const a of allocations.values()) if (a.paymentId === p.id) a.released = true;
      refreshPayment(p);
      for (const a of allocations.values()) if (a.paymentId === p.id) refreshDoc(a.documentId);
      return data({ id: p.id });
    });
  };
  // Art. 193 as the database decides it (0327, ledger off in the demo): cash on a document of 20 000 DH or
  // more warns unless an exception is DOCUMENTED (a reference) and is a returned cheque, a justified bank
  // deposit, or raw agricultural produce not traded between traders. Saved per event, stable on retry.
  const writeWarnings = new Map<string, boolean>();
  const art193 = (method: string, documentId: string, fiscal: Art193Evidence) =>
    art193Warns(method, invoices.get(documentId)?.ttcCentimes ?? bills.get(documentId)?.totalCentimes ?? 0, fiscal);
  const noteWarning = (eventId: string, warned: boolean) => {
    if (!writeWarnings.has(eventId)) writeWarnings.set(eventId, warned);
  };
  const allocate = (direction: 'in' | 'out') => (raw: unknown): Answer => {
    const i = raw as OpInput<typeof paymentsAllocate>;
    return once(i.clientEventId, i, () => {
      const p = payments.get(i.paymentId);
      const inv = direction === 'in' ? invoices.get(i.documentId) : undefined;
      const b = direction === 'out' ? bills.get(i.documentId) : undefined;
      if (!p || p.direction !== direction || (!inv && !b)) return fail(404, 'not_found');
      if (p.status === 'bounced' || p.status === 'cancelled') return fail(409, 'invalid_transition');
      const partner = inv ? inv.customerId : b!.supplierId;
      if (partner !== p.partnerId) return fail(400, 'partner_mismatch');
      const open = inv ? inv.openCentimes : b!.openCentimes;
      if (i.amountCentimes > p.amountCentimes - p.allocatedCentimes || open === null || i.amountCentimes > open) return fail(400, 'over_allocated');
      const allocationId = id('8021', ++seq);
      allocations.set(allocationId, { allocationId, paymentId: p.id, documentId: i.documentId, amountCentimes: i.amountCentimes, released: false });
      refreshPayment(p);
      refreshDoc(i.documentId);
      noteWarning(i.clientEventId, art193(p.method, i.documentId, i.fiscal));
      return data({ id: allocationId });
    });
  };
  const release = (direction: 'in' | 'out') => (raw: unknown): Answer => {
    const i = raw as OpInput<typeof paymentsReleaseAllocation>;
    return once(i.clientEventId, i, () => {
      const a = allocations.get(i.allocationId);
      if (!a || payments.get(a.paymentId)!.direction !== direction) return fail(404, 'not_found');
      if (a.released) return fail(409, 'already_decided');
      a.released = true;
      refreshPayment(payments.get(a.paymentId)!);
      refreshDoc(a.documentId);
      return data({ id: a.allocationId });
    });
  };
  const record = (direction: 'in' | 'out') => (raw: unknown): Answer => {
    const i = raw as OpInput<typeof paymentsRecord> & { supplierId?: string };
    return once(i.clientEventId, i, () => {
      const partnerId = direction === 'in' ? (i as OpInput<typeof paymentsRecord>).customerId : (i as unknown as OpInput<typeof supplierPaymentsRecord>).supplierId;
      const name = direction === 'in' ? DEMO_CUSTOMERS.find((c) => c.id === partnerId)?.name : suppliers.get(partnerId)?.name;
      if (!name) return fail(404, 'not_found');
      if ((i.method === 'cheque' || i.method === 'lcn') && !i.instrument.instrumentNumber) return fail(400, 'invalid_input');
      const pid = id(direction === 'in' ? '8022' : '8023', ++seq);
      const p = payment({ id: pid, number: 20 + seq, method: i.method, status: i.method === 'cash' || i.method === 'transfer' ? 'cleared' : 'recorded', amountCentimes: i.amountCentimes, paidOn: i.paidOn, dueDate: i.instrument.dueDate ?? null, instrumentNumber: i.instrument.instrumentNumber ?? null, bankName: i.instrument.bankName ?? null, partnerId, partnerName: name }, direction);
      payments.set(pid, p);
      for (const al of i.allocations) {
        const allocationId = id('8021', ++seq);
        allocations.set(allocationId, { allocationId, paymentId: pid, documentId: al.documentId, amountCentimes: al.amountCentimes, released: false });
        refreshDoc(al.documentId);
      }
      refreshPayment(p);
      noteWarning(i.clientEventId, i.allocations.some((al) => art193(i.method, al.documentId, al.fiscal)));
      return data({ id: pid });
    });
  };

  const billRow = (b: DemoBill): OpOutput<typeof billsList>['rows'][number] => {
    const { checkReason: _c, photoPath: _p, creditCentimes: _r, payments: _y, madeWithoutFile: _m, fromPurchaseOrder: _po, fileCheck: _f, lines: _l, fiscalOperation: _o, ...r } = b;
    return r;
  };
  const billHash = (b: DemoBill) => JSON.stringify([b.supplierId, b.supplierRef, b.invoiceDate, b.dueDate, b.totalCentimes, b.vatCentimes, b.lines, b.photoPath]);
  const approvedHash = new Map<string, string>();
  for (const b of bills.values()) if (b.fileCheck?.status === 'approved') approvedHash.set(b.id, billHash(b));

  const registers = [
    { id: id('8024', 1), name: 'Caisse atelier', photoPath: null, active: true, isDefault: false, balanceCentimes: 1_250_075 },
    { id: id('8024', 2), name: 'Ancienne caisse', photoPath: null, active: false, isDefault: false, balanceCentimes: 0 },
  ];
  const entries: FixtureEntry[] = [
    fixture(accountingDashboard, opts.dashboard ?? demoDashboard()),
    fixture(cashRegisters, () => registers.map((r) => ({ ...r }))),
    fixture(cashSetDefaultRegister, ({ registerId }) => {
      for (const r of registers) r.isDefault = r.id === registerId;
      return { id: registerId };
    }),
    fixture(paymentsList, listPayments('in')),
    fixture(supplierPaymentsList, listPayments('out')),
    fixture(paymentsGet, (i) => {
      const p = payments.get(i.paymentId);
      return p && p.direction === 'in' ? p : null;
    }),
    fixture(supplierPaymentsGet, (i) => {
      const p = payments.get(i.paymentId);
      return p && p.direction === 'out' ? p : null;
    }),
    { op: paymentsSetStatus, answer: setStatus('in') },
    { op: supplierPaymentsSetStatus, answer: setStatus('out') },
    { op: paymentsAllocate, answer: allocate('in') },
    { op: supplierPaymentsAllocate, answer: allocate('out') },
    { op: paymentsReleaseAllocation, answer: release('in') },
    { op: supplierPaymentsReleaseAllocation, answer: release('out') },
    { op: paymentsRecord, answer: record('in') },
    { op: supplierPaymentsRecord, answer: record('out') },
    fixture(paymentsWriteWarning, (i) => ({ art193Warning: writeWarnings.get(i.clientEventId) ?? false })),
    // app.withholding_advice, in short: all the VAT of works and services received, 75 % of the services sold
    fixture(fiscalWithholdingAdvice, (i) => {
      const inv = i.direction === 'in' ? invoices.get(i.documentId) : undefined;
      const b = i.direction === 'out' ? bills.get(i.documentId) : undefined;
      const nature = (inv as { fiscalOperation?: string } | undefined)?.fiscalOperation ?? b?.fiscalOperation ?? 'GOODS';
      const total = inv?.ttcCentimes ?? b?.totalCentimes ?? 0;
      const open = inv?.openCentimes ?? b?.openCentimes ?? 0;
      if (nature === 'GOODS' || (i.grossCentimes ?? 0) > open) return null;
      const on = (g: number) => Math.round(Math.round(((inv?.vatCentimes ?? b?.vatCentimes ?? 0) * g) / total) * (inv ? 0.75 : 1));
      let gross = i.grossCentimes ?? open;
      // the money typed: the part of the document whose net it is
      if (i.amountCentimes !== undefined && i.amountCentimes < open - on(open)) {
        gross = Math.round((i.amountCentimes * open) / (open - on(open)));
        while (gross - on(gross) > i.amountCentimes) gross--;
        while (gross - on(gross) < i.amountCentimes) gross++;
      }
      const withheld = on(gross);
      return { grossCentimes: gross, withheldCentimes: withheld, netCentimes: gross - withheld, reason: inv ? 'service_public' as const : nature === 'EQUIPMENT_WORKS' ? 'works' as const : 'service_person' as const, certificateValid: false, presumed: false, required: false };
    }),
    { op: fiscalPurchaseSet, answer: (raw) => {
      const i = raw as OpInput<typeof fiscalPurchaseSet>;
      const b = bills.get(i.id);
      if (!b) return fail(404, 'not_found');
      if (b.payments.some((p) => !p.released)) return fail(409, 'document_linked');
      b.fiscalOperation = i.operation;
      return data({ ok: true });
    } },
    fixture(billsList, (q) => {
      let rows = [...bills.values()];
      if (q.supplierId) rows = rows.filter(r => r.supplierId === q.supplierId);
      const status = q.filters.filter((f) => ['proposed', 'needs_check', 'confirmed', 'rejected', 'cancelled'].includes(f));
      if (status.length) rows = rows.filter((r) => (status as string[]).includes(r.status));
      // BTP-003: opening bills are listed with the invoices (as the server)
      const kinds = q.filters.flatMap((f) => (f === 'invoices' ? ['invoice', 'opening'] : f === 'credit_notes' ? ['credit_note'] : []));
      if (kinds.length) rows = rows.filter((r) => kinds.includes(r.kind));
      const pay = q.filters.filter((f) => f === 'unpaid' || f === 'paid' || f === 'overdue');
      if (pay.length)
        rows = rows.filter(
          (r) =>
            (pay.includes('unpaid') && (r.openCentimes ?? 0) > 0) ||
            (pay.includes('paid') && (r.paymentState === 'paid' || r.paymentState === 'in_payment')) ||
            (pay.includes('overdue') && (r.overdueDays ?? 0) > 0),
        );
      if (q.filters.includes('without_file')) rows = rows.filter((r) => r.withoutFile);
      if (q.search?.field === 'supplier') rows = rows.filter((r) => (r.supplierName ?? '').toLowerCase().includes(q.search!.text.toLowerCase()));
      // FW2: as the server (duplicate_document's comparison): case and outer spaces ignored
      if (q.search?.field === 'reference') rows = rows.filter((r) => (r.supplierRef ?? '').trim().toLowerCase() === q.search!.text.trim().toLowerCase());
      rows.sort((a, b) => ((a.invoiceDate ?? '') < (b.invoiceDate ?? '') ? 1 : (a.invoiceDate ?? '') > (b.invoiceDate ?? '') ? -1 : b.id.localeCompare(a.id)));
      // as the server: the footer sums the CONFIRMED rows only (BTP-007 / FIN-04)
      const shown = rows.map(billRow);
      const confirmed = shown.filter((r) => r.status === 'confirmed');
      const ttc = confirmed.reduce((n, r) => n + (r.totalCentimes ?? 0), 0);
      return { ...page(shown, q), totals: { count: shown.length, htCentimes: confirmed.length ? ttc : 0, ttcCentimes: ttc, openCentimes: null } };
    }),
    fixture(billsGet, (i) => {
      const b = bills.get(i.billId);
      if (!b) return null;
      // an edit or a file attached since the Checker's approval: the approval no longer covers the bill
      if (b.fileCheck && approvedHash.has(b.id)) b.fileCheck = { ...b.fileCheck, matchesCurrent: approvedHash.get(b.id) === billHash(b) };
      return b;
    }),
    {
      op: billsPropose,
      answer: (raw) => {
        const i = raw as OpInput<typeof billsPropose>;
        return once(i.clientEventId, i, () => {
          const s = suppliers.get(i.header.supplierId);
          if (!s) return fail(404, 'not_found');
          const n = 100 + ++seq;
          const missing = i.header.totalCentimes === null || i.lines.length === 0;
          const b = bill(n, {
            status: missing ? 'needs_check' : 'proposed',
            kind: i.kind,
            supplierId: s.id,
            supplierName: s.name,
            supplierRef: i.header.supplierRef,
            invoiceDate: i.header.invoiceDate,
            dueDate: i.header.dueDate,
            totalCentimes: i.header.totalCentimes,
            vatCentimes: i.header.vatCentimes,
            checkReason: missing ? 'totals_mismatch' : null,
            photoPath: i.fileId ? `file:${i.fileId}` : null,
            withoutFile: i.fileId === null,
            madeWithoutFile: i.fileId === null,
            fromPurchaseOrder: i.purchaseOrderId != null,
            fiscalOperation: i.fiscalOperation ?? 'GOODS',
            lines: i.lines.map((l, x) => ({ position: x + 1, itemId: l.itemId ?? null, description: l.description ?? null, qty: l.qty === undefined ? null : String(l.qty), lineTotalCentimes: l.lineTotalCentimes ?? null, vatCentimes: l.vatCentimes ?? null, vatRateBp: l.vatRateBp ?? null })),
          });
          bills.set(b.id, b);
          return data({ id: b.id });
        });
      },
    },
    {
      op: billsUpdate,
      answer: (raw) => {
        const i = raw as OpInput<typeof billsUpdate>;
        const b = bills.get(i.billId);
        if (!b) return fail(404, 'not_found');
        if (b.status !== 'proposed' && b.status !== 'needs_check') return fail(409, 'already_decided');
        const h = i.header;
        if (h.supplierId) {
          const s = suppliers.get(h.supplierId);
          if (!s) return fail(404, 'not_found');
          Object.assign(b, { supplierId: s.id, supplierName: s.name });
        }
        for (const key of ['supplierRef', 'invoiceDate', 'dueDate', 'totalCentimes', 'vatCentimes'] as const) if (h[key] !== undefined) Object.assign(b, { [key]: h[key] });
        if (i.fiscalOperation) b.fiscalOperation = i.fiscalOperation;
        if (i.lines) b.lines = i.lines.map((l, x) => ({ position: x + 1, itemId: l.itemId ?? null, description: l.description ?? null, qty: l.qty === undefined ? null : String(l.qty), lineTotalCentimes: l.lineTotalCentimes ?? null, vatCentimes: l.vatCentimes ?? null, vatRateBp: l.vatRateBp ?? null }));
        const missing = b.totalCentimes === null || b.lines.length === 0;
        b.status = missing ? 'needs_check' : 'proposed';
        b.checkReason = missing ? 'totals_mismatch' : null;
        return data({ ok: true });
      },
    },
    {
      op: billsAttachFile,
      answer: (raw) => {
        const i = raw as OpInput<typeof billsAttachFile>;
        const b = bills.get(i.billId);
        if (!b) return fail(404, 'not_found');
        if (b.status === 'rejected') return fail(409, 'already_decided');
        if (b.photoPath === `file:${i.fileId}`) return data({ id: b.id });
        if (b.photoPath !== null) return fail(409, 'already_decided');
        if (attached.includes(i.fileId) || [...bills.values()].some((x) => x.photoPath === `file:${i.fileId}`)) return fail(409, 'file_in_use');
        attached.push(i.fileId);
        b.photoPath = `file:${i.fileId}`;
        b.withoutFile = false;
        if (b.fromPurchaseOrder && b.fileCheck?.status === 'waiting') b.fileCheck = null;
        else if (b.fileCheck) b.fileCheck = { ...b.fileCheck, matchesCurrent: false };
        return data({ id: b.id });
      },
    },
    {
      op: billsRequestCheck,
      answer: (raw) => {
        const i = raw as OpInput<typeof billsRequestCheck>;
        const b = bills.get(i.billId);
        if (!b) return fail(404, 'not_found');
        if (!b.withoutFile && (!b.madeWithoutFile || b.fromPurchaseOrder)) return fail(400, 'invalid_event');
        if (b.status !== 'proposed' && b.status !== 'needs_check') return fail(409, 'already_decided');
        // 0935 (G10): the posting rule on the invoice date, before any check is opened
        if (!b.invoiceDate || b.invoiceDate > new Date().toISOString().slice(0, 10)) return fail(400, 'invalid_date');
        if (b.fileCheck?.status === 'waiting' && b.fileCheck.matchesCurrent) return data({ checkId: b.fileCheck.checkId });
        b.fileCheck = { ...check('waiting'), checkId: id('8017', 10 + ++seq) };
        approvedHash.delete(b.id);
        return data({ checkId: b.fileCheck.checkId });
      },
    },
    {
      op: billsConfirm,
      answer: (raw) => {
        const i = raw as OpInput<typeof billsConfirm>;
        return once(i.clientEventId, i, () => {
          const b = bills.get(i.billId);
          if (!b) return fail(404, 'not_found');
          if (b.status !== 'proposed') return fail(409, 'already_decided');
          if ((b.withoutFile || (b.madeWithoutFile && !b.fromPurchaseOrder)) && !(b.fileCheck?.status === 'approved' && approvedHash.get(b.id) === billHash(b))) return fail(409, 'check_required');
          // 0026 / 0901: the same supplier, kind and number (case and spaces ignored) already confirmed
          const ref = (x: string | null) => (x ?? '').trim().toLowerCase();
          if (ref(b.supplierRef) !== '' && [...bills.values()].some((d) => d.id !== b.id && d.status === 'confirmed' && d.kind === b.kind && d.supplierId === b.supplierId && ref(d.supplierRef) === ref(b.supplierRef))) return fail(409, 'duplicate_document');
          b.status = 'confirmed';
          b.number = 10 + seq;
          b.year = 2026;
          if (opts.supplierPaymentsView !== false) refreshBill(b);
          return data({ id: b.id });
        });
      },
    },
    {
      op: billsReject,
      answer: (raw) => {
        const b = bills.get((raw as OpInput<typeof billsReject>).billId);
        if (!b) return fail(404, 'not_found');
        if (b.status !== 'proposed' && b.status !== 'needs_check') return fail(409, 'already_decided');
        b.status = 'rejected';
        return data({ ok: true });
      },
    },
    fixture(suppliersList, (q) => {
      let rows = [...suppliers.values()].filter((s) => (q.filters.includes('archived') ? !s.active : q.filters.includes('active') ? s.active : true));
      if (q.search?.field === 'all') rows = rows.filter((r) => partnerMatches(r, q.search!.text));
      if (q.search?.field === 'name') rows = rows.filter((r) => searchFold(r.name).includes(searchFold(q.search!.text)));
      if (q.search?.field === 'city') rows = rows.filter((r) => searchFold(r.city).includes(searchFold(q.search!.text)));
      rows.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
      return page(
        rows.map((s) => ({ id: s.id, name: s.name, photoPath: s.photoPath, legalName: s.legalName, ice: s.ice, city: s.city, phone: s.phone, active: s.active })),
        q,
      );
    }),
    fixture(suppliersGet, (i) => suppliers.get(i.supplierId) ?? null),
    {
      op: suppliersCreate,
      answer: (raw) => {
        const i = raw as OpInput<typeof suppliersCreate>;
        const sid = supplierId(100 + ++seq);
        const l = i.legal ?? {};
        suppliers.set(sid, { id: sid, name: i.name, photoPath: 'placeholder:web', legalName: l.legalName ?? null, ice: l.ice ?? null, taxId: l.taxId ?? null, tradeRegister: l.tradeRegister ?? null, tradeRegisterCity: l.tradeRegisterCity ?? null, professionalTax: l.professionalTax ?? null, address: l.address ?? null, city: l.city ?? null, phone: l.phone ?? null, isCompany: l.isCompany ?? true, paymentTermsDays: l.paymentTermsDays ?? null, active: true, activityState: 'none', checkStatus: 'waiting', purchaseOrderCount: 0, billCount: 0, ...demoTaxCertificate(l.taxCertificateDate ?? null), vatWithholding: { worksBp: 0, servicesBp: 0, servicesPresumed: false } });
        return data({ id: sid });
      },
    },
    {
      op: suppliersUpdate,
      answer: (raw) => {
        const i = raw as OpInput<typeof suppliersUpdate>;
        const s = suppliers.get(i.supplierId);
        if (!s) return fail(404, 'not_found');
        const { taxCertificateChange: _taxCertificateChange, ...fields } = i.fields;
        Object.assign(s, fields);
        if (i.fields.taxCertificateDate !== undefined) Object.assign(s, demoTaxCertificate(i.fields.taxCertificateDate), {
          taxCertificateWasRecorded: s.taxCertificateWasRecorded === true || i.fields.taxCertificateDate !== null || i.fields.taxCertificateChange !== undefined,
        });
        if (['legalName', 'ice', 'taxId', 'tradeRegister', 'tradeRegisterCity', 'professionalTax', 'address', 'city', 'isCompany'].some((k) => k in i.fields)) s.checkStatus = 'waiting';
        return data({ ok: true });
      },
    },
    fixture(instrumentsRejectionReasons, (i) =>
      DEMO_REJECTION_REASONS.filter((r) => !i.kind || r.appliesTo === 'both' || r.appliesTo === i.kind),
    ),
  ];

  return { entries, payments, bills, suppliers, invoices, allocations };
}

export type DemoVatRate = OpOutput<typeof vatRates>[number];

/** The five rates of a company made before 0653 (7 % / 14 % still active: a new company gets them inactive). */
export function demoVatRates(): DemoVatRate[] {
  return [
    { rateBp: 2000, label: 'TVA 20 %', active: true },
    { rateBp: 1400, label: 'TVA 14 %', active: true },
    { rateBp: 1000, label: 'TVA 10 %', active: true },
    { rateBp: 700, label: 'TVA 7 %', active: true },
    { rateBp: 0, label: 'Exonéré (0 %)', active: true },
  ];
}

/**
 * Taxes (C-67): vat.rates over one in-memory list and vat.save_rate (company.edit, PIN: pin_required until the
 * step-up route answered, then fresh). The rate is the key: create (Nouveau, 0653) adds a new rate, a known one ->
 * vat_rate_exists; otherwise a known rate gets its label / active, a new one is added. Refusals as the database:
 * invalid_amount (outside 0..10000), invalid_event (label over 60 characters), vat_rate_retired (from 2026: creating
 * a rate outside 0 / 10 / 20 %, or saving one active).
 */
export function taxesServer(opts: { rates?: DemoVatRate[]; fresh?: boolean; canEdit?: boolean } = {}) {
  const state = { rates: opts.rates ?? demoVatRates(), fresh: opts.fresh ?? false, saved: 0 };
  const fail = (status: number, code: string): Answer => ({ status, body: { code } });
  const entries: FixtureEntry[] = [
    { op: vatRates, answer: () => data(state.rates) },
    {
      op: vatSaveRate,
      answer: (raw) => {
        if (!state.fresh) return fail(401, 'pin_required');
        if (opts.canEdit === false) return fail(403, 'forbidden_role');
        const i = raw as OpInput<typeof vatSaveRate>;
        if (i.rateBp < 0 || i.rateBp > 10000) return fail(400, 'invalid_amount');
        if (i.label !== null && i.label.length > 60) return fail(400, 'invalid_event');
        const label = i.label === null || i.label.trim() === '' ? null : i.label.trim();
        const known = state.rates.find((r) => r.rateBp === i.rateBp);
        if ((i.create || i.active) && isRetiredRate(i.rateBp, null)) return fail(400, 'vat_rate_retired');
        if (i.create && known) return fail(409, 'vat_rate_exists');
        if (known) Object.assign(known, { label, active: i.active });
        else state.rates.push({ rateBp: i.rateBp, label, active: i.active });
        state.saved += 1;
        return data({ id: id('8030', i.rateBp + 1) });
      },
    },
  ];
  const routes: RouteFixtures = {
    'POST /v1/auth/step-up': () => {
      state.fresh = true;
      return { status: 200, body: { ok: true } };
    },
  };
  return { entries, routes, state };
}
