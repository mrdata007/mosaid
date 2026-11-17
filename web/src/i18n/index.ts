// French now; Arabic later = add ar/*.json + dir="rtl" (plan W-D6). One namespace per app.
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import auth from './fr/auth.json';
import common from './fr/common.json';

export const defaultNS = 'common';
export const resources = { fr: { common, auth } } as const;
export const LOCALE = 'fr-MA';

export const i18n = i18next.createInstance();
void i18n.use(initReactI18next).init({
  lng: 'fr',
  fallbackLng: 'fr',
  ns: Object.keys(resources.fr),
  defaultNS,
  resources,
  initAsync: false,
  interpolation: { escapeValue: false }, // React escapes already
  returnNull: false,
});
