// me.permissions, me.company, company settings (0059), plan.status (0060).
import {
  companyLegalGet,
  companySetLegalDetails,
  companySetInvoiceNumberFormat,
  companySetInvoicingLive,
  companySetLockConfirmedOrders,
  meCompany,
  mePermissions,
  planStatus,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp } from '../op-registry.js';
import { jsonOf, ok } from '../rows.js';

export const CORE_ENTRIES = [
  registerOp(mePermissions, {
    sql: `SELECT app.my_permissions() AS codes`,
    params: () => [],
    guard: 'member',
    map: (rows) => (rows[0]?.codes as string[] | undefined) ?? [],
  }),
  registerOp(meCompany, {
    sql: `SELECT c.id::text AS id, c.name, c.invoicing_live, c.lock_confirmed_orders, app.company_prices_include_vat() AS prices_include_vat,
                 c.invoice_number_format, app.is_owner() AS is_owner
            FROM public.companies c
           WHERE c.id = app.current_company_id()`,
    params: () => [],
    guard: 'member',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'not_member');
      return {
        id: String(r.id),
        name: String(r.name),
        invoicingLive: r.invoicing_live === true,
        pricesIncludeVat: r.prices_include_vat === true,
        lockConfirmedOrders: r.lock_confirmed_orders === true,
        invoiceNumberFormat: String(r.invoice_number_format),
        isOwner: r.is_owner === true,
      };
    },
  }),
  registerOp(companySetLockConfirmedOrders, {
    sql: `SELECT app.set_company_lock_confirmed_orders($1) AS done`,
    params: (i) => [i.on],
    guard: { permission: 'company.edit' },
    map: ok,
  }),
  // Owner switches (0035 / 0036): the database refuses anyone but the owner (forbidden_role); the
  // contract asks a fresh PIN.
  registerOp(companySetInvoicingLive, {
    sql: `SELECT app.set_invoicing_live($1) AS done`,
    params: (i) => [i.on],
    guard: 'owner',
    map: ok,
  }),
  registerOp(companySetInvoiceNumberFormat, {
    sql: `SELECT app.set_invoice_number_format($1) AS done`,
    params: (i) => [i.format],
    guard: 'owner',
    map: ok,
  }),
  // 0106: the legal details (P-21). company.edit; the shapes are checked again in the database.
  registerOp(companyLegalGet, {
    sql: `SELECT app.company_legal_get() AS v`,
    params: () => [],
    guard: { permission: 'company.edit' },
    map: (rows) => rows[0]?.v as never,
  }),
  registerOp(companySetLegalDetails, {
    sql: `SELECT app.company_set_legal_details($1::jsonb) AS rev`,
    params: (i) => [jsonOf(i)],
    guard: { permission: 'company.edit' },
    map: (rows) => ({ legalRev: Number(rows[0]?.rev) }),
  }),
  // 0060: the caller's plan; dates for the owner only (the function returns null for others).
  registerOp(planStatus, {
    sql: `SELECT p.state, p.access, p.is_owner, p.trial_ends_on::text AS trial_ends_on, p.days_left FROM app.plan_status() p`,
    params: () => [],
    guard: 'member',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'not_member');
      return {
        state: r.state as 'trial' | 'active' | 'locked',
        access: r.access as 'full' | 'read_only' | 'blocked',
        daysLeft: r.days_left === null || r.days_left === undefined ? null : Number(r.days_left),
        trialEndsOn: r.trial_ends_on === null || r.trial_ends_on === undefined ? null : String(r.trial_ends_on),
        isOwner: r.is_owner === true,
      };
    },
  }),
];
