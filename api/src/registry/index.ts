// The operation registry: the complete list of statements the API may run for a client.
// Rules (api/test/registry-meta.test.ts): `sql` is a string literal with $n parameters, no
// template substitution, no semicolon, one statement starting with SELECT / WITH; a write is
// exactly one app.* function call. One op = one statement; bigger things are SQL functions.
import { CALC_ENTRIES } from './calc.js';
import { CALC_CONNECTION_ENTRIES } from './calc-connections.js';
import { CALC_ANNEX_ENTRIES } from './calc-annex.js';
import { CALC_PRICE_LIST_ENTRIES } from './calc-price-lists.js';
import { CALC_AI_ENTRIES, CALC_AI_INTERNAL_ENTRIES } from './calc-ai.js';
import { CALC_CRM_ENTRIES } from './calc-crm.js';
import { toRegistry, type RegistryEntry } from '../op-registry.js';
import { ACCOUNTING_ENTRIES } from './accounting.js';
import { AI_ENTRIES, AI_INTERNAL_ENTRIES } from './ai.js';
import { ANALYSIS_ENTRIES } from './analysis.js';
import { SENTENCE_REPORT_ENTRIES } from './sentence-reports.js';
import { ATTENDANCE_ENTRIES } from './attendance.js';
import { AUTH_ENTRIES, AUTH_INTERNAL_ENTRIES } from './auth.js';
import { CATALOG_ENTRIES } from './catalog.js';
import { CHATTER_ENTRIES } from './chatter.js';
import { CONNECTORS_ENTRIES, CONNECTORS_INTERNAL_ENTRIES } from './connectors.js';
import { CONTRACTS_ENTRIES } from './contracts.js';
import { CORE_ENTRIES } from './core.js';
import { directorAccessEntry, financeWeeklyEntry, financeWeeklyRowsEntry } from './money-director-access.js';
import { CONTACT_DIRECTORY_ENTRIES } from './contact-directory.js';
import { CRM_ENTRIES } from './crm.js';
import { CRM_TEAMS_ENTRIES } from './crm-teams.js';
import { DOCUMENTS_INTERNAL_ENTRIES } from './documents.js';
import { DRIVE_ENTRIES, DRIVE_INTERNAL_ENTRIES } from './drive.js';
import { FILES_INTERNAL_ENTRIES } from './files.js';
import { marginEntry } from './finance-margins.js';
import { IMPORTS_ENTRIES, IMPORTS_INTERNAL_ENTRIES } from './imports.js';
import { INBOX_ENTRIES, INBOX_INTERNAL_ENTRIES } from './inbox.js';
import { CAPTURE_ENTRIES } from './capture.js';
import { WHATSAPP_ENTRIES } from './whatsapp.js';
import { INVENTORY_ENTRIES } from './inventory.js';
import { INVOICING_ENTRIES } from './invoicing.js';
import { MONEY_ENTRIES } from './money.js';
import { CUSTOMER_REFUND_ENTRIES } from './customer-refunds.js';
import { OPENING_ITEMS_ENTRIES } from './opening-items.js';
import { PARTNERS_ENTRIES } from './partners.js';
import { PEOPLE_ENTRIES } from './people.js';
import { PRODUCTION_ENTRIES } from './production.js';
import { PROJECTS_ENTRIES } from './projects.js';
import { TENDERS_ENTRIES } from './tenders.js';
import { NOTICES_ENTRIES } from './notices.js';
import { RECO_ENTRIES } from './reco.js';
import { MARCHE_FOLDERS_ENTRIES } from './marche-folders.js';
import { TEAM_CHAT_ENTRIES, TEAM_CHAT_INTERNAL_ENTRIES } from './team-chat.js';
import { ASSISTANT_ALERTS_ENTRIES } from './assistant-alerts.js';
import { CONTACT_SOURCES_ENTRIES, CONTACT_SOURCES_INTERNAL_ENTRIES } from './contact-sources.js';
import { NOTICE_AI_ENTRIES } from './notice-ai.js';
import { PURCHASING_ENTRIES } from './purchasing.js';
import { RETURNS_ENTRIES } from './returns.js';
import { SALES_ENTRIES } from './sales.js';
import { SITES_ENTRIES } from './sites.js';
import { STOCK_ENTRIES } from './stock.js';
import { WHOLESALE_ENTRIES } from './wholesale.js';
import { PORTFOLIO_ENTRIES } from './portfolio.js';
import { WEEKLY_MONEY_ENTRIES } from './weekly-money.js';
import { taxSocialEntry } from './tax-social.js';
import { INSTRUMENT_EXPOSURE_ENTRIES } from './instrument-exposure.js';
import { ISSUED_INSTRUMENT_ENTRIES } from './issued-instruments.js';
import { CREDIT_ENTRIES } from './credit.js';
import { REPS_ENTRIES } from './reps.js';
import { VOICE_ENTRIES, VOICE_INTERNAL_ENTRIES } from './voice.js';
import { VOICE_CHAT_ENTRIES, VOICE_CHAT_INTERNAL_ENTRIES } from './voice-chat.js';
import { TEXT_CHAT_ENTRIES, TEXT_CHAT_INTERNAL_ENTRIES } from './text-chat.js';
import { MAIL_ENTRIES } from './mail.js';
// sage-task-1
import { BANK_ACCOUNTS_ENTRIES } from './bank-accounts.js';
// Payroll C2 (0952-0954) + C8 (1000-1003)
import { PAYROLL_ENTRIES, PAYROLL_INTERNAL_ENTRIES } from './payroll.js';
import { PAYROLL_OCCASIONAL_ENTRIES } from './payroll-occasional.js';
import { PAYROLL_CNSS_ENTRIES, PAYROLL_CNSS_INTERNAL_ENTRIES } from './payroll-cnss.js';
// Payroll C11 (1110-1111): the annual salary declaration
import { PAYROLL_DTS_ENTRIES, PAYROLL_DTS_INTERNAL_ENTRIES } from './payroll-dts.js';
// 1130-1132: in-app acceptance of the CGU, privacy, AI data and guidelines texts
import { TERMS_ENTRIES, TERMS_INTERNAL_ENTRIES } from './terms.js';
// 1177-1179: the opening year to date of a mid-year start
import { PAYROLL_OPENING_ENTRIES } from './payroll-opening.js';
import { LEDGER_ENTRIES } from './ledger.js';
// Pre-wiring 2026-11-25 (lanes L2, L3): empty lists, the lane fills them
import { CHECKS_ENTRIES } from './checks.js';
import { STOCK_COUNT_ENTRIES } from './stock-count.js';
import { SUPPLIER_RETURNS_ENTRIES } from './stock-returns.js';
// sage-task-3
import { BANK_STATEMENT_ENTRIES } from './bank-statements.js';

