// Narrow screen entry for Achats > Demandes / Bons (excludes PO_FORM, fournisseurs, clients.form, produits.list).
import '../../i18n/ns/achats';
import '../../i18n/ns/views';
import type { AppScreens } from '../registry';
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
import './achats.css';

export const DEMANDES_SCREENS: AppScreens = {
  demandes: {
    list: DEMANDES_LIST,
    kanban: DEMANDES_KANBAN,
    pivot: DEMANDES_PIVOT,
    graph: DEMANDES_GRAPH,
    calendar: DEMANDES_CALENDAR,
    activity: DEMANDES_ACTIVITY,
  },
  bons: {
    list: BONS_LIST,
    kanban: BONS_KANBAN,
    pivot: BONS_PIVOT,
    graph: BONS_GRAPH,
    calendar: BONS_CALENDAR,
    activity: BONS_ACTIVITY,
  },
};
