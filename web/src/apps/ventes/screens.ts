// The Ventes screens (list and form definitions), loaded on first use of the app: its own chunk
// (plan W-D4b §5 bundle budget). The registry keeps only the menu and the actions' rights.
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/ventes';
import '../../i18n/ns/compta';
import '../../i18n/ns/views';
// the delivery note form of "Bons de livraison à facturer" is Inventaire's (its texts)
import '../../i18n/ns/inventaire';
// the built-in role names (roleNames) of Limites de remise / Portées des commerciaux are Paramètres'
import '../../i18n/ns/parametres';
import '../../i18n/ns/contacts';
import '../../i18n/ns/achats';
import type { AppScreens } from '../registry';
import { DEVIS_ACTIVITY, DEVIS_CALENDAR, DEVIS_GRAPH, DEVIS_PIVOT } from './devis.analysis';
import { DEVIS_FORM } from './devis.form';
import { DEVIS_KANBAN } from './devis.kanban';
import { DEVIS_LIST } from './devis.list';
import { COMMANDES_ACTIVITY, COMMANDES_CALENDAR, COMMANDES_GRAPH, COMMANDES_PIVOT } from './commandes.analysis';
import { COMMANDE_FORM } from './commandes.form';
import { COMMANDES_KANBAN } from './commandes.kanban';
import { COMMANDES_LIST } from './commandes.list';
import { CLIENTS_LIST } from './clients.list';
import { CUSTOMER_FORM, CUSTOMER_KANBAN } from '../contacts/partners';
import { PARAMETRES } from './parametres';
import { ATTRIBUTS_LIST, CATEGORIES_PRODUITS_LIST, EQUIPES_CONFIG_LIST, ETIQUETTES_LIST, MODES_EXPEDITION_LIST, UNITE_FORM, UNITES_LIST } from './configuration';
import {
  ANALYSE_CLIENTS_GRAPH,
  ANALYSE_CLIENTS_PIVOT,
  ANALYSE_PRODUITS_GRAPH,
  ANALYSE_PRODUITS_PIVOT,
  ANALYSE_VENDEURS_GRAPH,
  ANALYSE_VENDEURS_PIVOT,
  ANALYSE_VENTES_GRAPH,
  ANALYSE_VENTES_PIVOT,
} from './analyse';
import { PRODUIT_FORM } from './produits.form';
import { LIVRAISON_FORM } from '../inventaire/livraisons';
import { A_FACTURER_CALENDAR, A_FACTURER_GRAPH, A_FACTURER_KANBAN, A_FACTURER_LIST, A_FACTURER_PIVOT, LIVRAISONS_A_FACTURER_LIST, VENTES_INCITATIVES_LIST } from './afacturer';
import { FACTURE_FORM } from './factures.form';
import { FACTURES_LIST } from './factures.list';
import { RelancesPage } from '../comptabilite/relances';
import { PRODUITS_KANBAN, PRODUITS_LIST, VARIANTES_KANBAN, VARIANTES_LIST } from './produits.list';
import { CreditSettingsPage } from './wholesale/CreditSettings';
import { DiscountLimitsPage } from './wholesale/DiscountLimits';
import { MesClientsPage } from './wholesale/MesClients';
import { RepScopesPage } from './wholesale/RepScopes';
import { ZonesPage } from './wholesale/ZonesPage';
import { CODES_BARRES_LIST, CONDITIONNEMENTS_LIST } from './wholesale/packaging.lists';
import { LISTE_PRIX_FORM, LISTES_PRIX_LIST } from './wholesale/pricelists';

import './sales-documents.css';

export const SCREENS: AppScreens = {
  devis: { list: DEVIS_LIST, form: DEVIS_FORM, kanban: DEVIS_KANBAN, calendar: DEVIS_CALENDAR, pivot: DEVIS_PIVOT, graph: DEVIS_GRAPH, activity: DEVIS_ACTIVITY },
  commandes: { list: COMMANDES_LIST, form: COMMANDE_FORM, kanban: COMMANDES_KANBAN, calendar: COMMANDES_CALENDAR, pivot: COMMANDES_PIVOT, graph: COMMANDES_GRAPH, activity: COMMANDES_ACTIVITY },
  clients: { list: CLIENTS_LIST, kanban: CUSTOMER_KANBAN, form: CUSTOMER_FORM },
  relances: { page: RelancesPage },
  'a-facturer': { list: A_FACTURER_LIST, form: COMMANDE_FORM, kanban: A_FACTURER_KANBAN, calendar: A_FACTURER_CALENDAR, pivot: A_FACTURER_PIVOT, graph: A_FACTURER_GRAPH },
  'ventes-incitatives': { list: VENTES_INCITATIVES_LIST },
  'livraisons-a-facturer': { list: LIVRAISONS_A_FACTURER_LIST, form: LIVRAISON_FORM },
  factures: { list: FACTURES_LIST, form: FACTURE_FORM },
  produits: { list: PRODUITS_LIST, kanban: PRODUITS_KANBAN, form: PRODUIT_FORM },
  variantes: { list: VARIANTES_LIST, kanban: VARIANTES_KANBAN, form: PRODUIT_FORM },
  parametres: { settings: PARAMETRES },
  'config-equipes': { list: EQUIPES_CONFIG_LIST },
  'modes-expedition': { list: MODES_EXPEDITION_LIST },
  etiquettes: { list: ETIQUETTES_LIST },
  attributs: { list: ATTRIBUTS_LIST },
  'categories-produits': { list: CATEGORIES_PRODUITS_LIST },
  'categories-udm': { list: UNITES_LIST, form: UNITE_FORM },
  'analyse-ventes': { graph: ANALYSE_VENTES_GRAPH, pivot: ANALYSE_VENTES_PIVOT },
  'analyse-vendeurs': { graph: ANALYSE_VENDEURS_GRAPH, pivot: ANALYSE_VENDEURS_PIVOT },
  'analyse-produits': { graph: ANALYSE_PRODUITS_GRAPH, pivot: ANALYSE_PRODUITS_PIVOT },
  'analyse-clients': { graph: ANALYSE_CLIENTS_GRAPH, pivot: ANALYSE_CLIENTS_PIVOT },
  // wholesale GW1 / GW2
  'listes-prix': { list: LISTES_PRIX_LIST, form: LISTE_PRIX_FORM },
  'limites-remise': { page: DiscountLimitsPage },
  conditionnements: { list: CONDITIONNEMENTS_LIST },
  'codes-barres': { list: CODES_BARRES_LIST },
  // wholesale GW2c / GW3
  'alerte-credit': { page: CreditSettingsPage },
  'portee-vendeurs': { page: RepScopesPage },
  'zones-livraison': { page: ZonesPage },
  'mes-clients': { page: MesClientsPage },
};