// Onboarding
import { ONBOARDING_ENTRIES } from './onboarding.js';
import { ONBOARDING_WELCOME_ENTRIES } from './onboarding-welcome.js';
import { COMPANY_ONBOARDING_ENTRIES } from './company-onboarding.js';
import { COMPANY_INDUSTRY_ENTRIES } from './company-industry.js';
// Finance agent V1 (0706-0710)
import { FINANCE_ENTRIES } from './finance.js';
// W5-2 Cash forecast (1190-1192)
import { CASH_FORECAST_ENTRIES } from './cash-forecast.js';
import { bankGapsEntry } from './bank-gaps.js';
import { cashThirteenWeeksEntry } from './cash-thirteen-weeks.js';
// Installable web app / PWA (0790)
import { INSTALL_APP_ENTRIES } from './install-app.js';
// W5-7 Customer portal company-side ops (1250-1255)
import { PORTAL_ENTRIES } from './portal.js';
// W5-3 Debt collection reminders (1200-1203)
import { COLLECTION_ENTRIES, COLLECTION_INTERNAL_ENTRIES } from './collection.js';
import { MONEY_EMAIL_INTERNAL_ENTRIES, MONEY_RECEIVABLE_ENTRIES } from './money-receivables.js';
// 1452: send a quote / invoice by e-mail (POST /v1/sales/send-document)
import { SALES_SEND_INTERNAL_ENTRIES } from './sales-send.js';
import { PURCHASE_SEND_INTERNAL_ENTRIES } from './purchase-send.js';
// 1310: Mosaid IA drafts (transfer / partner / filing proposals)
import { AI_DRAFTS_ENTRIES } from './ai-drafts.js';
// 1535: Mosaid IA agent runtime (threads, steps, approval queue)
import { AGENT_ENTRIES, AGENT_INTERNAL_ENTRIES } from './agent.js';

