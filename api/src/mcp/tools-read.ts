// Read tools (MCP plan §3.2, M2): readOnlyHint, scope mosaid.read, every op READ ONLY.
// Names ASCII, titles and descriptions French; a call the person has no right to answers a plain
// French sentence with isError: true. Every tool runs EXISTING registry ops through runReadTool (no
// SQL here); what the op leaves null for the role stays absent (never 0). Free text goes through
// field() (300 characters). Left out on purpose: employees, wages, people, roles, devices,
// attendance, chatter notes and projects.journal (projects.manage; note bodies), Drive file contents (titles only).
import { z } from '@erp/contract';
import { ApiError, mapDbError } from '../errors.js';
import { date, dh, field, labelOf, pct, qty, valueOf, word, yearNumber } from './format-fr.js';
import { READ_ANNOTATIONS, runReadTool, type OpCall, type ToolDeps, type ToolOut } from './run.js';
import { withHint } from './tool-hints.js';

/** Read tools and the ops each may run (all reads, none stepUp: pinned by a test). */
export const READ_TOOL_OPS = {
  mosaid_contexte: ['me.company', 'me.permissions', 'plan.status'],
  rechercher: [
    'customers.list',
    'suppliers.list',
    'stock.items',
    'products.list',
    'quotes.list',
    'orders.list',
    'invoices.list',
    'bills.list',
    'purchase_orders.list',
    'deliveries.list',
    'receipts.list',
    'chantiers.list',
    'drive_documents.list',
    'connectors.produced_items',
  ],
  lister: [
    'customers.list',
    'suppliers.list',
    'stock.items',
    'products.list',
    'quotes.list',
    'orders.list',
    'invoices.list',
    'bills.list',
    'purchase_orders.list',
    'deliveries.list',
    'receipts.list',
    'chantiers.list',
    'drive_documents.list',
    'connectors.produced_items',
  ],
  consulter: [
    'customers.get',
    'suppliers.get',
    'items.get',
    'products.get',
    'quotes.get',
    'orders.get',
    'invoices.get',
    'bills.get',
    'purchase_orders.get',
    'deliveries.get',
    'receipts.get',
    'chantiers.get',
    'drive_documents.get',
    'site_requests.get',
    'runs.get',
    'connectors.produced_items',
  ],
  totaux: [
    'quotes.aggregate',
    'orders.aggregate',
    'invoices.aggregate',
    'purchase_orders.aggregate',
    'chantiers.aggregate',
    'purchase_orders.kpis',
  ],
  creances_clients: ['receivables.aging'],
  dettes_fournisseurs: ['payables.aging'],
  compta_tableau_de_bord: ['accounting.dashboard'],
  tva_resume: ['vat.summary'],
  caisses: ['cash.registers'],
  paiements: ['payments.list', 'payments.get', 'supplier_payments.list', 'supplier_payments.get'],
  stock: ['stock.on_hand', 'stock.items', 'stock.reorder', 'stock.moves', 'transfers.list', 'items.purchase_history', 'connectors.produced_items'],
  chantiers: ['chantiers.list', 'chantiers.get', 'site_requests.list'],
  production: ['runs.list', 'runs.get', 'connectors.produced_items'],
  projets: ['projects.list', 'projects.get', 'projects.aggregate'],
  marches: ['tenders.list', 'tenders.get', 'tenders.aggregate', 'guarantees.list', 'guarantees.get'],
  search: [
    'customers.list',
    'suppliers.list',
    'stock.items',
    'products.list',
    'quotes.list',
    'orders.list',
    'invoices.list',
    'bills.list',
    'purchase_orders.list',
    'deliveries.list',
    'receipts.list',
    'chantiers.list',
    'drive_documents.list',
    'connectors.produced_items',
  ],
  fetch: [
    'customers.get',
    'suppliers.get',
    'items.get',
    'products.get',
    'quotes.get',
    'orders.get',
    'invoices.get',
    'bills.get',
    'purchase_orders.get',
    'deliveries.get',
    'receipts.get',
    'chantiers.get',
    'drive_documents.get',
    'site_requests.get',
    'runs.get',
    'connectors.produced_items',
  ],
} as const satisfies Record<string, readonly string[]>;

export const ROWS_DEFAULT = 20;
export const ROWS_MAX = 50;
/** search: rows per type (OpenAI deep research shape). */
const SEARCH_ROWS = 5;
/** fetch: the record's text stays well under the 40 000-character cut (the answer is JSON). */
// Cut well under 40 000: the text is JSON-escaped once more in the answer.
const FETCH_TEXT_MAX = 20_000;

type Row = Record<string, unknown>;
interface Page {
  rows: Row[];
  total: number;
}

const s = (r: Row, k: string): string => field(r[k]);
const money = (r: Row, k: string, label = ''): string | null => (typeof r[k] === 'number' ? `${label}${dh(r[k] as number)}` : null);
const when = (r: Row, k: string, label = ''): string | null => (typeof r[k] === 'string' && r[k] ? `${label}${date(r[k] as string)}` : null);
const facts = (...xs: (string | null | undefined | false)[]): string[] => xs.filter((x): x is string => typeof x === 'string' && x.length > 0);
const printed = (r: Row, fallback: string): string => (typeof r.displayNumber === 'string' && r.displayNumber ? field(r.displayNumber) : fallback);

// ---- record types --------------------------------------------------------------------------------

interface Kind {
  key: string;
  /** "client(s)" etc. for the text. */
  noun: string;
  list?: string;
  /** products.list: no query; filtered and paged here. */
  plainList?: boolean;
  get?: string;
  getArg?: string;
  /** The op's own search fields; the first is the default. */
  search?: readonly string[];
  /** The field used when the text has a digit (a printed number). */
  numberField?: string;
  idKey: 'id' | 'projectId' | 'itemId';
  /** The record's page in the web app (/a/<app>/<action>/<id>). */
  path: (id: string) => string;
  title: (r: Row) => string;
  facts: (r: Row) => string[];
}

const K = (k: Kind): Kind => k;

