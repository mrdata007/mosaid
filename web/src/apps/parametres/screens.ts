// The Paramètres screens, loaded on first use of the app (its own chunk).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/parametres';
import '../../i18n/ns/views';
import type { AppScreens } from '../registry';
import { COMPANIES_LIST, COMPANY_FORM } from './company';
import { DEVICE_FORM, DEVICES_LIST } from './devices';
import { ENROLMENT_FORM, ENROLMENTS_LIST } from './enrolments';
import { GeneralSettingsPage } from './general';
import { NewPersonPage } from './new-person';
import { ROLE_FORM, RolesPage } from './roles';
import { USER_FORM, USERS_KANBAN, USERS_LIST } from './users';
import './parametres.css';

export const SCREENS: AppScreens = {
  general: { page: GeneralSettingsPage },
  utilisateurs: { list: USERS_LIST, kanban: USERS_KANBAN, form: USER_FORM },
  'nouvel-utilisateur': { page: NewPersonPage },
  roles: { page: RolesPage, form: ROLE_FORM },
  appareils: { list: DEVICES_LIST, form: DEVICE_FORM },
  inscriptions: { list: ENROLMENTS_LIST, form: ENROLMENT_FORM },
  societes: { list: COMPANIES_LIST, form: COMPANY_FORM },
};
