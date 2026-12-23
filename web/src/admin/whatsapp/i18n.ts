// The `admin-whatsapp` catalogue joins the admin dashboard's own i18next instance when this folder is imported (as
// security/t.ts does). Both languages are loaded: the dashboard speaks French today, the Arabic is ready beside it.
import { moroccoDay, moroccoFormat } from '@erp/contract';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import ar from '../../i18n/ar/admin-whatsapp.json';
import fr from '../../i18n/fr/admin-whatsapp.json';
import { adminI18n } from '../i18n';

const NS = 'admin-whatsapp';
adminI18n.addResourceBundle('fr', NS, fr, true, true);
adminI18n.addResourceBundle('ar', NS, ar, true, true);

export type WaT = (key: string, options?: Record<string, unknown>) => string;

/** The translator of these screens. */
export function useT(): WaT {
  // typed as the 'admin' catalogue only to satisfy the app-wide key typing; the namespace at run time is admin-whatsapp
  const { t } = useTranslation(NS as 'admin');
  return t as unknown as WaT;
}

export interface WaDates {
  /** "14:32" */
  time(iso: string): string;
  /** The list: the time today, else the day. */
  short(iso: string): string;
  /** A day separator: today, yesterday, or the date in words. */
  day(iso: string): string;
}

/** Dates in the page's language, on Morocco's clock, Western digits. */
export function useDates(): WaDates {
  const { i18n } = useTranslation();
  const t = useT();
  return useMemo(() => {
    const locale = i18n.language === 'ar' ? 'ar-MA-u-nu-latn' : 'fr-MA-u-nu-latn';
    const time = moroccoFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
    const dayMonth = moroccoFormat(locale, { day: '2-digit', month: '2-digit' });
    const full = moroccoFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric' });
    const words = moroccoFormat(locale, { weekday: 'long', day: 'numeric', month: 'long' });
    const year = (d: Date) => moroccoDay(d).slice(0, 4);
    return {
      time: (iso) => time(new Date(iso)),
      short(iso) {
        const d = new Date(iso);
        const now = new Date();
        if (moroccoDay(d) === moroccoDay(now)) return time(d);
        return year(d) === year(now) ? dayMonth(d) : full(d);
      },
      day(iso) {
        const d = new Date(iso);
        const day = moroccoDay(d);
        if (day === moroccoDay()) return t('thread.today');
        if (day === moroccoDay(new Date(Date.now() - 86_400_000))) return t('thread.yesterday');
        return year(d) === year(new Date()) ? words(d) : full(d);
      },
    };
  }, [i18n.language, t]);
}
