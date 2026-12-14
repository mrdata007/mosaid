// The Calculateur screens, loaded on first use of the app (its own chunk, bundle budget).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/calc';
import '../../i18n/ns/views';
import '../../views/bureau/bureau.css';
import type { AppScreens } from '../registry';
import { CalcPage } from './page';
import { PriceListsPage } from './pricelists';
import { RatesPage } from './rates';
import { SettingsPage } from './settings';
import { UnvaluedPage } from './unvalued';

export const SCREENS: AppScreens = {
  calculs: { page: CalcPage },
  tarifs: { page: RatesPage },
  'sans-valeur': { page: UnvaluedPage },
  'listes-prix': { page: PriceListsPage },
  reglages: { page: SettingsPage },
};
