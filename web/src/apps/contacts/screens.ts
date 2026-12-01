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
import { withPartnerFieldMessages } from './form';
import './contacts.css';

// G10: the same forms, with the field messages of form.ts (phone rule, one message per legal id).
const CONTACT_FORM = withPartnerFieldMessages(CLIENT_FORM);
const SUPPLIER_FORM = withPartnerFieldMessages(supplierFormDef(CLIENT_FORM as never));

export const SCREENS: AppScreens = {
  contacts: { list: CLIENTS_LIST, kanban: CLIENTS_KANBAN, form: CONTACT_FORM },
  fournisseurs: { list: FOURNISSEURS_LIST, kanban: FOURNISSEURS_KANBAN, form: SUPPLIER_FORM },
  ...Object.fromEntries(Object.entries(CONFIG_LISTS).map(([id, list]) => [id, { list }])),
};
