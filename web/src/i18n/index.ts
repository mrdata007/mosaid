// French now; Arabic later = add ar/*.json + dir="rtl" (plan W-D6). One namespace per app.
// First load (bundle budget, W10b-8): the shell's namespaces below in full, and of the views' and each app's
// catalogue only the labels the first load shows (app name, menus, action titles, the activity systray:
// virtual:i18n-labels, tools/i18n-labels.mjs). A full catalogue is added when the screens that read it load: each
// view engine and each app's screens.ts imports ns/<ns>.ts first (src/i18n/lazy-ns.test.ts checks it).
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { arLoading, withArabic } from './ar-wait';
import labels from 'virtual:i18n-labels';
import auth from './fr/auth.json';
import common from './fr/common.json';
import plan from './fr/plan.json';
import shell from './fr/shell.json';
import type views from './fr/views.json';
import type achats from './fr/achats.json';
import type chantiers from './fr/chantiers.json';
import type compta from './fr/compta.json';
import type documents from './fr/documents.json';
import type fabrication from './fr/fabrication.json';
import type inventaire from './fr/inventaire.json';
import type marches from './fr/marches.json';
import type projet from './fr/projet.json';
import type ventes from './fr/ventes.json';
import type verification from './fr/verification.json';
import type contacts from './fr/contacts.json';
import type employes from './fr/employes.json';
import type parametres from './fr/parametres.json';
import type accueil from './fr/accueil.json';
import type pointage from './fr/pointage.json';
import type crm from './fr/crm.json';
import type inbox from './fr/inbox.json';
import type poste from './fr/poste.json';
import type onboarding from './fr/onboarding.json';
import type assistant from './fr/assistant.json';
import type paie from './fr/paie.json';
import type calc from './fr/calc.json';
import type capture from './fr/capture.json';
import type messages from './fr/messages.json';
import type offline from './fr/offline.json';
// The admin dashboard's catalogue (its own entry, src/admin/i18n.ts): typed here only, never loaded by the app.
import type admin from './fr/admin.json';

/** The catalogues that load with their screens (one loader each in ns/): the views' and each app's. */
type LazyCatalogues = {
  views: typeof views;
  ventes: typeof ventes;
  compta: typeof compta;
  achats: typeof achats;
  inventaire: typeof inventaire;
  fabrication: typeof fabrication;
  documents: typeof documents;
  projet: typeof projet;
  marches: typeof marches;
  verification: typeof verification;
  chantiers: typeof chantiers;
  contacts: typeof contacts;
  employes: typeof employes;
  parametres: typeof parametres;
  accueil: typeof accueil;
  pointage: typeof pointage;
  crm: typeof crm;
  inbox: typeof inbox;
  poste: typeof poste;
  onboarding: typeof onboarding;
  assistant: typeof assistant;
  paie: typeof paie;
  calc: typeof calc;
  capture: typeof capture;
  messages: typeof messages;
  offline: typeof offline;
};
export type LazyNamespace = keyof LazyCatalogues;
type Catalogues = { common: typeof common; auth: typeof auth; shell: typeof shell; plan: typeof plan; admin: typeof admin } & LazyCatalogues;

import { isolatePercents, isolateSigned } from './format';
import { applyDirection, saveLanguage, type AppLanguage } from './direction';
import { preloadArabicFonts } from '../styles/preload-ar-font';

export const defaultNS = 'common';
/** The catalogue as typed for the keys (all of it); at run time an app's part is complete once its screens loaded. */
export const resources = { fr: { common, auth, shell, plan, ...labels } } as unknown as { readonly fr: Catalogues };
export const LOCALE = 'fr-MA';
export type Namespace = keyof Catalogues;

const loadedNamespaces = new Set<LazyNamespace>();
const loadedArNamespaces = new Set<LazyNamespace>();
/** The language asked for, known before its first files are in: a chunk that arrives meanwhile loads its Arabic too. */
let wanted: AppLanguage = 'fr';
let arFiles: typeof import('./ar-files') | null = null;
let arCorePromise: Promise<void> | null = null;

export const i18n = i18next.createInstance();
/** One form for a percent in Arabic, "20 %", and for a signed number, "+5", whatever catalogue wrote them (format.ts).
 * Only an Arabic sentence or a lone figure: a French label ("TVA 20 %") is isolated whole by the screen that shows it. */
