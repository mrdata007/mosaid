// Permission catalogue and template roles (Plan 2b, D1). The same list lives in table `permissions`
// (migration 0012); test/permissions.test.ts keeps the two exactly equal.
//
// LATER PLANS: never write a role name in SQL — add a permission here AND in a migration.
// A new code is held by the owner role only until the CEO ticks it for another role.
import type { Role } from './seed.js';

export interface Permission {
  code: string;
  /** Codes added automatically with this one (granting it without them would leak). */
  requires: readonly string[];
  /** May sit on a draft_only role (shared shop phone). */
  shopSafe: boolean;
  /**
   * 0098: usable through an AI connector (Claude / ChatGPT). A code that is not connector-safe answers
   * false in app.has_permission when the current device is a connector, owner included: reads, plus
   * sales.manage / purchases.manage / the draft codes the M3 draft tools need.
   */
  connectorSafe: boolean;
}

export const PERMISSIONS: readonly Permission[] = [
  { code: 'company.edit', requires: [], shopSafe: false, connectorSafe: false },
  { code: 'catalog.edit', requires: [], shopSafe: false, connectorSafe: false },
  { code: 'numbering.view', requires: [], shopSafe: false, connectorSafe: true },
  { code: 'stock.view_movements', requires: [], shopSafe: true, connectorSafe: true },
  { code: 'stock.post', requires: ['stock.view_movements'], shopSafe: false, connectorSafe: false },
  { code: 'stock_value.view', requires: ['purchase_prices.view'], shopSafe: false, connectorSafe: true },
  { code: 'purchase_prices.view', requires: [], shopSafe: false, connectorSafe: true },
  { code: 'employees.view', requires: [], shopSafe: false, connectorSafe: false },
  { code: 'employees.edit', requires: ['employees.view'], shopSafe: false, connectorSafe: false },
  { code: 'wages.view', requires: ['employees.view'], shopSafe: false, connectorSafe: false },
  { code: 'wages.edit', requires: ['wages.view'], shopSafe: false, connectorSafe: false },
  { code: 'payroll.view', requires: ['wages.view'], shopSafe: false, connectorSafe: false },
  { code: 'payroll.prepare', requires: ['payroll.view', 'employees.edit', 'wages.edit'], shopSafe: false, connectorSafe: false },
  { code: 'payroll.check', requires: ['payroll.view'], shopSafe: false, connectorSafe: false },
  { code: 'payroll.post', requires: ['payroll.view'], shopSafe: false, connectorSafe: false },
  { code: 'payroll.pay', requires: ['payroll.view'], shopSafe: false, connectorSafe: false },
  { code: 'payroll.declare', requires: ['payroll.view'], shopSafe: false, connectorSafe: false },
  { code: 'production.draft', requires: [], shopSafe: true, connectorSafe: false },
  // Closing a run posts its finished goods (migration 0021).
  { code: 'production.manage', requires: ['stock.post'], shopSafe: false, connectorSafe: false },
  // Confirming a usage line posts stock (migration 0017).
  { code: 'production.confirm', requires: ['stock.post'], shopSafe: false, connectorSafe: false },
  { code: 'sale_prices.view', requires: [], shopSafe: false, connectorSafe: true },
  { code: 'projects.manage', requires: ['sale_prices.view'], shopSafe: false, connectorSafe: false },
  { code: 'projects.assign_run', requires: [], shopSafe: false, connectorSafe: false },
  { code: 'costs.view', requires: ['wages.view', 'purchase_prices.view', 'sale_prices.view'], shopSafe: false, connectorSafe: true },
  { code: 'costs.edit', requires: ['costs.view'], shopSafe: false, connectorSafe: false },
  { code: 'ai_log.view', requires: [], shopSafe: false, connectorSafe: false },
  { code: 'audit.view', requires: ['costs.view', 'stock_value.view'], shopSafe: false, connectorSafe: false },
  // Plan 3 (0020): value-only revaluation and reversal of stock movements.
  { code: 'stock.correct', requires: ['stock.post', 'stock_value.view'], shopSafe: false, connectorSafe: false },
  // Plan 3 (0023): close, cancel and reopen projects.
  { code: 'projects.close', requires: ['projects.manage'], shopSafe: false, connectorSafe: false },
  // Plan 3 (0024): customers / suppliers, the Checker's text checks.
  { code: 'partners.view', requires: [], shopSafe: false, connectorSafe: true },
  { code: 'partners.edit', requires: ['partners.view'], shopSafe: false, connectorSafe: false },
  { code: 'text.check', requires: ['partners.view'], shopSafe: false, connectorSafe: false },
  // Plan 3 (0025): buying. The draft code is shop-safe (photo + quantities, never a price).
  { code: 'purchases.draft', requires: [], shopSafe: true, connectorSafe: true },
  { code: 'purchases.view', requires: ['purchase_prices.view', 'partners.view'], shopSafe: false, connectorSafe: true },
  { code: 'purchases.manage', requires: ['purchases.view'], shopSafe: false, connectorSafe: true },
  { code: 'purchases.post', requires: ['purchases.manage', 'stock.post'], shopSafe: false, connectorSafe: false },
  // Plan 3 (0028): quotes, sales orders, delivery notes (and invoices, 0029).
  { code: 'sales.view', requires: ['sale_prices.view', 'partners.view'], shopSafe: false, connectorSafe: true },
  { code: 'sales.manage', requires: ['sales.view'], shopSafe: false, connectorSafe: true },
  { code: 'sales.post', requires: ['sales.manage', 'stock.post'], shopSafe: false, connectorSafe: false },
  // Plan 3 (0032): cash registers, cash ledger, manual bank balance.
  { code: 'cash.view', requires: [], shopSafe: false, connectorSafe: true },
  { code: 'cash.manage', requires: ['cash.view'], shopSafe: false, connectorSafe: false },
  // Plan 3 (0033): payments, allocations, aging.
  { code: 'payments.view', requires: ['sales.view'], shopSafe: false, connectorSafe: true },
  { code: 'payments.record', requires: ['payments.view'], shopSafe: false, connectorSafe: false },
  // 1300: propose a customer payment (Mosaid IA draft; nothing moves until a person confirms with payments.record + PIN).
  { code: 'payments.propose', requires: ['payments.view'], shopSafe: false, connectorSafe: true },
  { code: 'supplier_payments.view', requires: ['purchases.view'], shopSafe: false, connectorSafe: true },
  { code: 'supplier_payments.record', requires: ['supplier_payments.view'], shopSafe: false, connectorSafe: false },
  { code: 'cheques.prepare', requires: ['supplier_payments.view'], shopSafe: false, connectorSafe: false },
  { code: 'cheques.issue', requires: ['cheques.prepare', 'supplier_payments.record'], shopSafe: false, connectorSafe: false },
  // W5-2 (1190): recurring cash forecast items (owner, admin, finance, legacy office).
  { code: 'cash_forecast.manage', requires: ['payments.view'], shopSafe: false, connectorSafe: false },
  // Plan 3 (0034): expenses by photo (the draft code is shop-safe), monthly TVA summary.
  { code: 'expenses.draft', requires: [], shopSafe: true, connectorSafe: false },
  { code: 'expenses.view', requires: [], shopSafe: false, connectorSafe: true },
  { code: 'expenses.confirm', requires: ['expenses.view'], shopSafe: false, connectorSafe: false },
  { code: 'vat.view', requires: ['sales.view', 'purchases.view', 'expenses.view'], shopSafe: false, connectorSafe: true },
  // Plan 4 (0039): delegated account admin [DECISIONS 2026-11-17, "like Google Admin"]. Add people,
  // deactivate them, reset PINs, unlock, phone codes and revocations, give an existing role — never
  // on an owner, never a role or a person holding a code the holder lacks. Role editing stays owner-only.
  { code: 'users.manage', requires: [], shopSafe: false, connectorSafe: false },
  // Plan 4b W12a (0045): post notes, plan / complete activities, follow records (reading = the
  // record's own See code). Office templates get it; worker, driver and the shop account do not.
  { code: 'chatter.post', requires: [], shopSafe: false, connectorSafe: false },
  // Drive (0064): open the app; upload / new version / rename / move / tag / link (folder write level
  // too); folders, rights, tags, lock and bin. Folder rules (drive_folder_access) narrow them further.
  { code: 'drive.view', requires: [], shopSafe: false, connectorSafe: true },
  { code: 'drive.upload', requires: ['drive.view'], shopSafe: false, connectorSafe: false },
  { code: 'drive.manage', requires: ['drive.view'], shopSafe: false, connectorSafe: false },
  // Chantiers (0079): open the app and see the sites you are a member of; see every site; create /
  // edit sites, lots, members (and refuse a request); ask for materials from a site (shop-safe: a
  // site phone may hold it). The row rule app.can_see_site = owner OR sites.view_all OR member.
  { code: 'sites.view', requires: [], shopSafe: false, connectorSafe: true },
  { code: 'sites.view_all', requires: ['sites.view'], shopSafe: false, connectorSafe: true },
  { code: 'sites.manage', requires: ['sites.view_all'], shopSafe: false, connectorSafe: false },
  { code: 'site_requests.draft', requires: [], shopSafe: true, connectorSafe: true },
  // Projets (0066): tasks, stages and assignees; log time (own lines; another employee's needs
  // tasks.manage too); validate lines (a validated line is frozen and counts in the job's labour).
  { code: 'tasks.manage', requires: [], shopSafe: false, connectorSafe: false },
  { code: 'timesheets.log', requires: [], shopSafe: false, connectorSafe: false },
  { code: 'timesheets.approve', requires: ['timesheets.log'], shopSafe: false, connectorSafe: false },
  // Pointage (0080): fill and sign the roll call, propose a worker (shop-safe: a site phone drafts,
  // never signs, never proposes); validate / reject / correct sheets, accept workers, month list.
  { code: 'attendance.draft', requires: [], shopSafe: true, connectorSafe: false },
  { code: 'attendance.approve', requires: ['employees.view', 'sites.view_all'], shopSafe: false, connectorSafe: false },
  // Marchés publics (0068): read tenders, papers, lines (never a cost), guarantees, qualifications;
  // write them; go / no-go and "Marquer déposé" (with a fresh PIN in the API).
  { code: 'tenders.view', requires: [], shopSafe: false, connectorSafe: true },
  { code: 'tenders.manage', requires: ['tenders.view'], shopSafe: false, connectorSafe: false },
  { code: 'tenders.submit', requires: ['tenders.manage'], shopSafe: false, connectorSafe: false },
  // Marchés contracts and décomptes (0130): read contracts, events, décomptes, holdbacks, clocks;
  // write them; invoice from an approved décompte (with sales.manage, PIN in the API).
  { code: 'contracts.view', requires: [], shopSafe: false, connectorSafe: false },
  { code: 'contracts.manage', requires: ['contracts.view'], shopSafe: false, connectorSafe: false },
  { code: 'contracts.post', requires: ['contracts.manage'], shopSafe: false, connectorSafe: false },
  // Wholesale G2 (0089): write price lists, their rules, customer prices, a customer's list and the
  // discount limits (reading them is sale_prices.view). Template admin only (Verdict G1/G2 F2: who writes prices also writes the proposal).
  { code: 'pricelists.manage', requires: ['sale_prices.view'], shopSafe: false, connectorSafe: false },
  // Wholesale G3 (0165, warn only): a customer's credit limit and maximum days late, the company's
  // orange threshold (PIN in the API). Templates admin + finance.
  { code: 'credit.manage', requires: ['payments.view'], shopSafe: false, connectorSafe: false },
  // Wholesale G4 (0166): a sales rep's own customers (scope setting per role / person, default own),
  // their quotes and orders, the credit colour; draft quotes submitted to the office. Template rep.
  { code: 'sales.own', requires: ['sale_prices.view'], shopSafe: false, connectorSafe: false },
  // AI connectors (0098, Ali 2026-11-18 decision 3): link Claude / ChatGPT to Mosaid. Owner only by
  // default: in NO template (admin included); the CEO ticks it on a role.
  { code: 'connectors.link', requires: [], shopSafe: false, connectorSafe: false },
  // Boîte de réception (0115): send / upload papers (shop-safe: the shop phone uploads); open the
  // inbox (what each class allows); reclassify, make the draft, retry, reject.
  { code: 'inbox.submit', requires: [], shopSafe: true, connectorSafe: false },
  { code: 'inbox.view', requires: [], shopSafe: false, connectorSafe: false },
  { code: 'inbox.process', requires: ['inbox.view'], shopSafe: false, connectorSafe: false },
  { code: 'inbox.manage', requires: ['inbox.view'], shopSafe: false, connectorSafe: false },
  // CRM (0145): open the app and see one's own cards (salesperson or author); see every card of the
  // company; write cards and tags ("Nouveau devis" needs sales.manage too); configure the company-wide
  // stages and lost reasons (admin template only, QA M1).
  { code: 'crm.view', requires: [], shopSafe: false, connectorSafe: true },
  { code: 'crm.view_all', requires: ['crm.view'], shopSafe: false, connectorSafe: true },
  { code: 'crm.manage', requires: ['crm.view'], shopSafe: false, connectorSafe: false },
  { code: 'crm.configure', requires: ['crm.manage'], shopSafe: false, connectorSafe: false },
  // Imports (0195, plan 2026-11-19 D7): the "Importer" button and every import route / op. Each row's
  // own op still checks its own code. Template admin only (owner holds every code); never a shop phone,
  // never an AI connector.
  { code: 'data.import', requires: [], shopSafe: false, connectorSafe: false },
  // Ledger (0230, plan 2026-11-20): the general ledger and the accountant's reports. ledger.view reads every
  // ledger table (it reaches costs and stock value, so it requires them: admin does not get it); ledger.post_manual
  // writes manual entries; ledger.setup the chart, rules and settings; periods.close locks months, closes years,
  // declares VAT and activates. Template finance gets the first three; owners the rest.
  { code: 'ledger.view', requires: ['vat.view', 'costs.view', 'stock_value.view', 'payments.view', 'supplier_payments.view', 'cash.view'], shopSafe: false, connectorSafe: false },
  { code: 'ledger.post_manual', requires: ['ledger.view'], shopSafe: false, connectorSafe: false },
  { code: 'ledger.setup', requires: ['ledger.view'], shopSafe: false, connectorSafe: false },
  { code: 'periods.close', requires: ['ledger.view'], shopSafe: false, connectorSafe: false },
  // sage-task-3
  { code: 'bank.view', requires: ['cash.view', 'payments.view', 'supplier_payments.view'], shopSafe: false, connectorSafe: false },
  { code: 'bank.import', requires: ['bank.view'], shopSafe: false, connectorSafe: false },
  { code: 'bank.reconcile', requires: ['bank.view', 'payments.record', 'supplier_payments.record'], shopSafe: false, connectorSafe: false },
  // W5-7 (1250): customer portal management (contacts invite/revoke, Drive doc sharing, events).
  { code: 'portal.manage', requires: ['partners.view', 'sales.view'], shopSafe: false, connectorSafe: false },
  // W5-3 (1200): debt collection reminders (Relances queue, share/email/pause)
  { code: 'collection.view', requires: ['payments.view'], shopSafe: false, connectorSafe: false },
  { code: 'collection.send', requires: ['collection.view'], shopSafe: false, connectorSafe: false },
  // Calculateur de devis (1400): open the app and work on quantities (never a cost, margin, price or hint); see and edit
  // costs, rates, margins, prices and hints (make the quote with sales.manage); formulas beyond the three shapes and the
  // company's templates. Owner only by default (OWNER_ONLY_BY_DEFAULT); never shop-safe, never connector-safe.
  { code: 'calc.use', requires: [], shopSafe: false, connectorSafe: false },
  { code: 'calc.price', requires: ['calc.use', 'purchase_prices.view', 'sale_prices.view', 'stock_value.view'], shopSafe: false, connectorSafe: false },
  { code: 'calc.templates', requires: ['calc.price'], shopSafe: false, connectorSafe: false },
  // Messages (1628, Boss 2026-12-27): write to colleagues (office templates only: never a worker, a driver or a shop phone);
  // read every chat of the company, each look logged. Monitoring is the owner's until the owner gives it to someone.
  { code: 'team_chat.use', requires: [], shopSafe: false, connectorSafe: false },
  { code: 'team_chat.monitor', requires: ['team_chat.use'], shopSafe: false, connectorSafe: false },
];

