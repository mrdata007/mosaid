// French now; Arabic later = add ar/*.json + dir="rtl" (plan W-D6). One namespace per app.
// First load (bundle budget, W10b-8): the shell's namespaces below in full, and of the views' and each app's
// catalogue only the labels the first load shows (app name, menus, action titles, the activity systray:
// virtual:i18n-labels, tools/i18n-labels.mjs). A full catalogue is added when the screens that read it load: each
// view engine and each app's screens.ts imports ns/<ns>.ts first (src/i18n/lazy-ns.test.ts checks it).
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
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
import type saidChat from './fr/saidChat.json';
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
  saidChat: typeof saidChat;
};
export type LazyNamespace = keyof LazyCatalogues;
type Catalogues = { common: typeof common; auth: typeof auth; shell: typeof shell; plan: typeof plan; admin: typeof admin } & LazyCatalogues;

export const defaultNS = 'common';
/** The catalogue as typed for the keys (all of it); at run time an app's part is complete once its screens loaded. */
export const resources = { fr: { common, auth, shell, plan, ...labels } } as unknown as { readonly fr: Catalogues };
export const LOCALE = 'fr-MA';
export type Namespace = keyof Catalogues;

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

/** Adds an app's full catalogue over its first-load labels (ns/<ns>.ts). */
export function addNamespace<N extends LazyNamespace>(ns: N, data: LazyCatalogues[N]): void {
  i18n.addResourceBundle('fr', ns, data, true, true);
}
