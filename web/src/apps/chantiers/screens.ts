// The Chantiers screens, loaded on first use of the app (its own chunk, bundle budget).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/chantiers';
import '../../i18n/ns/inventaire';
import '../../i18n/ns/projet';
import '../../i18n/ns/views';
import type { AppScreens } from '../registry';
import { CHANTIER_FORM, CHANTIERS_KANBAN, CHANTIERS_LIST } from './chantiers';
import { REQUEST_FORM, REQUESTS_LIST, RequestPage } from './requests';
import { TerrainPage } from './terrain';
import './chantiers.css';

export const SCREENS: AppScreens = {
  chantiers: { kanban: CHANTIERS_KANBAN, list: CHANTIERS_LIST, form: CHANTIER_FORM },
  terrain: { page: TerrainPage },
  demandes: { list: REQUESTS_LIST, form: REQUEST_FORM },
  demande: { page: RequestPage },
};
