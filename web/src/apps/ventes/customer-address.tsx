import { customersList } from '@erp/contract';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import type { Option } from '../../views/form/types';

/**
 * The customer's row (customers.list searched by its name, the row with its id), or undefined while loading / not
 * found. The same query as the address block, so a screen drawing both asks once.
 */
export function useCustomerRow(customer: Option | null) {
  const q = useOp(
    customersList,
    {
      filters: [],
      groupBy: null,
      search: customer ? { field: 'name', text: customer.label } : null,
      sort: { field: 'name', dir: 'asc' },
      offset: 0,
      limit: 8,
      groupKey: null,
    },
    { enabled: customer !== null && customer.label !== '' },
  );
  return customer ? q.data?.rows.find((r) => r.id === customer.value) : undefined;
}

/** The customer's address block under the name (catalogue V-03: address lines, city, "ICE : …"). */
export function useCustomerBlock(customer: Option | null): string | null {
  const c = useCustomerRow(customer);
  if (!c) return null;
  const lines = [c.address, c.city, c.ice ? i18n.t('devisForm.iceLine', { ns: 'ventes', ice: c.ice }) : null].filter((x): x is string => Boolean(x));
  return lines.length ? lines.join('\n') : null;
}

export function CustomerAddress({ draft }: { draft: { customer: Option | null } }) {
  const address = useCustomerBlock(draft.customer);
  return address ? <p>{address.split('\n').map((line, i) => <bdi key={i}>{line}</bdi>)}</p> : null;
}
