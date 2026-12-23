// The Inventaire screens, loaded on first use of the app (its own chunk, bundle budget). Products and units are
// the Ventes screens (same items, same ops); the product form adds the stock smart buttons (stock.tsx).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/inventaire';
import '../../i18n/ns/compta';
import '../../i18n/ns/ventes';
import '../../i18n/ns/views';
import type { AppScreens } from '../registry';
import { ATTRIBUTS_LIST, CATEGORIES_PRODUITS_LIST, UNITE_FORM, UNITES_LIST } from '../ventes/configuration';
import { PRODUITS_KANBAN, PRODUITS_LIST, VARIANTES_KANBAN, VARIANTES_LIST } from '../ventes/produits.list';
import {
  CONDITIONNEMENTS_LIST,
  CONFIG_EMPLACEMENTS_LIST,
  ENTREPOTS_LIST,
  LOCATION_FORM,
  MODES_EXPEDITION_LIST,
  REGLES_REASSORT_LIST,
  STRATEGIES_LIST,
  TYPES_OPERATIONS_LIST,
} from './configuration';
import { ReglesReassortPage } from './regles-reassort';
import { AJUSTEMENTS_LIST, COMPTAGE_FORM } from './comptages';
import { LOTS_LIST } from './lots';
import { RETOUR_FOURNISSEUR_FORM, RETOURS_FOURNISSEURS_LIST } from './retours-fournisseurs';
import { LIVRAISON_FORM, LIVRAISONS_KANBAN, LIVRAISONS_LIST } from './livraisons';
import { RETOUR_FORM, RETOURS_KANBAN, RETOURS_LIST } from './retours';
import { InventaireOverview } from './overview';
import { RECEPTION_FORM, RECEPTIONS_KANBAN, RECEPTIONS_LIST } from './receptions';
import { EMPLACEMENTS_LIST, INV_PRODUIT_FORM, INV_STOCK_PRODUIT_FORM, MOVES_LIST, REASSORT_LIST, STOCK_LIST } from './stock';
import { INTERNE_LIST, REBUT_LIST, SCRAP_FORM, TRANSFER_FORM } from './transferts';
import '../../views/form/goods-lines.css';
import './inventaire.css';

export const SCREENS: AppScreens = {
  apercu: { page: InventaireOverview },
  receptions: { list: RECEPTIONS_LIST, kanban: RECEPTIONS_KANBAN, form: RECEPTION_FORM },
  livraisons: { list: LIVRAISONS_LIST, kanban: LIVRAISONS_KANBAN, form: LIVRAISON_FORM },
  retours: { list: RETOURS_LIST, kanban: RETOURS_KANBAN, form: RETOUR_FORM },
  interne: { list: INTERNE_LIST, form: TRANSFER_FORM },
  ajustements: { list: AJUSTEMENTS_LIST, form: COMPTAGE_FORM },
  'retours-fournisseurs': { list: RETOURS_FOURNISSEURS_LIST, form: RETOUR_FOURNISSEUR_FORM },
  lots: { list: LOTS_LIST },
  rebut: { list: REBUT_LIST, form: SCRAP_FORM },
  reassort: { list: REASSORT_LIST, form: INV_PRODUIT_FORM },
  produits: { list: PRODUITS_LIST, kanban: PRODUITS_KANBAN, form: INV_PRODUIT_FORM },
  variantes: { list: VARIANTES_LIST, kanban: VARIANTES_KANBAN, form: INV_PRODUIT_FORM },
  stock: { list: STOCK_LIST, form: INV_STOCK_PRODUIT_FORM },
  emplacements: { list: EMPLACEMENTS_LIST },
  historique: { list: MOVES_LIST },
  entrepots: { list: ENTREPOTS_LIST, form: LOCATION_FORM },
  'config-emplacements': { list: CONFIG_EMPLACEMENTS_LIST, form: LOCATION_FORM },
  'types-operations': { list: TYPES_OPERATIONS_LIST },
  strategies: { list: STRATEGIES_LIST },
  'categories-produits': { list: CATEGORIES_PRODUITS_LIST },
  attributs: { list: ATTRIBUTS_LIST },
  conditionnements: { list: CONDITIONNEMENTS_LIST },
  'regles-reassort': { list: REGLES_REASSORT_LIST, page: ReglesReassortPage },
  'categories-udm': { list: UNITES_LIST, form: UNITE_FORM },
  'modes-expedition': { list: MODES_EXPEDITION_LIST },
};
