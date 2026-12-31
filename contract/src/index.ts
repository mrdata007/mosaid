// @erp/contract — the shared shape of every API operation (one source of truth for api/ and app/).
// Zod is re-exported so api/ and app/ use the very same Zod instance as the schemas here.
import type { OpDef } from './op.js';
import { ACCOUNTING_OPS } from './ops/accounting.js';
import { AI_OPS } from './ops/ai.js';
import { ANALYSIS_OPS } from './ops/analysis.js';
import { SENTENCE_REPORT_OPS } from './ops/sentence-reports.js';
import { ATTENDANCE_OPS } from './ops/attendance.js';
import { AUTH_OPS } from './ops/auth.js';
import { CHATTER_OPS } from './ops/chatter.js';
import { CATALOG_OPS } from './ops/catalog.js';
import { CONNECTORS_OPS } from './ops/connectors.js';
import { CONTACT_DIRECTORY_OPS } from './ops/contact-directory.js';
import { CORE_OPS } from './ops/core.js';
import { CRM_OPS } from './ops/crm.js';
import { CRM_TEAMS_OPS } from './ops/crm-teams.js';
import { DRIVE_OPS } from './ops/drive.js';
import { moneyDirectorAccess } from './ops/money-director-access.js';
import { moneyFinanceWeekly, moneyFinanceWeeklyRows } from './ops/money-finance-weekly.js';
import { MONEY_OPS } from './ops/money.js';
import { CUSTOMER_REFUND_OPS } from './ops/customer-refunds.js';
import { OPENING_ITEMS_OPS } from './ops/opening-items.js';
import { INBOX_OPS } from './ops/inbox.js';
import { CAPTURE_OPS } from './ops/capture.js';
import { WHATSAPP_OPS } from './ops/whatsapp.js';
import { IMPORTS_OPS } from './ops/imports.js';
import { INVENTORY_OPS } from './ops/inventory.js';
import { INVOICING_OPS } from './ops/invoicing.js';
import { PARTNERS_OPS } from './ops/partners.js';
import { moneyMargins } from './ops/finance-margins.js';
export * from './ops/finance-margins.js';
export { marginPermissions } from './ops/finance-margin-permissions.js';
import { PEOPLE_OPS } from './ops/people.js';
import { PACK_OPS } from './ops/pack.js';
import { PLAN_OPS } from './ops/plan.js';
import { PRODUCTION_OPS } from './ops/production.js';
import { PROJECTS_OPS } from './ops/projects.js';
import { PURCHASING_OPS } from './ops/purchasing.js';
import { RETURNS_OPS } from './ops/returns.js';
import { SALES_OPS } from './ops/sales.js';
import { SITES_OPS } from './ops/sites.js';
import { STOCK_OPS } from './ops/stock.js';
import { CONTRACTS_OPS } from './ops/contracts.js';
import { TENDERS_OPS } from './ops/tenders.js';
import { NOTICES_OPS } from './ops/notices.js';
import { RECO_OPS } from './ops/reco.js';
import { MARCHE_FOLDERS_OPS } from './ops/marche-folders.js';
import { TEAM_CHAT_OPS } from './ops/team-chat.js';
import { ASSISTANT_ALERTS_OPS } from './ops/assistant-alerts.js';
import { CONTACT_SOURCES_OPS } from './ops/contact-sources.js';
import { NOTICE_AI_OPS } from './ops/notice-ai.js';
import { WHOLESALE_OPS } from './ops/wholesale.js';
import { MAIL_OPS } from './ops/mail.js';
import { PORTFOLIO_OPS } from './ops/portfolio.js';
import { moneyTaxSocial } from './ops/tax-social.js';
import { moneyInstrumentExposure } from './ops/instrument-exposure.js';
import { ISSUED_INSTRUMENT_OPS } from './ops/issued-instruments.js';
import { CREDIT_OPS } from './ops/credit.js';
import { REPS_OPS } from './ops/reps.js';
import { VOICE_OPS } from './ops/voice.js';
import { VOICE_CHAT_OPS } from './ops/voice-chat.js';
import { aiCreditsStatus } from './pricing.js';
import { TEXT_CHAT_OPS } from './ops/text-chat.js';
import { LEDGER_OPS } from './ops/ledger.js';
// Pre-wiring 2026-11-25 (lanes L2, L3): empty lists, the lane fills them
import { CHECKS_OPS } from './ops/checks.js';
import { STOCK_COUNT_OPS } from './ops/stock-count.js';
import { SUPPLIER_RETURNS_OPS } from './ops/supplier-returns.js';

