// The Vérification screens, loaded on first use of the app (its own chunk, bundle budget).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/verification';
import '../../i18n/ns/compta';
import '../../i18n/ns/marches';
import '../../i18n/ns/views';
import type { AppScreens } from '../registry';
import { HistoryPage, WaitingPage } from './pages';

export const SCREENS: AppScreens = {
  attente: { page: WaitingPage },
  historique: { page: HistoryPage },
};
