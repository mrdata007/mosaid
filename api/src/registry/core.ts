// me.permissions, me.company, company settings (0059), plan.status (0060).
import { companySetLockConfirmedOrders, meCompany, mePermissions, planStatus } from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp } from '../op-registry.js';
import { ok } from '../rows.js';

export const CORE_ENTRIES = [
  registerOp(mePermissions, {
    sql: `SELECT app.my_permissions() AS codes`,
    params: () => [],
    guard: 'member',
    map: (rows) => (rows[0]?.codes as string[] | undefined) ?? [],
  }),
  registerOp(meCompany, {
    sql: `SELECT c.id::text AS id, c.name, c.invoicing_live, c.lock_confirmed_orders, app.company_prices_include_vat() AS prices_include_vat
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
      };
    },
  }),
  registerOp(companySetLockConfirmedOrders, {
    sql: `SELECT app.set_company_lock_confirmed_orders($1) AS done`,
    params: (i) => [i.on],
    guard: { permission: 'company.edit' },
    map: ok,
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
