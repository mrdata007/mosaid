// The permission ticks of the role editor (Paramètres › Rôles): every code of the database catalogue
// (db/src/permissions.ts; a test keeps code, requires and shopSafe equal), grouped by app with a French label.
// A tick pulls in the codes it requires (the database adds them too: roles.set_permissions answers the final
// set); untick removes the codes that need it. A shop phone role (draft_only) may hold the shop-safe codes only.
// connectors.link (0098, the AI connector consent: owner-only by default) is listed as a tickable code; the AI
// connector switches themselves come with the MCP web step.

export interface CodeInfo {
  code: string;
  /** Codes added with this one (db requires). */
  requires: readonly string[];
  /** May sit on a draft-only (shop phone) role. */
  shopSafe: boolean;
}

export interface CodeGroup {
  id: string;
  codes: readonly CodeInfo[];
}

const c = (code: string, requires: readonly string[] = [], shopSafe = false): CodeInfo => ({ code, requires, shopSafe });

export const CODE_GROUPS: readonly CodeGroup[] = [
  { id: 'ventes', codes: [c('sales.view', ['sale_prices.view', 'partners.view']), c('sales.manage', ['sales.view']), c('sales.post', ['sales.manage', 'stock.post']), c('sale_prices.view'), c('pricelists.manage', ['sale_prices.view']), c('sales.own', ['sale_prices.view'])] },
  {
    id: 'achats',
    codes: [c('purchases.draft', [], true), c('purchases.view', ['purchase_prices.view', 'partners.view']), c('purchases.manage', ['purchases.view']), c('purchases.post', ['purchases.manage', 'stock.post']), c('purchase_prices.view')],
  },
  {
    id: 'comptabilite',
    codes: [
      c('payments.view', ['sales.view']),
      c('payments.record', ['payments.view']),
      c('payments.propose', ['payments.view']),
      c('credit.manage', ['payments.view']),
      c('supplier_payments.view', ['purchases.view']),
      c('supplier_payments.record', ['supplier_payments.view']),
      c('cheques.prepare', ['supplier_payments.view']),
      c('cheques.issue', ['cheques.prepare', 'supplier_payments.record']),
      c('cash_forecast.manage', ['payments.view']),
      c('cash.view'),
      c('cash.manage', ['cash.view']),
      c('expenses.draft', [], true),
      c('expenses.view'),
      c('expenses.confirm', ['expenses.view']),
      c('vat.view', ['sales.view', 'purchases.view', 'expenses.view']),
      c('numbering.view'),
      // sage-task-3
      c('bank.view', ['cash.view','payments.view','supplier_payments.view']),
      c('bank.import', ['bank.view']),
      c('bank.reconcile', ['bank.view','payments.record','supplier_payments.record']),
      // W5-3 (1200)
      c('collection.view', ['payments.view']),
      c('collection.send', ['collection.view']),
    ],
  },
  { id: 'contacts', codes: [c('partners.view'), c('partners.edit', ['partners.view']), c('text.check', ['partners.view'])] },
  { id: 'inventaire', codes: [c('stock.view_movements', [], true), c('stock.post', ['stock.view_movements']), c('stock.correct', ['stock.post', 'stock_value.view']), c('stock_value.view', ['purchase_prices.view'])] },
  {
    id: 'fabrication',
    codes: [
      c('production.draft', [], true),
      c('production.manage', ['stock.post']),
      c('production.confirm', ['stock.post']),
      c('catalog.edit'),
      c('costs.view', ['wages.view', 'purchase_prices.view', 'sale_prices.view']),
      c('costs.edit', ['costs.view']),
    ],
  },
  {
    id: 'projets',
    codes: [
      c('projects.manage', ['sale_prices.view']),
      c('projects.close', ['projects.manage']),
      c('projects.assign_run'),
      c('tasks.manage'),
      c('timesheets.log'),
      c('timesheets.approve', ['timesheets.log']),
      c('sites.view'),
      c('sites.view_all', ['sites.view']),
      c('sites.manage', ['sites.view_all']),
      c('site_requests.draft', [], true),
    ],
  },
  {
    id: 'employes',
    codes: [
      c('employees.view'),
      c('employees.edit', ['employees.view']),
      c('wages.view', ['employees.view']),
      c('wages.edit', ['wages.view']),
      c('payroll.view', ['wages.view']),
      c('payroll.prepare', ['payroll.view', 'employees.edit', 'wages.edit']),
      c('payroll.check', ['payroll.view']),
      c('payroll.post', ['payroll.view']),
      c('payroll.pay', ['payroll.view']),
      c('payroll.declare', ['payroll.view']),
      c('attendance.draft', [], true),
      c('attendance.approve', ['employees.view', 'sites.view_all']),
      // 0230 the ledger (grand livre, règles, périodes)
      c('ledger.view', ['vat.view', 'costs.view', 'stock_value.view', 'payments.view', 'supplier_payments.view', 'cash.view']),
      c('ledger.post_manual', ['ledger.view']),
      c('ledger.setup', ['ledger.view']),
      c('periods.close', ['ledger.view']),
    ],
  },
  // 0145 CRM: own cards, every card, write cards and tags, configure stages and lost reasons
  { id: 'crm', codes: [c('crm.view'), c('crm.view_all', ['crm.view']), c('crm.manage', ['crm.view']), c('crm.configure', ['crm.manage'])] },
  { id: 'marches', codes: [c('tenders.view'), c('tenders.manage', ['tenders.view']), c('tenders.submit', ['tenders.manage']), c('contracts.view'), c('contracts.manage', ['contracts.view']), c('contracts.post', ['contracts.manage'])] },
  { id: 'documents', codes: [c('drive.view'), c('drive.upload', ['drive.view']), c('drive.manage', ['drive.view'])] },
  // 1400 Calculateur de devis: quantities only; costs, margins, prices; formulas and templates (owner only by default)
  { id: 'calculateur', codes: [c('calc.use'), c('calc.price', ['calc.use', 'purchase_prices.view', 'sale_prices.view', 'stock_value.view']), c('calc.templates', ['calc.price'])] },
  // 0115 Boîte de réception: inbox.submit is shop-safe (the shop phone sends papers); 1221 inbox.manage
  { id: 'inbox', codes: [c('inbox.submit', [], true), c('inbox.view'), c('inbox.process', ['inbox.view']), c('inbox.manage', ['inbox.view'])] },
  // 1628 Messages: writing to colleagues (office staff); monitoring reads every chat, each look logged (owner by default)
  { id: 'messages', codes: [c('team_chat.use'), c('team_chat.monitor', ['team_chat.use'])] },
  {
    id: 'administration',
    codes: [c('company.edit'), c('users.manage'), c('audit.view', ['costs.view', 'stock_value.view']), c('ai_log.view'), c('chatter.post'), c('connectors.link'), c('data.import'), c('portal.manage', ['partners.view', 'sales.view'])],
  },
];

