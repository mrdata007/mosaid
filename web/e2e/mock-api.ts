// Answers /v1/* inside Playwright from the same fixtures the unit tests use (each parsed by the op's
// output schema, so they cannot drift from the contract). No API, no database, invented data only.
import type { Page } from '@playwright/test';
import { checksBulkIds, checksCount, checksDecideMany, checksPage, itemsList, mePermissions, termsPending } from '@erp/contract';
import { fixture, fixtureTransport, type FixtureEntry, type RouteFixtures } from '../src/api/transport';
import { achatsServer } from '../src/apps/achats/fixtures';
import { messagesServer } from '../src/apps/messages/fixtures';
import { captureFileUploadRoute, capturePreviewSvg, captureServer, type CaptureOptions } from '../src/apps/capture/fixtures';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { comptaServer, fileUploadRoute, type ComptaOptions } from '../src/apps/comptabilite/fixtures';
import { portfolioServer, type PortfolioOptions } from '../src/apps/comptabilite/portfolio.fixtures';
import { demoFixtures, type DemoPlan, type DemoSwitchReport } from '../src/apps/fixtures';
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
  /** 0727 / 0728: company cost basis options for e2e tests. */
  costBasis?: 'ht' | 'ttc';
  costBasisStatus?: { locked?: boolean; vatOnSales?: boolean; ledgerLive?: boolean; vatProrataBp?: number };
  costBasisSwitchPreview?: DemoSwitchReport;
  costBasisSwitchReport?: DemoSwitchReport | null;
  /** Capture Slice 1B mock fixtures (default on=false so existing home grid baselines stay untouched). */
  capture?: CaptureOptions;
}

const L2_CHECK_OPS = [checksPage.name, checksCount.name, checksBulkIds.name, checksDecideMany.name];

export function defaultOps(opts: MockOptions = {}, drive = driveServer(opts.drive)): FixtureEntry[] {
  const demo = demoFixtures({
    plan: opts.plan,
    lockConfirmedOrders: opts.lockConfirmedOrders,
    invoicingLive: opts.invoicingLive,
    costBasis: opts.costBasis,
    costBasisStatus: opts.costBasisStatus,
    costBasisSwitchPreview: opts.costBasisSwitchPreview,
    costBasisSwitchReport: opts.costBasisSwitchReport,
  }).filter((f) => !(opts.permissions && f.op === mePermissions));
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
    // 1130: the sign-in gate asks terms.pending on every page; nothing pending, AI data accepted (a caller's own in `first` wins)
    ...(opts.first?.some((f) => f.op === termsPending) ? [] : [fixture(termsPending, { company: '00000000-0000-4000-8000-000000000001', isOwner: true, aiDataOn: true, docs: [] })]),
    // Messages (1628): one in-memory team; a caller's own server in `first` wins
    ...messagesServer().entries.filter((e) => !opts.first?.some((f) => f.op.name === e.op.name)),
    // Capture Slice 1B (default on=false unless opts.capture is passed)
    ...captureServer(opts.capture).entries.filter((e) => !opts.first?.some((f) => f.op.name === e.op.name)),
  ];
}

/** L4: the accountant workbook needs these three rights (as api/src/export/accountant.ts). */
const ACCOUNTANT_RIGHTS = ['vat.view', 'payments.view', 'supplier_payments.view'];
const EXPORT_TYPES = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv; charset=utf-8',
  pdf: 'application/pdf',
} as const;
// Invented bytes with the right magic numbers: enough for the browser download, never parsed.
const EXPORT_BYTES = { xlsx: 'PK\u0003\u0004mosaid-e2e', csv: '\ufeffColonne;Valeur\r\n', pdf: '%PDF-1.4\n%mosaid-e2e\n' } as const;

/**
 * POST /v1/export/{list,report,accountant} (L4): a file with the matching type and attachment name
 * `mosaid-<target>-2026-11-25.<ext>`, as the API sends it. A test's own `routes['POST /v1/export/<kind>']`
 * answer wins (e.g. 413 export_too_large). The accountant workbook keeps its errors: 403 forbidden_role
 * without the three rights (when `permissions` is set), 401 pin_required until a step-up succeeded.
 */
