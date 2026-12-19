// The Paramètres screens, loaded on first use of the app (its own chunk).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/parametres';
import '../../i18n/ns/capture';
import '../../i18n/ns/onboarding';
import '../../i18n/ns/accueil';
import '../../i18n/ns/views';
import type { AppScreens } from '../registry';
import { AI_CONNECTIONS_LIST, AI_LOG_LIST, MY_CONNECTION_FORM, MY_CONNECTIONS_LIST } from './ai';
import { COMPANIES_LIST, COMPANY_FORM } from './company';
import { DEVICE_FORM, DEVICES_LIST } from './devices';
import { DocumentsAcceptedPage } from './documents';
import { ENROLMENT_FORM, ENROLMENTS_LIST } from './enrolments';
import { GeneralSettingsPage } from './general';
import { settingsList } from './list-banner';
import { NewPersonPage } from './new-person';
import { ROLE_FORM, RolesPage } from './roles';
import { USER_FORM, USERS_KANBAN, USERS_LIST } from './users';
import './parametres.css';

export const SCREENS: AppScreens = {
  general: { page: GeneralSettingsPage },
  'documents-acceptes': { page: DocumentsAcceptedPage },
  utilisateurs: { list: settingsList(USERS_LIST), kanban: USERS_KANBAN, form: USER_FORM },
  'nouvel-utilisateur': { page: NewPersonPage },
  roles: { page: RolesPage, form: ROLE_FORM },
  appareils: { list: settingsList(DEVICES_LIST), form: DEVICE_FORM },
  inscriptions: { list: settingsList(ENROLMENTS_LIST), form: ENROLMENT_FORM },
  societes: { list: settingsList(COMPANIES_LIST), form: COMPANY_FORM },
  'mes-connexions-ia': { list: settingsList(MY_CONNECTIONS_LIST), form: MY_CONNECTION_FORM },
  'connexions-ia': { list: settingsList(AI_CONNECTIONS_LIST) },
  'journal-ia': { list: settingsList(AI_LOG_LIST) },
};
