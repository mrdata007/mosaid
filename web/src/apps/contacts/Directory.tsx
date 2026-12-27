import type { customersList, suppliersList } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { PhoneIcon } from '../../views/icons';
import { ActivityClock } from '../../views/list/ActivityClock';
import type { RowOf } from '../../views/list/types';
import { toggleGroupBy } from '../../views/search/model';
import { StatusTabs } from '../../views/StatusTabs';
import { SupplierOrders } from '../achats/SupplierOrders';
import { CustomerBalance } from '../comptabilite/CustomerBalance';
import { grants } from '../permissions';
import { INVOICE_PATH, listWith, NEEDS, ORDER_PATH } from '../ventes/links';
import { formatPhone } from '../../i18n/format';

type Customer = RowOf<typeof customersList>;
type Supplier = RowOf<typeof suppliersList>;

export function DirectoryFilters() {
  const a = useAction();
  const { t } = useTranslation('contacts');
  const label = useLabel();
  const search = a.action.list!.search;
  const tabs = [
    { id: 'all', label: t('directory.all'), filters: [] },
    // the list is the customers' one, but «جهات الاتصال» is not a plural of people in Arabic
    ...search.filters.filter(f => !f.stub).map(f => ({ id: f.id, label: f.id === 'archived' && a.actionId === 'contacts' ? t('config.archivedFilter') : label(f.labelKey), filters: [f.id] })),
  ];
  return (
    <div className="o-directory-filters">
      <StatusTabs def={search} tabs={tabs} label={t('directory.filters')} />
      <button type="button" className="o-directory-city" aria-pressed={a.state.groupBy.includes('city')}
        onClick={() => a.setState({ ...a.state, ...toggleGroupBy(search, a.state, 'city'), page: 1 })}>
        {t('directory.byCity')}
      </button>
    </div>
  );
}

export function invoiceCaption(row: Pick<Customer, 'id' | 'name'>) {
  return { field: 'customerId', value: row.id, name: row.name };
}

/** Use the same document filters and access as the shortcuts on the customer record. */
function SalesLinks({ row }: { row: Customer }) {
  const granted = usePermissions();
  const location = useLocation();
  const from = location.pathname + location.search;
  const label = useLabel();
  if (!grants(granted, NEEDS.sales) || (row.salesCount === null && row.invoiceCount === null)) return null;
  return (
    <div className="o-directory-links">
      {row.salesCount !== null && (
        <Link state={{ from }} to={listWith(ORDER_PATH, 'customer', row.name)}>
          {label('ventes:clients.counters.sales')} <bdi dir="ltr">{row.salesCount}</bdi>
        </Link>
      )}
      {row.invoiceCount !== null && (
        <Link state={{ from, searchCaption: invoiceCaption(row) }} to={listWith(INVOICE_PATH, 'customerId', row.id) + '&f=posted'}>
          {label('ventes:clients.counters.invoices')} <bdi dir="ltr">{row.invoiceCount}</bdi>
        </Link>
      )}
    </div>
  );
}

export function PartnerCard({ row, initials, onOpen }: {
  row: Customer | Supplier; initials: string; onOpen: () => void;
}) {
  const { t } = useTranslation('contacts');
  const label = useLabel();
  const customer = 'salesCount' in row;
  const kind = customer ? row.isCompany ? t('directory.company') : t('directory.person') : t('directory.supplier');
  // A dial action is offered only for a complete phone number, never for arbitrary legacy text.
  const dial = row.phone?.replace(/[\s().-]/g, '');
  const number = row.phone && <><PhoneIcon /><bdi dir="ltr">{formatPhone(row.phone)}</bdi></>;
  return (
    <article className="o-kanban__card o-directory-card" aria-label={row.name}>
      <button type="button" className="o-directory-open" onClick={onOpen}>
        <bdi className="o-directory-avatar" aria-hidden="true">{initials}</bdi>
        <span className="o-directory-id">
          <span className="o-kanban__title" title={row.name}><bdi>{row.name}</bdi></span>
          <span>{row.city ? t('directory.location', { kind, city: '\u2068' + row.city + '\u2069' }) : kind}</span>
        </span>
        {customer && <span><ActivityClock written state={row.activityState} /></span>}
      </button>
      {dial && /^\+?\d{6,15}$/.test(dial) ? (
        <a className="o-kanban__subline" href={'tel:' + dial} aria-label={t('directory.call', { name: row.name, phone: formatPhone(row.phone ?? '') })}>
          {number}
        </a>
      ) : (
        <span className="o-kanban__subline">{number || t('directory.noPhone')}</span>
      )}
      {customer ? <SalesLinks row={row} /> : (
        <div className="o-directory-ice">{label('ventes:clientForm.ice')} <bdi>{row.ice || t('directory.noIce')}</bdi></div>
      )}
      {/* each app's own extra, in the same slot of the card in every app (H7); each asks for its own right */}
      {customer ? <CustomerBalance rec={row} /> : <SupplierOrders rec={row} />}
    </article>
  );
}