export const PERMISSION_CODES: readonly string[] = PERMISSIONS.map((p) => p.code);

/** Office's codes before the department templates (0036); kept for the legacy `office` role. */
const OFFICE_BASE = [
  'catalog.edit',
  'numbering.view',
  'stock.view_movements',
  'stock.post',
  'employees.view',
  'employees.edit',
  'wages.view',
  'wages.edit',
  'production.draft',
  'production.manage',
  'production.confirm',
  'sale_prices.view',
  'projects.manage',
] as const;

/** Every code whose `requires` chain (transitively) reaches one of `roots`, roots included. */
function codesReaching(roots: readonly string[]): Set<string> {
  const out = new Set<string>(roots);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of PERMISSIONS) {
      if (!out.has(p.code) && p.requires.some((r) => out.has(r))) {
        out.add(p.code);
        grew = true;
      }
    }
  }
  return out;
}

/**
 * Codes the admin template does NOT get (0037) [Ali 2026-11-17]: stock value and profit, i.e.
 * costs.view, stock_value.view and everything that requires them (today: costs.edit, audit.view,
 * stock.correct). Payroll and its dependent rights are also excluded (0950).
 */
export const ADMIN_EXCLUDED: ReadonlySet<string> = codesReaching(['costs.view', 'stock_value.view', 'payroll.view']);