export const ALL_CODES: readonly CodeInfo[] = CODE_GROUPS.flatMap((g) => g.codes);
const BY_CODE = new Map(ALL_CODES.map((x) => [x.code, x]));

/** Codes listed here that the database of this branch may not know yet (0098 lands with the MCP step). */
// connectors.link arrived with MCP M1 (0098): no code is waiting for the database any more.
export const LATER_CODES: ReadonlySet<string> = new Set<string>([]);

export function codeInfo(code: string): CodeInfo | undefined {
  return BY_CODE.get(code);
}

/** The code and everything it requires, transitively. */
export function withRequired(code: string): string[] {
  const out = new Set<string>();
  const walk = (x: string) => {
    if (out.has(x)) return;
    out.add(x);
    for (const r of BY_CODE.get(x)?.requires ?? []) walk(r);
  };
  walk(code);
  return [...out];
}

/** Every code that needs `code` (directly or not): unticking it unticks them too. */
export function dependents(code: string): string[] {
  return ALL_CODES.filter((x) => x.code !== code && withRequired(x.code).includes(code)).map((x) => x.code);
}

/** The set after ticking (with what it requires) or unticking (with what needs it). */
export function toggleCode(set: ReadonlySet<string>, code: string, on: boolean): Set<string> {
  const next = new Set(set);
  if (on) for (const x of withRequired(code)) next.add(x);
  else for (const x of [code, ...dependents(code)]) next.delete(x);
  return next;
}

/** May this code be ticked on this role? A shop phone role (draft only) takes the shop-safe codes only. */
export function tickable(code: string, draftOnly: boolean): boolean {
  if (!draftOnly) return true;
  return withRequired(code).every((x) => BY_CODE.get(x)?.shopSafe === true);
}

/** Price codes that are not limited to the person's own sites (0170). */
export const SITE_PRICE_CODES = ['purchase_prices.view', 'sale_prices.view'] as const;

/**
 * 0170 (Ali 2026-11-19): a role with a site code and no sites.view_all is limited to its own sites for stock
 * (the server's app.stock_site_scoped), but an explicit price right still wins: it shows prices outside those
 * sites (e.g. depot receipts). The ticked price codes of such a role, for a warning; [] otherwise. Never blocks.
 */
export function sitePriceMix(codes: Iterable<string>): string[] {
  const set = new Set(codes);
  const siteScoped = !set.has('sites.view_all') && (set.has('sites.view') || set.has('site_requests.draft') || set.has('attendance.draft'));
  return siteScoped ? SITE_PRICE_CODES.filter((x) => set.has(x)) : [];
}

/** Codes of a draft-only role that break the shop rule (the database refuses them). */
export function shopViolations(codes: Iterable<string>, draftOnly: boolean): string[] {
  return draftOnly ? [...codes].filter((x) => BY_CODE.get(x)?.shopSafe !== true) : [];
}
