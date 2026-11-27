// Global search (web connection audit S2): jump to a record by its number or its name. There is no server-wide search
// op, so each source asks ONE existing list op (the list's own `search`, a few rows) and the dialog merges the answers.
// A source is asked only when the person may open its screen (the registry's rights, never a role name); the server
// checks again, and a source whose answer fails (no right, network) is just left out of the results.
// Quotes, orders and purchase orders are found by number (DV-2026-0211, 2026-211, 211: the server's own matching);
// invoices by the full printed number (FA-2026-0001: the list matches it exactly); customers and suppliers by name,
// phone, ICE or city, products by name, reference or barcode (one ask each, W3-C), projects and tenders by name /
// reference. Nothing is written here.
import {
  customersList,
  driveDocumentsList,
  invoicesList,
  opportunitiesList,
  ordersList,
  projectsList,
  purchaseOrdersList,
  quotesList,
  stockItems,
  suppliersList,
  tendersList,
} from '@erp/contract';
import type { ApiClient } from '../api/client';
import type { RecordKind } from '../apps/record-links';

export const SEARCH_MIN = 2;
/** Rows asked per source and per field (the dialog shows what the sources answered, at most this many each). */
export const SEARCH_LIMIT = 5;

export interface Hit {
  id: string;
  /** The line: a number or a name. */
  title: string;
  /** Next to it: the customer, the city, the code. */
  detail: string | null;
}

export interface SearchSource {
  id: string;
  /** The record type: its label and where it opens come from the central maps (record-links.ts, views chatter.recordTypes). */
  type: RecordKind;
  run(client: Pick<ApiClient, 'callOp'>, text: string): Promise<Hit[]>;
}

const common = { filters: [], groupBy: null, offset: 0, limit: SEARCH_LIMIT, groupKey: null };
const byDate = { field: 'date', dir: 'desc' } as const;

/** Rows of several asks for the same source, the first ask's rows first, each record once. */
export function mergeHits(lists: readonly (readonly Hit[])[]): Hit[] {
  const seen = new Set<string>();
  const out: Hit[] = [];
  for (const list of lists) {
    for (const h of list) {
      if (seen.has(h.id)) continue;
      seen.add(h.id);
      out.push(h);
    }
  }
  return out;
}

/** What the person typed, trimmed and cut to what the lists accept (1-100 characters); null = too short to ask. */
export function searchText(raw: string): string | null {
  const t = raw.trim().slice(0, 100).trim();
  return t.length >= SEARCH_MIN ? t : null;
}

export const SOURCES: readonly SearchSource[] = [
  {
    id: 'customers',
    type: 'customer',
    run: async (c, text) => {
      const page = await c.callOp(customersList, { ...common, search: { field: 'all', text }, sort: { field: 'name', dir: 'asc' } });
      return page.rows.map((r) => ({ id: r.id, title: r.name, detail: r.city }));
    },
  },
  {
    id: 'suppliers',
    type: 'supplier',
    run: async (c, text) => {
      const page = await c.callOp(suppliersList, { ...common, search: { field: 'all', text }, sort: { field: 'name', dir: 'asc' } });
      return page.rows.map((r) => ({ id: r.id, title: r.name, detail: r.city }));
    },
  },
  {
    id: 'quotes',
    type: 'quote',
    run: async (c, text) => {
      const page = await c.callOp(quotesList, { ...common, search: { field: 'number', text }, sort: byDate });
      return page.rows.map((r) => ({ id: r.id, title: r.displayNumber ?? '', detail: r.customerName }));
    },
  },
  {
    id: 'orders',
    type: 'sales_order',
    run: async (c, text) => {
      const page = await c.callOp(ordersList, { ...common, search: { field: 'number', text }, sort: byDate });
      return page.rows.map((r) => ({ id: r.id, title: r.displayNumber, detail: r.customerName }));
    },
  },
  {
    id: 'invoices',
    type: 'invoice',
    run: async (c, text) => {
      const page = await c.callOp(invoicesList, { ...common, search: { field: 'number', text }, sort: byDate });
      return page.rows.map((r) => ({ id: r.id, title: r.displayNumber ?? r.openingRef ?? '', detail: r.customerName }));
    },
  },
  {
    id: 'purchase_orders',
    type: 'purchase_order',
    run: async (c, text) => {
      const page = await c.callOp(purchaseOrdersList, { ...common, search: { field: 'number', text }, sort: byDate });
      return page.rows.map((r) => ({ id: r.id, title: r.displayNumber ?? '', detail: r.supplierName }));
    },
  },
  {
    id: 'items',
    type: 'item',
    run: async (c, text) => {
      // GA-11: ONE ask, the server's 'all' (name, internal reference or barcode), not one per field
      const page = await c.callOp(stockItems, { ...common, search: { field: 'all', text }, sort: { field: 'name', dir: 'asc' } });
      return page.rows.map((r) => ({ id: r.id, title: r.name, detail: r.code }));
    },
  },
  {
    id: 'opportunities',
    type: 'opportunity',
    run: async (c, text) => {
      const page = await c.callOp(opportunitiesList, {
        ...common, tagId: null, stageId: null, search: { field: 'name', text }, sort: { field: 'name', dir: 'asc' },
      });
      return page.rows.map((r) => ({ id: r.id, title: r.name, detail: r.customerName }));
    },
  },
  {
    id: 'documents',
    type: 'document',
    run: async (c, text) => {
      const page = await c.callOp(driveDocumentsList, {
        ...common, folderId: null, tagIds: [], linked: null, docType: null, anyVaultType: false,
        search: { field: 'name', text }, sort: { field: 'name', dir: 'asc' },
      });
      return page.rows.map((r) => ({ id: r.id, title: r.name, detail: null }));
    },
  },
  {
    id: 'projects',
    type: 'project',
    run: async (c, text) => {
      const page = await c.callOp(projectsList, { ...common, tagId: null, search: { field: 'name', text }, sort: { field: 'name', dir: 'asc' } });
      return page.rows.map((r) => ({ id: r.id, title: r.name, detail: r.customerName }));
    },
  },
  {
    id: 'tenders',
    type: 'tender',
    run: async (c, text) => {
      const ask = (field: 'reference' | 'object') => c.callOp(tendersList, { ...common, search: { field, text }, sort: { field: 'reference', dir: 'asc' } });
      const [byRef, byObject] = await Promise.all([ask('reference'), ask('object')]);
      return mergeHits([byRef.rows, byObject.rows].map((rows) => rows.map((r) => ({ id: r.id, title: r.reference, detail: r.object }))));
    },
  },
];
