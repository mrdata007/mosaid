// The admin dashboard's own i18next instance (plan D4): the `admin` catalogue plus the few shared keys the
// reused parts read (states: common; Dialog / Pager: views.dialog / views.pager; AuthCard: auth.logo).
// It never loads the customer app's catalogues or its first-load labels (virtual:i18n-labels).
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import admin from '../i18n/fr/admin.json';
import common from '../i18n/fr/common.json';
import { logo } from '../i18n/fr/auth.json';
import { calendar, dialog, form, pager } from '../i18n/fr/views.json';

export const adminResources = { fr: { admin, common, views: { calendar, dialog, form, pager }, auth: { logo } } };

export const adminI18n = i18next.createInstance();
void adminI18n.use(initReactI18next).init({
  lng: 'fr',
  fallbackLng: 'fr',
  ns: Object.keys(adminResources.fr),
  defaultNS: 'admin',
  // the reused parts (states: Loading, Empty, ErrorState) ask their keys without a namespace
  fallbackNS: 'common',
  resources: adminResources,
  initAsync: false,
  interpolation: { escapeValue: false }, // React escapes already
  returnNull: false,
});

export const ADMIN_LOCALE = 'fr-MA';

/** "20/11/2026 14:05" in Morocco's time. */
export function formatDateTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(ADMIN_LOCALE, { dateStyle: 'short', timeStyle: 'short', timeZone: 'Africa/Casablanca' }).format(d);
}