export const KINDS: Record<string, Kind> = {
  clients: K({
    key: 'clients',
    noun: 'client(s)',
    list: 'customers.list',
    get: 'customers.get',
    getArg: 'customerId',
    search: ['name', 'city', 'ice'],
    idKey: 'id',
    path: (id) => `/a/ventes/clients/${id}`,
    title: (r) => s(r, 'name'),
    facts: (r) => facts(s(r, 'city'), r.ice ? `ICE ${s(r, 'ice')}` : null, s(r, 'phone'), s(r, 'address')),
  }),
  fournisseurs: K({
    key: 'fournisseurs',
    noun: 'fournisseur(s)',
    list: 'suppliers.list',
    get: 'suppliers.get',
    getArg: 'supplierId',
    search: ['name', 'city', 'ice'],
    idKey: 'id',
    path: (id) => `/a/achats/fournisseurs/${id}`,
    title: (r) => s(r, 'name'),
    facts: (r) => facts(s(r, 'city'), r.ice ? `ICE ${s(r, 'ice')}` : null, s(r, 'phone')),
  }),
  articles: K({
    key: 'articles',
    noun: 'article(s)',
    list: 'stock.items',
    get: 'items.get',
    getArg: 'itemId',
    search: ['name', 'code'],
    idKey: 'id',
    path: (id) => `/a/inventaire/produits/${id}`,
    title: (r) => `${s(r, 'code')} — ${s(r, 'name')}`,
    facts: (r) =>
      facts(
        typeof r.qtyBase === 'string' ? `stock ${qty(r.qtyBase)} ${s(r, 'unitCode')}` : null,
        r.belowMin === true ? 'sous le minimum' : null,
        money(r, 'valueCentimes', 'valeur '),
        money(r, 'salePriceCentimes', 'prix '),
      ),
  }),
  produits: K({
    key: 'produits',
    noun: 'produit(s) fabriqué(s)',
    list: 'products.list',
    plainList: true,
    get: 'products.get',
    getArg: 'productId',
    search: ['name'],
    idKey: 'id',
    path: (id) => `/a/fabrication/fiches/${id}`,
    title: (r) => s(r, 'name'),
    facts: (r) => facts(r.active === false ? 'archivé' : null),
  }),
  devis: K({
    key: 'devis',
    noun: 'devis',
    list: 'quotes.list',
    get: 'quotes.get',
    getArg: 'quoteId',
    search: ['customer', 'number'],
    numberField: 'number',
    idKey: 'id',
    path: (id) => `/a/ventes/devis/${id}`,
    title: (r) => `Devis ${printed(r, '(brouillon sans numéro)')} — ${s(r, 'customerName')}`,
    facts: (r) => facts(word(r.status), when(r, 'quoteDate'), money(r, 'ttcCentimes', 'TTC ')),
  }),
  commandes: K({
    key: 'commandes',
    noun: 'commande(s)',
    list: 'orders.list',
    get: 'orders.get',
    getArg: 'orderId',
    search: ['customer', 'number'],
    numberField: 'number',
    idKey: 'id',
    path: (id) => `/a/ventes/commandes/${id}`,
    title: (r) => `Commande ${printed(r, '(sans numéro)')} — ${s(r, 'customerName')}`,
    facts: (r) => facts(word(r.status), when(r, 'orderDate'), money(r, 'ttcCentimes', 'TTC '), r.invoiceStatus ? `facturation : ${word(r.invoiceStatus)}` : null),
  }),
  factures: K({
    key: 'factures',
    noun: 'facture(s)',
    list: 'invoices.list',
    get: 'invoices.get',
    getArg: 'invoiceId',
    search: ['customer', 'number'],
    numberField: 'number',
    idKey: 'id',
    path: (id) => `/a/comptabilite/factures/${id}`,
    title: (r) => r.kind === 'opening'
      ? ["Solde d'ouverture", r.openingRef ? s(r, 'openingRef') : ''].filter(Boolean).join(' ') + ' — ' + s(r, 'customerName')
      : `${r.kind === 'credit_note' ? 'Avoir' : 'Facture'} ${printed(r, '(brouillon sans numéro)')} — ${s(r, 'customerName')}`,
    facts: (r) =>
      facts(
        word(r.status),
        when(r, 'invoiceDate'),
        money(r, 'ttcCentimes', 'TTC '),
        money(r, 'openCentimes', 'reste dû '),
        typeof r.overdueDays === 'number' && r.overdueDays > 0 ? `${r.overdueDays} j de retard` : null,
      ),
  }),
  factures_fournisseurs: K({
    key: 'factures_fournisseurs',
    noun: 'facture(s) fournisseur',
    list: 'bills.list',
    get: 'bills.get',
    getArg: 'billId',
    search: ['supplier', 'reference'],
    idKey: 'id',
    path: (id) => `/a/comptabilite/factures-fournisseurs/${id}`,
    title: (r) =>
      `${r.kind === 'credit_note' ? 'Avoir fournisseur' : 'Facture fournisseur'} ${r.supplierRef ? `réf. ${s(r, 'supplierRef')}` : yearNumber(r.year as number, r.number as number) || '(sans référence)'} — ${s(r, 'supplierName') || 'fournisseur non saisi'}`,
    facts: (r) => facts(word(r.status), when(r, 'invoiceDate'), money(r, 'totalCentimes', 'TTC '), money(r, 'openCentimes', 'reste dû ')),
  }),
  bons_de_commande: K({
    key: 'bons_de_commande',
    noun: 'bon(s) de commande fournisseur',
    list: 'purchase_orders.list',
    get: 'purchase_orders.get',
    getArg: 'purchaseOrderId',
    search: ['supplier', 'number'],
    numberField: 'number',
    idKey: 'id',
    path: (id) => `/a/achats/bons/${id}`,
    title: (r) => `Bon de commande ${printed(r, '(demande de prix sans numéro)')} — ${s(r, 'supplierName')}`,
    facts: (r) => facts(word(r.status), when(r, 'orderDate'), money(r, 'totalCentimes', 'TTC '), r.receiptStatus ? `réception : ${word(r.receiptStatus)}` : null),
  }),
  livraisons: K({
    key: 'livraisons',
    noun: 'bon(s) de livraison',
    list: 'deliveries.list',
    get: 'deliveries.get',
    getArg: 'deliveryNoteId',
    search: ['customer', 'number'],
    numberField: 'number',
    idKey: 'id',
    path: (id) => `/a/inventaire/livraisons/${id}`,
    title: (r) => `Bon de livraison ${printed(r, '(brouillon sans numéro)')} — ${s(r, 'customerName')}`,
    facts: (r) => facts(word(r.status), when(r, 'deliveryDate'), r.toInvoice === true ? 'à facturer' : null),
  }),
  receptions: K({
    key: 'receptions',
    noun: 'réception(s)',
    list: 'receipts.list',
    get: 'receipts.get',
    getArg: 'receiptId',
    search: ['supplier', 'number', 'reference'],
    numberField: 'number',
    idKey: 'id',
    path: (id) => `/a/achats/receptions/${id}`,
    title: (r) => `Réception ${printed(r, '(brouillon sans numéro)')} — ${s(r, 'supplierName') || 'fournisseur non saisi'}`,
    facts: (r) => facts(word(r.status), when(r, 'receiptDate'), r.needsCheck === true ? 'à vérifier' : null),
  }),
  chantiers: K({
    key: 'chantiers',
    noun: 'chantier(s)',
    list: 'chantiers.list',
    get: 'chantiers.get',
    getArg: 'projectId',
    search: ['name', 'city'],
    idKey: 'projectId',
    path: (id) => `/a/chantiers/chantiers/${id}`,
    title: (r) => `Chantier ${yearNumber(r.year as number, r.number as number)} ${s(r, 'name')}`,
    facts: (r) =>
      facts(s(r, 'city'), word(r.projectStatus), typeof r.progressBp === 'number' ? `avancement ${pct(r.progressBp)}` : null, r.archived === true ? 'archivé' : null),
  }),
  documents: K({
    key: 'documents',
    noun: 'document(s) Drive (titres seulement)',
    list: 'drive_documents.list',
    get: 'drive_documents.get',
    getArg: 'id',
    search: ['name'],
    idKey: 'id',
    path: (id) => `/a/documents/documents?doc=${id}`,
    title: (r) => `Document « ${s(r, 'name')} »`,
    facts: (r) => facts(r.folderName ? `dossier ${s(r, 'folderName')}` : null, s(r, 'docType'), when(r, 'expiresOn', 'expire le ')),
  }),
  demandes_chantier: K({
    key: 'demandes_chantier',
    noun: 'demande(s) de chantier',
    list: 'site_requests.list',
    get: 'site_requests.get',
    getArg: 'requestId',
    search: ['project', 'text'],
    idKey: 'id',
    path: (id) => `/a/chantiers/demandes/${id}`,
    title: (r) => `Demande ${printed(r, '')} — ${s(r, 'projectName')}`,
    facts: (r) => facts(word(r.status), when(r, 'neededOn', 'pour le '), typeof r.lineCount === 'number' ? `${r.lineCount} ligne(s)` : null),
  }),
  ordres_fabrication: K({
    key: 'ordres_fabrication',
    noun: 'ordre(s) de fabrication',
    list: 'runs.list',
    get: 'runs.get',
    getArg: 'runId',
    search: ['product', 'number'],
    numberField: 'number',
    idKey: 'id',
    path: (id) => `/a/fabrication/ordres/${id}`,
    title: (r) => `Ordre de fabrication ${yearNumber(r.year as number, r.number as number)} — ${s(r, 'productName')}`,
    facts: (r) =>
      facts(word(r.status), typeof r.quantity === 'string' ? `quantité ${qty(r.quantity)} ${s(r, 'unitCode')}`.trim() : null, r.isAbnormal === true ? 'anomalie' : null, s(r, 'projectName')),
  }),
  projets: K({
    key: 'projets',
    noun: 'projet(s)',
    list: 'projects.list',
    get: 'projects.get',
    getArg: 'projectId',
    search: ['name', 'customer'],
    idKey: 'id',
    path: (id) => `/a/projet/projets/${id}`,
    title: (r) => `Projet ${yearNumber(r.year as number, r.number as number)} ${s(r, 'name')}`,
    facts: (r) => facts(word(r.status), r.health ? word(r.health) : null, s(r, 'customerName'), typeof r.openTaskCount === 'number' ? `${r.openTaskCount} tâche(s) ouverte(s)` : null),
  }),
  appels_offres: K({
    key: 'appels_offres',
    noun: "appel(s) d'offres",
    list: 'tenders.list',
    get: 'tenders.get',
    getArg: 'tenderId',
    search: ['reference', 'object', 'buyer'],
    idKey: 'id',
    path: (id) => `/a/marches/appels-offres/${id}`,
    title: (r) => `AO ${s(r, 'reference')} — ${s(r, 'buyerName')}`,
    facts: (r) => facts(word(r.stage), s(r, 'object'), when(r, 'submissionDeadline', 'dépôt le '), money(r, 'estimateCentimes', 'estimation ')),
  }),
  cautions: K({
    key: 'cautions',
    noun: 'caution(s)',
    list: 'guarantees.list',
    get: 'guarantees.get',
    getArg: 'guaranteeId',
    search: ['tender', 'bank'],
    idKey: 'id',
    path: (id) => `/a/marches/cautions/${id}`,
    title: (r) => `Caution ${word(r.kind)}${r.reference ? ` ${s(r, 'reference')}` : ''}${r.tenderReference ? ` — AO ${s(r, 'tenderReference')}` : ''}`,
    facts: (r) => facts(word(r.status), money(r, 'amountCentimes'), s(r, 'bank'), when(r, 'expectedReleaseOn', 'libération prévue le ')),
  }),
  paiements_clients: K({
    key: 'paiements_clients',
    noun: 'paiement(s) client',
    list: 'payments.list',
    get: 'payments.get',
    getArg: 'paymentId',
    search: ['partner', 'number'],
    idKey: 'id',
    path: (id) => `/a/comptabilite/paiements/${id}`,
    title: (r) => `Paiement ${yearNumber(r.year as number, r.number as number) || '(sans numéro)'} — ${s(r, 'partnerName') || 'tiers non saisi'}`,
    facts: (r) => facts(word(r.method), word(r.status), when(r, 'paidOn'), money(r, 'amountCentimes')),
  }),
  paiements_fournisseurs: K({
    key: 'paiements_fournisseurs',
    noun: 'paiement(s) fournisseur',
    list: 'supplier_payments.list',
    get: 'supplier_payments.get',
    getArg: 'paymentId',
    search: ['partner', 'number'],
    idKey: 'id',
    path: (id) => `/a/comptabilite/paiements-fournisseurs/${id}`,
    title: (r) => `Paiement fournisseur ${yearNumber(r.year as number, r.number as number) || '(sans numéro)'} — ${s(r, 'partnerName') || 'tiers non saisi'}`,
    facts: (r) => facts(word(r.method), word(r.status), when(r, 'paidOn'), money(r, 'amountCentimes')),
  }),
};