/** Codes the owner must explicitly delegate (0098, 0950). */
export const OWNER_ONLY_BY_DEFAULT: ReadonlySet<string> = new Set(['connectors.link', 'payroll.check', 'payroll.post',
  // 1400: the Calculateur de devis (Lead Q2: owner only until the owner ticks them for someone)
  'calc.use', 'calc.price', 'calc.templates',
  // 1628: reading other people's messages
  'team_chat.monitor']);

/**
 * What each template role holds when a company is created (app.create_template_roles).
 * `owner` lists every code because is_owner means "everything"; in the database the owner role
 * has NO role_permissions rows (so it can never be incomplete).
 *
 * Department templates (0036) [Ali 2026-11-17]: achats, ventes, finance, rh, magasin, production.
 * Admin excludes cost and payroll rights and the owner-only defaults. Managing roles and members,
 * invoicing_live and the invoice number format use the separate is_owner guard.
 * Every list is closed under `requires` (test/permissions.test.ts checks it).
 *
 * `office` is LEGACY: companies created before 0036 keep it unchanged; new companies do not get
 * it (it is not in NEW_COMPANY_TEMPLATES). `magasin` is the old `warehouse` template, renamed.
 */
export const TEMPLATE_ROLES: Record<Role, readonly string[]> = {
  owner: PERMISSION_CODES,
  admin: PERMISSION_CODES.filter((c) => !ADMIN_EXCLUDED.has(c) && !OWNER_ONLY_BY_DEFAULT.has(c)),
  achats: [
    'purchases.draft',
    'purchases.view',
    'purchases.manage',
    'purchases.post',
    'purchase_prices.view',
    'partners.view',
    'stock.post',
    'stock.view_movements',
    'supplier_payments.view',
    'supplier_payments.record',
    'cheques.prepare',
    'cheques.issue',
    'chatter.post',
    'drive.view',
    'drive.upload',
    // 0079: orders from site requests (no money on a site).
    'sites.view',
    'sites.view_all',
    // 0115
    'inbox.submit',
    'inbox.view',
    'inbox.process',
    // 1628
    'team_chat.use',
  ],
  // Customers = partners.edit (the same code covers suppliers). No costs.view.
  ventes: [
    'sales.view',
    'sales.manage',
    'sales.post',
    'sale_prices.view',
    'partners.view',
    'partners.edit',
    'stock.post',
    'stock.view_movements',
    'payments.view',
    'payments.record',
    'payments.propose',
    'chatter.post',
    'drive.view',
    'drive.upload',
    // 0068: prepares the bids (no go / no-go, no filing, no cost).
    'tenders.view',
    'tenders.manage',
    // 0130: contracts and décomptes (no invoice from a décompte).
    'contracts.view',
    'contracts.manage',
    // 0115
    'inbox.submit',
    'inbox.view',
    // 0145: the pipeline, own cards only (crm.view_all is ticked by the CEO).
    'crm.view',
    'crm.manage',
    // 1628
    'team_chat.use',
  ],
  finance: [
    'cash.view',
    'cash.manage',
    'payments.view',
    'payments.record',
    'payments.propose',
    'supplier_payments.view',
    'supplier_payments.record',
    'cheques.prepare',
    'cheques.issue',
    'expenses.draft',
    'expenses.view',
    'expenses.confirm',
    'vat.view',
    'costs.view',
    // requires of the codes above
    'sales.view',
    'purchases.view',
    'sale_prices.view',
    'purchase_prices.view',
    'partners.view',
    'wages.view',
    'employees.view',
    'chatter.post',
    'drive.view',
    'drive.upload',
    // 0115
    'inbox.submit',
    'inbox.view',
    'inbox.process',
    // 0165
    'credit.manage',
    // 0230: the ledger (stock_value.view is what ledger.view requires on top of the codes above)
    'stock_value.view',
    'ledger.view',
    'ledger.post_manual',
    'ledger.setup',
    // sage-task-3
    'bank.view', 'bank.import', 'bank.reconcile',
    // W5-2 (1190)
    'cash_forecast.manage',
    // W5-3 (1200)
    'collection.view', 'collection.send',
    // 1628
    'team_chat.use',
  ],
  rh: [
    'employees.view', 'employees.edit', 'wages.view', 'wages.edit', 'chatter.post', 'drive.view', 'drive.upload', 'inbox.submit',
    'payroll.view', 'payroll.prepare', 'payroll.declare', 'payroll.pay',
    // 1628
    'team_chat.use',
  ],
  // The old warehouse template, unchanged (draft_only, shop-safe codes only).
  magasin: ['production.draft', 'stock.view_movements', 'purchases.draft'],
  production: [
    'production.draft',
    'production.manage',
    'production.confirm',
    'stock.post',
    'stock.view_movements',
    'chatter.post',
    'drive.view',
    'drive.upload',
    // 0066
    'tasks.manage',
    'timesheets.log',
    'timesheets.approve',
    // 0115
    'inbox.submit',
    // 1628
    'team_chat.use',
  ],
  // 0068 tenders.view: the Checker reads the bid it approves (never a cost).
  checker: ['numbering.view', 'stock.view_movements', 'employees.view', 'sale_prices.view', 'partners.view', 'text.check', 'sales.view', 'chatter.post', 'drive.view', 'tenders.view', 'inbox.submit', 'inbox.view', 'contracts.view', 'team_chat.use'],
  // 0115: staff with a personal login send papers to the inbox (inbox.submit); not the draft-only
  // worker / magasin templates (shared phones), where the CEO may tick it.
  worker: ['production.draft'],
  // 0145: + the pipeline, own cards only. 0166: sales.own + sale_prices.view (production.draft kept).
  rep: ['production.draft', 'chatter.post', 'inbox.submit', 'crm.view', 'crm.manage', 'sales.own', 'sale_prices.view'],
  driver: ['production.draft', 'expenses.draft', 'inbox.submit'],
  // 0079: own login (face + PIN), not draft-only. No price, no cost, no pay.
  // 0080: + attendance.draft (roll call, sign with his PIN, propose a day labourer).
  chef_chantier: ['sites.view', 'site_requests.draft', 'purchases.draft', 'expenses.draft', 'stock.view_movements', 'attendance.draft', 'inbox.submit'],
  // 0902 app.require_write_member() treats codes ending .view / .view_all / .view_movements as read codes: a new read code must follow that naming, or this role would count as a writer.
  // 0771: outside accountant (read-only). Every accounting/export read code, no writes, no approvals, no HR pay (wages.view).
  comptable_lecture: [
    'numbering.view',
    'partners.view',
    'sale_prices.view',
    'purchase_prices.view',
    'sales.view',
    'purchases.view',
    'payments.view',
    'supplier_payments.view',
    'cash.view',
    'bank.view',
    'expenses.view',
    'vat.view',
    'stock.view_movements',
    'stock_value.view',
    'drive.view',
  ],
  // LEGACY (before 0036): sales + invoices + customer payments [DECISIONS 2026-11-17 defaults].
  office: [
    ...OFFICE_BASE,
    'partners.view',
    'partners.edit',
    'purchases.draft',
    'sales.view',
    'sales.manage',
    'sales.post',
    'cash.view',
    'payments.view',
    'payments.record',
    'cash_forecast.manage',
    'payments.propose',
    'expenses.draft',
    'portal.manage',
    // W5-3 (1200)
    'collection.view',
    'collection.send',
    // 1628
    'team_chat.use',
  ],
};

/** Templates app.create_template_roles gives a NEW company (0036): every role except legacy office. */
export const NEW_COMPANY_TEMPLATES: readonly Role[] = [
  'owner',
  'admin',
  'achats',
  'ventes',
  'finance',
  'rh',
  'magasin',
  'production',
  'checker',
  'worker',
  'rep',
  'driver',
  'chef_chantier',
  'comptable_lecture',
];

/** Templates kept only in companies created before 0036. */
export const LEGACY_TEMPLATES: readonly Role[] = ['office'];

/** Role name a new company gets for each template (French for the departments). */
export const TEMPLATE_NAMES: Record<Role, string> = {
  owner: 'owner',
  admin: 'admin',
  achats: 'Achats',
  ventes: 'Ventes',
  finance: 'Finance',
  rh: 'RH',
  magasin: 'Magasin',
  production: 'Production',
  checker: 'checker',
  worker: 'worker',
  rep: 'rep',
  driver: 'driver',
  office: 'office',
  chef_chantier: 'Chef de chantier',
  comptable_lecture: 'Comptable (lecture seule)',
};

/** Template roles created with draft_only = true (may be used by a shared shop phone). */
export const DRAFT_ONLY_TEMPLATES: readonly Role[] = ['worker', 'magasin'];
