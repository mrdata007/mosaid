// The Contacts screens, loaded on first use of the app (its own chunk). Customers and suppliers are the Ventes /
// Comptabilité records: the same list, kanban and form definitions (no second copy of a partner screen).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/contacts';
import '../../i18n/ns/crm';
import '../../i18n/ns/compta';
import '../../i18n/ns/ventes';
import '../../i18n/ns/views';
import { lazy } from 'react';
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

const CustomerClassification = lazy(() => import('./ClassificationPanel').then((m) => ({ default: m.CustomerClassification })));
const SupplierClassification = lazy(() => import('./ClassificationPanel').then((m) => ({ default: m.SupplierClassification })));
const classification = {
  id: 'classification',
  labelKey: 'contacts:config.tab',
  needs: ['partners.view', 'partners.edit'],
  when: (rec: { id: string } | null) => rec !== null,
} as const;

// G10: the same forms, with the field messages of form.ts (phone rule, one message per legal id).
const CONTACT_FORM = withPartnerFieldMessages({
  ...CLIENT_FORM,
  tabs: [...CLIENT_FORM.tabs, { ...classification, panel: CustomerClassification }],
  smartButtons: row => customerSmartButtons(row).map(button => button.id === 'invoices'
    ? { ...button, searchCaption: invoiceCaption(row) }
    : button),
});
const supplier = supplierFormDef(CLIENT_FORM as never);
const SUPPLIER_FORM = withPartnerFieldMessages({
  ...supplier,
  tabs: [...supplier.tabs, { ...classification, needs: [...classification.needs, 'purchases.view'], panel: SupplierClassification }],
});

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

const ContactAccounts = lazy(() => import('./ContactAccounts').then((mod) => ({ default: mod.ContactAccounts })));

const DirectorySettings = lazy(() => import('./DirectorySettings').then((mod) => ({ default: mod.DirectorySettings })));

export const SCREENS: AppScreens = {
  contacts: { list: CLIENTS_LIST, kanban: customers, form: CONTACT_FORM },
  fournisseurs: { list: FOURNISSEURS_LIST, kanban: suppliers, form: SUPPLIER_FORM },
  ...Object.fromEntries(Object.entries(CONFIG_LISTS).map(([id, list]) => [id, { list, page: DirectorySettings }])),
  classement: { page: DirectorySettings },
  'comptes-bancaires': { page: ContactAccounts },
};
