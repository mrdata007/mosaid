// Answers /v1/* inside Playwright from the same fixtures the unit tests use (each parsed by the op's
// output schema, so they cannot drift from the contract). No API, no database, invented data only.
import type { Page } from '@playwright/test';
import { checksBulkIds, checksCount, checksDecideMany, checksPage, itemsList, mePermissions } from '@erp/contract';
import { fixture, fixtureTransport, type FixtureEntry, type RouteFixtures } from '../src/api/transport';
import { achatsServer } from '../src/apps/achats/fixtures';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { comptaServer, fileUploadRoute, type ComptaOptions } from '../src/apps/comptabilite/fixtures';
import { portfolioServer, type PortfolioOptions } from '../src/apps/comptabilite/portfolio.fixtures';
import { demoFixtures, type DemoPlan } from '../src/apps/fixtures';
import { driveServer, type DriveOptions } from '../src/apps/documents/fixtures';
import type { DemoCustomer } from '../src/apps/ventes/clients.fixtures';
import { ordersServer, ordersState, type DemoOrder } from '../src/apps/ventes/commandes.fixtures';
import { invoicingServer, type InvoicingOptions } from '../src/apps/ventes/factures.fixtures';
import { productsServer } from '../src/apps/ventes/produits.fixtures';
import { verificationServer } from '../src/apps/verification/fixtures';
import { aggregateFixture, calendarFixture, demoQuote, quotesFixture, salesServer } from '../src/apps/ventes/fixtures';

/** Quotes the form screens open in e2e: one per state (invented). */
export const FORM_QUOTES = {
  draft: '00000000-0000-4000-8000-000000000950',
  sent: '00000000-0000-4000-8000-000000000951',
  accepted: '00000000-0000-4000-8000-000000000952',
  refused: '00000000-0000-4000-8000-000000000953',
  cancelled: '00000000-0000-4000-8000-000000000954',
} as const;

/** The products server answers items.list (its first three are the quote fixtures' items): the sales server's copy goes. */
export const withoutItems = (entries: FixtureEntry[]) => entries.filter((e) => e.op !== itemsList);

export function formServer(customers?: DemoCustomer[]) {
  return salesServer([demoQuote('draft', FORM_QUOTES.draft), demoQuote('sent', FORM_QUOTES.sent), demoQuote('accepted', FORM_QUOTES.accepted), demoQuote('refused', FORM_QUOTES.refused), demoQuote('cancelled', FORM_QUOTES.cancelled)], customers);
}

export interface SeenRequest {
  method: string;
  path: string;
  body: unknown;
  webHeader: string | undefined;
}

export const signedIn: RouteFixtures = {
  'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  'POST /v1/web/logout': { status: 200, body: { ok: true } },
  // W3: a bill's scan (raw bytes; the mock passes the query and the size)
  'POST /v1/files': fileUploadRoute,
};

export interface MockOptions {
  routes?: RouteFixtures;
  /** The whole op list (replaces the default one). */
  ops?: FixtureEntry[];
  /** Default op list with: these answers first (e.g. one refusal), plan.status answers, the lock setting, other permissions. */
  first?: FixtureEntry[];
  plan?: DemoPlan[];
  lockConfirmedOrders?: boolean;
  permissions?: string[];
  /** The company's invoicing switch (me.company and invoices.post agree). Default off, as the demo company. */
  invoicingLive?: boolean;
  /** V5 invoicing server options (customers not checked, payments.view). */
  invoicing?: Omit<InvoicingOptions, 'live'>;
  /** W3 Comptabilité server options (e.g. the home cards' sections). */
  compta?: Omit<ComptaOptions, 'invoices'>;
  /** Orders that replace the demo order of the same id (e.g. demoPolicyOrder). */
  orders?: DemoOrder[];
  /** W5 Drive server options (the caller's codes and role for the folder rules, quota). */
  drive?: DriveOptions;
  /** GW4 portfolio server options (today, the late-bill thresholds). */
  portfolio?: PortfolioOptions;
  /** The sales server of the quote forms (default formServer()); e.g. the CRM writes its draft quotes into it. */
  sales?: ReturnType<typeof salesServer>;
}

