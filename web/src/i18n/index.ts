// French now; Arabic later = add ar/*.json + dir="rtl" (plan W-D6). One namespace per app.
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import auth from './fr/auth.json';
import common from './fr/common.json';
import achats from './fr/achats.json';
import chantiers from './fr/chantiers.json';
import compta from './fr/compta.json';
import documents from './fr/documents.json';
import fabrication from './fr/fabrication.json';
import inventaire from './fr/inventaire.json';
import marches from './fr/marches.json';
import plan from './fr/plan.json';
import projet from './fr/projet.json';
import shell from './fr/shell.json';
import views from './fr/views.json';
import ventes from './fr/ventes.json';
import verification from './fr/verification.json';
import contacts from './fr/contacts.json';
import employes from './fr/employes.json';
import parametres from './fr/parametres.json';
import accueil from './fr/accueil.json';
import pointage from './fr/pointage.json';

export const defaultNS = 'common';
export const resources = { fr: { common, auth, shell, views, ventes, plan, compta, achats, inventaire, fabrication, documents, projet, marches, verification, chantiers, contacts, employes, parametres, accueil, pointage } } as const;
export const LOCALE = 'fr-MA';
export type Namespace = keyof (typeof resources)['fr'];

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
