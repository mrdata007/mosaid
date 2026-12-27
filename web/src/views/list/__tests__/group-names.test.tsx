// F13 (screen test 2026-12-22): a list grouped by status or payment method showed the server's codes ("bounced (1)",
// "posted (39)", "cheque", "cash"), in French and in Arabic. The server names a group of records with its name and a group
// of a code with the code itself: the screen says the words the rows' own status chip carries. The last block asks it of
// every list and kanban of the app, so a new grouping cannot bring the codes back.
import {
  billsList, deliveriesList, invoicesList, mePermissions, opportunitiesList, ordersList, paymentsList, projectsList, purchaseOrdersList, quotesList,
  receiptsList, supplierPaymentsList, tenderNoticesList, VAULT_DOC_TYPES, z, type OpDef,
} from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry, type Transport } from '../../../api/transport';
import { planFixtures } from '../../../apps/fixtures';
import { APPS, type ActionDef } from '../../../apps/registry';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n, setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { KanbanView } from '../../kanban/KanbanView';
import { groupLabel } from '../group-label';
import { ListView } from '../ListView';
import type { ListViewDef } from '../types';

const VIEWS: ViewRenderers = { list: (p) => <ListView {...p} />, kanban: (p) => <KanbanView {...p} /> };
const EVERY_RIGHT = [...new Set(APPS.flatMap((a) => [a, ...Object.values(a.actions)]).flatMap((x) => [...x.needs, ...(x.anyOf ?? [])]))];

/** A grouped answer as the API sends it: `label` = the name of a record, or the bare code of a coded dimension. */
const grouped = (groups: { key: string | null; label: string | null }[]) => ({ rows: [], total: groups.length, groups: groups.map((g) => ({ ...g, count: 3, htCentimes: null, ttcCentimes: null })), totals: null });
const codes = (keys: readonly string[]) => grouped(keys.map((key) => ({ key, label: key })));

