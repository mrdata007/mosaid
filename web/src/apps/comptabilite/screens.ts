// The Comptabilité screens, loaded on first use of the app (its own chunk, plan W-D4b §5 bundle budget).
// Customer invoices and customers are the Ventes records: the same form / list definitions.
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/compta';
import '../../i18n/ns/inventaire';
import '../../i18n/ns/ventes';
import '../../i18n/ns/views';
import { CustomerBalance } from './CustomerBalance';
import { lazy } from 'react';
import { reports } from './ledger/model';
import type { AppScreens } from '../registry';
import { CLIENT_FORM } from '../ventes/clients.form';
import { CLIENTS_KANBAN, CLIENTS_LIST } from '../ventes/clients.list';
import { FACTURE_FORM } from '../ventes/factures.form';
import { AVOIRS_LIST, FACTURES_LIST, PAIEMENT_FORM, PAIEMENT_FOURNISSEUR_FORM, PAIEMENTS_FOURNISSEURS_LIST, PAIEMENTS_LIST } from './clients';
import { PARAMETRES, TAXES_LIST } from './configuration';
import { ComptaDashboard } from './dashboard';
import { BILL_FORM, FACTURES_FOURNISSEURS_LIST, FOURNISSEURS_KANBAN, FOURNISSEURS_LIST, REFUND_FORM, REMBOURSEMENTS_LIST, supplierFormDef } from './fournisseurs';
import './money.css';
import { FacturesHorsDelai } from './hors-delai';
import { PaiementsProposes } from './paiements-proposes';
import { ChequesEmis } from './cheques-emis';
import { LettresBanque } from './lettres-banque';
import { PORTEFEUILLE_KANBAN, PORTEFEUILLE_LIST } from './portefeuille';
import './portfolio.css';
import '../../views/bureau/bureau.css';
import './journals.css';
import { BalanceClients, BalanceFournisseurs, RapportTaxes } from './rapports';
import { ReleveClient } from './releve';
import { RelancesPage } from './relances';
import { REMISE_FORM, REMISES_LIST } from './remises';

import { BankAccounts } from './bank-accounts';
import { Carnets } from './carnets';
import { BankStatements } from './bank-statements';
import { FinanceAlertsPage } from './finance/FinanceAlertsPage';
import { FinanceLettersPage } from './finance/FinanceLettersPage';
import { FinanceSettingsPage } from './finance/FinanceSettingsPage';
import { CashForecastPage } from './cash-forecast/CashForecastPage';
import { ClosePeriod } from './ledger/ClosePeriod';

const LedgerReports = lazy(() => import('./ledger/reports').then((m) => ({ default: m.LedgerReports })));
const VatReturn = lazy(() => import('./ledger/VatReturn').then((m) => ({ default: m.VatReturn })));

const CLIENTS_WITH_DETAILS: typeof CLIENTS_KANBAN = { ...CLIENTS_KANBAN, cardAction: CustomerBalance };

export const SCREENS: AppScreens = {
  'cloture-periode': { page: ClosePeriod },
  'declaration-tva': { page: VatReturn },
  rapprocher: { page: BankStatements },
  'comptes-bancaires': { page: BankAccounts },
  carnets: { page: Carnets },
  'lettres-finance': { page: FinanceLettersPage },
  'alertes-finance': { page: FinanceAlertsPage },
  'reglages-finance': { page: FinanceSettingsPage },
  'tresorerie-previsionnelle': { page: CashForecastPage },
  ...Object.fromEntries(reports.map((id) => [id, { page: LedgerReports }])),
  'tableau-de-bord': { page: ComptaDashboard },
  factures: { list: FACTURES_LIST, form: FACTURE_FORM },
  avoirs: { list: AVOIRS_LIST, form: FACTURE_FORM },
  paiements: { list: PAIEMENTS_LIST, form: PAIEMENT_FORM },
  'paiements-proposes': { page: PaiementsProposes },
  'lettres-banque': { page: LettresBanque },
  clients: { list: CLIENTS_LIST, kanban: CLIENTS_WITH_DETAILS, form: CLIENT_FORM },
  'paiements-fournisseurs': { list: PAIEMENTS_FOURNISSEURS_LIST, form: PAIEMENT_FOURNISSEUR_FORM },
  'factures-fournisseurs': { list: FACTURES_FOURNISSEURS_LIST, form: BILL_FORM },
  remboursements: { list: REMBOURSEMENTS_LIST, form: REFUND_FORM },
  parametres: { settings: PARAMETRES },
  taxes: { list: TAXES_LIST },
  portefeuille: { list: PORTEFEUILLE_LIST, kanban: PORTEFEUILLE_KANBAN },
  remises: { list: REMISES_LIST, form: REMISE_FORM },
  'cheques-emis': { page: ChequesEmis },
  'releve-client': { page: ReleveClient },
  relances: { page: RelancesPage },
  'factures-hors-delai': { page: FacturesHorsDelai },
  'balance-clients': { page: BalanceClients },
  'balance-fournisseurs': { page: BalanceFournisseurs },
  'rapport-taxes': { page: RapportTaxes },
  fournisseurs: { list: FOURNISSEURS_LIST, kanban: FOURNISSEURS_KANBAN, form: supplierFormDef(CLIENT_FORM as never) },
};
