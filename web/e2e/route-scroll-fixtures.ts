// The standard screenshot fixtures plus the feature servers used by the individual specs.
// A single answer per operation keeps repeated visits independent of navigation order.
import {
  accountGet, assistantAlertsGet, bankAccountsList, bankStatementsList, calcStats, collectionQueue, collectionSettingsGet, financeAlertsList,
  contactClassificationGet, contactDirectoryList, contactSourcesList, contactSourcesStatus, crmTeamsList, expensesList,
  instrumentBookAccounts, instrumentBooksList, issuedList, ledgerJournals, ledgerEntries, ledgerChecks, noticesOwnerAdmins, noticesOwnerNotActivated,
  payablesAging, paymentsProposals, statementAccounts, stockCountsList, supplierReturnsList, vatSummary,
  aiConnectionsList, aiConnectionsMine, aiCreditsStatus, aiToolCallsList, driveRetention, payrollRunsList,
  aiDraftsList, calcHome, calcAiDrafts, calcAiState, calcRatesAmounts, calcUnvaluedItems, calcPriceLists, calcSettingsGet, stockCountsAreaOptions,
  mailOutboxList, mailSettingsGet, mailPrefsGet, payrollOccasionalRate, payrollDtsYear, payrollDtsDeclarant, payrollDtsIdentities, payrollIrRemittances,
  ledgerAccounts, ledgerBalanceSheet, ledgerCpc, ledgerPeriods, ledgerSettings, ledgerTrialBalance, ledgerVatHistory, ledgerVatReview,
  moneyDirectorAccess, moneyCashThirteenWeeks, moneyFinanceWeekly, moneyInstrumentExposure, moneyMargins, moneyReceivables, moneyWeeklyEmail,
  moneyBankGaps, moneyTaxSocial,
  inboxPublicStatus, installAppStatus, textChatStatus, voiceChatStatus, payrollCnssMonth, payrollOccasionalList, payrollOpeningYtdList, payrollRubricsList, payrollSettingsList,
  quotesCreate, quotesUpdate, termsOverview, companyInvoiceNumbering,
} from '@erp/contract';
import { fixture, type FixtureEntry } from '../src/api/transport';
import { PLAN_ACTIVE } from '../src/apps/fixtures';
import { creditFixture, withOffers } from '../src/plan/__tests__/offers.fixtures';
import { accueilServer } from '../src/apps/accueil/fixtures';
import { chantiersServer } from '../src/apps/chantiers/fixtures';
import { taxesServer } from '../src/apps/comptabilite/fixtures';
import { vatTotals } from '../src/apps/comptabilite/ledger/vat';
import { crmServer } from '../src/apps/crm/fixtures';
import { workersServer } from '../src/apps/employes/fixtures';
import { fabricationServer } from '../src/apps/fabrication/fixtures';
import { inboxServer } from '../src/apps/inbox/fixtures';
import { inventaireServer } from '../src/apps/inventaire/fixtures';
import { aiServer } from '../src/apps/marches/ai-fixtures';
import { analyseServer } from '../src/apps/marches/analyse-fixtures';
import { contractsServer } from '../src/apps/marches/contract-fixtures';
import { foldersServer } from '../src/apps/marches/folders-fixtures';
import { marchesServer } from '../src/apps/marches/fixtures';
import { noticesServer } from '../src/apps/marches/notice-fixtures';
import { recoServer } from '../src/apps/marches/reco-fixtures';
import { adminServer } from '../src/apps/parametres/fixtures';
import { PERMISSION_CODES } from '../src/apps/permissions';
import { pointageServer } from '../src/apps/pointage/fixtures';
import { posteServer } from '../src/apps/poste/fixtures';
import { projetsServer } from '../src/apps/projets/fixtures';
import { creditRepsServer } from '../src/apps/ventes/wholesale/credit-reps.fixtures';
import { wholesaleServer } from '../src/apps/ventes/wholesale/fixtures';
import { verificationServer } from '../src/apps/verification/fixtures';
import { SESSION_PROOF_HEADER } from '../src/onboarding/eligibility';
import { GUIDE_TEST_PROOF, guideServer } from '../src/onboarding/fixtures';
import { defaultOps, mockApi, signedIn } from './mock-api';
import type { Page } from './settled';

