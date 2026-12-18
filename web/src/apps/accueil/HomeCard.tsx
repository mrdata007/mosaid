// One Accueil card (owner decision 2026-12-17, option A "Aujourd'hui d'abord"): icon, a short noun label, one number,
// at most one short line under it; the details behind the small "i". The whole card opens its list (the title link
// is stretched over the card), so the "i" sits outside the link and stays its own button.
// kind: 'figure' = money row (label above the number), 'task' = Aujourd'hui (number first), 'stat' = Autres chiffres.
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Hint } from './Hint';

export interface HomeCardProps {
  id: string;
  kind: 'figure' | 'task' | 'stat';
  icon: ReactNode;
  title: string;
  /** null: no number (e.g. Marchés recommandés before the search profile is set). */
  big: ReactNode;
  sub?: ReactNode;
  /** The number (and the icon) in red: something is late. */
  danger?: boolean;
  /** The sub-line in red. */
  subDanger?: boolean;
  to: string | null;
  hint?: ReactNode;
  /** Extra attributes for the big figure (tests read data-next on it). */
  bigProps?: Record<string, string>;
}

export function HomeCard({ id, kind, icon, title, big, sub, danger, subDanger, to, hint, bigProps }: HomeCardProps) {
  const { t } = useTranslation('accueil');
  return (
    <li className="o-home-card" data-tile={id} data-kind={kind} data-danger={danger || undefined}>
      <span className="o-home-card__icon" aria-hidden="true">
        {icon}
      </span>
      {to ? (
        <Link className="o-home-card__title" to={to}>
          {title}
        </Link>
      ) : (
        <span className="o-home-card__title">{title}</span>
      )}
      {big !== null && big !== undefined && (
        <span className="o-accueil__big o-home-card__big" data-danger={danger || undefined} {...bigProps}>
          {big}
        </span>
      )}
      {sub !== undefined && sub !== null && sub !== '' && (
        <span className="o-home-card__sub" data-danger={subDanger || undefined}>
          {sub}
        </span>
      )}
      {hint && <Hint label={t('home.details', { name: title })}>{hint}</Hint>}
    </li>
  );
}