function open(path: string, ops: FixtureEntry[], wrap: (t: Transport) => Transport = (t) => t) {
  const transport = fixtureTransport([fixture(mePermissions, EVERY_RIGHT), ...planFixtures(), ...ops], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={wrap(transport)} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return userEvent.setup();
}

const groupRows = () => Array.from(document.querySelectorAll('.o-list__group-btn')).map((b) => b.textContent);

/** The lists of the report: code sent by the server -> the words in French, in Arabic. */
const PAYMENT = { recorded: ['Enregistré', 'مسجّل'], deposited: ['Déposé', 'مودع'], cleared: ['Encaissé', 'محصّل'], bounced: ['Impayé', 'غير مؤدى'], cancelled: ['Annulé', 'ملغى'], endorsed: ['Endossé', 'مُظَهَّر'] };
/** Money paid out: "Payé", never "Encaissé" (received). */
const PAID_OUT = { ...PAYMENT, cleared: ['Payé', 'مؤدى'] };
const METHOD = { cash: ['Espèces', 'نقداً'], cheque: ['Chèque', 'شيك'], transfer: ['Virement', 'تحويل بنكي'], lcn: ['LCN', 'كمبيالة'] };
const INVOICE = { draft: ['Brouillon', 'مسودة'], posted: ['Comptabilisée', 'مقيّدة'], cancelled: ['Annulée', 'ملغاة'] };
/** An avoir is masculine. */
const CREDIT_NOTE = { draft: ['Brouillon', 'مسودة'], posted: ['Comptabilisé', 'مقيّد'], cancelled: ['Annulé', 'ملغى'] };
const BILL = { proposed: ['Brouillon', 'مسودة'], needs_check: ['À compléter', 'يحتاج استكمالاً'], confirmed: ['Comptabilisée', 'مقيّدة'], rejected: ['Refusée', 'مرفوضة'], cancelled: ['Annulée', 'ملغاة'] };
const QUOTE = { draft: ['Devis', 'عرض أثمان'], sent: ['Devis envoyé', 'عرض أثمان مرسل'], accepted: ['Commande client', 'طلبية زبون'], refused: ['Refusé', 'مرفوض'], expired: ['Expiré', 'منتهي الصلاحية'], cancelled: ['Annulé', 'ملغى'] };
const ORDER = { open: ['Commande client', 'طلبية زبون'], closed: ['Clôturée', 'مغلقة'], cancelled: ['Annulée', 'ملغاة'] };
const PURCHASE = { draft: ['Demande de prix', 'طلب أثمان'], sent: ['Commande', 'طلبية'], closed: ['Verrouillée', 'مقفلة'], cancelled: ['Annulée', 'ملغاة'] };
const RECEIPT = { draft: ['Brouillon', 'مسودة'], posted: ['Validée', 'مصادق عليه'], cancelled: ['Annulée', 'ملغى'] };
const PROJECT = { draft: ['Brouillon', 'مسودة'], accepted: ['Accepté', 'مقبول'], closed: ['Clôturé', 'مغلق'], cancelled: ['Annulé', 'ملغى'] };

const SCREENS: [name: string, path: string, op: OpDef, words: Record<string, string[]>][] = [
  ['customer payments by status', '/a/comptabilite/paiements?g=status', paymentsList, PAYMENT],
  ['customer payments by method', '/a/comptabilite/paiements?g=method', paymentsList, METHOD],
  ['supplier payments by status', '/a/comptabilite/paiements-fournisseurs?g=status', supplierPaymentsList, PAID_OUT],
  ['supplier payments by method', '/a/comptabilite/paiements-fournisseurs?g=method', supplierPaymentsList, METHOD],
  ['invoices', '/a/comptabilite/factures?g=status', invoicesList, { ...INVOICE, opening: ["Solde d'ouverture", 'رصيد افتتاحي'] }],
  ['credit notes', '/a/comptabilite/avoirs?g=status', invoicesList, CREDIT_NOTE],
  ['quotes', '/a/ventes/devis?view=list&g=status', quotesList, QUOTE],
  ['orders', '/a/ventes/commandes?view=list&g=status', ordersList, ORDER],
  ['supplier invoices', '/a/comptabilite/factures-fournisseurs?g=status', billsList, BILL],
  ['purchase orders', '/a/achats/bons?view=list&g=status', purchaseOrdersList, PURCHASE],
  ['receipts', '/a/inventaire/receptions?view=list&g=status', receiptsList, RECEIPT],
  ['projects', '/a/projet/projets?view=list&g=status', projectsList, PROJECT],
];

/** Every grouping of every list and kanban of the app (the replica's stubs left out). */
const GROUPINGS: { at: string; groupBy: string; list: ListViewDef; kanban?: NonNullable<ActionDef['kanban']> }[] = [];
beforeAll(async () => {
  // here once, not inside the first test of each app: a cold screen can take longer than a findBy waits
  const loaded = await Promise.all(APPS.map((app) => Promise.all([app.loadScreens, ...Object.values(app.screenLoaders ?? {})].map((load) => load?.()))));
  for (const [i, app] of APPS.entries()) {
    for (const [id, s] of loaded[i]!.flatMap((screens) => Object.entries(screens ?? {}))) {
      const at = `${app.id}/${id}`;
      for (const g of s.list?.search.groupBys ?? []) if (!g.stub) GROUPINGS.push({ at, groupBy: g.id, list: s.list! });
      for (const g of s.kanban?.list.search.groupBys ?? []) if (!g.stub) GROUPINGS.push({ at: `${at} (kanban)`, groupBy: g.id, list: s.kanban!.list, kanban: s.kanban! });
    }
  }
}, 600_000); // every screen of the app: seconds on a quiet machine, minutes on a busy one
beforeEach(() => localStorage.clear());
afterEach(() => setLanguage('fr', document, ''));

describe('F13: a group row says words, never the server code', () => {
  for (const [i, lng] of (['fr', 'ar'] as const).entries()) {
    it.each(SCREENS)(`${lng}: %s`, async (_name, path, op, words) => {
      await setLanguage(lng, document, '');
      open(path, [fixture(op, codes(Object.keys(words)) as never)]);
      await waitFor(() => expect(groupRows()).toHaveLength(Object.keys(words).length));
      expect(groupRows()).toEqual(Object.values(words).map((w) => `${w[i]} (3)`));
    });
  }

  it('a group of a record keeps the name the server gave it', async () => {
    open('/a/comptabilite/factures?g=customer', [fixture(invoicesList, grouped([{ key: '00000000-0000-4000-8000-000000000001', label: 'Atelier Atlas' }]) as never)]);
    await waitFor(() => expect(groupRows()).toEqual(['Atelier Atlas (3)']));
  });

  it('while the next grouping loads, the groups still on screen keep their words', async () => {
    let answer = () => {};
    const slow = new Promise<void>((resolve) => (answer = resolve));
    const user = open(
      '/a/comptabilite/paiements?g=status',
      [fixture(paymentsList, (q) => codes(q.groupBy === 'method' ? ['cheque'] : ['bounced']) as never)],
      (t) => ({ ...t, post: async (path, body, headers, signal) => {
        if ((body as { groupBy?: string } | null)?.groupBy === 'method') await slow;
        return t.post(path, body, headers, signal);
      } }),
    );
    await waitFor(() => expect(groupRows()).toEqual(['Impayé (3)']));
    await user.click(screen.getByRole('button', { name: 'Afficher les options de recherche' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Mode de paiement' }));
    await waitFor(() => expect(document.querySelector('.o-list__scroll')).toHaveAttribute('aria-busy', 'true'));
    expect(groupRows()).toEqual(['Impayé (3)']);
    answer();
    await waitFor(() => expect(groupRows()).toEqual(['Chèque (3)']));
  });
});

describe('F13: the columns of a grouped kanban say the same words', () => {
  const columns = (selector: string) => Array.from(document.querySelectorAll(selector)).map((b) => b.textContent);

  it.each([['fr', ['Brouillon', 'Validé']], ['ar', ['مسودة', 'مصادق عليه']]] as const)('%s: deliveries by status', async (lng, words) => {
    await setLanguage(lng, document, '');
    open('/a/inventaire/livraisons?view=kanban&g=status', [fixture(deliveriesList, codes(['draft', 'posted']) as never)]);
    await waitFor(() => expect(columns('.o-kanban__column-title')).toEqual(words));
  });

  it.each([['fr', ["Appel d'offres ouvert", 'Bon de commande']], ['ar', ['طلب عروض مفتوح', 'سند طلب']]] as const)('%s: tender notices by procedure', async (lng, words) => {
    await setLanguage(lng, document, '');
    open('/a/marches/avis?view=kanban&g=procedure', [fixture(tenderNoticesList, codes(['aoo', 'bon_de_commande']) as never)]);
    await waitFor(() => expect(columns('.o-mp-notices__group-title > span:first-child')).toEqual(words));
  });

  it.each([['fr', ['Novembre 2026', 'Sans date de clôture']], ['ar', ['نونبر 2026', 'دون تاريخ إغلاق']]] as const)('%s: the CRM forecast by month, in its columns and its period list', async (lng, words) => {
    await setLanguage(lng, document, '');
    // a parameter in the address: without one the shell adds g=close_month just after opening, and the period list goes away
    open('/a/crm/prevision?view=kanban', [fixture(opportunitiesList, grouped([{ key: '2026-11', label: '2026-11' }, { key: null, label: null }]) as never)]);
    await waitFor(() => expect(columns('.o-kanban__column-title')).toEqual(words));
    expect(columns('.o-summary-controls option').slice(1)).toEqual(words.map((w) => expect.stringContaining(w)));
  });

  it('a forecast by salesperson does not call the cards of nobody "Sans date de clôture"', async () => {
    open('/a/crm/prevision?g=salesperson', [fixture(opportunitiesList, grouped([{ key: null, label: null }]) as never)]);
    await waitFor(() => expect(columns('.o-kanban__column-title')).toEqual(['Aucun']));
  });
});

describe('F13: every list and kanban of the app', () => {
  /** Groupings of records and of free text: the server's label is what to say. */
  const NAMES = new Set([
    'bank', 'buyer', 'city', 'contract', 'customer', 'employee', 'folder', 'from_location', 'item', 'location', 'lost_reason', 'manager', 'partner',
    'place', 'product', 'project', 'responsible', 'salesperson', 'stage', 'supplier', 'task', 'to_location', 'unit',
  ]);
  /** Codes the rows of the answer do not carry under the grouping's own name. */
  const ELSEWHERE: Record<string, readonly string[]> = {
    client_kind: ['public', 'private'],
    close_month: ['2026-11'],
    doc_type: VAULT_DOC_TYPES,
    expiry: ['expired', 'soon', 'valid'],
    priority: ['0', '1'],
    work_date: ['2026-11-16'],
    'chantiers.list status': ['draft', 'accepted', 'closed', 'cancelled'],
  };
  type Node = { enum?: string[]; const?: string; anyOf?: Node[]; items?: Node; properties?: Record<string, Node> };
  const values = (n: Node | undefined): string[] => n?.enum ?? (n?.const === undefined ? (n?.anyOf ?? []).flatMap(values) : [n.const]);
  const shapes = new Map<OpDef, Node>();
  /** The codes of a grouping, from the contract of its op; empty = names. */
  function codesOf(list: ListViewDef, groupBy: string): readonly string[] {
    if (!shapes.has(list.op)) shapes.set(list.op, z.toJSONSchema(list.op.output, { unrepresentable: 'any', io: 'input' }) as Node);
    const own = values(shapes.get(list.op)?.properties?.rows?.items?.properties?.[groupBy]);
    return own.length > 0 ? own : (ELSEWHERE[`${list.op.name} ${groupBy}`] ?? ELSEWHERE[groupBy] ?? []);
  }

  it('says of each grouping whether it is a code or a name (a new one must choose)', () => {
    const unknown = GROUPINGS.filter((g) => codesOf(g.list, g.groupBy).length === 0 && !NAMES.has(g.groupBy));
    expect(unknown.map((g) => `${g.at} ${g.groupBy}`)).toEqual([]);
    expect(GROUPINGS.filter((g) => codesOf(g.list, g.groupBy).length > 0).length).toBeGreaterThan(60);
  });

  it.each(['fr', 'ar'] as const)('%s: every code has its words', async (lng) => {
    await setLanguage(lng, document, '');
    const bare: string[] = [];
    for (const { at, groupBy, list, kanban } of GROUPINGS)
      for (const code of codesOf(list, groupBy)) {
        const key = kanban?.groupLabelKey?.(groupBy, code);
        const said = key ? i18n.t(key as 'common:app.name') : groupLabel(list, groupBy, { key: code, label: code });
        const words = said !== null && said !== code && !/^[\w:]+\.[\w.]+$/.test(said) && (lng === 'fr' || /[\u0600-\u06ff]|^[\d/]+$/.test(said));
        if (!words) bare.push(`${at} ${groupBy}: ${code} -> ${said}`);
      }
    expect(bare).toEqual([]);
  });
});