type ExportAnswer = { ok: false; status: number; code: string } | { ok: true; format: keyof typeof EXPORT_TYPES; target: string };
function exportAnswer(path: string, body: unknown, opts: MockOptions, pinTyped: boolean): ExportAnswer {
  const kind = path.slice('/v1/export/'.length);
  const b = (body ?? {}) as { op?: unknown; report?: unknown; format?: unknown };
  if (kind === 'accountant') {
    if (opts.permissions && !ACCOUNTANT_RIGHTS.every((r) => opts.permissions!.includes(r))) return { ok: false, status: 403, code: 'forbidden_role' };
    if (!pinTyped) return { ok: false, status: 401, code: 'pin_required' };
  }
  const format = kind === 'accountant' ? 'xlsx' : b.format;
  const target = kind === 'list' ? b.op : kind === 'report' ? b.report : 'accountant';
  if (typeof target !== 'string' || (format !== 'xlsx' && format !== 'csv' && format !== 'pdf')) return { ok: false, status: 400, code: 'invalid_input' };
  return { ok: true, format, target };
}

export async function mockApi(page: Page, opts: MockOptions = {}): Promise<SeenRequest[]> {
  const drive = driveServer(opts.drive);
  const routes = opts.routes ?? signedIn;
  const files = routes['POST /v1/files'];
  // W5: kind=drive uploads go to the Drive server; kind=inbox goes to Capture only when Capture is enabled; every other kind keeps its route
  const withDrive =
    typeof files === 'function'
      ? {
          ...routes,
          'POST /v1/files': opts.capture?.on
            ? captureFileUploadRoute(drive.uploadRoute(files))
            : drive.uploadRoute(files),
        }
      : routes;
  const transport = fixtureTransport(opts.ops ?? defaultOps(opts, drive), withDrive);
  const seen: SeenRequest[] = [];
  // step-up answers seen on this page (the accountant export asks for the PIN until one succeeded)
  const stepUps: boolean[] = [];
  // only paths that START with /v1/ (like Caddy and the Vite proxy): /voice-pack/v1/... are static files
  await page.route((url) => url.pathname.startsWith('/v1/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const url = new URL(req.url());
    const body = req.method() !== 'POST' ? undefined : path === '/v1/files' ? { query: url.search.slice(1), bytes: req.postDataBuffer()?.length ?? 0 } : (req.postDataJSON() as unknown);
    seen.push({ method: req.method(), path, body, webHeader: req.headers()['x-mosaid-web'] });
    try {
      if (req.method() === 'GET' && path.startsWith('/v1/files/')) {
        const fileId = decodeURIComponent(path.slice('/v1/files/'.length));
        const svg = capturePreviewSvg(fileId);
        if (svg) {
          await route.fulfill({ status: 200, contentType: 'image/svg+xml; charset=utf-8', body: svg });
          return;
        }
      }
      if (req.method() === 'POST' && /^\/v1\/export\/(list|report|accountant)$/.test(path) && !(`POST ${path}` in withDrive)) {
        const pinTyped = stepUps.some((ok) => ok);
        const out = exportAnswer(path, body, opts, pinTyped);
        if (!out.ok) {
          await route.fulfill({ status: out.status, contentType: 'application/json', body: JSON.stringify({ code: out.code }) });
          return;
        }
        await route.fulfill({
          status: 200,
          headers: {
            'Content-Type': EXPORT_TYPES[out.format],
            'Content-Disposition': `attachment; filename="mosaid-${out.target}-2026-11-25.${out.format}"`,
            'Cache-Control': 'private, no-store',
          },
          body: EXPORT_BYTES[out.format],
        });
        return;
      }
      const answer = req.method() === 'GET' ? await transport.get(path + url.search) : await transport.post(path, body);
      await route.fulfill({
        status: answer.status,
        contentType: 'application/json',
        headers: answer.headers ? Object.fromEntries(answer.headers) : undefined,
        body: JSON.stringify(answer.body),
      });
      if (path === '/v1/auth/step-up') stepUps.push(answer.status === 200);
    } catch {
      await route.abort('internetdisconnected');
    }
  });
  return seen;
}

/** A form button; on a phone only two stay in the bar, the others are under "Actions" (B12). */
export async function formAction(page: Page, isMobile: boolean, name: string): Promise<void> {
  if (!isMobile) return page.getByRole('button', { name, exact: true }).click();
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}