/** rechercher / lister / search: the plan's list types. */
export const LIST_TYPES = [
  'clients',
  'fournisseurs',
  'articles',
  'produits',
  'devis',
  'commandes',
  'factures',
  'factures_fournisseurs',
  'bons_de_commande',
  'livraisons',
  'receptions',
  'chantiers',
  'documents',
] as const;
/** consulter / fetch: the same types plus site requests and production runs. */
export const GET_TYPES = [...LIST_TYPES, 'demandes_chantier', 'ordres_fabrication'] as const;

// ---- output helpers ------------------------------------------------------------------------------

/** Keys never sent: file pointers, photos, per-employee work lines (wages), note bodies, UI flags. */
// Never sent: exact keys, plus any key that names a photo, file, path, note body, secret or hash (a future
// op field cannot slip through).
// 0223 (lead, for Ali): never labour or wages, not even a run's output value (materials + labour: labour
// would come back by subtraction from the usage values).
const DROP_RE = /photo|file|path|body|secret|token|hash|labou?r|wage|salar|hourly|dayrate|outputvalue|estimate_?cost|^costcentimes$|^margincentimes$/i;
const DROP = new Set([
  'photoPath',
  'fileId',
  'work',
  'labourCentimes',
  'outputValueCentimes',
  'costCentimes',
  'marginCentimes',
  'estimateCostCentimes',
  'body',
  'deletable',
  'canWrite',
  'canManage',
  'canClose',
  'canManageTasks',
  'canSubmit',
  'canSeeCosts',
]);

/** A record as the op returned it: null / absent keys stay absent, strings cut at 300, at most 100 items per list. */
export function clean(v: unknown): unknown {
  if (v === null || v === undefined) return undefined;
  if (typeof v === 'string') return field(v);
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (Array.isArray(v)) return v.slice(0, 100).map(clean).filter((x) => x !== undefined);
  if (typeof v === 'object') {
    const o: Row = {};
    for (const [k, x] of Object.entries(v as Row)) {
      if (DROP.has(k) || DROP_RE.test(k)) continue;
      const c = clean(x);
      if (c !== undefined) o[k] = c;
    }
    return o;
  }
  return undefined;
}

const webBase = (deps: ToolDeps): string => deps.host?.webBase ?? new URL(deps.mcp.consentUrl).origin;
const idOf = (kind: Kind, r: Row): string => String(r[kind.idKey] ?? r.id ?? '');

function rowOut(deps: ToolDeps, kind: Kind, r: Row): Row {
  const id = idOf(kind, r);
  return { id, libelle: kind.title(r), url: `${webBase(deps)}${kind.path(id)}`, ...(clean(r) as Row) };
}

function lineOf(kind: Kind, r: Row): string {
  const f = kind.facts(r);
  return `- ${kind.title(r)}${f.length > 0 ? ` — ${f.join(' — ')}` : ''} (id : ${idOf(kind, r)})`;
}

/**
 * 0223 (lead, for Ali): a production run's finished product enters stock at materials + labour, so its
 * value (or a reversal's, which mirrors it) minus the run's usage values gives the labour back. Those
 * moves are listed without a value.
 */
export function hideRunValue(r: Row): Row {
  if (r.sourceType === 'production_run' || r.type === 'production_output' || r.type === 'reversal' || r.reversesId) {
    const { valueCentimes: _v, ...rest } = r;
    return rest;
  }
  return r;
}

/** The ops whose rows can carry a manufactured item's value or unit cost (0224). */
const MFG_COST_OPS = new Set(['stock.items', 'items.get', 'stock.moves', 'runs.get']);

/** A row about an item made by a production run: value and unit cost removed (they carry the runs' labour). */
const dropCost = (r: unknown, itemKey: string, made: ReadonlySet<string>): unknown => {
  if (!r || typeof r !== 'object' || !made.has(String((r as Row)[itemKey]))) return r;
  const { valueCentimes: _v, unitCostCentimes: _u, costCentimes: _c, ...rest } = r as Row;
  return rest;
};

/**
 * 0224 (lead, for Ali): every op result that can show an item's stock value or unit cost goes through
 * here; items that EVER had a production run (connectors.produced_items) lose both. Asked once per tool call.
 */
export function hideMfgCosts(call: OpCall): OpCall {
  let made: Promise<ReadonlySet<string>> | null = null;
  const produced = () => (made ??= call('connectors.produced_items', {}).then((o) => new Set((o as { ids: string[] }).ids)));
  return async (name, input) => {
    const out = await call(name, input);
    if (!MFG_COST_OPS.has(name) || out === null || typeof out !== 'object') return out;
    const ids = await produced();
    const o = out as Row;
    switch (name) {
      case 'items.get':
        return dropCost(o, 'id', ids);
      case 'stock.items':
        return Array.isArray(o.rows) ? { ...o, rows: o.rows.map((r) => dropCost(r, 'id', ids)) } : o;
      case 'stock.moves':
        return Array.isArray(o.rows) ? { ...o, rows: o.rows.map((r) => dropCost(r, 'itemId', ids)) } : o;
      case 'runs.get':
        return Array.isArray(o.usages) ? { ...o, usages: o.usages.map((r) => dropCost(r, 'itemId', ids)) } : o;
      default:
        return o;
    }
  };
}

/**
 * Voice chat (R2-T17): nobody, the owner included, hears a stock value or unit cost. The connector keeps
 * showing them to roles that may see them; only the voice host (deps.host) strips them from every row.
 */
