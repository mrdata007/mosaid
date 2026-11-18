// Customers and the Checker's text checks (Plan 4b S1; database: 0024). Legal fields are a text
// layer checked by the Checker: every create / legal change opens a check in the database.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { GroupKey, Id, IdAnswer, listPage, listQuery, Name, Ok, PhotoPath, Timestamp } from './common.js';
import { ActivityState } from './sales.js';

/**
 * The photo column of a partner made without a picture (the column stays NOT NULL). One place for
 * both magic values: the Odoo importer's and the web's (verdict V4 §6). The web never shows it.
 */
export const PHOTO_PLACEHOLDER_ODOO = 'placeholder:odoo-import';
export const PHOTO_PLACEHOLDER_WEB = 'placeholder:web';

/** Legal / contact fields as the database takes them (0024 _partner_fields); the database checks the ICE. */
export const PartnerLegal = z.strictObject({
  legalName: z.string().trim().min(1).max(200).nullable().optional(),
  ice: z.string().trim().min(1).max(30).nullable().optional(),
  taxId: z.string().trim().min(1).max(60).nullable().optional(),
  address: z.string().trim().min(1).max(300).nullable().optional(),
  city: z.string().trim().min(1).max(100).nullable().optional(),
  phone: z.string().trim().min(1).max(40).nullable().optional(),
  isCompany: z.boolean().optional(),
  paymentTermsDays: z.number().int().min(0).max(3650).nullable().optional(),
});

export const CheckStatus = z.enum(['none', 'waiting', 'approved', 'rejected']);

export const Customer = z.strictObject({
  id: Id,
  name: z.string(),
  photoPath: z.string(),
  legalName: z.string().nullable(),
  ice: z.string().nullable(),
  taxId: z.string().nullable(),
  address: z.string().nullable(),
  city: z.string().nullable(),
  phone: z.string().nullable(),
  isCompany: z.boolean(),
  paymentTermsDays: z.number().int().nullable(),
  active: z.boolean(),
});

/**
 * A customers.list row: Customer plus its activity clock (0057, one call per page) and two counters.
 * salesCount = its sales orders that are not cancelled; invoiceCount = its posted invoices (kind
 * invoice: drafts, cancelled ones and credit notes not counted). Both null when the caller lacks
 * sales.view (the web hides the counter), never 0 for "not allowed".
 */
export const CustomerListRow = Customer.extend({
  activityState: ActivityState,
  salesCount: z.number().int().nullable(),
  invoiceCount: z.number().int().nullable(),
});

/**
 * partners.view. Filters: 'active' / 'archived' (OR-ed), 'companies' / 'individuals' (OR-ed), the two
 * pairs AND-ed. Search: name or city (contains, any case), ICE (exact). Groups: per city.
 * The Checker's status is not in the list (one check per row was too costly): checks.waiting.
 */
export const CustomersQuery = listQuery({
  filters: ['active', 'archived', 'companies', 'individuals'],
  groupBys: ['city'],
  searchFields: ['name', 'city', 'ice'],
  sortFields: ['name', 'city', 'created'],
  defaultSort: { field: 'name', dir: 'asc' },
}).extend(GroupKey);
export const customersList = defineOp({ name: 'customers.list', input: CustomersQuery, output: listPage(CustomerListRow) });

/**
 * partners.view. One customer (the list row) plus checkStatus = status of its latest text check
 * ('none' when it never had one; no note, no checker name). Null for an unknown id and for another
 * company's id (same answer).
 */
export const customersGet = defineOp({
  name: 'customers.get',
  input: z.strictObject({ customerId: Id }),
  output: CustomerListRow.extend({ checkStatus: CheckStatus }).nullable(),
});

/**
 * partners.edit. Opens a Checker check on the legal fields. Without photoPath the API stores
 * PHOTO_PLACEHOLDER_WEB (no picture field on the web: no photos of people by construction).
 */
export const customersCreate = defineOp({
  name: 'customers.create',
  input: z.strictObject({ name: Name, photoPath: PhotoPath.optional(), legal: PartnerLegal.default({}) }),
  output: IdAnswer,
});

/** partners.edit. A key absent = unchanged; a legal change opens a new check. */
export const customersUpdate = defineOp({
  name: 'customers.update',
  input: z.strictObject({
    customerId: Id,
    fields: PartnerLegal.extend({ name: Name.optional(), photoPath: PhotoPath.optional(), active: z.boolean().optional() }),
  }),
  output: Ok,
});

/** text.check. The Checker's to-do list, oldest first. */
export const checksWaiting = defineOp({
  name: 'checks.waiting',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({
      id: Id,
      /** 0075: 'supplier_invoice' = a vendor bill entered without a file (bills.request_check). */
      subjectType: z.enum(['company_legal', 'customer', 'supplier', 'invoice', 'supplier_invoice']),
      subjectId: Id,
      requestedAt: Timestamp,
      /** Who asked (0075: shown so a self-approval is visible). */
      requestedBy: Id,
      requestedByName: z.string().nullable(),
      /**
       * 0075, subjectType 'supplier_invoice' only: what the Checker approves, as it was when asked
       * (the Checker may not hold purchases.view). Null for the other subjects.
       */
      bill: z
        .strictObject({
          supplierName: z.string().nullable(),
          supplierRef: z.string().nullable(),
          invoiceDate: z.string().nullable(),
          totalCentimes: z.number().int().nullable(),
          vatCentimes: z.number().int().nullable(),
          fileAttached: z.boolean(),
          lines: z.array(
            z.strictObject({
              description: z.string().nullable(),
              qty: z.string().nullable(),
              unitPriceCentimes: z.number().int().nullable(),
              vatCentimes: z.number().int().nullable(),
              vatRateBp: z.number().int().nullable(),
              lineTotalCentimes: z.number().int().nullable(),
            }),
          ),
        })
        .nullable(),
    }),
  ),
});

/** text.check. Approve or reject one waiting check. */
export const checksDecide = defineOp({
  name: 'checks.decide',
  input: z.strictObject({ checkId: Id, approve: z.boolean(), note: z.string().trim().max(500).nullable().default(null) }),
  output: Ok,
});

export const PARTNERS_OPS = [customersList, customersGet, customersCreate, customersUpdate, checksWaiting, checksDecide] as const;
