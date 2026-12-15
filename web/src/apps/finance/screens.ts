import '../../i18n/ns/accueil';
import '../../i18n/ns/views';
import { currentLanguage, loadArabicNamespace } from '../../i18n';
import type { AppScreens } from '../registry';
import { FinanceHome } from './home';

export const SCREENS: AppScreens = { resume: { page: FinanceHome } };

export async function financeScreens(): Promise<AppScreens> {
  // The shell already has the Arabic menu labels when this lazy page first opens.
  if (currentLanguage() === 'ar') await loadArabicNamespace('accueil');
  return SCREENS;
}