export { registerOp, type Guard, type Registry, type RegistryEntry } from '../op-registry.js';

/** Ops a client may call through POST /v1/op/:name. */
export const REGISTRY: ReadonlyMap<string, RegistryEntry> = toRegistry([
  ...CORE_ENTRIES,
  ...AUTH_ENTRIES,
  ...PEOPLE_ENTRIES,
  ...CATALOG_ENTRIES,
  ...STOCK_ENTRIES,
  ...PRODUCTION_ENTRIES,
  ...PARTNERS_ENTRIES,
  ...SALES_ENTRIES,
  ...INVOICING_ENTRIES,
  ...ANALYSIS_ENTRIES,
  ...SENTENCE_REPORT_ENTRIES,
  ...CHATTER_ENTRIES,
  ...ACCOUNTING_ENTRIES,
  ...MONEY_ENTRIES,
  ...CUSTOMER_REFUND_ENTRIES,
  ...OPENING_ITEMS_ENTRIES,
  ...PURCHASING_ENTRIES,
  ...INVENTORY_ENTRIES,
  ...DRIVE_ENTRIES,
  ...SITES_ENTRIES,
  ...PROJECTS_ENTRIES,
  ...ATTENDANCE_ENTRIES,
  ...TENDERS_ENTRIES,
  ...CONTRACTS_ENTRIES,
  ...NOTICES_ENTRIES,
  ...RECO_ENTRIES,
  ...MARCHE_FOLDERS_ENTRIES,
  ...TEAM_CHAT_ENTRIES,
  ...ASSISTANT_ALERTS_ENTRIES,
  ...CONTACT_SOURCES_ENTRIES,
  ...NOTICE_AI_ENTRIES,
  ...WHOLESALE_ENTRIES,
  ...PORTFOLIO_ENTRIES,
  ...WEEKLY_MONEY_ENTRIES,
  taxSocialEntry,
  ...INSTRUMENT_EXPOSURE_ENTRIES,
  marginEntry,
  ...ISSUED_INSTRUMENT_ENTRIES,
  ...RETURNS_ENTRIES,
  ...CREDIT_ENTRIES,
  ...REPS_ENTRIES,
  ...VOICE_ENTRIES,
  ...VOICE_CHAT_ENTRIES,
  ...TEXT_CHAT_ENTRIES,
  ...MAIL_ENTRIES,
  ...LEDGER_ENTRIES,
  // Pre-wiring 2026-11-25 (L2, L3)
  ...CHECKS_ENTRIES,
  ...STOCK_COUNT_ENTRIES,
  ...SUPPLIER_RETURNS_ENTRIES,
  ...CONNECTORS_ENTRIES,
  ...INBOX_ENTRIES,
  ...CAPTURE_ENTRIES,
  ...WHATSAPP_ENTRIES,
  ...AI_ENTRIES,
  directorAccessEntry,
  financeWeeklyEntry,
  financeWeeklyRowsEntry,
  ...CONTACT_DIRECTORY_ENTRIES,
  ...CRM_ENTRIES,
  ...CRM_TEAMS_ENTRIES,
  ...IMPORTS_ENTRIES,
  // sage-task-1
  ...BANK_ACCOUNTS_ENTRIES,
  ...PAYROLL_ENTRIES,
  // W4-4 (1030-1031): occasional outside workers
  ...PAYROLL_OCCASIONAL_ENTRIES,
  // 1120: CNSS e-BDS
  ...PAYROLL_CNSS_ENTRIES,
  // Payroll C11 (1110-1111): the annual salary declaration (DGI état 9421)
  ...PAYROLL_DTS_ENTRIES,
  // 1130-1132: the sign-in gate, one text, Paramètres > Documents acceptés
  ...TERMS_ENTRIES,
  // 1177-1179: the opening year to date of a mid-year start
  ...PAYROLL_OPENING_ENTRIES,
  // sage-task-3
  ...BANK_STATEMENT_ENTRIES,
  // Onboarding
  ...ONBOARDING_ENTRIES,
  ...ONBOARDING_WELCOME_ENTRIES,
  ...COMPANY_ONBOARDING_ENTRIES,
  ...COMPANY_INDUSTRY_ENTRIES,
  // Finance agent V1
  ...FINANCE_ENTRIES,
  // W5-2 Cash forecast (1190-1192)
  ...CASH_FORECAST_ENTRIES,
  bankGapsEntry,
  cashThirteenWeeksEntry,
  // Installable web app / PWA (0790)
  ...INSTALL_APP_ENTRIES,
  // W5-7 Customer portal company-side ops (1250-1255)
  ...PORTAL_ENTRIES,
  // W5-3 Debt collection reminders (1200-1203)
  ...COLLECTION_ENTRIES,
  ...MONEY_RECEIVABLE_ENTRIES,
  // 1310: Mosaid IA drafts
  ...AI_DRAFTS_ENTRIES,
  // 1535: Mosaid IA agent runtime
  ...AGENT_ENTRIES,
  // 1400-1407: Calculateur de devis
  ...CALC_ENTRIES,
  ...CALC_CONNECTION_ENTRIES,
  ...CALC_ANNEX_ENTRIES,
  // 1419-1420: supplier price lists
  ...CALC_PRICE_LIST_ENTRIES,
  // 1440-1442: Mosaid IA proposals of the calculator
  ...CALC_AI_ENTRIES,
  ...CALC_CRM_ENTRIES,
]);

