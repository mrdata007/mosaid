// The Contacts screens, loaded on first use of the app (its own chunk). Customers and suppliers are the Ventes /
// Comptabilité records: the same list, kanban and form definitions (no second copy of a partner screen).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/contacts';
import '../../i18n/ns/compta';
import '../../i18n/ns/ventes';
import '../../i18n/ns/views';
import type { AppScreens } from '../registry';
import { FOURNISSEURS_KANBAN, FOURNISSEURS_LIST, supplierFormDef } from '../comptabilite/fournisseurs';
import { CLIENT_FORM } from '../ventes/clients.form';
import { CLIENTS_KANBAN, CLIENTS_LIST } from '../ventes/clients.list';
import { CONFIG_LISTS } from './config';

export const SCREENS: AppScreens = {
  contacts: { list: CLIENTS_LIST, kanban: CLIENTS_KANBAN, form: CLIENT_FORM },
  fournisseurs: { list: FOURNISSEURS_LIST, kanban: FOURNISSEURS_KANBAN, form: supplierFormDef(CLIENT_FORM as never) },
  ...Object.fromEntries(Object.entries(CONFIG_LISTS).map(([id, list]) => [id, { list }])),
};