const today = '2026-12-16';
const date = (day: number) => new Date(Date.UTC(2026, 11, 16 + day)).toISOString().slice(0, 10);
const at = today + 'T10:00:00.000Z';
const documents = (['cgu', 'privacy', 'ai_data'] as const).map(kind => ({
  kind, version: 1, lang: 'fr', title: kind, requiredFor: 'owner', draft: false, latest: true, publishedAt: at,
} as const));
const start = '2026-10-01';
const settings = {
  live: true, paused: false, liveAt: start, booksStart: start, fiscalStartMonth: 1, stockPosting: 'monthly',
  vatRegime: 'encaissement', vatPeriod: 'monthly', instrumentVatDate: 'cleared', vatProrataBp: 10000,
  advanceVatRateBp: 2000, defaultExemptionKind: 'out_of_scope', cashDeductionMode: 'off',
  cashDeductionDayLimitCentimes: 0, cashDeductionMonthLimitCentimes: 0, penaltyVatDue: false,
  expenseVatNeedsSupplier: false, defaultItemNature: 'goods',
} as const;

// Longer than the screen, so that the last row's buttons have to be reached.
const expenses = Array.from({ length: 8 }, (_, i) => ({
  id: `00000000-0000-4000-8000-00000000010${i}`, status: 'proposed' as const, checkReason: null, number: null, year: null,
  expenseDate: today, totalCentimes: 1000, vatCentimes: 0, vatRateBp: null, paidFrom: null, cashRegisterId: null,
  categoryId: null, categoryName: null, supplierId: null, supplierName: null, projectId: null,
  photoPath: 'file:00000000-0000-4000-8000-000000000001', cancelReason: null,
}));

