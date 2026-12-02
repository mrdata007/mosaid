// How a dimension value reads on screen: a month "2026-10" -> "octobre 2026" / "أكتوبر 2026" (Intl, fr-MA / ar-MA),
// a status code -> its badge label (from the definition), a missing value -> "Aucun", anything else as the server gave it.
import { useTranslation } from 'react-i18next';
import { i18n } from '../../i18n';
import { useLabel } from '../../shell/context';
import type { AggregateViewDef } from './types';

export function monthLabel(key: string, language: string = i18n.language): string {
  const m = /^(\d{4})-(\d{2})$/.exec(key);
  return m
    ? new Intl.DateTimeFormat(language === 'ar' ? 'ar-MA' : 'fr-MA', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
        new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)),
      )
    : key;
}

export function useDimensionLabel(def: AggregateViewDef): (dim: string, key: string | null, label: string | null) => string {
  const { t, i18n: activeI18n } = useTranslation('views');
  const lbl = useLabel();
  return (dim, key, label) => {
    if (key === null) return t('analysis.none');
    const k = def.valueLabelKey?.(dim, key);
    if (k) return lbl(k);
    if (dim === 'month') return monthLabel(key, activeI18n.language);
    return label ?? key;
  };
}
