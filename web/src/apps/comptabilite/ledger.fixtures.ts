// Invented ledger "server" for tests and Playwright (no company data): the chart, journals, entries, reports, periods,
// checks, rules, settings, VAT, and the writes. Every answer goes through the op's output schema (fixture()), so it cannot
// drift from the contract. The figures are made up and fixed: the app never sums them, and the writes only echo an id
// (one answer per clientEventId, another content = invalid_event) or change the state these screens read back.
import {
  ledgerAccountLines,
  ledgerAccounts,
  ledgerAccountSave,
  ledgerActivate,
  ledgerActivateCheck,
  ledgerBalanceSheet,
  ledgerChecks,
  ledgerCloseChecklist,
  ledgerCpc,
  ledgerDocumentOptionSet,
  ledgerEntries,
  ledgerEntryGet,
  ledgerJournals,
  ledgerPartnerChecks,
  ledgerPause,
  ledgerPeriodLock,
  ledgerPeriods,
  ledgerPeriodUnlock,
  ledgerPostManual,
  ledgerResume,
  ledgerReverse,
  ledgerRules,
  ledgerRuleSave,
  ledgerSettings,
  ledgerSettingsSave,
  ledgerTrialBalance,
  ledgerVatDeclare,
  ledgerVatDeductions,
  ledgerVatDeductionsCsv,
  ledgerVatReturn,
  ledgerVatWithholdingRecord,
  ledgerYearClose,
  ledgerYearReopen,
  type OpOutput,
} from '@erp/contract';
import { fixture, type Answer, type FixtureEntry } from '../../api/transport';

const id = (block: string, n: number) => `00000000-0000-4000-${block}-${String(n).padStart(12, '0')}`;
export const accountId = (n: number) => id('9a01', n);
export const entryId = (n: number) => id('9a02', n);
export const yearId = (n: number) => id('9a03', n);
export const periodId = (n: number) => id('9a04', n);
export const ruleId = (n: number) => id('9a05', n);
const fail = (status: number, code: string, extra: object = {}): Answer => ({ status, body: { code, ...extra } });

type Account = OpOutput<typeof ledgerAccounts>[number];
type Settings = OpOutput<typeof ledgerSettings>;
type Period = OpOutput<typeof ledgerPeriods>[number];
type Check = OpOutput<typeof ledgerChecks>[number];

const acc = (n: number, code: string, name: string, parent: number | null, extra: Partial<Account> = {}): Account => ({
  id: accountId(n),
  code,
  name,
  parentId: parent === null ? null : accountId(parent),
  isGroup: false,
  fromTemplate: true,
  technical: false,
  active: true,
  partnerKind: null,
  ...extra,
});

/** A small CGNC: classes, a few groups and the accounts the screens talk about. */
export const DEMO_ACCOUNTS: Account[] = [
  acc(1, '1', 'Comptes de financement permanent', null, { isGroup: true }),
  acc(2, '3', 'Comptes d\'actif circulant', null, { isGroup: true }),
  acc(3, '34', 'Créances de l\'actif circulant', 2, { isGroup: true }),
  acc(4, '3421', 'Clients', 3, { partnerKind: 'customer' }),
  acc(5, '4', 'Comptes de passif circulant', null, { isGroup: true }),
  acc(6, '44', 'Dettes du passif circulant', 5, { isGroup: true }),
  acc(7, '4411', 'Fournisseurs', 6, { partnerKind: 'supplier' }),
  acc(8, '5', 'Comptes de trésorerie', null, { isGroup: true }),
  acc(9, '5141', 'Banques', 8),
  acc(10, '6', 'Comptes de charges', null, { isGroup: true }),
  acc(11, '6111', 'Achats de marchandises', 10),
  acc(12, '6165', 'TVA non récupérable', 10),
  acc(13, '7', 'Comptes de produits', null, { isGroup: true }),
  acc(14, '7111', 'Ventes de marchandises', 13),
  acc(15, '8', 'Comptes spéciaux', null, { isGroup: true }),
  acc(16, '8900', 'Compte d\'ouverture', 15, { technical: true }),
  acc(17, '61119', 'Achats divers (compte ajouté)', 11, { fromTemplate: false }),
];

export const DEMO_JOURNALS = (['VT', 'AC', 'BQ', 'CS', 'ST', 'OD', 'AN'] as const).map((code, i) => ({ id: id('9a06', i + 1), code, name: { VT: 'Ventes', AC: 'Achats', BQ: 'Banque', CS: 'Caisse', ST: 'Stock', OD: 'Opérations diverses', AN: 'À-nouveaux' }[code] }));

