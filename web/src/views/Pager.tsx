// "1-80 / 308" and ‹ › (catalogue G-11). Stops at page 1 and the last page (no wrap).
import { useTranslation } from 'react-i18next';
import { ChevronIcon } from './icons';

export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

// `label` (phone footer): show "95 devis" instead of "1-80 / 95".
export function Pager({ page, pageSize, total, onPage, label }: { page: number; pageSize: number; total: number; onPage: (p: number) => void; label?: string }) {
  const { t } = useTranslation('views');
  if (total === 0) return null;
  const pages = pageCount(total, pageSize);
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  const atFirst = page <= 1;
  const atLast = page >= pages;
  return (
    <nav className={label ? 'o-pager o-pager--footer' : 'o-pager'} aria-label={t('pager.value', { first, last, total })}>
      <span className="o-pager__value" dir={label ? undefined : 'ltr'}>
        {label ? t('pager.total', { total, label }) : first === last ? t('pager.one', { first, total }) : t('pager.value', { first, last, total })}
      </span>
      <span className="o-pager__buttons">
        <button type="button" className="o-btn o-btn--secondary o-pager__btn" aria-label={t('pager.previous')} disabled={atFirst} onClick={() => !atFirst && onPage(page - 1)}>
          <ChevronIcon className="o-pager__prev" />
        </button>
        <button type="button" className="o-btn o-btn--secondary o-pager__btn" aria-label={t('pager.next')} disabled={atLast} onClick={() => !atLast && onPage(page + 1)}>
          <ChevronIcon />
        </button>
      </span>
    </nav>
  );
}
