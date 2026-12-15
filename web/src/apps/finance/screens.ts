import '../../i18n/ns/accueil';
import '../../i18n/ns/views';
import type { AppScreens } from '../registry';
import { FinanceHome, financePage } from './home';
import { InstrumentExposure } from './InstrumentExposure';

export const SCREENS: AppScreens = {
  resume: { page: financePage(FinanceHome) },
  instruments: { page: financePage(InstrumentExposure) },
};
