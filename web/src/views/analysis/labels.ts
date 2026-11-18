// How a dimension value reads on screen: a month "2026-10" -> "octobre 2026" (Intl, fr-MA), a status code
// -> its badge label (from the definition), a missing value -> "Aucun", anything else as the server gave it.
import { useTranslation } from 'react-i18next';
import { LOCALE } from '../../i18n';
import { useLabel } from '../../shell/context';
import type { AggregateViewDef } from './types';

const monthFmt = new Intl.DateTimeFormat(LOCALE, { month: 'long', year: 'numeric', timeZone: 'UTC' });

export function monthLabel(key: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(key);
  return m ? monthFmt.format(new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1))) : key;
}

export function useDimensionLabel(def: AggregateViewDef): (dim: string, key: string | null, label: string | null) => string {
  const { t } = useTranslation('views');
  const lbl = useLabel();
  return (dim, key, label) => {
    if (key === null) return t('analysis.none');
    const k = def.valueLabelKey?.(dim, key);
    if (k) return lbl(k);
    if (dim === 'month') return monthLabel(key);
    return label ?? key;
  };
}
