// The Contacts screens, loaded on first use of the app (its own chunk). Customers and suppliers are the Ventes /
// Comptabilité records: the same list, kanban and form definitions (no second copy of a partner screen).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/contacts';
import '../../i18n/ns/crm';
import '../../i18n/ns/compta';
import '../../i18n/ns/ventes';
import '../../i18n/ns/achats';
import '../../i18n/ns/views';
import { withArabic } from '../../i18n';
import { lazy } from 'react';
import type { AppScreens } from '../registry';
import { FOURNISSEURS_LIST } from '../comptabilite/fournisseurs';
import { CLIENTS_LIST } from '../ventes/clients.list';
import { CONFIG_LISTS } from './config';
import { CUSTOMER_FORM, CUSTOMER_KANBAN, SUPPLIER_FORM, SUPPLIER_KANBAN } from './partners';

export { contactSubtitle } from './partners';

const BankAccounts = lazy(() => withArabic(import('../comptabilite/bank-accounts')).then((mod) => ({ default: mod.BankAccounts })));

const DirectorySettings = lazy(() => withArabic(import('./DirectorySettings')).then((mod) => ({ default: mod.DirectorySettings })));

export const SCREENS: AppScreens = {
  contacts: { list: CLIENTS_LIST, kanban: CUSTOMER_KANBAN, form: CUSTOMER_FORM },
  fournisseurs: { list: FOURNISSEURS_LIST, kanban: SUPPLIER_KANBAN, form: SUPPLIER_FORM },
  ...Object.fromEntries(Object.entries(CONFIG_LISTS).map(([id, list]) => [id, { list, page: DirectorySettings }])),
  classement: { page: DirectorySettings },
  'comptes-bancaires': { page: BankAccounts },
};
