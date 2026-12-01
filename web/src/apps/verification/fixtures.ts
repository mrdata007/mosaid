// Invented sample data for the Checker screens (no company data in git): one in-memory server for checks.waiting,
// checks.get, checks.decide and the subject reads (workers.identity_check, customers.get, suppliers.get,
// invoices.get; W10b: the Marchés reads of the invented Marchés server, as the Checker). The decide answers follow
// the database: a check decided once -> 409 already_decided; the person who asked a bill / worker / Marchés check
// (or proposed the bill) -> 403 forbidden_role unless the owner (then flagged selfApproved; 0076, 0080, 0100 F3). A
// Marchés decision is passed to the Marchés server (the bid / caution approved there too). Times are fixed around
// VERIF_NOW so the ages and baselines do not move.
import { checksBulkIds, checksCount, checksDecideCompanyLegal, checksDecideMany, checksPage, checksDecide, companyQualificationsList, contractsGet, customersGet, decomptesGet, guaranteesGet, invoicesGet, suppliersGet, tenderLinesList, tenderRequirementsList, tendersGet, workersIdentityCheck, type OpInput, type OpOutput } from '@erp/contract';
import { fixture, type Answer, type FixtureEntry } from '../../api/transport';
import { DEMO_USER_ID } from '../fixtures';
import { CONTRACT_CODES, contractsServer } from '../marches/contract-fixtures';
import { lotId, marchesServer, qualificationId, ROLE_CODES, tenderId, type MarchesServer } from '../marches/fixtures';
import { ageDays, checksGetAny, checksWaitingAny, subjectOf, type CheckDetail, type WaitingRow } from './logic';

/** "Now" of every fixture and e2e clock: 18/11/2026 10:00 (Casablanca = UTC+1). */
export const VERIF_NOW = '2026-11-18T09:00:00Z';

const id = (n: number) => `00000000-0000-4000-8000-00000000c${String(n).padStart(3, '0')}`;

export const CK = {
  bill: id(1),
  billChanged: id(2),
  billMine: id(3),
  worker: id(4),
  customer: id(5),
  supplier: id(6),
  invoice: id(7),
  tender: id(8),
  company: id(9),
  decided: id(10),
  guarantee: id(11),
  qualification: id(12),
  unknown: id(13),
  /** MP3 (only with options.mp3): the terms of contract M-001, the buyer's approved décompte n° 1. */
  terms: id(14),
  decompte: id(15),
} as const;

export const PEOPLE = {
  karim: { id: id(101), name: 'Karim Saisie' },
  hassan: { id: id(102), name: 'Hassan Bureau' },
  /** The signed-in person of the tests (Samir Démo): the Checker. */
  me: { id: DEMO_USER_ID, name: 'Samir Démo' },
} as const;

const SUBJECT = {
  billA: id(201),
  billB: id(202),
  billC: id(203),
  employee: id(204),
  customer: id(205),
  supplier: id(206),
  invoice: id(207),
  tender: tenderId(3),
  company: id(209),
} as const;

export const FACE_FILE = id(301);
const ID_DOCUMENT = id(302);

const at = (daysAgo: number, hour = 9) => new Date(Date.parse(VERIF_NOW) - daysAgo * 86_400_000 + (hour - 9) * 3_600_000).toISOString();

type Line = NonNullable<CheckDetail['bill']>['lines'][number];
const line = (position: number, description: string, qty: string, unit: number, rateBp = 2000): Line => {
  const ht = Math.round(Number(qty) * unit);
  const vat = Math.round((ht * rateBp) / 10_000);
  // FW2 (MOS-UX-012): as checks.get sends it (0935), the unit price of a bill line is its TTC total over its quantity
  return { position, description, qty, unitPriceCentimes: Math.round((ht + vat) / Number(qty)), vatCentimes: vat, vatRateBp: rateBp, lineTotalCentimes: ht + vat, htCentimes: ht };
};

interface BillSpec {
  subject: string;
  supplierName: string;
  supplierRef: string;
  invoiceDate: string;
  lines: Line[];
  proposedBy: { id: string; name: string };
  fileAttached?: boolean;
}

