import { useTranslation } from 'react-i18next';
import { Shape, type Status } from '../../mosaid/Shape';

const STATUS_SHAPE: Record<string, Status> = { waiting: 'info', approved: 'ok', rejected: 'danger', superseded: 'draft' };

export function StatusBadge({ status }: { status: string }) {
  const { t } = useTranslation('verification');
  const tone = status === 'approved' ? 'success' : status === 'rejected' ? 'danger' : status === 'waiting' ? 'info' : 'primary';
  const known = ['waiting', 'approved', 'rejected', 'superseded'].includes(status);
  return (
    <span className="o-badge" data-tone={tone} data-s={STATUS_SHAPE[status] ?? 'draft'}>
      <Shape s={STATUS_SHAPE[status] ?? 'draft'} />
      {known ? t(`status.${status as 'waiting'}`) : status}
    </span>
  );
}
