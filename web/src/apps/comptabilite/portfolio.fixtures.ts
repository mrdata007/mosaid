// Invented portfolio "server" for tests and Playwright (no company data): cheques / LCN in and out,
// bank deposit slips (draft -> done with one clientEventId, REM-YYYY-NNNN), a customer statement and the
// late supplier bills. Every answer goes through the op's output schema (fixture()), so it cannot drift from
// the contract. The figures it makes (slip totals, running balances, days to pay) stand in for the database
// in tests only: the app never sums.
import {
  bankDepositsCancel,
  bankDepositsDone,
  bankDepositsGet,
  bankDepositsList,
  bankDepositsSave,
  billsLateList,
  companySetLateBillDays,
  customersStatement,
  instrumentsAlerts,
  instrumentsList,
  instrumentsRejectionReasons,
  instrumentsTotals,
  issuedNonSupplierCategories,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { fixture, type Answer, type FixtureEntry } from '../../api/transport';
import { DEMO_CUSTOMERS } from '../ventes/fixtures';

export type DemoInstrument = OpOutput<typeof instrumentsList>[number];
type Slip = NonNullable<OpOutput<typeof bankDepositsGet>>;
type LateRow = OpOutput<typeof billsLateList>['rows'][number];

const id = (block: string, n: number) => `00000000-0000-4000-${block}-${String(n).padStart(12, '0')}`;
export const instrumentId = (n: number) => id('8030', n);
export const slipId = (n: number) => id('8031', n);
export const lateBillId = (n: number) => id('8032', n);
const supplierRef = (n: number) => id('8011', n);
const cust = (i: number) => DEMO_CUSTOMERS[i]!;

const fail = (status: number, code: string): Answer => ({ status, body: { code } });
const data = (d: unknown): Answer => ({ status: 200, body: { data: d } });

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
/** The Sunday of the week of `iso` (ISO week: Monday first). */
const sundayOf = (iso: string) => {
  const dow = new Date(`${iso}T00:00:00Z`).getUTCDay() || 7;
  return addDays(iso, 7 - dow);
};

interface Instrument {
  paymentId: string;
  direction: 'in' | 'out';
  method: 'cheque' | 'lcn';
  number: number;
  instrumentNumber: string;
  bankName: string | null;
  drawerName: string | null;
  amountCentimes: number;
  paidOn: string;
  agreedDueDate: string | null;
  status: DemoInstrument['status'];
  statusChangedOn: string;
  partnerId: string;
  partnerName: string;
}

export function demoInstruments(): Instrument[] {
  const i = (n: number, p: Omit<Instrument, 'paymentId' | 'number' | 'statusChangedOn'> & { statusChangedOn?: string }): Instrument => ({ paymentId: instrumentId(n), number: 20 + n, statusChangedOn: p.statusChangedOn ?? p.paidOn, ...p });
  return [
    i(1, { direction: 'in', method: 'cheque', instrumentNumber: '5512', bankName: 'Attijariwafa bank', drawerName: cust(0).name, amountCentimes: 1_200_000, paidOn: '2026-11-02', agreedDueDate: '2026-11-20', status: 'recorded', partnerId: cust(0).id, partnerName: cust(0).name }),
    i(2, { direction: 'in', method: 'lcn', instrumentNumber: '3301', bankName: 'BMCE Bank', drawerName: cust(1).name, amountCentimes: 845_050, paidOn: '2026-10-20', agreedDueDate: '2026-11-10', status: 'recorded', partnerId: cust(1).id, partnerName: cust(1).name }),
    i(3, { direction: 'in', method: 'cheque', instrumentNumber: '7790', bankName: 'Banque Populaire', drawerName: cust(2).name, amountCentimes: 960_000, paidOn: '2026-11-08', agreedDueDate: '2026-11-25', status: 'recorded', partnerId: cust(2).id, partnerName: cust(2).name }),
    i(4, { direction: 'in', method: 'cheque', instrumentNumber: '4410', bankName: 'CIH Bank', drawerName: cust(3).name, amountCentimes: 300_000, paidOn: '2026-11-01', agreedDueDate: null, status: 'deposited', statusChangedOn: '2026-11-05', partnerId: cust(3).id, partnerName: cust(3).name }),
    i(5, { direction: 'in', method: 'lcn', instrumentNumber: '0091', bankName: 'Crédit du Maroc', drawerName: cust(4).name, amountCentimes: 250_000, paidOn: '2026-10-15', agreedDueDate: '2026-11-01', status: 'bounced', statusChangedOn: '2026-11-04', partnerId: cust(4).id, partnerName: cust(4).name }),
    i(6, { direction: 'in', method: 'cheque', instrumentNumber: '2001', bankName: 'Attijariwafa bank', drawerName: cust(0).name, amountCentimes: 150_000, paidOn: '2026-10-05', agreedDueDate: null, status: 'cleared', statusChangedOn: '2026-10-12', partnerId: cust(0).id, partnerName: cust(0).name }),
    i(7, { direction: 'out', method: 'cheque', instrumentNumber: '0042', bankName: 'Banque Populaire', drawerName: null, amountCentimes: 200_000, paidOn: '2026-11-16', agreedDueDate: '2026-11-21', status: 'recorded', partnerId: supplierRef(1), partnerName: 'Bois du Moyen Atlas' }),
    i(8, { direction: 'out', method: 'lcn', instrumentNumber: '7001', bankName: 'Banque Populaire', drawerName: null, amountCentimes: 480_000, paidOn: '2026-11-12', agreedDueDate: '2026-12-15', status: 'recorded', partnerId: supplierRef(2), partnerName: 'Quincaillerie Derb Omar' }),
  ];
}

export const DEMO_REJECTION_REASONS: OpOutput<typeof instrumentsRejectionReasons> = [
  { code: 'absence_ou_insuffisance_provision', appliesTo: 'cheque', circularRef: 'BAM 5/G/97', labelFr: 'Absence ou insuffisance de provision', labelAr: 'انعدام أو عدم كفاية المؤونة', requiresDetail: false },
  { code: 'opposition_perte', appliesTo: 'cheque', circularRef: 'BAM 5/G/97', labelFr: 'Opposition pour perte', labelAr: 'التعرض بسبب الضياع', requiresDetail: false },
  { code: 'compte_cloture', appliesTo: 'both', circularRef: 'BAM 5/G/97', labelFr: 'Compte clôturé', labelAr: 'حساب مغلق', requiresDetail: false },
  { code: 'signature_non_conforme', appliesTo: 'cheque', circularRef: 'BAM 5/G/97', labelFr: 'Signature non conforme ou absente', labelAr: 'توقيع غير مطابق أو غائب', requiresDetail: false },
  { code: 'lcn_provision_insuffisante', appliesTo: 'lcn', circularRef: 'LCN', labelFr: 'Provision insuffisante à l’échéance', labelAr: 'عدم كفاية المؤونة عند الاستحقاق', requiresDetail: false },
  { code: 'lcn_ordre_non_payer', appliesTo: 'lcn', circularRef: 'LCN', labelFr: 'Ordre de ne pas payer ou contestation du tiré', labelAr: 'أمر بعدم الأداء أو منازعة المسحوب عليه', requiresDetail: false },
  { code: 'autre', appliesTo: 'both', circularRef: null, labelFr: 'Autre motif (préciser)', labelAr: 'سبب آخر (يرجى التحديد)', requiresDetail: true },
];

export const DEMO_NON_SUPPLIER_CATEGORIES: OpOutput<typeof issuedNonSupplierCategories> = [
  { code: 'salaires', accountCode: '4432', isPayroll: true, labelFr: 'Salaires (rémunérations dues au personnel)', labelAr: 'الأجور (مستحقات المستخدمين)' },
  { code: 'cnss', accountCode: '4441', isPayroll: true, labelFr: 'CNSS (cotisations sociales)', labelAr: 'الصندوق الوطني للضمان الاجتماعي' },
  { code: 'ir', accountCode: '44525', isPayroll: true, labelFr: 'IR sur salaires', labelAr: 'الضريبة على الدخل (الأجور)' },
  { code: 'tva', accountCode: '4456', isPayroll: false, labelFr: 'TVA due (État)', labelAr: 'الضريبة على القيمة المضافة المستحقة' },
  { code: 'loyer', accountCode: '6131', isPayroll: false, labelFr: 'Loyers et charges locatives', labelAr: 'الكراء والتحملات الكرائية' },
  { code: 'autre_tiers', accountCode: '4488', isPayroll: false, labelFr: 'Autre tiers (hors fournisseur)', labelAr: 'طرف آخر (غير مورد)' },
];

export interface PortfolioOptions {
  /** Today (Casablanca), default 2026-11-18 (a Wednesday). */
  today?: string;
  /** The late-bill settings, default 60 / 120. */
  lateDays?: { firstDays: number; secondDays: number };
  /** Optional override for instruments.alerts response. */
  alerts?: OpOutput<typeof instrumentsAlerts>;
}

/** instruments.list, bank_deposits.*, customers.statement, bills.late_list, company.set_late_bill_days over one state. */
export function portfolioServer(opts: PortfolioOptions = {}) {
  const today = opts.today ?? '2026-11-18';
  const instruments = new Map(demoInstruments().map((x) => [x.paymentId, x]));
  const slips = new Map<string, Slip & { year: number | null }>();
  /** paymentId -> slip id (draft or done; a cancelled draft frees its lines). */
  const onSlip = new Map<string, string>();
  const events = new Map<string, { hash: string; answer: Answer }>();
  let late = { ...(opts.lateDays ?? { firstDays: 60, secondDays: 120 }) };
  let slipSeq = 1;
  let remSeq = 1;
  const at = (day: string) => `${day} 09:30`;

  const lineOf = (x: Instrument): Slip['lines'][number] => ({
    paymentId: x.paymentId,
    method: x.method,
    instrumentNumber: x.instrumentNumber,
    bankName: x.bankName,
    drawerName: x.drawerName,
    dueDate: x.agreedDueDate,
    paidOn: x.paidOn,
    amountCentimes: x.amountCentimes,
    status: x.status,
    customerId: x.partnerId,
    customerName: x.partnerName,
  });
  const refresh = (s: Slip) => {
    s.lines = s.lines.map((l) => lineOf(instruments.get(l.paymentId)!));
    s.totalCentimes = s.lines.reduce((n, l) => n + l.amountCentimes, 0);
  };
  // one done slip already holds CHQ 4410 (deposited)
  {
    const s: Slip & { year: number | null } = {
      id: slipId(slipSeq++),
      status: 'done',
      displayNumber: `REM-2026-${String(remSeq++).padStart(4, '0')}`,
      year: 2026,
      bankName: 'CIH Bank',
      bankAccount: '230 780 0012345678 01',
      depositedOn: '2026-11-05',
      totalCentimes: 0,
      note: null,
      createdAtLocal: at('2026-11-05'),
      doneAtLocal: at('2026-11-05'),
      cancelledAtLocal: null,
      lines: [lineOf(instruments.get(instrumentId(4))!)],
    };
    refresh(s);
    slips.set(s.id, s);
    onSlip.set(instrumentId(4), s.id);
  }

  function row(x: Instrument, asOf: string): DemoInstrument {
    const due = x.agreedDueDate ?? x.paidOn;
    const pending = x.status === 'recorded' || x.status === 'deposited';
    const slip = onSlip.has(x.paymentId) ? slips.get(onSlip.get(x.paymentId)!)! : null;
    return {
      paymentId: x.paymentId,
      direction: x.direction,
      method: x.method,
      year: 2026,
      number: x.number,
      instrumentNumber: x.instrumentNumber,
      bankName: x.bankName,
      drawerName: x.drawerName,
      amountCentimes: x.amountCentimes,
      paidOn: x.paidOn,
      dueDate: due,
      agreedDueDate: x.agreedDueDate,
      status: x.status,
      statusChangedOn: x.statusChangedOn,
      partnerId: x.partnerId,
      partnerName: x.partnerName,
      daysLate: pending && due < asOf ? daysBetween(due, asOf) : null,
      bankDepositId: slip?.id ?? null,
      bankDepositStatus: slip?.status ?? null,
      bankDepositNumber: slip?.displayNumber ?? null,
      depositedOn: slip?.depositedOn ?? null,
      bankAccountId: null,
    };
  }

  type Filters = Omit<OpInput<typeof instrumentsList>, 'statuses' | 'depositable'> & { statuses?: OpInput<typeof instrumentsList>['statuses']; depositable?: boolean };
  function list(i: Filters): DemoInstrument[] {
    const asOf = i.asOf ?? today;
    const weekEnd = sundayOf(asOf);
    const direction = i.direction ?? 'in';
    return [...instruments.values()]
      .filter((x) => x.direction === direction)
      .filter((x) => !i.statuses || i.statuses.includes(x.status))
      .filter((x) => !i.bankName || (x.bankName ?? '').toLowerCase().includes(i.bankName.toLowerCase()))
      .filter(() => !i.bankAccountId)
      .filter((x) => i.minCentimes == null || x.amountCentimes >= i.minCentimes)
      .filter((x) => i.maxCentimes == null || x.amountCentimes <= i.maxCentimes)
      .filter((x) => !i.issueFrom || x.paidOn >= i.issueFrom)
      .filter((x) => !i.issueTo || x.paidOn <= i.issueTo)
      .filter((x) => !i.dueFrom || (x.agreedDueDate ?? x.paidOn) >= i.dueFrom)
      .filter((x) => !i.dueTo || (x.agreedDueDate ?? x.paidOn) <= i.dueTo)
      .filter((x) => {
        if (!i.depositFrom && !i.depositTo) return true;
        const on = onSlip.has(x.paymentId) ? slips.get(onSlip.get(x.paymentId)!)!.depositedOn : null;
        return on !== null && (!i.depositFrom || on >= i.depositFrom) && (!i.depositTo || on <= i.depositTo);
      })
      .filter((x) => !i.customerId || x.partnerId === i.customerId)
      .filter((x) => !i.depositable || (x.direction === 'in' && x.status === 'recorded' && !onSlip.has(x.paymentId)))
      .filter((x) => {
        const due = x.agreedDueDate ?? x.paidOn;
        const pending = x.status === 'recorded' || x.status === 'deposited';
        if (i.due === 'week') return pending && due >= asOf && due <= weekEnd;
        if (i.due === 'late') return pending && due < asOf;
        if (i.due === 'bounced') return x.status === 'bounced';
        return true;
      })
      .sort((a, b) => (a.agreedDueDate ?? a.paidOn).localeCompare(b.agreedDueDate ?? b.paidOn) || a.number - b.number)
      .map((x) => row(x, asOf));
  }

  function once(eventId: string, input: unknown, run: () => Answer): Answer {
    const hash = JSON.stringify({ ...(input as object), clientEventId: undefined });
    const seen = events.get(eventId);
    if (seen) return seen.hash === hash ? seen.answer : fail(400, 'invalid_event');
    const answer = run();
    if (answer.status === 200) events.set(eventId, { hash, answer });
    return answer;
  }

  const summary = (s: Slip): OpOutput<typeof bankDepositsList>[number] => ({
    id: s.id,
    status: s.status,
    displayNumber: s.displayNumber,
    bankName: s.bankName,
    bankAccount: s.bankAccount,
    depositedOn: s.depositedOn,
    totalCentimes: s.totalCentimes,
    lineCount: s.lines.length,
    createdAtLocal: s.createdAtLocal,
    doneAtLocal: s.doneAtLocal,
  });

  function save(raw: unknown): Answer {
    const i = raw as OpInput<typeof bankDepositsSave>;
    let s = i.id ? slips.get(i.id) : undefined;
    if (i.id && !s) return fail(404, 'not_found');
    if (s && s.status !== 'draft') return fail(409, 'invalid_transition');
    if (i.paymentIds) {
      for (const pid of i.paymentIds) {
        const x = instruments.get(pid);
        if (!x) return fail(404, 'not_found');
        const other = onSlip.get(pid);
        if (x.direction !== 'in' || x.status !== 'recorded' || (other !== undefined && other !== s?.id)) return fail(409, 'instrument_unavailable');
      }
    }
    if (!s) {
      s = { id: slipId(slipSeq++), status: 'draft', displayNumber: null, year: null, bankName: 'Attijariwafa bank', bankAccount: '007 780 0001234567 89', depositedOn: null, totalCentimes: 0, note: null, createdAtLocal: at(today), doneAtLocal: null, cancelledAtLocal: null, lines: [] };
      slips.set(s.id, s);
    }
    if (i.bankName !== undefined) s.bankName = i.bankName;
    if (i.bankAccount !== undefined) s.bankAccount = i.bankAccount;
    if (i.depositedOn !== undefined) s.depositedOn = i.depositedOn;
    if (i.note !== undefined) s.note = i.note;
    if (i.paymentIds) {
      for (const [pid, sid] of onSlip) if (sid === s.id) onSlip.delete(pid);
      for (const pid of i.paymentIds) onSlip.set(pid, s.id);
      s.lines = i.paymentIds.map((pid) => lineOf(instruments.get(pid)!));
    }
    refresh(s);
    return data({ id: s.id });
  }

  function cancel(raw: unknown): Answer {
    const i = raw as OpInput<typeof bankDepositsCancel>;
    const s = slips.get(i.id);
    if (!s) return fail(404, 'not_found');
    if (s.status !== 'draft') return fail(409, 'invalid_transition');
    s.status = 'cancelled';
    s.cancelledAtLocal = at(today);
    for (const [pid, sid] of onSlip) if (sid === s.id) onSlip.delete(pid);
    return data({ ok: true });
  }

  function done(raw: unknown): Answer {
    const i = raw as OpInput<typeof bankDepositsDone>;
    return once(i.clientEventId, i, () => {
      const s = slips.get(i.id);
      if (!s) return fail(404, 'not_found');
      if (s.status !== 'draft') return fail(409, 'already_decided');
      if (s.lines.length === 0) return fail(400, 'empty_document');
      if (i.depositedOn > today) return fail(400, 'invalid_date');
      if (s.lines.some((l) => instruments.get(l.paymentId)!.status !== 'recorded')) return fail(409, 'instrument_unavailable');
      s.status = 'done';
      s.depositedOn = i.depositedOn;
      s.year = Number(i.depositedOn.slice(0, 4));
      s.displayNumber = `REM-${s.year}-${String(remSeq++).padStart(4, '0')}`;
      s.doneAtLocal = at(today);
      for (const l of s.lines) Object.assign(instruments.get(l.paymentId)!, { status: 'deposited', statusChangedOn: i.depositedOn });
      refresh(s);
      return data({ id: s.id });
    });
  }

  function statement(i: OpInput<typeof customersStatement>): OpOutput<typeof customersStatement> {
    const c = DEMO_CUSTOMERS.find((x) => x.id === i.customerId) ?? { id: i.customerId, name: 'Client' };
    const moves = [
      { date: '2026-09-30', kind: 'invoice' as const, number: 'FA-2026-0041', debit: 1_800_000, credit: 0, method: null, instrumentNumber: null, paymentStatus: null, dueDate: '2026-10-30' },
      { date: '2026-10-05', kind: 'payment' as const, number: '2026-0031', debit: 0, credit: 600_000, method: 'transfer' as const, instrumentNumber: null, paymentStatus: 'cleared' as const, dueDate: null },
      { date: '2026-10-20', kind: 'invoice' as const, number: 'FA-2026-0057', debit: 1_200_000, credit: 0, method: null, instrumentNumber: null, paymentStatus: null, dueDate: '2026-11-19' },
      { date: '2026-11-02', kind: 'payment' as const, number: '2026-0021', debit: 0, credit: 1_200_000, method: 'cheque' as const, instrumentNumber: '5512', paymentStatus: 'recorded' as const, dueDate: '2026-11-20' },
      { date: '2026-11-06', kind: 'credit_note' as const, number: 'AV-2026-0004', debit: 0, credit: 150_000, method: null, instrumentNumber: null, paymentStatus: null, dueDate: null },
      { date: '2026-11-12', kind: 'payment' as const, number: '2026-0040', debit: 0, credit: 250_000, method: 'lcn' as const, instrumentNumber: '0093', paymentStatus: 'bounced' as const, dueDate: '2026-11-14' },
      { date: '2026-11-14', kind: 'payment_bounced' as const, number: '2026-0040', debit: 250_000, credit: 0, method: 'lcn' as const, instrumentNumber: '0093', paymentStatus: 'bounced' as const, dueDate: '2026-11-14' },
    ];
    const before = moves.filter((m) => m.date < i.from).reduce((n, m) => n + m.debit - m.credit, 0);
    let balance = before;
    const lines = moves
      .filter((m) => m.date >= i.from && m.date <= i.to)
      .map((m, n) => {
        balance += m.debit - m.credit;
        return {
          date: m.date,
          kind: m.kind,
          documentId: id('8033', n + 1),
          number: m.number,
          method: m.method,
          instrumentNumber: m.instrumentNumber,
          paymentStatus: m.paymentStatus,
          dueDate: m.dueDate,
          debitCentimes: m.debit,
          creditCentimes: m.credit,
          balanceCentimes: balance,
        };
      });
    return { customerId: c.id, customerName: c.name, from: i.from, to: i.to, openingCentimes: before, closingCentimes: balance, lines };
  }

  function lateList(i: OpInput<typeof billsLateList>): OpOutput<typeof billsLateList> {
    const asOf = i.asOf ?? today;
    const bills = [
      { n: 1, supplierName: 'Bois du Moyen Atlas', supplierRef: 'F-221', number: 3, invoiceDate: '2026-06-10', total: 2_400_000, settledOn: '2026-08-25' },
      { n: 2, supplierName: 'Cuivrerie Fès', supplierRef: 'CF-0912', number: 7, invoiceDate: '2026-05-02', total: 960_000, settledOn: null },
      { n: 3, supplierName: 'Transports Souss', supplierRef: null, number: 11, invoiceDate: '2026-08-01', total: 180_000, settledOn: null },
      { n: 4, supplierName: 'Quincaillerie Derb Omar', supplierRef: 'Q-77', number: 14, invoiceDate: '2026-10-01', total: 320_000, settledOn: null },
    ];
    const rows: LateRow[] = bills
      .filter((b) => !i.from || b.invoiceDate >= i.from)
      .map((b) => ({ b, days: daysBetween(b.invoiceDate, b.settledOn ?? asOf) }))
      .filter((x) => x.days > late.firstDays)
      .sort((x, y) => y.days - x.days)
      .map(({ b, days }) => ({
        billId: lateBillId(b.n),
        kind: 'invoice',
        supplierId: supplierRef(b.n),
        supplierName: b.supplierName,
        supplierRef: b.supplierRef,
        year: 2026,
        number: b.number,
        invoiceDate: b.invoiceDate,
        dueDate: addDays(b.invoiceDate, 30),
        totalCentimes: b.total,
        openCentimes: b.settledOn ? 0 : b.total,
        settledOn: b.settledOn,
        daysToPay: days,
        band: days > late.secondDays ? 'over_second' : 'over_first',
      }));
    return { asOf, firstDays: late.firstDays, secondDays: late.secondDays, rows };
  }

  function setLate(raw: unknown): Answer {
    const i = raw as OpInput<typeof companySetLateBillDays>;
    if (i.firstDays >= i.secondDays) return fail(400, 'invalid_event');
    late = { firstDays: i.firstDays, secondDays: i.secondDays };
    return data({ ok: true });
  }

  const defaultAlerts: OpOutput<typeof instrumentsAlerts> = opts.alerts ?? {
    asOf: today,
    weekEnd: addDays(today, 6),
    lcnDueThisWeek: {
      outgoing: { count: 0, totalCentimes: 0, items: [] },
      incoming: { count: 0, totalCentimes: 0, items: [] },
    },
    circulationVsBalance: {
      inCirculationCount: 0,
      inCirculationCentimes: 0,
      bankBalanceCentimes: null,
      bankBalanceAsOf: null,
      projectedBalanceCentimes: null,
      alertLevel: 'ok',
      accounts: [],
    },
    issuedFollowup: {
      asOf: today,
      inCirculation: { count: 0, totalCentimes: 0 },
      dueSoon: { count: 0, totalCentimes: 0, items: [] },
      cashedThisMonth: { count: 0, totalCentimes: 0 },
    },
  };

  const entries: FixtureEntry[] = [
    fixture(instrumentsList, (i) => list(i)),
    // stands in for the database: one line per status (zeros included), the list's filters without `statuses`
    fixture(instrumentsTotals, (i) => {
      const rows = list(i);
      return {
        rows: (['recorded', 'deposited', 'cleared', 'bounced', 'cancelled', 'endorsed'] as const).map((status) => {
          const of = rows.filter((r) => r.status === status);
          return { status, count: of.length, totalCentimes: of.reduce((n, r) => n + r.amountCentimes, 0) };
        }),
      };
    }),
    fixture(instrumentsRejectionReasons, (i) =>
      DEMO_REJECTION_REASONS.filter((r) => !i.kind || r.appliesTo === 'both' || r.appliesTo === i.kind),
    ),
    fixture(instrumentsAlerts, () => defaultAlerts),
    fixture(issuedNonSupplierCategories, () => DEMO_NON_SUPPLIER_CATEGORIES),
    fixture(bankDepositsList, (i) => [...slips.values()].filter((s) => !i.status || s.status === i.status).sort((a, b) => b.createdAtLocal.localeCompare(a.createdAtLocal) || b.id.localeCompare(a.id)).map(summary)),
    { op: bankDepositsGet, answer: (raw) => {
      const s = slips.get((raw as { id: string }).id);
      if (!s) return fail(404, 'not_found');
      const { year: _y, ...out } = s;
      return data(out);
    } },
    { op: bankDepositsSave, answer: save },
    { op: bankDepositsCancel, answer: cancel },
    { op: bankDepositsDone, answer: done },
    fixture(customersStatement, (i) => statement(i)),
    fixture(billsLateList, (i) => lateList(i)),
    { op: companySetLateBillDays, answer: setLate },
  ];
  return { entries, instruments, slips };
}