export async function scrollFixtures(page: Page) {
  const permissions = [...PERMISSION_CODES];
  const base = defaultOps({
    plan: [withOffers(PLAN_ACTIVE)],
    permissions,
    invoicingLive: true,
    invoicing: { paymentsView: true },
    capture: { on: true, isOwner: true, canSubmit: true, canProcess: true },
  });
  const mp = marchesServer();
  const admin = adminServer();
  const sales = wholesaleServer({ create: base.find(e => e.op === quotesCreate)!, update: base.find(e => e.op === quotesUpdate)! });
  const entries: FixtureEntry[] = [
    fixture(moneyDirectorAccess, { enabled: true, owner: true, weekly: true, receivables: true, exposure: true, cash: true, taxSocial: true }),
    fixture(inboxPublicStatus, { available: true, on: false, isOwner: true }),
    fixture(installAppStatus, { available: true, on: false, isOwner: true }),
    fixture(textChatStatus, { available: true, on: true, allowed: true, budgetBlocked: false, inboxReaderAvailable: false }),
    fixture(voiceChatStatus, { available: false, on: false, isOwner: true, monthSecondsLeft: 0, daySecondsLeft: 0, busy: false, budgetBlocked: false }),
    fixture(moneyFinanceWeekly, { state: 'quiet', today, monday: '2026-12-14', facts: [] }),
    fixture(moneyWeeklyEmail, { state: 'unavailable' }),
    fixture(moneyMargins, {
      state: 'list', scopes: ['site', 'price', 'product'], more: false,
      items: [{ id: '00000000-0000-4000-8000-000000000001', name: 'Chantier TEST' }],
    }),
    fixture(moneyBankGaps, { state: 'ready', today, ledgerLive: true, sales: true, accounts: [], totals: [], rows: [] }),
    fixture(moneyTaxSocial, { state: 'ready', today, vat: null, cnss: [] }),
    fixture(moneyInstrumentExposure, { state: 'empty', today }),
    fixture(moneyReceivables, { state: 'empty', today, totalCentimes: null, count: 0, rows: [], next: null }),
    fixture(expensesList, ({ status }) => (status === 'proposed' ? expenses : [])),
    fixture(moneyCashThirteenWeeks, {
      state: 'ready', basis: 'empty', payroll: false, vat: false, bankDay: null, opening: null,
      firstWith: null, firstWithout: null, excluded: [],
      weeks: Array.from({ length: 13 }, (_, i) => ({
        from: date(i * 7), to: date(i * 7 + 6), in: null, out: null, with: null, without: null,
        days: Array.from({ length: 7 }, (_, j) => ({ day: date(i * 7 + j), with: null, without: null, rows: [] })),
      })),
    }),
    fixture(termsOverview, { isOwner: true, aiDataOn: true, documents, acceptances: documents.map(({ kind, lang, version }) => ({
      userId: '00000000-0000-4000-8000-000000000001', name: 'TEST', kind, lang, version, acceptedAt: at,
    })) }),
    fixture(ledgerSettings, settings), fixture(ledgerAccounts, []), fixture(ledgerTrialBalance, []),
    fixture(ledgerCpc, []), fixture(ledgerBalanceSheet, []), fixture(ledgerPeriods, []), fixture(ledgerVatHistory, []),
    fixture(ledgerVatReview, {
      revision: 'a'.repeat(64), filed: false, deductions: [],
      figures: vatTotals.map(line => ({ side: 'total', line, vatRateBp: 0, baseCentimes: '0', vatCentimes: '0', flag: null })),
    }),
    fixture(payrollSettingsList, []), fixture(payrollRubricsList, []), fixture(payrollOpeningYtdList, []), fixture(payrollOccasionalList, []),
    fixture(payrollCnssMonth, {
      year: 2026, month: 12, companyAffiliate: '2468107', preetabli: null, people: [], postedRuns: 0, openRuns: 0,
      posted: { payslips: 0, days: 0, realCentimes: 0, cappedCentimes: 0 }, ceilingCentimes: 600_000,
    }),
    fixture(accountGet, { email: 'demo@example.test', emailVerified: true, emailClaim: null, hasPassword: true }),
    fixture(assistantAlertsGet, { me: '00000000-0000-4000-8000-000000000001', company: '00000000-0000-4000-8000-000000000002', key: 'B'.repeat(87), canMarches: true, canBusiness: true, marches: false, business: false }),
    fixture(noticesOwnerAdmins, []), fixture(noticesOwnerNotActivated, []),
    fixture(calcStats, {
      total: 0, openCount: 0, waitingCount: 0, wonCount: 0, lostCount: 0, decidedCount: 0, windowMonths: 12, winRateBp: null,
      waitingCentimes: null, wonCentimes: null, decidedCentimes: null, winRateAmountBp: null,
    }),
    fixture(ledgerJournals, []), fixture(ledgerEntries, []), fixture(ledgerChecks, []), fixture(paymentsProposals, []),
    fixture(bankAccountsList, []), fixture(statementAccounts, []), fixture(bankStatementsList, []), fixture(issuedList, []),
    fixture(instrumentBookAccounts, []), fixture(instrumentBooksList, []), fixture(payablesAging, []),
    fixture(financeAlertsList, { rows: [], total: 0, overflow: [] }), fixture(vatSummary, { lines: [], settled: [] }),
    fixture(collectionSettingsGet, { enabled: true, mode: 'prepare', steps: [7, 30, 60], attachPdf: true, warnAfterDays: 7, isOwner: true }),
    fixture(collectionQueue, []),
    fixture(stockCountsList, { rows: [], groups: [], totals: null, total: 0 }),
    fixture(supplierReturnsList, { rows: [], groups: [], totals: null, total: 0 }),
    fixture(aiCreditsStatus, creditFixture()),
    fixture(aiConnectionsList, []), fixture(aiConnectionsMine, []), fixture(aiToolCallsList, []),
    fixture(payrollRunsList, []),
    fixture(crmTeamsList, { teams: [], members: [] }),
    fixture(contactSourcesStatus, { googleAvailable: false, google: null }),
    fixture(contactSourcesList, { counts: { new: 0, known: 0, ignored: 0 }, total: 0, rows: [] }),
    fixture(contactDirectoryList, []),
    fixture(contactClassificationGet, {
      revision: null,
      classification: { tagIds: [], titleId: null, industryId: null, countryId: null, regionId: null, bankId: null },
    }),
    fixture(driveRetention, { binDays: 30, refusedPhotoDays: 7, leftWorkerMonths: 12, unattachedHours: 24 }),
    fixture(aiDraftsList, []), fixture(calcAiDrafts, []), fixture(calcHome, { templates: [], recent: [], orderedBy: 'none' }),
    fixture(calcAiState, { suggest: false, bordereau: false, prices: false }),
    fixture(calcRatesAmounts, []), fixture(calcUnvaluedItems, []), fixture(calcPriceLists, []),
    fixture(calcSettingsGet, { defaultMode: 'margin', defaultRateBp: 0, minMarginBp: 0, minJobPriceCentimes: null, priceRounding: 1, contributeMarket: false }),
    fixture(stockCountsAreaOptions, { matching: null, categories: [] }),
    fixture(companyInvoiceNumbering, { year: 2026, started: false, nextNumber: 1, highestImported: { ref: 'FA-2026-0450', number: 450 } }),
    fixture(mailOutboxList, []),
    fixture(mailSettingsGet, { masterOn: false, c1On: false, c2On: false, c3On: false, i1On: false, m1On: false, m2On: false, instrumentsOn: false, dailyCap: 1 }),
    fixture(mailPrefsGet, { marchesDigest: false, ownerSummary: false, canMarches: true, isOwner: true }),
    fixture(payrollOccasionalRate, { code: 'TEST', rateBp: 0, validFrom: start, validTo: null, sourceUrl: 'https://example.test/', sourceDate: start, verified: false }),
    fixture(payrollDtsYear, {
      year: 2026, dtsVersion: '5.1',
      declarant: { taxId: null, legalName: 'TEST', naturalPerson: false, lastName: null, firstName: null, idDocType: null,
        idNumber: null, communeCode: null, address: null, cnssNumber: null, tradeRegister: null, professionalTax: null, phone: null, fax: null, email: null },
      headcount: { permanent: 0, occasional: 0, trainees: 0, total: 0 },
      people: [], occasional: [], payments: [], missing: [], warnings: [],
      totals: { permanent: { grossCentimes: 0, grossTaxableCentimes: 0, totalDeductionsCentimes: 0, netTaxableCentimes: 0, irCentimes: 0 },
        occasional: { grossCentimes: 0, irCentimes: 0 }, paidCentimes: 0 },
      check: { payslips: 0, grossCentimes: 0, grossTaxableCentimes: 0, netTaxableCentimes: 0, irCentimes: 0 },
    }),
    fixture(payrollDtsDeclarant, {
      legal: { legalName: 'TEST', legalForm: null, taxId: null, address: null, city: null, cnssNumber: null,
        tradeRegister: null, professionalTax: null, phone: null, email: null },
      naturalPerson: false, communeCode: null, communeLabel: null, fax: null, ownerLastName: null, ownerFirstName: null,
      ownerIdDocType: null, ownerIdNumber: null, updatedAt: null,
    }),
    fixture(payrollDtsIdentities, []),
    fixture(payrollIrRemittances, {
      rows: [], months: Array.from({ length: 12 }, (_, i) => ({ month: i + 1, withheldCentimes: 0, paidPrincipalCentimes: 0 })),
    }),
    ...guideServer(), ...base, ...accueilServer(permissions), ...chantiersServer().entries, ...taxesServer().entries,
    ...crmServer().entries, ...workersServer().entries, ...fabricationServer().entries, ...inboxServer().entries,
    ...inventaireServer().entries, ...mp.entries, ...contractsServer(mp).entries, ...foldersServer(), ...aiServer().entries, ...analyseServer().entries,
    ...noticesServer().entries, ...recoServer().entries, ...admin.entries, ...pointageServer().entries, ...posteServer().entries,
    ...projetsServer().entries, ...creditRepsServer().entries, ...sales.entries, ...verificationServer().entries,
  ];
  const byName = new Map<string, FixtureEntry>();
  for (const entry of entries) {
    if (!byName.has(entry.op.name)) byName.set(entry.op.name, entry);
  }
  await mockApi(page, {
    ops: [...byName.values()],
    routes: {
      ...signedIn, ...admin.routes,
      'POST /v1/web/password/reset/available': { status: 200, body: { available: false } },
      'POST /v1/web/recovery/channels': { status: 200, body: { email: true, sms: false } },
      'POST /v1/bank-letters/list': { status: 200, body: [] },
      'POST /v1/bank-letters/books': { status: 200, body: [] },
      'POST /v1/bank-letters/transfer-candidates': { status: 200, body: [] },
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'TEST' }, headers: new Headers({ [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF }) },
    },
  });
  // Drawn placeholders for the local directory. No file server is involved.
  await page.route('**/v1/files/*', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="3"/></svg>',
  }));
}
