// The Achats screens, loaded on first use of the app (its own chunk, plan W-D4b §5 bundle budget). Suppliers
// are the Comptabilité screens (same op, same form); products and units are the Ventes screens.
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/achats';
import '../../i18n/ns/compta';
import '../../i18n/ns/inventaire';
import '../../i18n/ns/ventes';
import '../../i18n/ns/views';
import { SupplierOrders } from './SupplierOrders';
import type { AppScreens } from '../registry';
import { supplierFormDef } from '../comptabilite/fournisseurs';
import { FOURNISSEURS_KANBAN, FOURNISSEURS_LIST } from '../comptabilite/fournisseurs';
import { CLIENT_FORM } from '../ventes/clients.form';
import { ATTRIBUTS_LIST, CATEGORIES_PRODUITS_LIST, UNITE_FORM, UNITES_LIST } from '../ventes/configuration';
import { PRODUITS_KANBAN, PRODUITS_LIST, VARIANTES_KANBAN, VARIANTES_LIST } from '../ventes/produits.list';
import { ANALYSE_GRAPH, ANALYSE_PIVOT } from './analyse';
import { PO_FORM } from './commandes.form';
import {
  BONS_ACTIVITY,
  BONS_CALENDAR,
  BONS_GRAPH,
  BONS_KANBAN,
  BONS_LIST,
  BONS_PIVOT,
  DEMANDES_ACTIVITY,
  DEMANDES_CALENDAR,
  DEMANDES_GRAPH,
  DEMANDES_KANBAN,
  DEMANDES_LIST,
  DEMANDES_PIVOT,
} from './commandes.list';
import { ACHATS_PRODUIT_FORM } from './produits';
import { RECEPTION_FORM, RECEPTIONS_LIST } from './receptions';
import '../../views/form/goods-lines.css';
import './achats.css';

import './purchase-documents.css';

const FOURNISSEURS_WITH_DETAILS: typeof FOURNISSEURS_KANBAN = { ...FOURNISSEURS_KANBAN, cardAction: SupplierOrders };

export const SCREENS: AppScreens = {
  demandes: { list: DEMANDES_LIST, kanban: DEMANDES_KANBAN, pivot: DEMANDES_PIVOT, graph: DEMANDES_GRAPH, calendar: DEMANDES_CALENDAR, activity: DEMANDES_ACTIVITY, form: PO_FORM },
  bons: { list: BONS_LIST, kanban: BONS_KANBAN, pivot: BONS_PIVOT, graph: BONS_GRAPH, calendar: BONS_CALENDAR, activity: BONS_ACTIVITY, form: PO_FORM },
  receptions: { list: RECEPTIONS_LIST, form: RECEPTION_FORM },
  fournisseurs: { list: FOURNISSEURS_LIST, kanban: FOURNISSEURS_WITH_DETAILS, form: supplierFormDef(CLIENT_FORM as never) },
  produits: { list: PRODUITS_LIST, kanban: PRODUITS_KANBAN, form: ACHATS_PRODUIT_FORM },
  variantes: { list: VARIANTES_LIST, kanban: VARIANTES_KANBAN, form: ACHATS_PRODUIT_FORM },
  analyse: { graph: ANALYSE_GRAPH, pivot: ANALYSE_PIVOT },
  attributs: { list: ATTRIBUTS_LIST },
  'categories-produits': { list: CATEGORIES_PRODUITS_LIST },
  'categories-udm': { list: UNITES_LIST, form: UNITE_FORM },
};