type EntryRow = OpOutput<typeof ledgerEntries>[number];
const entry = (n: number, extra: Partial<EntryRow> = {}): EntryRow => ({
  cursor: `c${n}`,
  id: entryId(n),
  seq: n,
  journal: 'VT',
  number: n,
  fiscalYearStart: '2026-01-01',
  entryDate: '2026-11-10',
  docDate: '2026-11-10',
  origin: 'auto',
  label: `Facture FA-2026-000${n}`,
  totalCentimes: 120_000 * n,
  sourceType: 'invoice',
  sourceId: id('8010', n),
  sourceEvent: 'post',
  reversesId: null,
  crossedYear: false,
  ...extra,
});

export const DEMO_ENTRIES: EntryRow[] = [
  entry(1),
  entry(2, { journal: 'AC', label: 'Facture fournisseur Bois du Nord', sourceType: 'supplier_invoice', sourceId: id('8030', 1), entryDate: '2026-11-12' }),
  entry(3, { journal: 'OD', origin: 'manual', label: 'Régularisation de loyer', sourceType: 'manual', sourceId: entryId(3), sourceEvent: null, entryDate: '2026-11-15', number: null }),
  entry(4, { journal: 'ST', label: 'Stock du mois', sourceType: 'stock_movement', sourceId: id('8040', 1), entryDate: '2026-10-31' }),
];

export const DEMO_SETTINGS: Settings = {
  live: true,
  paused: false,
  liveAt: '2026-01-05T09:00:00.000Z',
  booksStart: '2026-01-01',
  fiscalStartMonth: 1,
  stockPosting: 'monthly',
  vatRegime: 'encaissement',
  vatPeriod: 'monthly',
  instrumentVatDate: 'cleared',
  vatProrataBp: 10000,
  advanceVatRateBp: 2000,
  defaultExemptionKind: 'art92_with_deduction',
  cashDeductionMode: 'excess',
  cashDeductionDayLimitCentimes: 500_000,
  cashDeductionMonthLimitCentimes: 5_000_000,
  penaltyVatDue: true,
  expenseVatNeedsSupplier: true,
  defaultItemNature: 'goods',
};

const month = (n: number, year: number, status: 'open' | 'locked', entries: number): Period => ({
  periodId: periodId(year * 100 + n),
  fiscalYearId: yearId(year),
  yearStart: `${year}-01-01`,
  yearEnd: `${year}-12-31`,
  yearStatus: year === 2025 ? 'closed' : 'open',
  periodNo: n,
  startDate: `${year}-${String(n).padStart(2, '0')}-01`,
  endDate: `${year}-${String(n).padStart(2, '0')}-28`,
  status,
  lockedAt: status === 'locked' ? `${year}-${String(n).padStart(2, '0')}-29T10:00:00.000Z` : null,
  entries,
  unnumbered: status === 'open' ? 2 : 0,
});

export const DEMO_PERIODS: Period[] = [
  ...Array.from({ length: 12 }, (_, i) => month(i + 1, 2025, 'locked', 20 + i)),
  ...Array.from({ length: 12 }, (_, i) => month(i + 1, 2026, i < 10 ? 'locked' : 'open', 30 + i)),
];

export const DEMO_CHECKS: Check[] = [
  { code: 'balance', label: 'Débit = crédit', expectedCentimes: 0, actualCentimes: 0, diffCentimes: 0, blocking: true },
  { code: 'receivables', label: 'Clients : documents contre comptabilité', expectedCentimes: 4_517_550, actualCentimes: 4_517_550, diffCentimes: 0, blocking: true },
  { code: 'payables', label: 'Fournisseurs : documents contre comptabilité', expectedCentimes: 1_200_000, actualCentimes: 1_150_000, diffCentimes: -50_000, blocking: true },
  { code: 'bank_vs_typed', label: 'Banque : solde saisi contre comptabilité (information)', expectedCentimes: 800_000, actualCentimes: 790_000, diffCentimes: -10_000, blocking: false },
];

export interface LedgerOptions {
  /** off = never activated; paused = activated then paused (default: live). */
  state?: 'live' | 'off' | 'paused';
  settings?: Partial<Settings>;
  checks?: Check[];
}

const RULES = [
  { key: 'customers', code: '3421', scope: null as null, deductible: true },
  { key: 'purchase_goods', code: '6111', scope: null as null, deductible: true },
  { key: 'expense_default', code: '6111', scope: null as null, deductible: true },
];