export function hideAllStockValues(call: OpCall): OpCall {
  const strip = (r: unknown): unknown => {
    if (!r || typeof r !== 'object') return r;
    const { valueCentimes: _v, unitCostCentimes: _u, costCentimes: _c, ...rest } = r as Row;
    return rest;
  };
  return async (name, input) => {
    const out = await call(name, input);
    if (!MFG_COST_OPS.has(name) || out === null || typeof out !== 'object') return out;
    const o = out as Row;
    if (name === 'items.get') return strip(o);
    if (name === 'runs.get') return Array.isArray(o.usages) ? { ...o, usages: o.usages.map(strip) } : o;
    return Array.isArray(o.rows) ? { ...o, rows: o.rows.map(strip) } : o;
  };
}

interface Paging {
  page: number;
  lignes: number;
}

function listOut(deps: ToolDeps, kind: Kind, out: Page, p: Paging, what: string): ToolOut {
  const more = out.total > p.page * p.lignes;
  const text =
    out.rows.length === 0
      ? `Aucun résultat (${kind.noun}) ${what}.`.replace(' .', '.')
      : `${out.total} ${kind.noun} ${what} (page ${p.page}, ${out.rows.length} ligne(s)) :\n${out.rows.map((r) => lineOf(kind, r)).join('\n')}${more ? `\nSuite : page ${p.page + 1}.` : ''}`;
  return {
    text,
    structured: {
      type: kind.key,
      total: out.total,
      page: p.page,
      lignes: p.lignes,
      ...(more ? { pageSuivante: p.page + 1 } : {}),
      resultats: out.rows.map((r) => rowOut(deps, kind, r)),
    },
    rows: out.rows.length,
    ...(more ? { nextPage: p.page + 1 } : {}),
  };
}

const ARRAY_LABELS: Record<string, string> = {
  lines: 'Lignes',
  payments: 'Paiements',
  receipts: 'Réceptions',
  bills: 'Factures fournisseur',
  deliveries: 'Livraisons',
  invoices: 'Factures',
  lots: 'Lots',
  members: 'Équipe du chantier',
  steps: 'Étapes',
  usages: 'Consommations',
  allocations: 'Affectations',
};
const OBJECT_LABELS: Record<string, string> = { progress: 'Avancement', stockItem: 'Article stocké', runs: 'Ordres de fabrication', fileCheck: 'Vérification de la pièce' };

/** labelled scalar keys of a record, "Label : valeur". */
function scalars(r: Row): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(r)) {
    if (v === null || v === undefined || typeof v === 'object' || DROP.has(k) || DROP_RE.test(k)) continue;
    const l = labelOf(k);
    if (l) out.push(`${l} : ${valueOf(k, v)}`);
  }
  return out;
}

/** The text of one record: title, link, labelled fields, then its lists (lines, payments, lots…). */
function detailText(deps: ToolDeps, kind: Kind, r: Row): string {
  const id = idOf(kind, r);
  const parts = [kind.title(r), `Identifiant : ${id}`, `Lien : ${webBase(deps)}${kind.path(id)}`, ...scalars(r)];
  for (const [k, v] of Object.entries(r)) {
    if (DROP.has(k) || DROP_RE.test(k) || v === null || typeof v !== 'object') continue;
    if (Array.isArray(v)) {
      const items = v.filter((x): x is Row => typeof x === 'object' && x !== null);
      if (items.length === 0) continue;
      parts.push(`${ARRAY_LABELS[k] ?? k} :`);
      for (const it of items.slice(0, 100)) {
        const head = ['displayNumber', 'description', 'name', 'itemName', 'text'].find((h) => typeof it[h] === 'string' && it[h]);
        const rest = scalars(Object.fromEntries(Object.entries(it).filter(([h]) => h !== head)));
        parts.push(`  - ${head ? `${field(it[head])} ; ` : ''}${rest.join(' ; ')}`);
      }
    } else if (OBJECT_LABELS[k]) {
      const sc = scalars(v as Row);
      if (sc.length > 0) parts.push(`${OBJECT_LABELS[k]} : ${sc.join(' ; ')}`);
    }
  }
  return parts.join('\n');
}

function detailOut(deps: ToolDeps, kind: Kind, r: Row): ToolOut {
  const id = idOf(kind, r);
  return {
    text: detailText(deps, kind, r),
    structured: { type: kind.key, id, libelle: kind.title(r), url: `${webBase(deps)}${kind.path(id)}`, fiche: clean(r) },
    rows: 1,
  };
}

// ---- running the ops -----------------------------------------------------------------------------

const notFound = () => new ApiError(404, 'not_found');
const badInput = () => new ApiError(400, 'invalid_input');

async function getOne(call: OpCall, kind: Kind, id: string): Promise<Row> {
  if (!kind.get || !kind.getArg) throw badInput();
  const r = (await call(kind.get, { [kind.getArg]: id })) as Row | null;
  if (!r) throw notFound();
  return r;
}

interface ListArgs extends Paging {
  texte?: string | undefined;
  champ?: string | undefined;
  filtres?: string[] | undefined;
  tri?: { champ: string; ordre: 'asc' | 'desc' } | undefined;
  extra?: Row;
}

/** One page of a type's list op (its own enum search field, filters, sort). */
async function listPage(call: OpCall, kind: Kind, a: ListArgs): Promise<Page> {
  if (!kind.list) throw badInput();
  if (kind.plainList) {
    if (a.filtres?.length || a.tri) throw badInput();
    const all = (await call(kind.list, {})) as Row[];
    const needle = a.texte?.toLocaleLowerCase('fr');
    const hits = needle ? all.filter((r) => String(r.name ?? '').toLocaleLowerCase('fr').includes(needle)) : all;
    return { rows: hits.slice((a.page - 1) * a.lignes, a.page * a.lignes), total: hits.length };
  }
  let search: { field: string; text: string } | null = null;
  if (a.texte) {
    const fields = kind.search ?? [];
    const f = a.champ ?? (kind.numberField && PRINTED.test(a.texte) ? kind.numberField : fields[0]);
    if (!f || !fields.includes(f)) throw badInput();
    search = { field: f, text: a.texte };
  } else if (a.champ) throw badInput();
  const input: Row = {
    filters: a.filtres ?? [],
    search,
    offset: (a.page - 1) * a.lignes,
    limit: a.lignes,
    ...(a.tri ? { sort: { field: a.tri.champ, dir: a.tri.ordre } } : {}),
    ...(a.extra ?? {}),
  };
  const out = (await call(kind.list, input)) as Page;
  return { rows: out.rows, total: out.total };
}

/** A printed number as typed: FA-2026-0012, 2026-0012, 12 (never a name with a digit, e.g. "Client 1"). */
const PRINTED = /^[A-Za-z]{0,4}[-\s]?\d[\d\-/]*$/;

const isRefusal = (e: unknown): boolean => {
  const code = e instanceof ApiError ? e.code : mapDbError(e)?.code;
  // 0175: a construction-pack list while the pack is off is skipped like a missing right; so is a
  // module the company's plan does not include (0420)
  return code === 'forbidden_role' || code === 'not_member' || code === 'pack_off' || code === 'plan_module_locked';
};

/** What a list op accepts (filters, sort fields, search fields), read from its own input schema. */
function enumsOf(deps: ToolDeps, op: string): { filters: string[]; sorts: string[] } {
  try {
    const entry = deps.registry.get(op);
    if (!entry) return { filters: [], sorts: [] };
    const js = z.toJSONSchema(entry.op.input as z.ZodType, { io: 'input', unrepresentable: 'any' }) as {
      properties?: { filters?: { items?: { enum?: string[] } }; sort?: { properties?: { field?: { enum?: string[] } } } };
    };
    return { filters: js.properties?.filters?.items?.enum ?? [], sorts: js.properties?.sort?.properties?.field?.enum ?? [] };
  } catch {
    return { filters: [], sorts: [] };
  }
}

// ---- argument schemas ----------------------------------------------------------------------------

const pageArg = z.number().int().min(1).max(1000).default(1).describe('Page (1 = la première)');
const lignesArg = z.number().int().min(1).max(ROWS_MAX).default(ROWS_DEFAULT).describe(`Lignes par page (${ROWS_DEFAULT} par défaut, ${ROWS_MAX} au plus)`);
const texteArg = z.string().trim().min(1).max(100);
const filtresArg = z.array(z.string().min(1).max(40)).max(12).optional().describe('Filtres de la liste (voir la description de l’outil)');
const idArg = z.uuid().describe('Identifiant (uuid) trouvé avec rechercher ou lister');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const paging = (a: { page?: number | undefined; lignes?: number | undefined }): Paging => ({ page: a.page ?? 1, lignes: a.lignes ?? ROWS_DEFAULT });