const totals = (lines: Line[]) => ({
  totalCentimes: lines.reduce((s, l) => s + (l.lineTotalCentimes ?? 0), 0),
  vatCentimes: lines.reduce((s, l) => s + (l.vatCentimes ?? 0), 0),
});

const askedBill = (b: BillSpec): NonNullable<WaitingRow['bill']> => ({
  supplierName: b.supplierName,
  supplierRef: b.supplierRef,
  invoiceDate: b.invoiceDate,
  ...totals(b.lines),
  fileAttached: false,
  lines: b.lines.map(({ position: _p, htCentimes: _h, ...l }) => l),
});

const currentBill = (b: BillSpec, changed: boolean): NonNullable<CheckDetail['bill']> => ({
  id: b.subject,
  kind: 'invoice',
  status: 'needs_check',
  supplierName: b.supplierName,
  supplierRef: b.supplierRef,
  invoiceDate: b.invoiceDate,
  dueDate: null,
  ...totals(b.lines),
  fileAttached: b.fileAttached ?? false,
  proposedBy: b.proposedBy.id,
  proposedByName: b.proposedBy.name,
  contentChanged: changed,
  lines: b.lines,
});

const BILL_A: BillSpec = {
  subject: SUBJECT.billA,
  supplierName: 'Quincaillerie Atlas',
  supplierRef: 'QA-1182',
  invoiceDate: '2026-11-15',
  lines: [line(1, 'Vis inox 6 x 40 (boîte de 200)', '4', 8_500), line(2, 'Chevilles nylon 8 mm', '10', 1_250)],
  proposedBy: PEOPLE.karim,
};
const BILL_B: BillSpec = {
  subject: SUBJECT.billB,
  supplierName: 'Bois du Nord',
  supplierRef: 'BN-77',
  invoiceDate: '2026-11-12',
  lines: [line(1, 'Contreplaqué 18 mm', '6', 32_000)],
  proposedBy: PEOPLE.karim,
};
/** BILL_B as it is now: a line was raised after the check was asked. */
const BILL_B_NOW: BillSpec = { ...BILL_B, lines: [line(1, 'Contreplaqué 18 mm', '8', 32_000)] };
const BILL_C: BillSpec = {
  subject: SUBJECT.billC,
  supplierName: 'Peintures Sahara',
  supplierRef: 'PS-0410',
  invoiceDate: '2026-11-17',
  lines: [line(1, 'Vernis mat 5 L', '2', 21_000)],
  proposedBy: PEOPLE.me,
};

export interface VerificationOptions {
  /** A queue of synthetic contact cards for paging and bulk decisions. */
  contactCount?: number;
  /** The signed-in person is the company owner (may approve his own bill / worker, flagged selfApproved). */
  isOwner?: boolean;
  /** Only these checks are waiting (default: all of them but CK.decided). */
  only?: string[];
  /** The Marchés server the tender / caution / qualification reads come from (default: a new one, Checker rights). */
  marches?: MarchesServer;
  /** MP3: also a contract_terms and a decompte_approved check, read from the invented contracts server (Checker rights). */
  mp3?: boolean;
}

interface CheckState {
  detail: CheckDetail;
  asked: WaitingRow['bill'];
  note: string | null;
  partnerName?: string;
  batchSize?: number;
}

