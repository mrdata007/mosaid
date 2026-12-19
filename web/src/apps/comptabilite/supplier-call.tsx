import type { suppliersList } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { PhoneIcon } from '../../views/icons';
import type { RowOf } from '../../views/list/types';
import './supplier-call.css';

/** C30: a supplier card dials its number. Only a complete phone number gets the button, never legacy text. */
export function SupplierCall({ rec }: { rec: RowOf<typeof suppliersList> }) {
  const { t } = useTranslation('common');
  const dial = rec.phone?.replace(/[\s().-]/g, '');
  if (!dial || !/^\+?\d{6,15}$/.test(dial)) return null;
  const call = t('activityTypes.call');
  return (
    <a className="o-btn o-btn--secondary o-supplier-call" href={'tel:' + dial} aria-label={`${call} ${rec.name} (\u2066${rec.phone}\u2069)`}>
      <PhoneIcon />
      {call}
    </a>
  );
}