export { z } from 'zod';
export { defineOp, type OpDef, type OpInput, type OpOutput, type PinGate } from './op.js';
export { PIN_OPS_FROZEN } from './pin-policy.js';
export * from './instrument-followup.js';
export * from './admin-diagnostics.js';
export * from './admin-tenants.js';
export * from './admin-flags.js';
export * from './admin-whatsapp.js';
export { API_ERROR_CODES, API_ONLY_CODES, DB_CODES, type ApiErrorCode } from './errors.js';
export { FOLD_FROM, FOLD_MULTI, FOLD_TO, partnerMatches, phoneDigits, searchFold, searchMatch, searchWords } from './search-fold.js';
export { moroccoDay, moroccoFormat } from './morocco-time.js';
export * from './ops/core.js';
export * from './ops/auth.js';
export * from './ops/common.js';
export * from './ops/people.js';
export * from './ops/catalog.js';
export * from './ops/stock.js';
export * from './ops/production.js';
export * from './ops/files.js';
export * from './ops/partners.js';
export * from './ops/sales.js';
export * from './ops/invoicing.js';
export * from './ops/analysis.js';
export * from './ops/report-spec.js';
export * from './ops/sentence-reports.js';
export * from './ops/chatter.js';
export * from './ops/accounting.js';
export * from './ops/money-director-access.js';
export * from './ops/money-finance-weekly.js';
export * from './ops/money.js';
export * from './ops/customer-refunds.js';
export * from './ops/opening-items.js';
export * from './speech/index.js';
export * from './ops/purchasing.js';
export * from './ops/inventory.js';
export * from './ops/plan.js';
export * from './ops/pack.js';
export * from './ops/payroll.js';
export * from './ops/drive.js';
export * from './ops/sites.js';
export * from './ops/projects.js';
export * from './ops/attendance.js';
export * from './ops/tenders.js';
export * from './ops/contracts.js';
export * from './ops/notices.js';
export * from './ops/reco.js';
export * from './ops/marche-folders.js';
export * from './ops/team-chat.js';
export * from './ops/assistant-alerts.js';
export * from './ops/contact-sources.js';
export * from './ops/notice-ai.js';
export * from './ops/reco-geo.js';
export * from './ops/wholesale.js';
export * from './ops/mail.js';
export * from './ops/portfolio.js';
export * from './ops/tax-social.js';
export * from './ops/instrument-exposure.js';
export * from './ops/issued-instruments.js';
export * from './ops/bank-letters.js';
export * from './ops/returns.js';
export * from './ops/credit.js';
export * from './ops/reps.js';
export * from './ops/voice.js';
export * from './ops/voice-chat.js';
export * from './ops/text-chat.js';
export * from './ops/text-chat-message.js';
export * from './ops/ledger.js';
export * from './ops/checks.js';
export * from './ops/stock-count.js';
export * from './ops/supplier-returns.js';
export * from './ops/connectors.js';
export * from './ops/contact-directory.js';
export * from './ops/crm.js';
export * from './ops/crm-teams.js';
export * from './ops/inbox.js';
export * from './ops/capture.js';
export * from './ops/whatsapp.js';
export * from './ops/ai.js';
export * from './imports/index.js';
export * from './ops/imports.js';
// Admin dashboard routes (admin program only; not operations, not in ALL_OPS).
export * from './admin.js';
export * from './activation.js';
export * from './rib.js';

// sage-task-1
import { BANK_ACCOUNTS_OPS } from './ops/bank-accounts.js';
import { PAY_RUN_OPS, PAYROLL_C8_OPS, PAYROLL_OPS, PAYSLIP_DOCUMENT_OPS, PAYSLIP_OPS } from './ops/payroll.js';
// W4-4 (1030-1031): occasional outside workers, flat IR withholding
import { OCCASIONAL_OPS } from './ops/payroll-occasional.js';
export * from './ops/payroll-occasional.js';
// 1120: CNSS e-BDS (the month's préétabli, the BDS file)
import { CNSS_OPS } from './ops/payroll-cnss.js';
export * from './ops/payroll-cnss.js';
export * from './cnss-ebds.js';
// Payroll C11 (1110-1111): the annual salary declaration (DGI état 9421, Simpl-IR EDI)
import { DTS_OPS } from './ops/payroll-dts.js';
export * from './ops/payroll-dts.js';
// 1177-1179: the opening year to date of a mid-year start (payroll.opening_ytd_*)
import { OPENING_OPS } from './ops/payroll-opening.js';
export * from './ops/payroll-opening.js';
export * from './ops/bank-accounts.js';
// sage-task-3
import { BANK_STATEMENT_OPS } from './ops/bank-statements.js';
export * from './ops/bank-statements.js';

