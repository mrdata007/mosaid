// The Comptabilité screens, loaded on first use of the app (its own chunk, plan W-D4b §5 bundle budget).
import type { AppScreens } from '../registry';
import { ComptaDashboard } from './dashboard';

export const SCREENS: AppScreens = {
  'tableau-de-bord': { page: ComptaDashboard },
};
