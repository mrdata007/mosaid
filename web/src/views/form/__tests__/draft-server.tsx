// The five drafts of 1608 (and the rep's quote) on the screen, over the demo servers with the server's rule on top. Used by the
// tests of draft-changed.test.tsx and lost-save.test.tsx.
import { itemsList, mePermissions, quotesCreate, quotesUpdate } from '@erp/contract';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { achatsServer, FORM_POS } from '../../../apps/achats/fixtures';
import { chatterServer } from '../../../apps/chatter-fixtures';
import { comptaServer, FORM_BILLS } from '../../../apps/comptabilite/fixtures';
import { companyServer } from '../../../apps/fixtures';
import { INV_RECEIPTS, inventaireServer } from '../../../apps/inventaire/fixtures';
import { ordersServer, ordersState } from '../../../apps/ventes/commandes.fixtures';
import { FORM_INVOICES, invoicingServer } from '../../../apps/ventes/factures.fixtures';
import { DEMO_UNITS, demoQuote, salesServer } from '../../../apps/ventes/fixtures';
import { productsServer } from '../../../apps/ventes/produits.fixtures';
import { creditRepsServer, REP_CUSTOMERS } from '../../../apps/ventes/wholesale/credit-reps.fixtures';
import { TABLE, wholesaleServer } from '../../../apps/ventes/wholesale/fixtures';
import { SessionGate } from '../../../auth/SessionGate';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { ListView } from '../../list/ListView';
import { FormView } from '../FormView';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const RIGHTS = ['partners.view', 'sales.view', 'sales.manage', 'sales.post', 'payments.view', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'purchase_prices.view', 'stock.view_movements', 'stock.post', 'costs.view'];
export const CHANGED = "Ce brouillon a changé depuis que vous l'avez ouvert : vérifiez la dernière version avant de recommencer.";
export const KEPT = "Votre saisie est toujours à l'écran ; elle n'est pas enregistrée.";
export const hex = (n: number) => n.toString(16).padStart(64, '0');

export type Body = Record<string, unknown>;
export interface Draft { kind: string; path: string; id: string; get: string; save: string; key: string; entries: () => FixtureEntry[]; field: string | RegExp; typed: string; rights?: readonly string[] }
/** The demo quote with the ids the database gives its lines. */
const quoteWithIds = () => {
  const q = demoQuote('draft');
  return { ...q, lines: q.lines.map((l, i) => ({ ...l, quoteLineId: `00000000-0000-4000-8000-0000000fd00${i + 1}` })) };
};
const sales = () => salesServer([quoteWithIds()]).entries;
export const DRAFTS: Draft[] = [
  { kind: 'quote', path: '/a/ventes/devis/', id: demoQuote('draft').id, get: 'quotes.get', save: 'quotes.update', key: 'quoteId', entries: sales, field: 'Quantité 1', typed: '7' },
  { kind: 'invoice', path: '/a/ventes/factures/', id: FORM_INVOICES.draft, get: 'invoices.get', save: 'invoices.update', key: 'invoiceId', field: 'Quantité 1', typed: '7',
    entries: () => { const orders = ordersState(); return [...ordersServer(undefined, orders), ...invoicingServer(orders, { live: true }).entries, ...sales()]; } },
  { kind: 'bill', path: '/a/comptabilite/factures-fournisseurs/', id: FORM_BILLS.sansPiece, get: 'bills.get', save: 'bills.update', key: 'billId', entries: () => [...comptaServer().entries, ...sales()], field: 'Date de facturation', typed: '02/11/2026' },
  { kind: 'purchase order', path: '/a/achats/demandes/', id: FORM_POS.draft, get: 'purchase_orders.get', save: 'purchase_orders.update', key: 'purchaseOrderId', entries: () => [...achatsServer().entries, ...comptaServer().entries, ...sales()], field: 'Quantité 1', typed: '7' },
  { kind: 'receipt', path: '/a/inventaire/receptions/', id: INV_RECEIPTS.draftNoPo, get: 'receipts.get', save: 'receipts.update', key: 'receiptId', entries: () => inventaireServer().entries, field: 'Quantité 1', typed: '7' },
];
const REP_QUOTE = '00000000-0000-4000-8000-0000000fd100';
export const REP_DRAFT: Draft = {
  kind: "the rep's quote", path: `/a/ventes/mes-clients?c=${REP_CUSTOMERS[0]!.id}&q=`, id: REP_QUOTE, get: 'rep.quote_get', save: 'rep.quote_update', key: 'quoteId',
  field: `Quantité ${TABLE.name}`, typed: '7', rights: ['sales.own', 'sale_prices.view', 'chatter.post'],
  entries: () => {
    const server = creditRepsServer();
    server.quotes.push({ id: REP_QUOTE, customerId: REP_CUSTOMERS[0]!.id, status: 'draft', source: 'rep', submittedAt: null, createdAt: '2026-11-19T09:00:00Z', lines: [
      { quoteLineId: '00000000-0000-4000-8000-0000000fd101', itemId: TABLE.id, unitId: DEMO_UNITS[0]!.id, qty: 2, vatRateBp: 2000, unitPriceCentimes: 12000, listPriceCentimes: 12000, discountBp: null, priceSource: 'manual' }] });
    const demo = salesServer().entries;
    const prices = wholesaleServer({ create: demo.find((e) => e.op === quotesCreate)!, update: demo.find((e) => e.op === quotesUpdate)! });
    const all = [...server.entries, ...prices.entries, ...demo.filter((e) => e.op !== itemsList), ...productsServer().entries];
    return all.filter((e, i) => all.findIndex((x) => x.op.name === e.op.name) === i);
  },
};

