import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Dialog } from '../../views/dialog/Dialog';
import { PrintSheet } from '../../views/dialog/PrintSheet';
import { dateText } from '../../views/form/parse';
import { tradeLabel } from '../../i18n/trade-label';
import type { Employee } from './logic';

type Props = { rec: Employee; onClose: () => void };

/** A new hire must have an independent identity. Never pass the original record to the new form. */
export function DuplicateEmployee({ rec, onClose }: Props) {
  const { t } = useTranslation('employes');
  const navigate = useNavigate();
  function copy() {
    onClose();
    navigate('/a/employes/nouveau', { state: { job: { trade: rec.trade, kind: rec.workerKind } } });
  }
  return (
    <Dialog title={t('actions.duplicate')} onClose={onClose} buttons={[
      { label: t('new.title'), primary: true, onClick: copy },
      { label: t('new.cancel'), onClick: onClose },
    ]}>
      <p>{t('actions.copyHelp')}</p>
    </Dialog>
  );
}

export function EmployeeSheet({ rec, onClose }: Props) {
  const { t } = useTranslation('employes');
  return (
    <PrintSheet title={t('actions.sheet')} print={t('actions.print')} close={t('new.cancel')} onClose={onClose}>
      <dl>
        <dt>{t('fields.displayName')}</dt><dd><bdi>{rec.displayName}</bdi></dd>
        <dt>{t('actions.state')}</dt><dd>{t(rec.active ? 'actions.active' : 'filters.archived')}</dd>
        <dt>{t('fields.workerKind')}</dt><dd>{t(`kind.${rec.workerKind}`)}</dd>
        {rec.trade && <><dt>{t('fields.trade')}</dt><dd><bdi>{tradeLabel(rec.trade)}</bdi></dd></>}
        {rec.hiredOn && <><dt>{t('fields.hiredOn')}</dt><dd><bdi dir="ltr">{dateText(rec.hiredOn)}</bdi></dd></>}
        {rec.leftOn && <><dt>{t('fields.leftOn')}</dt><dd><bdi dir="ltr">{dateText(rec.leftOn)}</bdi></dd></>}
      </dl>
    </PrintSheet>
  );
}
