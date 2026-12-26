// One customer and one supplier, whatever the app (UI audit round 2, H7): Ventes, Comptabilité, Achats and Contacts
// take the card, the tabs, the table and the record from here. The replica build keeps each app's own screens.
import '../../i18n/ns/contacts';
import '../../i18n/ns/crm';
import '../../i18n/ns/compta';
import '../../i18n/ns/ventes';
import '../../i18n/ns/achats';
import '../../i18n/ns/views';
import { lazy } from 'react';
import { i18n } from '../../i18n';
import { formatPhone } from '../../i18n/format';
import { defineKanban } from '../../views/kanban/types';
import { showStubs } from '../../views/replica';
import { FOURNISSEURS_KANBAN, supplierFormDef } from '../comptabilite/fournisseurs';
import { CLIENT_FORM, customerSmartButtons } from '../ventes/clients.form';
import { CLIENTS_KANBAN } from '../ventes/clients.list';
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
export const CUSTOMER_FORM = showStubs() ? CLIENT_FORM : withPartnerFieldMessages({
  ...CLIENT_FORM,
  actionMenuLabel: true,
  tabs: [...CLIENT_FORM.tabs, { ...classification, panel: CustomerClassification }],
  smartButtons: row => customerSmartButtons(row).map(button => button.id === 'invoices'
    ? { ...button, searchCaption: invoiceCaption(row) }
    : button),
});
const supplier = supplierFormDef(CLIENT_FORM as never);
export const SUPPLIER_FORM = showStubs() ? supplier : withPartnerFieldMessages({
  ...supplier,
  actionMenuLabel: true,
  tabs: [...supplier.tabs, { ...classification, needs: [...classification.needs, 'purchases.view'], panel: SupplierClassification }],
});

// Keep the dialling prefix and spaced groups together, including in an Arabic card.
export function contactSubtitle(phone: string | null, city: string): string {
  if (!phone) return city;
  const number = `\u2066${formatPhone(phone)}\u2069`;
  return city ? i18n.t('phoneAndCity', { ns: 'contacts', number, city }) : number;
}

const directory = { filters: DirectoryFilters, card: PartnerCard };

export const CUSTOMER_KANBAN = showStubs() ? CLIENTS_KANBAN : defineKanban({
  ...CLIENTS_KANBAN,
  emptyHelp: { titleKey: 'contacts:directory.emptyClients', bodyKeys: ['contacts:directory.start'] },
  className: 'o-contacts-page',
  directory,
  subtitle: (row) => contactSubtitle(row.phone, CLIENTS_KANBAN.subtitle(row)),
});
export const SUPPLIER_KANBAN = showStubs() ? FOURNISSEURS_KANBAN : defineKanban({
  ...FOURNISSEURS_KANBAN,
  emptyHelp: { titleKey: 'contacts:directory.emptySuppliers', bodyKeys: ['contacts:directory.start'] },
  className: 'o-contacts-page',
  directory,
  subtitle: (row) => contactSubtitle(row.phone, FOURNISSEURS_KANBAN.subtitle(row)),
});