/**
 * The server's rule on top of the demo servers: the revision given with the draft, compared with the one a write sends; a repeated
 * event gets the revision its first request left. `loses`: the next requests of the save get no answer, written or not.
 */
function guarded(d: Draft, entries: FixtureEntry[], commit?: string) {
  let at = 1;
  const events = new Map<string, string>();
  const losing: { written: boolean }[] = [];
  let failing = false;
  let committed: Body | null = null;
  // the rep's save answers the quote's id, the others `ok` (the contract takes nothing more)
  const answer = d.save.startsWith('rep.') ? { id: d.id } : { ok: true };
  const get = entries.find((e) => e.op.name === d.get)!;
  /** The whole document as the server holds it. */
  const doc = () => structuredClone((get.answer({ [d.key]: d.id }).body as { data: Body }).data);
  const wrapped = entries.map((e): FixtureEntry => {
    if (e.op.name === d.get) {
      return { op: e.op, answer: (raw) => {
        if (failing) return { status: 503, body: { code: 'unavailable' } };
        const a = e.answer(raw);
        const data = (a.body as { data?: Body | null }).data;
        return (raw as Body).withRevision && data ? { ...a, body: { data: { ...data, revision: hex(at) } } } : a;
      } };
    }
    if (e.op.name !== d.save && e.op.name !== commit) return e;
    return { op: e.op, answer: (raw) => {
      const { expectedRevision: sent, clientEventId } = raw as { expectedRevision?: string; clientEventId?: string };
      const lose = e.op.name === d.save ? losing.shift() : undefined;
      if (lose && !lose.written) throw new Error('dropped before the server');
      const first = events.get(clientEventId ?? '');
      if (first) {
        if (lose) throw new Error('dropped');
        return { status: 200, body: { data: { ...answer, revision: first } } };
      }
      if (sent !== undefined && sent !== hex(at)) return { status: 409, body: { code: 'draft_changed' } };
      if (e.op.name === commit) committed = doc();
      const a = e.answer(raw);
      if (a.status !== 200 || e.op.name !== d.save) return a;
      at += 1;
      if (clientEventId) events.set(clientEventId, hex(at));
      if (lose) throw new Error('dropped after the server');
      return sent === undefined ? a : { ...a, body: { data: { ...answer, revision: hex(at) } } };
    } };
  });
  return {
    entries: wrapped, doc,
    /** What the server held when it took the last step (confirm, post, send). */
    committed: () => committed,
    colleagueSaves: () => { at += 1; },
    loses: (...how: boolean[]) => { losing.push(...how.map((written) => ({ written }))); },
    readsFail: (yes: boolean) => { failing = yes; },
    now: () => hex(at),
  };
}

export function open(d: Draft, commit?: string) {
  const g = guarded(d, d.entries(), commit);
  const transport = fixtureTransport([fixture(mePermissions, [...(d.rights ?? RIGHTS)]), ...companyServer({ invoicingLive: true }), ...g.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [d.path + d.id] });
  const queryClient = createQueryClient();
  const page = render(
    <SessionGate transport={transport} queryClient={queryClient}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const inputs = (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input as Body);
  return { ...g, page, router, queryClient, inputs, user: userEvent.setup() };
}
export type User = ReturnType<typeof userEvent.setup>;
export const box = (name: string | RegExp) => screen.findByRole('textbox', { name }, { timeout: 15_000 });
/** Types in a box; a date is taken when its box is left. */
export async function fill(user: User, name: string | RegExp, text: string) {
  const input = await box(name);
  await user.clear(input);
  if (text) await user.type(input, text);
  await user.tab();
}
