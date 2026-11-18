// The Vérification screens, loaded on first use of the app (its own chunk, bundle budget).
import type { AppScreens } from '../registry';
import { HistoryPage, WaitingPage } from './pages';

export const SCREENS: AppScreens = {
  attente: { page: WaitingPage },
  historique: { page: HistoryPage },
};