// Onboarding
import { onboardingHide, onboardingSetLater, onboardingStatus } from './ops/onboarding.js';
import { onboardingWelcomeOnce } from './ops/onboarding-welcome.js';
import { companyLetterheadGet, companyLetterheadRemove, companyOnboardingGet, companySetOnboarding } from './ops/company-onboarding.js';
export * from './ops/onboarding.js';
export * from './ops/onboarding-welcome.js';
export * from './ops/company-onboarding.js';
import { companyIndustryGet, companySetIndustry } from './ops/company-industry.js';
export * from './ops/company-industry.js';

// Weekly money brief (1524)
import { WEEKLY_MONEY_OPS } from './ops/weekly-money.js';
export * from './ops/weekly-money.js';

// Finance agent V1 (0706-0710)
import { FINANCE_OPS } from './ops/finance.js';
export * from './ops/finance.js';
// W5-7 Customer portal (company-side management ops; 1250-1255)
import { PORTAL_OPS } from './ops/portal.js';
export * from './ops/portal.js';

// W5-2 Cash forecast (1190-1192)
import { CASH_FORECAST_OPS } from './ops/cash-forecast.js';
export * from './ops/cash-forecast.js';
import { moneyBankGaps } from './ops/bank-gaps.js';
import { moneyCashThirteenWeeks } from './ops/cash-thirteen-weeks.js';
export * from './ops/bank-gaps.js';
export * from './ops/cash-thirteen-weeks.js';
export * from './cash-simulation.js';

// W5-3 Debt collection reminders (1200-1203)
import { COLLECTION_OPS } from './ops/collection.js';
export * from './ops/collection.js';
export * from './collection-template.js';
import { MONEY_RECEIVABLE_OPS } from './ops/money-receivables.js';
export * from './ops/money-receivables.js';
// 1452: send a quote or a confirmed invoice by e-mail (routes, not ops)
export * from './ops/sales-send.js';
export * from './ops/purchase-send.js';
// 1130-1132: in-app acceptance of the CGU, privacy, AI data and guidelines texts
import { TERMS_OPS } from './ops/terms.js';
export * from './ops/terms.js';
// 1310: Mosaid IA drafts (transfer / partner / filing proposals a person decides)
import { AI_DRAFTS_OPS } from './ops/ai-drafts.js';
export * from './ops/ai-drafts.js';
// 1535: Mosaid IA agent runtime (threads, steps, the approval queue; internal loop ops in AGENT_INTERNAL_OPS)
import { AGENT_OPS } from './ops/agent.js';
export * from './ops/agent.js';
// Calculateur de devis (1400-1414)
import { CALC_OPS } from './ops/calc.js';
import { CALC_ANNEX_OPS } from './ops/calc-annex.js';
export * from './ops/calc-annex.js';
export * from './ops/calc.js';
import { CALC_CONNECTION_OPS } from './ops/calc-connections.js';
export * from './ops/calc-connections.js';
import { CALC_PRICE_LIST_OPS } from './ops/calc-price-lists.js';
export * from './ops/calc-price-lists.js';
import { CALC_AI_OPS } from './ops/calc-ai.js';
export * from './ops/calc-ai.js';
export * from './calc/ai-apply.js';
export * from './calc/price-list.js';
// Calculateur phase 2d (1421): CRM link + Accueil tiles
import { CALC_CRM_OPS } from './ops/calc-crm.js';
export * from './ops/calc-crm.js';
export * from './calc/decimal.js';
export * from './calc/formula.js';
export * from './calc/engine.js';
export * from './calc/template.js';
export * from './calc/patch.js';
export * from './calc/instantiate.js';