export function verificationServer(opts: VerificationOptions = {}) {
  const mp = opts.marches ?? marchesServer({ codes: ROLE_CODES.checker });
  const caution = mp.guarantees.find((g) => g.lotId === lotId(1))!;
  const base = (n: string, subjectType: string, subjectId: string, by: { id: string; name: string }, daysAgo: number, hour?: number): CheckDetail => ({
    id: n,
    subjectType,
    subjectId,
    subjectRev: 1,
    status: 'waiting',
    requestedBy: by.id,
    requestedByName: by.name,
    requestedAt: at(daysAgo, hour),
    decidedBy: null,
    decidedByName: null,
    decidedAt: null,
    selfApproved: false,
    bill: null,
    companyLegal: null,
  });
  const SUBJECT_LABELS: Record<string, string> = { worker_identity: 'Youssef Amrani', tender_bid: 'AO 14/2026 — Aménagement de la voirie', company_qualification: 'Travaux de bâtiment — QC-2025-1183', invoice: 'Riad Essaouira SARL' };
  const checks = new Map<string, CheckState>();
  const put = (detail: CheckDetail, asked: WaitingRow['bill'] = null) => checks.set(detail.id, { detail, asked, note: null });
  put({ ...base(CK.bill, 'supplier_invoice', SUBJECT.billA, PEOPLE.karim, 2), bill: currentBill(BILL_A, false) }, askedBill(BILL_A));
  put({ ...base(CK.billChanged, 'supplier_invoice', SUBJECT.billB, PEOPLE.karim, 4), bill: currentBill(BILL_B_NOW, true) }, askedBill(BILL_B));
  put({ ...base(CK.billMine, 'supplier_invoice', SUBJECT.billC, PEOPLE.me, 0, 8), bill: currentBill(BILL_C, false) }, askedBill(BILL_C));
  put(base(CK.worker, 'worker_identity', SUBJECT.employee, PEOPLE.hassan, 1));
  put(base(CK.customer, 'customer', SUBJECT.customer, PEOPLE.hassan, 8));
  put(base(CK.supplier, 'supplier', SUBJECT.supplier, PEOPLE.karim, 3));
  put(base(CK.invoice, 'invoice', SUBJECT.invoice, PEOPLE.hassan, 1, 11));
  // MP1 (W10b): the bid of AO 14/2026, its caution (asked by the signed-in person: F3), the qualification certificate
  put(base(CK.tender, 'tender_bid', SUBJECT.tender, PEOPLE.hassan, 0, 7));
  put({ ...base(CK.guarantee, 'guarantee', caution.id, PEOPLE.me, 0, 6), subjectRev: caution.rev });
  put(base(CK.qualification, 'company_qualification', qualificationId(1), PEOPLE.karim, 1, 8));
  // a subject this version does not know (a later app)
  put(base(CK.unknown, 'future_subject', id(210), PEOPLE.hassan, 0, 5));
  const companySnapshot = {
    legalName: 'Atelier Démo SARL',
    legalForm: 'SARL',
    capitalText: '100 000 DH',
    ice: '001234567000089',
    taxId: '40211876',
    tradeRegister: '12345',
    tradeRegisterCity: 'Casablanca',
    professionalTax: '50123456',
    cnssNumber: '118374620',
    address: '14 rue des Artisans',
    city: 'Casablanca',
    phone: '+212522000001',
    email: 'contact@atelier-demo.example',
    bankName: 'Banque Populaire',
    bankAccount: '101010101010101010101010',
  };
  put({
    ...base(CK.company, 'company_legal', SUBJECT.company, PEOPLE.hassan, 10),
    companyLegal: { legalRev: 1, contentChanged: false, asked: companySnapshot, current: companySnapshot },
  });
  // MP3 (0130 / 0132): contract M-001's terms and its décompte n° 1 as the buyer approved it
  const ks = opts.mp3 ? contractsServer(mp, { codes: CONTRACT_CODES.checker }) : null;
  if (ks) {
    const k = ks.contracts[0]!;
    const d = ks.decomptes.find((x) => x.contractId === k.id) ?? ks.decomptes[0]!;
    put({ ...base(CK.terms, 'contract_terms', k.id, PEOPLE.hassan, 0, 9), subjectRev: k.termsRev });
    put({ ...base(CK.decompte, 'decompte_approved', d.id, PEOPLE.karim, 0, 9), subjectRev: d.rev });
  }
  put({ ...base(CK.decided, 'customer', SUBJECT.customer, PEOPLE.karim, 12), status: 'approved', decidedBy: PEOPLE.me.id, decidedByName: PEOPLE.me.name, decidedAt: at(11) });
  if (opts.only) for (const [k, c] of checks) if (c.detail.status === 'waiting' && !opts.only.includes(k)) checks.delete(k);

  if (opts.contactCount !== undefined) {
    checks.clear();
    for (let n = 1; n <= opts.contactCount; n++) {
      const checkId = '00000000-0000-4000-8000-' + String(n + 20000).padStart(12, '0');
      const subjectId = '00000000-0000-4000-8000-' + String(n + 30000).padStart(12, '0');
      const detail = base(checkId, n % 2 ? 'customer' : 'supplier', subjectId, PEOPLE.hassan, n % 10);
      checks.set(checkId, { detail, asked: null, note: null, partnerName: 'Contact L2-' + String(n).padStart(4, '0') });
    }
  }

  const caller = PEOPLE.me;
  const ok = (data: unknown): Answer => ({ status: 200, body: { data } });
  const fail = (status: number, code: string): Answer => ({ status, body: { code } });

  const waiting = (includeName = false): WaitingRow[] =>
    [...checks.values()]
      .filter((c) => c.detail.status === 'waiting')
      .map(({ detail: d, asked }) => ({
        id: d.id, subjectType: d.subjectType, subjectId: d.subjectId, requestedAt: d.requestedAt,
        requestedBy: d.requestedBy, requestedByName: d.requestedByName, bill: asked,
        ...(includeName ? { partnerName: d.subjectType === 'customer' ? partner.name : d.subjectType === 'supplier' ? 'Ciments Oriental' : null } : {}),
        // BTP-010: as checks.waiting subjectLabel (the snapshot's name / reference)
        subjectLabel: SUBJECT_LABELS[d.subjectType] ?? null,
      }))
      .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));

  const decide = (raw: unknown): Answer => {
    const i = raw as OpInput<typeof checksDecide>;
    const c = checks.get(i.checkId);
    if (!c) return fail(404, 'not_found');
    if (c.detail.status !== 'waiting') return fail(409, 'already_decided');
    const own = c.detail.requestedBy === caller.id || c.detail.bill?.proposedBy === caller.id;
    if (own && !opts.isOwner) return fail(403, 'forbidden_role');
    // 0103: expectedRev given and the subject's live revision differs -> 409 stale, nothing written
    if (i.expectedRev !== undefined && i.expectedRev !== null) {
      const s = c.detail.subjectId;
      const live =
        c.detail.subjectType === 'tender_bid'
          ? mp.tenders.find((x) => x.id === s)?.bidRev
          : c.detail.subjectType === 'guarantee'
            ? mp.guarantees.find((x) => x.id === s)?.rev
            : c.detail.subjectType === 'company_qualification'
              ? mp.qualifications.find((x) => x.id === s)?.rev
              : c.detail.subjectRev;
      if (live !== undefined && live !== i.expectedRev) return fail(409, 'stale');
    }
    c.detail = { ...c.detail, status: i.approve ? 'approved' : 'rejected', decidedBy: caller.id, decidedByName: caller.name, decidedAt: VERIF_NOW, selfApproved: own };
    c.note = i.note ?? null;
    if (c.detail.subjectType === 'tender_bid') (i.approve ? mp.approveBid : mp.rejectBid)(c.detail.subjectId);
    if (c.detail.subjectType === 'guarantee' && i.approve) mp.approveCaution(c.detail.subjectId);
    return ok({ ok: true });
  };

  const identity = (checkId: string): OpOutput<typeof workersIdentityCheck> => {
    const c = checks.get(checkId);
    if (!c || c.detail.subjectType !== 'worker_identity') return null;
    const d = c.detail;
    const asked = { displayName: 'Youssef Amrani', idNumber: 'BK482913', cnssNumber: '118374620', idDocumentId: ID_DOCUMENT };
    return {
      id: d.id,
      employeeId: d.subjectId,
      subjectRev: d.subjectRev,
      status: d.status,
      asked,
      // the office corrected the CNSS number after asking
      current: { ...asked, cnssNumber: '118374629', facePhotoPath: `file:${FACE_FILE}` },
      contentChanged: true,
      requestedBy: d.requestedBy,
      requestedByName: d.requestedByName,
      requestedAt: d.requestedAt,
      decidedBy: d.decidedBy,
      decidedByName: d.decidedByName,
      decidedAt: d.decidedAt,
      selfApproved: d.selfApproved,
    };
  };

  const partner = {
    id: SUBJECT.customer,
    name: 'Riad Essaouira',
    photoPath: 'placeholder:web',
    legalName: 'Riad Essaouira SARL',
    ice: '001234567000089',
    taxId: '40211876',
    tradeRegister: '4567',
    tradeRegisterCity: 'Essaouira',
    professionalTax: '50123456',
    address: '12 rue du Port',
    city: 'Essaouira',
    phone: '+212 524 000 000',
    isCompany: true,
    paymentTermsDays: 30,
    active: true,
    activityState: 'none' as const,
  };

  type PageRow = OpOutput<typeof checksPage>['rows'][number];
  const filtered = (i: OpInput<typeof checksBulkIds>): PageRow[] => {
    const rows: PageRow[] = [];
    for (const c of checks.values()) {
      const d = c.detail;
      if (d.status === 'superseded' || (d.status === 'waiting') !== (i.status !== 'decided')) continue;
      const partnerName = c.partnerName ?? (d.subjectType === 'customer' ? partner.name : d.subjectType === 'supplier' ? 'Ciments Oriental' : null);
      if (i.types && !i.types.some(type => type === d.subjectType || (type === 'unknown' && subjectOf(d.subjectType) === 'unknown'))) continue;
      if ((i.requestedBy && i.requestedBy !== d.requestedBy) || (i.decidedBy && i.decidedBy !== d.decidedBy) || (i.decision && i.decision !== d.status)) continue;
      if ((i.from && (d.decidedAt ?? '').slice(0,10) < i.from) || (i.to && (d.decidedAt ?? '').slice(0,10) > i.to)) continue;
      const days = ageDays(d.requestedAt, new Date(VERIF_NOW));
      if ((i.age === 'today' && days >= 1) || (i.age === 'over3' && days < 3) || (i.age === 'over7' && days < 7)) continue;
      if (i.search && ![partnerName, c.asked?.supplierRef].some(x => x?.toLowerCase().includes(i.search!.toLowerCase()))) continue;
      rows.push({ id: d.id, subjectId: d.subjectId, subjectRev: d.subjectRev, subjectType: d.subjectType, status: d.status,
        requestedBy: d.requestedBy, requestedByName: d.requestedByName, requestedAt: d.requestedAt, decidedBy: d.decidedBy,
        decidedByName: d.decidedByName, decidedAt: d.decidedAt, note: c.note, batchSize: c.batchSize ?? null, selfApproved: d.selfApproved, partnerName, bill: c.asked,
        subjectLabel: SUBJECT_LABELS[d.subjectType] ?? null });
    }
    const prioOf = (t: string) => (i.status === 'decided' ? 0 : t === 'company_legal' ? 0 : t === 'invoice' ? 1 : 2);
    return rows.sort((a, b) => {
      const p = prioOf(a.subjectType) - prioOf(b.subjectType);
      if (p !== 0) return p;
      const order = (a.decidedAt ?? a.requestedAt).localeCompare(b.decidedAt ?? b.requestedAt);
      return ((i.sort ?? 'desc') === 'desc' ? -order : order) || a.id.localeCompare(b.id);
    });
  };
  const page = (i: OpInput<typeof checksPage>): OpOutput<typeof checksPage> => {
    const all = filtered(i);
    const types = new Map<string, number>();
    const people = (who: 'requestedBy' | 'decidedBy') => {
      const facet = new Map<string, { id: string; name: string | null; count: number }>();
      for (const row of all) {
        const id = row[who];
        if (id) facet.set(id, { id, name: row[who === 'requestedBy' ? 'requestedByName' : 'decidedByName'], count: 1 + (facet.get(id)?.count ?? 0) });
      }
      return [...facet.values()];
    };
    for (const r of all) types.set(r.subjectType, 1 + (types.get(r.subjectType) ?? 0));
    return { total: all.length, rows: all.slice(i.offset ?? 0, (i.offset ?? 0) + (i.limit ?? 50)), facets: {
      types: [...types].map(([type, count]) => ({ type, count })), requesters: people('requestedBy'), deciders: people('decidedBy'),
    } };
  };
  const batches = new Map<string, OpOutput<typeof checksDecideMany>>();
  const many = (i: OpInput<typeof checksDecideMany>): OpOutput<typeof checksDecideMany> => {
    const prior = batches.get(i.clientEventId);
    if (prior) return prior;
    const out: OpOutput<typeof checksDecideMany> = { batchId: i.clientEventId, counts: { approved: 0, rejected: 0, skipped: 0 }, results: [] };
    for (const item of i.items) {
      const c = checks.get(item.checkId);
      const reply = !c ? fail(404,'not_found') : !['customer','supplier'].includes(c.detail.subjectType) ? fail(400,'not_bulk') :
        decide({ ...item, approve: i.approve, note: i.note });
      const outcome = reply.status === 200 ? (i.approve ? 'approved' : 'rejected') : (reply.body as { code: 'stale' | 'not_found' | 'already_decided' | 'not_bulk' | 'forbidden_role' }).code;
      if (reply.status === 200) c!.batchSize = i.items.length;
      out.counts[outcome === 'approved' || outcome === 'rejected' ? outcome : 'skipped']++;
      out.results.push({ checkId: item.checkId, outcome });
    }
    batches.set(i.clientEventId, out);
    return out;
  };
  const MARCHES_READS = [tendersGet.name, tenderLinesList.name, tenderRequirementsList.name, guaranteesGet.name, companyQualificationsList.name];
  const entries: FixtureEntry[] = [
    ...mp.entries.filter((e) => MARCHES_READS.includes(e.op.name)),
    ...(ks ? ks.entries.filter((e) => e.op.name === contractsGet.name || e.op.name === decomptesGet.name) : []),
    fixture(checksPage, page),
    fixture(checksCount, () => ({ waiting: [...checks.values()].filter(c => c.detail.status === 'waiting').length })),
    fixture(checksBulkIds, i => filtered(i).filter(r => r.status === 'waiting' && ['customer','supplier'].includes(r.subjectType))
      .slice(0,2000).map(r => ({ checkId: r.id, expectedRev: r.subjectRev }))),
    fixture(checksDecideMany, many),
    fixture(checksWaitingAny, (input) => waiting(input.includePartnerName)),
    fixture(checksGetAny, (i) => checks.get(i.checkId)?.detail ?? null),
    { op: checksDecide, answer: decide },
    { op: checksDecideCompanyLegal, answer: decide },
    fixture(workersIdentityCheck, (i) => identity(i.checkId)),
    fixture(customersGet, (i) => (i.customerId === SUBJECT.customer ? { ...partner, salesCount: 2, invoiceCount: 1, checkStatus: 'waiting' as const } : null)),
    fixture(suppliersGet, (i) =>
      i.supplierId === SUBJECT.supplier
        ? { ...partner, id: SUBJECT.supplier, name: 'Ciments Oriental', legalName: 'Ciments Oriental SA', ice: '00987654300001', taxId: null, tradeRegister: null, tradeRegisterCity: null, professionalTax: null, address: null, city: 'Oujda', checkStatus: 'waiting' as const, purchaseOrderCount: null, billCount: null, taxCertificateDate: null, taxCertificateExpiresOn: null, taxCertificateStatus: 'missing' as const }
        : null,
    ),
    fixture(invoicesGet, (i) =>
      i.invoiceId === SUBJECT.invoice
        ? {
            id: SUBJECT.invoice,
            kind: 'invoice' as const,
            status: 'draft' as const,
            number: null,
            year: null,
            displayNumber: null,
            openingRef: null,
            invoiceDate: '2026-11-17',
            dueDate: '2026-12-17',
            customerId: SUBJECT.customer,
            customerName: 'Riad Essaouira',
            salesOrderId: null,
            htCentimes: 450_000,
            vatCentimes: 0,
            ttcCentimes: 450_000,
            createdAt: at(1, 11),
            openCentimes: null,
            paymentState: null,
            overdueDays: null,
            pricesIncludeVat: false,
            creditCentimes: null,
            payments: [],
            lines: [
              { lineId: id(401), position: 1, itemId: null, description: 'Table basse en cèdre', qty: '3', unitId: null, unitPriceCentimes: 150_000, vatRateBp: 0, vatExemptionArticle: '92' as const, vatExemptionReference: 'REF-EXPORT-TEST', htCentimes: 450_000, vatCentimes: 0, ttcCentimes: 450_000, deliveryNoteLineId: null, salesOrderLineId: null },
            ],
          }
        : null,
    ),
  ];
  return { entries, checks, marches: mp, contracts: ks, notes: (k: string) => checks.get(k)?.note ?? null };
}
