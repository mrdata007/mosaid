// me.permissions, me.company.
import { meCompany, mePermissions } from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp } from '../op-registry.js';

export const CORE_ENTRIES = [
  registerOp(mePermissions, {
    sql: `SELECT app.my_permissions() AS codes`,
    params: () => [],
    guard: 'member',
    map: (rows) => (rows[0]?.codes as string[] | undefined) ?? [],
  }),
  registerOp(meCompany, {
    sql: `SELECT c.id::text AS id, c.name, c.invoicing_live, app.company_prices_include_vat() AS prices_include_vat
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
      };
    },
  }),
];