/** Ops run only by the API's own routes (e.g. enrolment codes made on the server). Never public. */
export const INTERNAL_REGISTRY: ReadonlyMap<string, RegistryEntry> = toRegistry([
  ...AUTH_INTERNAL_ENTRIES,
  ...FILES_INTERNAL_ENTRIES,
  ...DOCUMENTS_INTERNAL_ENTRIES,
  ...DRIVE_INTERNAL_ENTRIES,
  ...VOICE_INTERNAL_ENTRIES,
  ...VOICE_CHAT_INTERNAL_ENTRIES,
  ...TEXT_CHAT_INTERNAL_ENTRIES,
  ...CONNECTORS_INTERNAL_ENTRIES,
  ...INBOX_INTERNAL_ENTRIES,
  ...TEAM_CHAT_INTERNAL_ENTRIES,
  ...CONTACT_SOURCES_INTERNAL_ENTRIES,
  ...AI_INTERNAL_ENTRIES,
  ...IMPORTS_INTERNAL_ENTRIES,
  ...PAYROLL_INTERNAL_ENTRIES,
  // 1120: CNSS préétabli import and BDS record (routes only)
  ...PAYROLL_CNSS_INTERNAL_ENTRIES,
  // Payroll C11: the DTS file route's read + export trace
  ...PAYROLL_DTS_INTERNAL_ENTRIES,
  // W5-3: manual collection email claim + finish (POST /v1/collection/send-email)
  ...COLLECTION_INTERNAL_ENTRIES,
  ...MONEY_EMAIL_INTERNAL_ENTRIES,
  // 1452: POST /v1/sales/send-document (prepare, claim, finish)
  ...SALES_SEND_INTERNAL_ENTRIES,
  ...PURCHASE_SEND_INTERNAL_ENTRIES,
  // 1130: POST /v1/terms/accept
  ...TERMS_INTERNAL_ENTRIES,
  // 1441: POST /v1/ai/calc-run
  ...CALC_AI_INTERNAL_ENTRIES,
  // 1535: the agent loop and the commit route (thread open, steps, proposals, commit begin / finish, training capture)
  ...AGENT_INTERNAL_ENTRIES,
]);