const L2_CHECK_OPS = [checksPage.name, checksCount.name, checksBulkIds.name, checksDecideMany.name];

export function defaultOps(opts: MockOptions = {}, drive = driveServer(opts.drive)): FixtureEntry[] {
  const demo = demoFixtures({ plan: opts.plan, lockConfirmedOrders: opts.lockConfirmedOrders, invoicingLive: opts.invoicingLive }).filter((f) => !(opts.permissions && f.op === mePermissions));
  // one in-memory set of orders for the orders and the invoicing servers (a draft moves the order's Facturé)
  const orders = ordersState();
  for (const o of opts.orders ?? []) orders.put(o);
  const inv = invoicingServer(orders, { ...opts.invoicing, live: opts.invoicingLive ?? false });
  return [
    ...(opts.first ?? []),
    ...(opts.permissions ? [fixture(mePermissions, opts.permissions)] : []),
    ...demo,
    quotesFixture(),
    aggregateFixture(),
    calendarFixture(),
    ...withoutItems((opts.sales ?? formServer()).entries),
    ...productsServer().entries,
    ...ordersServer(undefined, orders),
    ...inv.entries,
    ...chatterServer().entries,
    // W3 Comptabilité: the ledger invoices join the invoicing server's, allocations move their open amounts
    ...comptaServer({ ...opts.compta, invoices: inv.invoices, paymentsView: opts.invoicing?.paymentsView, supplierPaymentsView: opts.permissions ? opts.permissions.includes('supplier_payments.view') : true }).entries,
    // W4 Achats: purchase orders in every state, their receipts, KPIs, aggregate, calendar, purchase history
    ...achatsServer().entries,
    // W5 Documents: folders, documents, versions, tags, log, quota (one in-memory Drive, its upload route in mockApi)
    ...drive.entries,
    // GW4: cheques / LCN portfolio, deposit slips, customer statement, late supplier bills
    ...portfolioServer(opts.portfolio).entries,
    // L2 Vérification: paged queue, waiting count, bulk ids and bulk decisions (a fresh server per call, nothing waiting).
    // A caller's own Vérification server in `first` keeps answering them (a second entry would take over after one call).
    ...verificationServer({ contactCount: 0 }).entries.filter((e) => L2_CHECK_OPS.includes(e.op.name) && !opts.first?.some((f) => f.op.name === e.op.name)),
  ];
}

export async function mockApi(page: Page, opts: MockOptions = {}): Promise<SeenRequest[]> {
  const drive = driveServer(opts.drive);
  const routes = opts.routes ?? signedIn;
  const files = routes['POST /v1/files'];
  // W5: kind=drive uploads go to the Drive server; every other kind keeps its route
  const withDrive = typeof files === 'function' ? { ...routes, 'POST /v1/files': drive.uploadRoute(files) } : routes;
  const transport = fixtureTransport(opts.ops ?? defaultOps(opts, drive), withDrive);
  const seen: SeenRequest[] = [];
  // only paths that START with /v1/ (like Caddy and the Vite proxy): /voice-pack/v1/... are static files
  await page.route((url) => url.pathname.startsWith('/v1/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const url = new URL(req.url());
    const body = req.method() !== 'POST' ? undefined : path === '/v1/files' ? { query: url.search.slice(1), bytes: req.postDataBuffer()?.length ?? 0 } : (req.postDataJSON() as unknown);
    seen.push({ method: req.method(), path, body, webHeader: req.headers()['x-mosaid-web'] });
    try {
      const answer = req.method() === 'GET' ? await transport.get(path + url.search) : await transport.post(path, body);
      await route.fulfill({
        status: answer.status,
        contentType: 'application/json',
        headers: answer.headers ? Object.fromEntries(answer.headers) : undefined,
        body: JSON.stringify(answer.body),
      });
    } catch {
      await route.abort('internetdisconnected');
    }
  });
  return seen;
}
