// The Contacts screens, loaded on first use of the app (its own chunk). Customers and suppliers are the Ventes /
// Comptabilité records: the same list, kanban and form definitions (no second copy of a partner screen).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/contacts';
import '../../i18n/ns/compta';
import '../../i18n/ns/ventes';
import '../../i18n/ns/views';
import { i18n } from '../../i18n';
import { defineKanban } from '../../views/kanban/types';
import type { AppScreens } from '../registry';
import { FOURNISSEURS_KANBAN, FOURNISSEURS_LIST, supplierFormDef } from '../comptabilite/fournisseurs';
import { CLIENT_FORM, customerSmartButtons } from '../ventes/clients.form';
import { CLIENTS_KANBAN, CLIENTS_LIST } from '../ventes/clients.list';
import { CONFIG_LISTS } from './config';
import { withPartnerFieldMessages } from './form';
import { DirectoryFilters, invoiceCaption, PartnerCard } from './Directory';
import './contacts.css';

// G10: the same forms, with the field messages of form.ts (phone rule, one message per legal id).
const CONTACT_FORM = withPartnerFieldMessages({
  ...CLIENT_FORM,
  smartButtons: row => customerSmartButtons(row).map(button => button.id === 'invoices'
    ? { ...button, searchCaption: invoiceCaption(row) }
    : button),
});
const SUPPLIER_FORM = withPartnerFieldMessages(supplierFormDef(CLIENT_FORM as never));

// Keep the dialling prefix and spaced groups together, including in an Arabic card.
export function contactSubtitle(phone: string | null, city: string): string {
  if (!phone) return city;
  const number = `\u2066${phone}\u2069`;
  return city ? i18n.t('phoneAndCity', { ns: 'contacts', number, city }) : number;
}

const directory = { filters: DirectoryFilters, card: PartnerCard };

const customers = defineKanban({
  ...CLIENTS_KANBAN,
  emptyHelp: { titleKey: 'contacts:directory.emptyClients', bodyKeys: ['contacts:directory.start'] },
  className: 'o-contacts-page',
  directory,
  subtitle: (row) => contactSubtitle(row.phone, CLIENTS_KANBAN.subtitle(row)),
});
const suppliers = defineKanban({
  ...FOURNISSEURS_KANBAN,
  emptyHelp: { titleKey: 'contacts:directory.emptySuppliers', bodyKeys: ['contacts:directory.start'] },
  className: 'o-contacts-page',
  directory,
  subtitle: (row) => contactSubtitle(row.phone, FOURNISSEURS_KANBAN.subtitle(row)),
});

export const SCREENS: AppScreens = {
  contacts: { list: CLIENTS_LIST, kanban: customers, form: CONTACT_FORM },
  fournisseurs: { list: FOURNISSEURS_LIST, kanban: suppliers, form: SUPPLIER_FORM },
  ...Object.fromEntries(Object.entries(CONFIG_LISTS).map(([id, list]) => [id, { list }])),
};
