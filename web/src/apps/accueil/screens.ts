// The Accueil screen, loaded on first use (its own chunk, bundle budget).
import type { AppScreens } from '../registry';
import { AccueilPage } from './page';

export const SCREENS: AppScreens = {
  accueil: { page: AccueilPage },
};