const needsIsolation = (text: string) => /%|[+\-−]\d/.test(text) && (/[\u0600-\u06ff]/.test(text) || /^[+\-−\d.,\s]+%?$/.test(text));
const arabicPercent = {
  type: 'postProcessor' as const,
  name: 'arabicPercent',
  process: (text: string) => (i18n.language === 'ar' && typeof text === 'string' && needsIsolation(text) ? isolateSigned(isolatePercents(text)) : text),
};
void i18n.use(arabicPercent).use(initReactI18next).init({
  postProcess: 'arabicPercent',
  lng: 'fr',
  fallbackLng: 'fr',
  ns: Object.keys(resources.fr),
  defaultNS,
  resources,
  initAsync: false,
  interpolation: { escapeValue: false }, // React escapes already
  returnNull: false,
  react: { bindI18n: 'languageChanged loaded', bindI18nStore: 'added' },
});

async function loadArabicCore(): Promise<void> {
  if (!arCorePromise) {
    arCorePromise = Promise.all([
      import('./ar/common.json'),
      import('./ar/auth.json'),
      import('./ar/shell.json'),
      import('./ar/plan.json'),
      import('virtual:i18n-labels-ar'),
      import('./ar-files'),
    ]).then(([arCommon, arAuth, arShell, arPlan, arLabels, files]) => {
      arFiles = files;
      i18n.addResourceBundle('ar', 'common', arCommon.default, true, true);
      i18n.addResourceBundle('ar', 'auth', arAuth.default, true, true);
      i18n.addResourceBundle('ar', 'shell', arShell.default, true, true);
      i18n.addResourceBundle('ar', 'plan', arPlan.default, true, true);
      for (const [ns, data] of Object.entries(arLabels.default)) {
        i18n.addResourceBundle('ar', ns, data, true, false);
      }
    });
  }
  await arCorePromise;
}

/** Loads one Arabic catalogue. Never rejects: a file that does not arrive leaves its texts in French, and is asked again next time. */
export function loadArabicNamespace(ns: LazyNamespace): Promise<void> {
  if (loadedArNamespaces.has(ns)) return Promise.resolve();
  let load = arLoading.get(ns);
  if (!load) {
    load = loadArabicCore()
      .then(() => arFiles!.AR_LOADERS[ns]())
      .then((mod) => {
        loadedArNamespaces.add(ns);
        i18n.addResourceBundle('ar', ns, mod.default, true, true);
      })
      .catch(() => undefined)
      .finally(() => arLoading.delete(ns));
    arLoading.set(ns, load);
  }
  return load;
}

export { withArabic };

/** Asks for an app's Arabic catalogues beside its chunk, not after it (ar-files.ts; "app" or "app/action"). */
export function preloadArabic(screens: string): void {
  if (wanted === 'ar') arFiles?.SCREEN_NAMESPACES[screens]?.forEach((ns) => void loadArabicNamespace(ns));
}

/** Adds an app's full catalogue over its first-load labels (ns/<ns>.ts). */
export function addNamespace<N extends LazyNamespace>(ns: N, data: LazyCatalogues[N]): void {
  loadedNamespaces.add(ns);
  i18n.addResourceBundle('fr', ns, data, true, true);
  if (wanted === 'ar') void loadArabicNamespace(ns);
}

export function currentLanguage(): AppLanguage {
  return i18n.language === 'ar' ? 'ar' : 'fr';
}

/** Switches the UI language ('fr' or 'ar'), lazily loading Arabic catalogues and applying dir="rtl" / lang. */
export async function setLanguage(
  lng: AppLanguage,
  doc?: Document,
  search?: string,
  options?: { persist?: boolean },
): Promise<void> {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : undefined);
  wanted = lng;
  if (lng === 'ar') {
    if (targetDoc) preloadArabicFonts(targetDoc);
    await loadArabicCore();
    await Promise.all([...loadedNamespaces].map(loadArabicNamespace));
  }
  if (options?.persist !== false) saveLanguage(lng);
  const targetSearch = search ?? (typeof window !== 'undefined' ? window.location.search : '');
  if (targetDoc) applyDirection(targetDoc, targetSearch, lng);
  await i18n.changeLanguage(lng);
}