/** Every public operation. The API registry must hold exactly these (api/test/registry-meta). */
export const ALL_OPS: readonly OpDef[] = [...CORE_OPS, ...AUTH_OPS, ...PEOPLE_OPS, ...CATALOG_OPS, ...STOCK_OPS, ...PRODUCTION_OPS, ...PARTNERS_OPS, ...SALES_OPS, ...INVOICING_OPS, ...ANALYSIS_OPS, ...SENTENCE_REPORT_OPS, ...CHATTER_OPS, ...ACCOUNTING_OPS, ...MONEY_OPS, ...OPENING_ITEMS_OPS, ...PURCHASING_OPS, ...INVENTORY_OPS, ...PLAN_OPS, ...DRIVE_OPS, ...SITES_OPS, ...PROJECTS_OPS, ...ATTENDANCE_OPS, ...TENDERS_OPS, ...CONTRACTS_OPS, ...NOTICES_OPS, ...RECO_OPS, ...MARCHE_FOLDERS_OPS, ...NOTICE_AI_OPS, ...WHOLESALE_OPS, ...PORTFOLIO_OPS, ...RETURNS_OPS, ...CREDIT_OPS, ...REPS_OPS, ...VOICE_OPS, ...VOICE_CHAT_OPS, ...CONNECTORS_OPS, ...INBOX_OPS, ...CAPTURE_OPS, ...WHATSAPP_OPS, ...AI_OPS, ...PACK_OPS, ...CRM_OPS, ...MAIL_OPS, ...IMPORTS_OPS, ...LEDGER_OPS,
  // Pre-wiring 2026-11-25 (L2, L3)
  moneyDirectorAccess,
  moneyFinanceWeekly,
  moneyFinanceWeeklyRows,
  ...CHECKS_OPS, ...STOCK_COUNT_OPS, ...SUPPLIER_RETURNS_OPS,
  // 1601: money given back to a customer (customer_refunds.*)
  ...CUSTOMER_REFUND_OPS,
  // sage-task-1
  ...CONTACT_DIRECTORY_OPS,
  ...CRM_TEAMS_OPS,
  ...BANK_ACCOUNTS_OPS,
  // Payroll C2 (0952-0954): personal pay data, never a model tool (PAYROLL_OP_PREFIXES)
  ...PAYROLL_OPS,
  // Payroll C4 (0956-0958): pay runs
  ...PAY_RUN_OPS,
  moneyTaxSocial,
  moneyInstrumentExposure,
  moneyMargins,
  ...ISSUED_INSTRUMENT_OPS,
  // Payroll C6 (0959-0961): post (PIN), reverse (owner, PIN), payslips
  ...PAYSLIP_OPS,
  // Payroll C7 (0976): the payslip document
  ...PAYSLIP_DOCUMENT_OPS,
  // Payroll C8 (1000-1003): salary bank files, payments, advances
  ...PAYROLL_C8_OPS,
  // W4-4 (1030-1031): occasional outside workers (payroll.occasional_*)
  ...OCCASIONAL_OPS,
  // 1120: CNSS e-BDS (payroll.cnss_*)
  ...CNSS_OPS,
  // Payroll C11 (1110-1111): the annual salary declaration (payroll.dts_*, payroll.ir_remittance*)
  ...DTS_OPS,
  // 1177-1179: the opening year to date of a mid-year start (payroll.opening_ytd_*)
  ...OPENING_OPS,
  // sage-task-3
  ...BANK_STATEMENT_OPS,
  // Onboarding
  onboardingStatus, onboardingSetLater, onboardingHide, onboardingWelcomeOnce,
  companyOnboardingGet, companySetOnboarding, companyLetterheadGet, companyLetterheadRemove,
  companyIndustryGet, companySetIndustry,
  // Finance agent V1
  ...FINANCE_OPS,
  ...WEEKLY_MONEY_OPS,
  // W5-2 Cash forecast (1190-1192)
  ...CASH_FORECAST_OPS,
  moneyBankGaps,
  moneyCashThirteenWeeks,
  // Mosaid IA text chat (0850)
  aiCreditsStatus,
  ...TEXT_CHAT_OPS,
  // W5-7 Customer portal company-side ops (1250-1255)
  ...PORTAL_OPS,
  // W5-3 Debt collection reminders (1200-1203)
  ...COLLECTION_OPS,
  ...MONEY_RECEIVABLE_OPS,
  // 1130-1132: terms.pending / terms.text / terms.overview (terms.accept is the POST /v1/terms/accept route)
  ...TERMS_OPS,
  // 1310: Mosaid IA drafts (ai_drafts.*)
  ...AI_DRAFTS_OPS,
  // 1535: Mosaid IA agent runtime (agent.*)
  ...AGENT_OPS,
  // Calculateur de devis (1400-1414): calc.*, calc_templates.*, calc_libraries.*, calc_rates.*, calc_settings.*
  ...CALC_OPS,
  ...CALC_CONNECTION_OPS,
  // Calculateur de devis phase 2b (1417): calc.annex_map
  ...CALC_ANNEX_OPS,
  // Calculateur de devis, phase 2c (1419-1420): supplier price lists
  ...CALC_PRICE_LIST_OPS,
  ...CALC_AI_OPS,
  // Calculateur phase 2d (1421): opportunities.calcs / opportunities.create_calc / calc.stats
  ...CALC_CRM_OPS,
  // Messages (1628)
  ...TEAM_CHAT_OPS,
  ...ASSISTANT_ALERTS_OPS,
  // 1635: contacts from Google and the phone
  ...CONTACT_SOURCES_OPS,
];

export * from './procurement.js';
export * from './instrument-print.js';
export * from './pricing.js';
export * from './pdf-legal.js';