// ---- the tools -----------------------------------------------------------------------------------

/** Anything that registers tools like McpServer does (the MCP server, or the voice chat's collector). */
export interface ToolRegistrar {
  registerTool(name: string, config: { title: string; description: string; inputSchema: never; annotations: typeof READ_ANNOTATIONS }, handler: never): unknown;
}

export function registerReadTools(server: ToolRegistrar, deps: ToolDeps): void {
  const tool = <S extends z.ZodType>(
    name: keyof typeof READ_TOOL_OPS,
    title: string,
    description: string,
    inputSchema: S,
    work: (args: z.output<S>, call: OpCall) => Promise<ToolOut>,
  ) => {
    server.registerTool(name, { title, description: withHint(name, description), inputSchema: inputSchema as never, annotations: READ_ANNOTATIONS }, (async (args: z.output<S>, ctx: { http?: { authInfo?: Parameters<typeof runReadTool>[1] } }) =>
      runReadTool(deps, ctx.http?.authInfo, name, READ_TOOL_OPS[name], args, (call) => work(args, deps.host ? hideAllStockValues(hideMfgCosts(call)) : hideMfgCosts(call)))) as never);
  };

  // mosaid_contexte -------------------------------------------------------------------------------
  tool(
    'mosaid_contexte',
    'Contexte Mosaid',
    "La société, l'état de son abonnement Mosaid et les droits de la personne connectée. À appeler en premier.",
    z.strictObject({}),
    async (_args, call) => {
      const company = (await call('me.company', {})) as { id: string; name: string; invoicingLive: boolean; pricesIncludeVat: boolean };
      const permissions = (await call('me.permissions', {})) as string[];
      const plan = (await call('plan.status', {})) as { state: string; access: string; daysLeft: number | null };
      const access = plan.access === 'full' ? 'complet' : plan.access === 'read_only' ? 'lecture seule' : 'bloqué';
      const text = [
        `Société : ${field(company.name)}`,
        `Accès Mosaid : ${access}${plan.daysLeft !== null ? ` (${plan.daysLeft} jour(s) d'essai restant(s))` : ''}`,
        `Prix saisis ${company.pricesIncludeVat ? 'TTC' : 'HT'} ; facturation ${company.invoicingLive ? 'en service' : 'pas encore en service'}.`,
        `Droits de la personne connectée (via l'assistant) : ${permissions.length > 0 ? permissions.join(', ') : 'aucun'}.`,
      ].join('\n');
      return {
        text,
        structured: { societe: { id: company.id, nom: field(company.name) }, acces: plan.access, joursEssai: plan.daysLeft, droits: permissions },
        rows: null,
      };
    },
  );

  // rechercher ------------------------------------------------------------------------------------
  const searchHelp = LIST_TYPES.map((t) => `${t} (${(KINDS[t]!.search ?? []).join(', ')})`).join(' ; ');
  tool(
    'rechercher',
    'Rechercher',
    `Cherche des fiches d'un type par texte. Types et champs de recherche (le premier par défaut ; un texte avec un chiffre cherche le numéro) : ${searchHelp}. Chaque ligne donne le libellé, le numéro imprimé et l'identifiant.`,
    z.strictObject({
      type: z.enum(LIST_TYPES).describe('Type de fiche'),
      texte: texteArg.describe('Texte cherché'),
      champ: z.string().min(1).max(20).optional().describe('Champ de recherche (facultatif)'),
      page: pageArg,
      lignes: lignesArg,
    }),
    async (args, call) => {
      const kind = KINDS[args.type]!;
      const p = paging(args);
      const out = await listPage(call, kind, { ...p, texte: args.texte, champ: args.champ });
      return listOut(deps, kind, out, p, `pour « ${field(args.texte)} »`);
    },
  );

  // lister ----------------------------------------------------------------------------------------
  const listHelp = LIST_TYPES.map((t) => {
    const e = enumsOf(deps, KINDS[t]!.list!);
    return `${t} : filtres ${e.filters.join(', ') || 'aucun'} ; tri ${e.sorts.join(', ') || 'aucun'}`;
  }).join(' | ');
  tool(
    'lister',
    'Lister',
    `Liste les fiches d'un type avec les filtres et le tri de cette liste dans Mosaid. ${listHelp}.`,
    z.strictObject({
      type: z.enum(LIST_TYPES).describe('Type de fiche'),
      filtres: filtresArg,
      tri: z.strictObject({ champ: z.string().min(1).max(30), ordre: z.enum(['asc', 'desc']) }).optional().describe('Tri'),
      page: pageArg,
      lignes: lignesArg,
    }),
    async (args, call) => {
      const kind = KINDS[args.type]!;
      const p = paging(args);
      const out = await listPage(call, kind, { ...p, filtres: args.filtres, tri: args.tri });
      return listOut(deps, kind, out, p, args.filtres?.length ? `(filtres : ${args.filtres.join(', ')})` : '');
    },
  );

  // consulter -------------------------------------------------------------------------------------
  tool(
    'consulter',
    'Consulter une fiche',
    `Une fiche complète (lignes, paiements, lots…) par son type et son identifiant. Types : ${GET_TYPES.join(', ')}.`,
    z.strictObject({ type: z.enum(GET_TYPES).describe('Type de fiche'), id: idArg }),
    async (args, call) => {
      const kind = KINDS[args.type]!;
      return detailOut(deps, kind, await getOne(call, kind, args.id));
    },
  );

  // totaux ----------------------------------------------------------------------------------------
  const AGG = {
    devis: 'quotes.aggregate',
    commandes: 'orders.aggregate',
    factures: 'invoices.aggregate',
    bons_de_commande: 'purchase_orders.aggregate',
    chantiers: 'chantiers.aggregate',
    indicateurs_achats: 'purchase_orders.kpis',
  } as const;
  const PAR = { statut: 'status', client: 'customer', fournisseur: 'supplier', mois: 'month', annee: 'year', article: 'item', ville: 'city', mode: 'site_mode' } as const;
  tool(
    'totaux',
    'Totaux',
    "Totaux regroupés (nombre, HT, TVA, TTC) : devis, commandes, factures, bons_de_commande (par statut, client / fournisseur, mois, année, article), chantiers (par ville, statut, mode) ; indicateurs_achats. Dates du / au en AAAA-MM-JJ.",
    z.strictObject({
      type: z.enum(Object.keys(AGG) as [keyof typeof AGG, ...(keyof typeof AGG)[]]).describe('Quoi totaliser'),
      par: z.enum(Object.keys(PAR) as [keyof typeof PAR, ...(keyof typeof PAR)[]]).optional().describe('Regroupement (statut par défaut)'),
      du: isoDate.optional().describe('Date de début AAAA-MM-JJ'),
      au: isoDate.optional().describe('Date de fin AAAA-MM-JJ'),
      filtres: filtresArg,
      page: pageArg,
      lignes: lignesArg,
    }),
    async (args, call) => {
      const op = AGG[args.type];
      const p = paging(args);
      const rows = PAR[args.par ?? 'statut'];
      if (args.type === 'indicateurs_achats') {
        const k = (await call(op, {})) as Row & { mine: Row };
        const text = [
          'Indicateurs achats :',
          `- Demandes de prix à envoyer : ${String(k.toSend)} (les miennes : ${String(k.mine.toSend)})`,
          `- Commandes en attente de réception : ${String(k.waiting)} (les miennes : ${String(k.mine.waiting)})`,
          `- Commandes en retard : ${String(k.late)} (les miennes : ${String(k.mine.late)})`,
          ...facts(money(k, 'avgOrderCentimes', '- Commande moyenne : ')),
          `- Acheté sur 7 jours : ${dh(k.bought7dCentimes as number)} (${String(k.sent7d)} commande(s) envoyée(s))`,
          ...(typeof k.leadDays === 'number' ? [`- Délai moyen de livraison : ${String(k.leadDays).replace('.', ',')} jour(s)`] : []),
        ].join('\n');
        return { text, structured: { type: args.type, indicateurs: clean(k) }, rows: null };
      }
      if (args.type === 'chantiers') {
        const out = (await call(op, { rows, filters: args.filtres ?? [] })) as { total: number; groups: Row[] };
        const groups = out.groups.slice((p.page - 1) * p.lignes, p.page * p.lignes);
        const more = out.groups.length > p.page * p.lignes;
        const text = [`${out.total} chantier(s), par ${args.par ?? 'statut'} :`, ...groups.map((g) => `- ${field(g.label) || word(g.key) || '(aucun)'} : ${String(g.count)}`)].join('\n');
        return { text, structured: { type: args.type, total: out.total, groupes: clean(groups) }, rows: groups.length, ...(more ? { nextPage: p.page + 1 } : {}) };
      }
      const input: Row = { rows, filters: args.filtres ?? [], ...(args.du ? { dateFrom: args.du } : {}), ...(args.au ? { dateTo: args.au } : {}) };
      const out = (await call(op, input)) as { cells: Row[]; truncated?: boolean; totals?: Row };
      const cells = out.cells.slice((p.page - 1) * p.lignes, p.page * p.lignes);
      const more = out.cells.length > p.page * p.lignes;
      const label = (c: Row) => (rows === 'status' ? word(c.rowKey) : field(c.rowLabel) || field(c.rowKey)) || '(aucun)';
      const cell = (c: Row) =>
        `- ${label(c)}${c.colKey !== undefined && c.colKey !== null ? ` / ${field(c.colLabel) || field(c.colKey)}` : ''} : ${facts(
          `${String(c.count)} document(s)`,
          money(c, 'htCentimes', 'HT '),
          money(c, 'ttcCentimes', 'TTC '),
        ).join(' ; ')}`;
      const tot = out.totals ? `\nTotal : ${facts(`${String(out.totals.count)} document(s)`, money(out.totals, 'htCentimes', 'HT '), money(out.totals, 'ttcCentimes', 'TTC ')).join(' ; ')}` : '';
      const text = `${args.type.replace(/_/g, ' ')} par ${args.par ?? 'statut'}${args.du || args.au ? ` (du ${date(args.du) || '…'} au ${date(args.au) || '…'})` : ''} :\n${cells.map(cell).join('\n') || '(aucune donnée)'}${tot}${out.truncated ? '\n(Liste tronquée par Mosaid.)' : ''}${more ? `\nSuite : page ${p.page + 1}.` : ''}`;
      return {
        text,
        structured: { type: args.type, par: args.par ?? 'statut', cellules: clean(cells), ...(out.totals ? { totaux: clean(out.totals) } : {}), ...(more ? { pageSuivante: p.page + 1 } : {}) },
        rows: cells.length,
        ...(more ? { nextPage: p.page + 1 } : {}),
      };
    },
  );

  // creances_clients / dettes_fournisseurs --------------------------------------------------------
  const aging = (name: 'creances_clients' | 'dettes_fournisseurs', op: string, title: string, what: string, path: string) =>
    tool(
      name,
      title,
      `${what} par tiers et par ancienneté (non échu, 1-30, 31-60, 61-90, plus de 90 jours). Date « au » facultative (AAAA-MM-JJ, aujourd'hui par défaut).`,
      z.strictObject({ au: isoDate.optional().describe('Date AAAA-MM-JJ'), page: pageArg, lignes: lignesArg }),
      async (args, call) => {
        const p = paging(args);
        const all = (await call(op, { asOf: args.au ?? null })) as Row[];
        const rows = all.slice((p.page - 1) * p.lignes, p.page * p.lignes);
        const more = all.length > p.page * p.lignes;
        const line = (r: Row) =>
          `- ${s(r, 'partnerName') || 'tiers non saisi'} — total dû ${dh(r.totalOpenCentimes as number)} (non échu ${dh(r.notDueCentimes as number)} ; 1-30 j ${dh(r.d1To30Centimes as number)} ; 31-60 j ${dh(r.d31To60Centimes as number)} ; 61-90 j ${dh(r.d61To90Centimes as number)} ; +90 j ${dh(r.d90PlusCentimes as number)})${(r.pendingInstrumentsCentimes as number) ? ` ; effets en cours ${dh(r.pendingInstrumentsCentimes as number)}` : ''} (id : ${String(r.partnerId)})`;
        const total = all.reduce((n, r) => n + (r.totalOpenCentimes as number), 0);
        const text =
          all.length === 0
            ? `${title} : rien à signaler${args.au ? ` au ${date(args.au)}` : ''}.`
            : `${title}${args.au ? ` au ${date(args.au)}` : ''} : ${all.length} tiers, total ${dh(total)} (page ${p.page}) :\n${rows.map(line).join('\n')}${more ? `\nSuite : page ${p.page + 1}.` : ''}`;
        const base = webBase(deps);
        return {
          text,
          structured: {
            total: all.length,
            totalCentimes: total,
            page: p.page,
            ...(more ? { pageSuivante: p.page + 1 } : {}),
            resultats: rows.map((r) => ({ id: String(r.partnerId), libelle: s(r, 'partnerName'), url: `${base}${path}${String(r.partnerId)}`, ...(clean(r) as Row) })),
          },
          rows: rows.length,
          ...(more ? { nextPage: p.page + 1 } : {}),
        };
      },
    );
  aging('creances_clients', 'receivables.aging', 'Créances clients', 'Ce que les clients doivent', '/a/ventes/clients/');
  aging('dettes_fournisseurs', 'payables.aging', 'Dettes fournisseurs', 'Ce que la société doit aux fournisseurs', '/a/achats/fournisseurs/');

  // compta_tableau_de_bord ------------------------------------------------------------------------
  tool(
    'compta_tableau_de_bord',
    'Tableau de bord comptable',
    "Les cartes de l'accueil Comptabilité : factures clients brouillon / impayées / en retard, factures fournisseur à valider / impayées / en retard, trésorerie. Une partie que votre rôle ne voit pas est absente.",
    z.strictObject({}),
    async (_args, call) => {
      const d = (await call('accounting.dashboard', {})) as { sales: Record<string, Row> | null; bills: Record<string, Row | null> | null; cash: Row | null };
      const cs = (x: Row | null | undefined, l: string) => (x ? `- ${l} : ${String(x.count)} (${dh(x.centimes as number)})` : null);
      const lines: string[] = ['Tableau de bord comptable :'];
      if (d.sales) lines.push('Ventes', ...facts(cs(d.sales.draft, 'Factures brouillon'), cs(d.sales.unpaid, 'Factures impayées'), cs(d.sales.overdue, 'Factures en retard')));
      if (d.bills) lines.push('Achats', ...facts(cs(d.bills.toValidate, 'Factures fournisseur à valider'), cs(d.bills.unpaid, 'Factures fournisseur impayées'), cs(d.bills.overdue, 'Factures fournisseur en retard')));
      if (d.cash) {
        lines.push('Trésorerie', ...facts(money(d.cash, 'cashCentimes', '- Caisses : '), money(d.cash, 'bankCentimes', '- Banque : '), when(d.cash, 'bankAsOf', '- Solde banque au ')));
        for (const a of (d.cash.bankAccounts ?? []) as Row[]) {
          const closing = money(a, 'closingCentimes', '') ?? 'Aucun relevé équilibré';
          lines.push('- ' + String(a.name) + ' · ' + closing + (when(a, 'asOf', ' au ') ?? ''));
        }
      }
      if (lines.length === 1) lines.push('Rien de visible pour votre rôle.');
      return { text: lines.join('\n'), structured: clean(d) as Row, rows: null };
    },
  );

  // tva_resume ------------------------------------------------------------------------------------
  tool(
    'tva_resume',
    'Résumé TVA',
    'La TVA du mois (collectée et déductible, par source et par taux) et la TVA réglée. Mois courant par défaut.',
    z.strictObject({ annee: z.number().int().min(2000).max(2100).optional().describe('Année'), mois: z.number().int().min(1).max(12).optional().describe('Mois (1-12)') }),
    async (args, call) => {
      const now = deps.now();
      const year = args.annee ?? now.getUTCFullYear();
      const month = args.mois ?? now.getUTCMonth() + 1;
      const v = (await call('vat.summary', { year, month })) as { lines: Row[]; settled: Row[] };
      const head = `TVA de ${String(month).padStart(2, '0')}/${year} :`;
      const text = [
        head,
        ...(v.lines.length === 0 ? ['(aucune opération)'] : v.lines.map((l) => `- ${word(l.side)} — ${word(l.source)} — ${l.vatRateBp === null ? 'taux non précisé' : `taux ${pct(l.vatRateBp as number)}`} : base HT ${dh(l.baseHtCentimes as number)}, TVA ${dh(l.vatCentimes as number)}`)),
        ...(v.settled.length > 0 ? ['TVA réglée :', ...v.settled.map((x) => `- ${word(x.side)} : ${dh(x.vatCentimes as number)}`)] : []),
      ].join('\n');
      return { text, structured: { annee: year, mois: month, lignes: clean(v.lines), reglee: clean(v.settled) }, rows: v.lines.length };
    },
  );

  // caisses ---------------------------------------------------------------------------------------
  tool(
    'caisses',
    'Caisses',
    'Les caisses de la société et leur solde.',
    z.strictObject({}),
    async (_args, call) => {
      const rows = (await call('cash.registers', {})) as Row[];
      const text =
        rows.length === 0
          ? 'Aucune caisse.'
          : `${rows.length} caisse(s) :\n${rows.map((r) => `- ${s(r, 'name')} : ${dh(r.balanceCentimes as number)}${r.active === false ? ' (archivée)' : ''} (id : ${String(r.id)})`).join('\n')}`;
      return { text, structured: { caisses: rows.map((r) => ({ libelle: s(r, 'name'), ...(clean(r) as Row) })) }, rows: rows.length };
    },
  );

  // paiements -------------------------------------------------------------------------------------
  tool(
    'paiements',
    'Paiements',
    "Paiements reçus des clients (sens = clients) ou faits aux fournisseurs (sens = fournisseurs) : la liste (recherche par tiers ou numéro, filtres recorded, deposited, cleared, bounced, cancelled, cash, cheque, transfer, lcn) ou un paiement par son identifiant.",
    z.strictObject({
      sens: z.enum(['clients', 'fournisseurs']).default('clients').describe('clients ou fournisseurs'),
      id: idArg.optional(),
      texte: texteArg.optional().describe('Nom du tiers ou numéro'),
      filtres: filtresArg,
      page: pageArg,
      lignes: lignesArg,
    }),
    async (args, call) => {
      const kind = KINDS[args.sens === 'fournisseurs' ? 'paiements_fournisseurs' : 'paiements_clients']!;
      if (args.id) return detailOut(deps, kind, await getOne(call, kind, args.id));
      const p = paging(args);
      return listOut(deps, kind, await listPage(call, kind, { ...p, texte: args.texte, filtres: args.filtres }), p, args.texte ? `pour « ${field(args.texte)} »` : '');
    },
  );

  // stock -----------------------------------------------------------------------------------------
  const onHand = K({
    key: 'stock_disponible',
    noun: 'ligne(s) de stock',
    list: 'stock.on_hand',
    search: ['item', 'location', 'batch'],
    idKey: 'itemId',
    path: (id) => `/a/inventaire/produits/${id}`,
    title: (r) => `${s(r, 'itemCode')} — ${s(r, 'itemName')} @ ${s(r, 'locationName')}`,
    facts: (r) => facts(`${qty(r.qtyBase as string)} ${s(r, 'unitCode')}`, r.batchNumber ? `lot ${s(r, 'batchNumber')}` : null, when(r, 'expiryDate', 'péremption ')),
  });
  const moves = K({
    key: 'mouvements',
    noun: 'mouvement(s) de stock',
    list: 'stock.moves',
    search: ['item', 'location', 'batch', 'reason'],
    idKey: 'id',
    path: (_id) => '/a/inventaire/historique',
    title: (r) => `${word(r.type)} — ${s(r, 'itemCode')} ${s(r, 'itemName')}`,
    facts: (r) => facts(when(r, 'occurredAt'), `${qty(r.qtyBase as string)} ${s(r, 'unitCode')}`, s(r, 'locationName'), money(r, 'valueCentimes', 'valeur '), s(r, 'reason')),
  });
  const transfers = K({
    key: 'transferts',
    noun: 'transfert(s)',
    list: 'transfers.list',
    search: ['item', 'location'],
    idKey: 'id',
    path: (id) => `/a/inventaire/interne/${id}`,
    title: (r) =>
      typeof r.lineCount === 'number' && r.lineCount > 1
        ? `Transfert (${r.lineCount} articles)`
        : `Transfert ${s(r, 'itemCode')} ${s(r, 'itemName')}`,
    facts: (r) =>
      facts(
        when(r, 'occurredAt'),
        r.qtyBase != null ? `${qty(r.qtyBase as string)} ${s(r, 'unitCode')}` : '',
        `${s(r, 'fromLocationName')} → ${s(r, 'toLocationName')}`,
        s(r, 'reason'),
      ),
  });
  const reorder = K({
    key: 'a_commander',
    noun: 'article(s) sous le minimum',
    idKey: 'itemId',
    path: (id) => `/a/inventaire/produits/${id}`,
    title: (r) => `${s(r, 'code')} — ${s(r, 'name')}`,
    facts: (r) => facts(`stock ${qty(r.qtyBase as string)} ${s(r, 'unitCode')}`, `minimum ${qty(r.minQtyBase as string)}`),
  });
  const history = K({
    key: 'historique_achats',
    noun: "ligne(s) d'achat",
    idKey: 'id',
    path: (id) => `/a/achats/bons/${id}`,
    title: (r) => `Bon de commande ${printed(r, yearNumber(r.year as number, r.number as number))} — ${s(r, 'supplierName')}`,
    facts: (r) => facts(when(r, 'date'), `quantité ${qty(r.qty as string)}`, money(r, 'unitPriceHtCentimes', 'PU HT '), money(r, 'lineTotalCentimes', 'total ')),
  });
  tool(
    'stock',
    'Stock',
    "Le stock : vue = disponible (par article et emplacement), articles (quantités, valeur si votre rôle la voit), a_commander (sous le minimum), mouvements, transferts, historique_achats (les derniers achats d'un article : donner « article »). « texte » cherche l'article.",
    z.strictObject({
      vue: z.enum(['disponible', 'articles', 'a_commander', 'mouvements', 'transferts', 'historique_achats']).default('disponible'),
      texte: texteArg.optional().describe("Nom ou code de l'article"),
      article: idArg.optional().describe("Identifiant de l'article (historique_achats)"),
      filtres: filtresArg,
      page: pageArg,
      lignes: lignesArg,
    }),
    async (args, call) => {
      const p = paging(args);
      const what = args.texte ? `pour « ${field(args.texte)} »` : '';
      switch (args.vue) {
        case 'articles':
          return listOut(deps, KINDS.articles!, await listPage(call, KINDS.articles!, { ...p, texte: args.texte, filtres: args.filtres }), p, what);
        case 'mouvements': {
          const page = await listPage(call, moves, { ...p, texte: args.texte, filtres: args.filtres });
          return listOut(deps, moves, { ...page, rows: page.rows.map(hideRunValue) }, p, what);
        }
        case 'transferts':
          return listOut(deps, transfers, await listPage(call, transfers, { ...p, texte: args.texte, filtres: args.filtres }), p, what);
        case 'a_commander': {
          const all = (await call('stock.reorder', {})) as Row[];
          return listOut(deps, reorder, { rows: all.slice((p.page - 1) * p.lignes, p.page * p.lignes), total: all.length }, p, '');
        }
        case 'historique_achats': {
          if (!args.article) throw badInput();
          const rows = ((await call('items.purchase_history', { itemId: args.article, limit: 20 })) as Row[]).map((r) => ({ ...r, id: r.purchaseOrderId }));
          return listOut(deps, history, { rows: rows.slice((p.page - 1) * p.lignes, p.page * p.lignes), total: rows.length }, p, '');
        }
        default:
          return listOut(deps, onHand, await listPage(call, onHand, { ...p, texte: args.texte, filtres: args.filtres }), p, what);
      }
    },
  );

  // chantiers -------------------------------------------------------------------------------------
  tool(
    'chantiers',
    'Chantiers',
    "Les chantiers que la personne voit (un chef de chantier : seulement les siens) : vue = liste (recherche par nom ou ville ; filtres active, archived, mine), fiche (avec lots, avancement et équipe : donner « id »), demandes (demandes de matériel ; « id » = un chantier, facultatif).",
    z.strictObject({
      vue: z.enum(['liste', 'fiche', 'demandes']).optional().describe('liste, fiche ou demandes'),
      id: idArg.optional().describe('Identifiant du chantier'),
      texte: texteArg.optional(),
      filtres: filtresArg,
      page: pageArg,
      lignes: lignesArg,
    }),
    async (args, call) => {
      const p = paging(args);
      const vue = args.vue ?? (args.id ? 'fiche' : 'liste');
      if (vue === 'fiche') {
        if (!args.id) throw badInput();
        return detailOut(deps, KINDS.chantiers!, await getOne(call, KINDS.chantiers!, args.id));
      }
      if (vue === 'demandes') {
        const kind = KINDS.demandes_chantier!;
        return listOut(deps, kind, await listPage(call, kind, { ...p, texte: args.texte, filtres: args.filtres, extra: args.id ? { projectId: args.id } : {} }), p, '');
      }
      return listOut(deps, KINDS.chantiers!, await listPage(call, KINDS.chantiers!, { ...p, texte: args.texte, filtres: args.filtres }), p, args.texte ? `pour « ${field(args.texte)} »` : '');
    },
  );

  // production ------------------------------------------------------------------------------------
  tool(
    'production',
    'Production',
    'Les ordres de fabrication : la liste (recherche par produit ou numéro ; filtres open, closed, cancelled, abnormal, needs_check) ou un ordre par son identifiant (étapes, temps, consommations ; jamais de main-d’œuvre ni de salaire).',
    z.strictObject({ id: idArg.optional(), texte: texteArg.optional(), filtres: filtresArg, page: pageArg, lignes: lignesArg }),
    async (args, call) => {
      const kind = KINDS.ordres_fabrication!;
      if (args.id) return detailOut(deps, kind, await getOne(call, kind, args.id));
      const p = paging(args);
      return listOut(deps, kind, await listPage(call, kind, { ...p, texte: args.texte, filtres: args.filtres }), p, args.texte ? `pour « ${field(args.texte)} »` : '');
    },
  );

  // projets ---------------------------------------------------------------------------------------
  tool(
    'projets',
    'Projets',
    "Les projets : vue = liste (recherche par nom ou client ; filtres open, draft, accepted, closed, cancelled, mine), fiche (donner « id »), compteurs (par statut et santé).",
    z.strictObject({
      vue: z.enum(['liste', 'fiche', 'compteurs']).optional(),
      id: idArg.optional().describe('Identifiant du projet'),
      texte: texteArg.optional(),
      filtres: filtresArg,
      page: pageArg,
      lignes: lignesArg,
    }),
    async (args, call) => {
      const kind = KINDS.projets!;
      const p = paging(args);
      const vue = args.vue ?? (args.id ? 'fiche' : 'liste');
      if (vue === 'fiche') {
        if (!args.id) throw badInput();
        return detailOut(deps, kind, await getOne(call, kind, args.id));
      }
      if (vue === 'compteurs') {
        const a = (await call('projects.aggregate', {})) as { byStatus: Row[]; byHealth: Row[] };
        const text = [
          'Projets par statut :',
          ...a.byStatus.map((x) => `- ${word(x.status)} : ${String(x.count)}`),
          'Projets par santé :',
          ...a.byHealth.map((x) => `- ${x.health ? word(x.health) : 'non renseignée'} : ${String(x.count)}`),
        ].join('\n');
        return { text, structured: clean(a) as Row, rows: null };
      }
      return listOut(deps, kind, await listPage(call, kind, { ...p, texte: args.texte, filtres: args.filtres }), p, args.texte ? `pour « ${field(args.texte)} »` : '');
    },
  );

  // marches ---------------------------------------------------------------------------------------
  tool(
    'marches',
    'Marchés publics',
    "Appels d'offres et cautions : vue = appels_offres (recherche par référence, objet ou acheteur ; filtres open, repere, etude, preparation, depose, gagne, perdu, annule, mine, due_week), fiche (un appel d'offres : « id »), compteurs (par étape, argent bloqué en banque), cautions (filtres to_set_up, active, to_release, released, called), caution (une caution : « id »).",
    z.strictObject({
      vue: z.enum(['appels_offres', 'fiche', 'compteurs', 'cautions', 'caution']).default('appels_offres'),
      id: idArg.optional(),
      texte: texteArg.optional(),
      filtres: filtresArg,
      page: pageArg,
      lignes: lignesArg,
    }),
    async (args, call) => {
      const p = paging(args);
      const what = args.texte ? `pour « ${field(args.texte)} »` : '';
      switch (args.vue) {
        case 'fiche':
          if (!args.id) throw badInput();
          return detailOut(deps, KINDS.appels_offres!, await getOne(call, KINDS.appels_offres!, args.id));
        case 'caution':
          if (!args.id) throw badInput();
          return detailOut(deps, KINDS.cautions!, await getOne(call, KINDS.cautions!, args.id));
        case 'cautions':
          return listOut(deps, KINDS.cautions!, await listPage(call, KINDS.cautions!, { ...p, texte: args.texte, filtres: args.filtres }), p, what);
        case 'compteurs': {
          const a = (await call('tenders.aggregate', {})) as Row & { byStage: Row[] };
          const text = [
            "Appels d'offres par étape :",
            ...a.byStage.map((x) => `- ${word(x.stage)} : ${String(x.count)} (estimation ${dh(x.estimateCentimes as number)})`),
            `Argent bloqué en banque : ${dh(a.blockedCentimes as number)} (${String(a.blockedCount)} caution(s)) ; à constituer : ${dh(a.toSetUpCentimes as number)}`,
          ].join('\n');
          return { text, structured: clean(a) as Row, rows: null };
        }
        default:
          return listOut(deps, KINDS.appels_offres!, await listPage(call, KINDS.appels_offres!, { ...p, texte: args.texte, filtres: args.filtres }), p, what);
      }
    },
  );

  // search / fetch (OpenAI deep research shapes) ------------------------------------------------
  tool(
    'search',
    'Recherche (ChatGPT)',
    "Recherche dans les fiches Mosaid que la personne voit (clients, fournisseurs, articles, produits, devis, commandes, factures, factures fournisseur, bons de commande, livraisons, réceptions, chantiers, titres de documents). Renvoie {results:[{id,title,url}]} ; ouvrir un résultat avec fetch.",
    z.strictObject({ query: texteArg.describe('Texte cherché') }),
    async (args, call) => {
      const results: { id: string; title: string; url: string }[] = [];
      for (const t of LIST_TYPES) {
        const kind = KINDS[t]!;
        let page: Page;
        try {
          page = await listPage(call, kind, { page: 1, lignes: SEARCH_ROWS, texte: args.query });
        } catch (e) {
          if (isRefusal(e)) continue;
          throw e;
        }
        for (const r of page.rows) {
          const id = idOf(kind, r);
          results.push({ id: `${t}:${id}`, title: kind.title(r), url: `${webBase(deps)}${kind.path(id)}` });
        }
      }
      const out = { results };
      return { text: JSON.stringify(out), structured: out, rows: results.length };
    },
  );

  tool(
    'fetch',
    'Ouvrir (ChatGPT)',
    'Ouvre une fiche trouvée avec search. id = « type:identifiant ». Renvoie {id,title,text,url,metadata}.',
    z.strictObject({ id: z.string().min(3).max(80).describe('Identifiant donné par search') }),
    async (args, call) => {
      const m = /^([a-z_]+):([0-9a-fA-F-]{36})$/.exec(args.id);
      const type = m?.[1];
      if (!m || !type || !(GET_TYPES as readonly string[]).includes(type)) throw badInput();
      const kind = KINDS[type]!;
      const r = await getOne(call, kind, m[2]!);
      const id = idOf(kind, r);
      let text = detailText(deps, kind, r);
      if (text.length > FETCH_TEXT_MAX) text = `${text.slice(0, FETCH_TEXT_MAX - 1)}…`;
      const doc = { id: `${type}:${id}`, title: kind.title(r), text, url: `${webBase(deps)}${kind.path(id)}`, metadata: { type, source: 'Mosaid' } };
      return { text: JSON.stringify(doc), structured: doc, rows: 1 };
    },
  );
}
