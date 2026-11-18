// Customers and the Checker's text checks (Plan 4b S1; database: 0024). Legal fields are a text
// layer checked by the Checker: every create / legal change opens a check in the database.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { GroupKey, Id, IdAnswer, listPage, listQuery, Name, Ok, PhotoPath, Timestamp } from './common.js';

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
export const customersList = defineOp({ name: 'customers.list', input: CustomersQuery, output: listPage(Customer) });

/** partners.edit. Opens a Checker check on the legal fields. */
export const customersCreate = defineOp({
  name: 'customers.create',
  input: z.strictObject({ name: Name, photoPath: PhotoPath, legal: PartnerLegal.default({}) }),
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
      subjectType: z.enum(['company_legal', 'customer', 'supplier', 'invoice']),
      subjectId: Id,
      requestedAt: Timestamp,
    }),
  ),
});

/** text.check. Approve or reject one waiting check. */
export const checksDecide = defineOp({
  name: 'checks.decide',
  input: z.strictObject({ checkId: Id, approve: z.boolean(), note: z.string().trim().max(500).nullable().default(null) }),
  output: Ok,
});

export const PARTNERS_OPS = [customersList, customersCreate, customersUpdate, checksWaiting, checksDecide] as const;
