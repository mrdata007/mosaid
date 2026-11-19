// Small parts shared by the list and the item form: the status badge (shape + colour + word) and the class word.
import { useTranslation } from 'react-i18next';
import { Shape } from '../../mosaid/Shape';
import { statusShape, statusTone, type Row } from './logic';

export function StatusBadge({ status }: { status: Row['status'] }) {
  const { t } = useTranslation('inbox');
  return (
    <span className="o-badge" data-tone={statusTone(status)} data-s={statusShape(status)} data-status={status}>
      <Shape s={statusShape(status)} />
      {t(`status.${status}`)}
    </span>
  );
}

export function ClassLabel({ cls }: { cls: Row['class'] }) {
  const { t } = useTranslation('inbox');
  return <>{t(`class.${cls ?? 'unknown'}`)}</>;
}