export function ledgerServer(opts: LedgerOptions = {}) {
  const state = opts.state ?? 'live';
  const settings: Settings = { ...DEMO_SETTINGS, live: state === 'live', paused: state === 'paused', ...(state === 'off' ? { booksStart: null, liveAt: null } : {}), ...opts.settings };
  const accounts = [...DEMO_ACCOUNTS];
  const periods = DEMO_PERIODS.map((p) => ({ ...p }));
  const rules = RULES.map((r, i) => ({ id: ruleId(i + 1), key: r.key, scopeType: null, scopeId: null, vatRateBp: null, accountId: accountId(11), accountCode: r.code, vatDeductible: r.deductible, fromSeed: true }));
  const events = new Map<string, { hash: string; answer: Answer }>();
  const entries = [...DEMO_ENTRIES];
  let seq = 100;

  function once(input: unknown, run: () => Answer): Answer {
    const eventId = (input as { clientEventId?: string }).clientEventId ?? '';
    const hash = JSON.stringify({ ...(input as object), clientEventId: undefined });
    const seen = events.get(eventId);
    if (seen) return seen.hash === hash ? seen.answer : fail(400, 'invalid_event');
    const answer = run();
    if (answer.status === 200) events.set(eventId, { hash, answer });
    return answer;
  }
  const done = (): Answer => ({ status: 200, body: { data: { id: id('9a99', ++seq) } } });
  const ok: Answer = { status: 200, body: { data: { ok: true } } };

  const out: FixtureEntry[] = [
    fixture(ledgerAccounts, () => accounts),
    fixture(ledgerJournals, DEMO_JOURNALS),
    fixture(ledgerEntries, (input) => {
      const rows = entries.filter((e) => (input.journal === null || e.journal === input.journal) && e.entryDate >= input.from && e.entryDate <= input.to);
      const from = input.after ? rows.findIndex((r) => r.cursor === input.after) + 1 : 0;
      return rows.slice(from, from + input.limit);
    }),
    fixture(ledgerEntryGet, (input) => {
      const e = entries.find((x) => x.id === input.id) ?? entries[0]!;
      const { cursor: _c, ...head } = e;
      return {
        ...head,
        id: input.id,
        createdAt: '2026-11-10T09:00:00.000Z',
        lines: [
          { lineNo: 1, accountId: accountId(4), accountCode: '3421', accountName: 'Clients', debitCentimes: e.totalCentimes, creditCentimes: 0, label: 'Client Atlas', customerId: id('8001', 1), supplierId: null, projectId: null, cashRegisterId: null, vatRateBp: null, vatBaseCentimes: null },
          { lineNo: 2, accountId: accountId(14), accountCode: '7111', accountName: 'Ventes de marchandises', debitCentimes: 0, creditCentimes: e.totalCentimes, label: null, customerId: null, supplierId: null, projectId: null, cashRegisterId: null, vatRateBp: null, vatBaseCentimes: null },
        ],
      };
    }),
    fixture(ledgerAccountLines, () => [
      { cursor: 'l1', entryId: entryId(1), lineId: id('9a07', 1), lineNo: 1, entryDate: '2026-11-10', seq: 1, journal: 'VT' as const, number: 1, label: 'Facture FA-2026-0001', debitCentimes: 120_000, creditCentimes: 0, runningCentimes: 120_000, customerId: null, supplierId: null },
      { cursor: 'l2', entryId: entryId(2), lineId: id('9a07', 2), lineNo: 1, entryDate: '2026-11-12', seq: 2, journal: 'VT' as const, number: 2, label: 'Règlement', debitCentimes: 0, creditCentimes: 50_000, runningCentimes: 70_000, customerId: null, supplierId: null },
    ]),
    fixture(ledgerTrialBalance, [
      { accountCode: '3421', accountName: 'Clients', openingDebit: 0, openingCredit: 0, periodDebit: 450_000, periodCredit: 100_000, closingDebit: 350_000, closingCredit: 0 },
      { accountCode: '4411', accountName: 'Fournisseurs', openingDebit: 0, openingCredit: 20_000, periodDebit: 10_000, periodCredit: 90_000, closingDebit: 0, closingCredit: 100_000 },
      { accountCode: '7111', accountName: 'Ventes de marchandises', openingDebit: 0, openingCredit: 0, periodDebit: 0, periodCredit: 375_000, closingDebit: 0, closingCredit: 375_000 },
    ]),
    fixture(ledgerBalanceSheet, [
      { section: 'actif', ord: 10, label: 'Clients et comptes rattachés', kind: 'line', amountCentimes: 350_000 },
      { section: 'actif', ord: 20, label: 'Total actif', kind: 'total', amountCentimes: 350_000 },
      { section: 'passif', ord: 30, label: 'Fournisseurs', kind: 'line', amountCentimes: 100_000 },
      { section: 'passif', ord: 40, label: 'Résultat de l\'exercice', kind: 'line', amountCentimes: 250_000 },
      { section: 'passif', ord: 50, label: 'Total passif', kind: 'total', amountCentimes: 350_000 },
    ]),
    fixture(ledgerCpc, [
      { section: 'produits', ord: 10, label: 'Ventes de marchandises', kind: 'line', amountCentimes: 375_000 },
      { section: 'charges', ord: 20, label: 'Achats revendus', kind: 'line', amountCentimes: 125_000 },
      { section: 'resultat', ord: 30, label: 'Résultat net', kind: 'total', amountCentimes: 250_000 },
    ]),
    fixture(ledgerPeriods, () => periods),
    fixture(ledgerChecks, () => opts.checks ?? DEMO_CHECKS),
    fixture(ledgerPartnerChecks, (input) => [
      { partnerId: id('8001', 2), partnerName: input.kind === 'customer' ? 'Atlas Négoce' : 'Bois du Nord', expectedCentimes: 100_000, actualCentimes: 50_000, diffCentimes: -50_000 },
      { partnerId: id('8001', 3), partnerName: 'Sans écart', expectedCentimes: 10_000, actualCentimes: 10_000, diffCentimes: 0 },
    ]),
    fixture(ledgerCloseChecklist, [
      { code: 'all_locked', label: 'Tous les mois sont verrouillés', valueCentimes: 0, done: true },
      { code: 'accruals', label: 'Charges à payer saisies', valueCentimes: 120_000, done: false },
    ]),
    fixture(ledgerRules, () => rules),
    fixture(ledgerSettings, () => settings),
    // ---- VAT
    fixture(ledgerVatReturn, [
      { side: 'collected', line: 'ventes', vatRateBp: 2000, baseCentimes: 500_000, vatCentimes: 100_000, flag: null },
      { side: 'deductible', line: 'achats', vatRateBp: 2000, baseCentimes: 200_000, vatCentimes: 40_000, flag: 'advance_rate_unconfirmed' },
      { side: 'total', line: 'TVA due', vatRateBp: null, baseCentimes: 0, vatCentimes: 60_000, flag: null },
    ]),
    fixture(ledgerVatDeductions, [
      { orderNo: 1, status: 'deducted', missing: null, kind: 'supplier_invoice', invoiceNo: 'F-77', invoiceNoInternal: false, description: 'Bois', htCentimes: 200_000, vatCentimes: 40_000, lostCentimes: 0, ttcCentimes: 240_000, supplierIf: '123', supplierIce: '001234567000089', supplierName: 'Bois du Nord', vatRateBp: 2000, paymentMode: '4', paymentDate: '2026-11-12', invoiceDate: '2026-11-01', flag: null },
      { orderNo: 2, status: 'excluded', missing: 'ICE manquant', kind: 'expense', invoiceNo: null, invoiceNoInternal: true, description: 'Papeterie', htCentimes: 10_000, vatCentimes: 2_000, lostCentimes: 0, ttcCentimes: 12_000, supplierIf: null, supplierIce: null, supplierName: 'Papeterie du coin', vatRateBp: 2000, paymentMode: '1', paymentDate: '2026-11-13', invoiceDate: null, flag: null },
    ]),
    fixture(ledgerVatDeductionsCsv, { csv: 'N°;Fournisseur\r\n1;Bois du Nord\r\n' }),
    // ---- writes (the PIN is the API client's job; the fixture never asks)
    { op: ledgerAccountSave, answer: (raw) => {
      const input = raw as { id: string | null; fields: { code?: string; name?: string; active?: boolean } };
      if (input.id === null) {
        const code = input.fields.code ?? '';
        if (accounts.some((a) => a.code === code)) return fail(409, 'account_in_use');
        const n = accounts.length + 1;
        accounts.push(acc(n, code, input.fields.name ?? '', 11, { fromTemplate: false }));
        return { status: 200, body: { data: { id: accountId(n) } } };
      }
      const a = accounts.find((x) => x.id === input.id);
      if (!a) return fail(404, 'not_found');
      Object.assign(a, { ...(input.fields.name !== undefined ? { name: input.fields.name } : {}), ...(input.fields.active !== undefined ? { active: input.fields.active } : {}) });
      return { status: 200, body: { data: { id: a.id } } };
    } },
    { op: ledgerRuleSave, answer: (raw) => {
      const input = raw as { key: string; accountId: string; vatDeductible: boolean };
      const r = rules.find((x) => x.key === input.key);
      const a = accounts.find((x) => x.id === input.accountId);
      if (!r || !a) return fail(404, 'not_found');
      Object.assign(r, { accountId: a.id, accountCode: a.code, vatDeductible: input.vatDeductible });
      return { status: 200, body: { data: { id: r.id } } };
    } },
    { op: ledgerSettingsSave, answer: (raw) => {
      Object.assign(settings, (raw as { fields: object }).fields);
      return ok;
    } },
    { op: ledgerPostManual, answer: (raw) => once(raw, () => {
      const input = raw as { journal: 'OD' | 'BQ' | 'AN'; date: string; label: string; lines: { debit?: number; credit?: number }[] };
      const d = input.lines.reduce((s, l) => s + (l.debit ?? 0), 0);
      const c = input.lines.reduce((s, l) => s + (l.credit ?? 0), 0);
      if (d !== c) return fail(400, 'unbalanced_entry');
      const n = entries.length + 1;
      entries.push(entry(n, { journal: input.journal, origin: 'manual', label: input.label, entryDate: input.date, totalCentimes: d, sourceType: 'manual', sourceId: entryId(n), number: null }));
      return { status: 200, body: { data: { id: entryId(n) } } };
    }) },
    { op: ledgerReverse, answer: (raw) => once(raw, done) },
    { op: ledgerPeriodLock, answer: (raw) => once(raw, () => {
      const input = raw as { year: number; month: number };
      const p = periods.find((x) => x.startDate === `${input.year}-${String(input.month).padStart(2, '0')}-01`);
      if (!p) return fail(404, 'not_found');
      p.status = 'locked';
      p.unnumbered = 0;
      return done();
    }) },
    { op: ledgerPeriodUnlock, answer: (raw) => once(raw, () => {
      const input = raw as { year: number; month: number };
      const p = periods.find((x) => x.startDate === `${input.year}-${String(input.month).padStart(2, '0')}-01`);
      if (!p) return fail(404, 'not_found');
      p.status = 'open';
      return done();
    }) },
    { op: ledgerYearClose, answer: (raw) => once(raw, done) },
    { op: ledgerYearReopen, answer: (raw) => once(raw, done) },
    { op: ledgerPause, answer: () => { settings.live = false; settings.paused = true; return ok; } },
    { op: ledgerResume, answer: (raw) => once(raw, () => { settings.live = true; settings.paused = false; return done(); }) },
    { op: ledgerActivateCheck, answer: (raw) => {
      const input = raw as { booksStart: string };
      return {
        status: 200,
        body: {
          data: {
            ok: true,
            dryRun: true,
            booksStart: input.booksStart,
            carryInEntries: 3,
            carryInTotals: [
              { account: '3421', name: 'Clients', debit: 4_517_550, credit: 0 },
              { account: '4411', name: 'Fournisseurs', debit: 0, credit: 1_200_000 },
              { account: '8900', name: 'Compte d\'ouverture', debit: 0, credit: 3_317_550 },
            ],
            eventsReplayed: 120,
            checks: DEMO_CHECKS.map((c) => ({ code: c.code, label: c.label, expected: c.expectedCentimes, actual: c.actualCentimes, diff: c.diffCentimes, blocking: c.blocking })),
            diffs: [],
            ms: 1234,
          },
        },
      };
    } },
    { op: ledgerActivate, answer: (raw) => once(raw, () => {
      const input = raw as { booksStart: string };
      Object.assign(settings, { live: true, paused: false, booksStart: input.booksStart, liveAt: '2026-11-21T08:00:00.000Z' });
      return done();
    }) },
    { op: ledgerDocumentOptionSet, answer: (raw) => once(raw, done) },
    { op: ledgerVatWithholdingRecord, answer: (raw) => once(raw, done) },
    { op: ledgerVatDeclare, answer: (raw) => once(raw, done) },
  ];
  return { entries: out, settings, periods, accounts, rules };
}
