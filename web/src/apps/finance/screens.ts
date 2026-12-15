import '../../i18n/ns/accueil';
import '../../i18n/ns/views';
import type { AppScreens } from '../registry';
import { FinanceHome } from './home';

export const SCREENS: AppScreens = {
  resume: { page: FinanceHome },
};
