import '../../i18n/ns/accueil';
import '../../i18n/ns/views';
import { currentLanguage, loadArabicNamespace } from '../../i18n';
import type { AppScreens } from '../registry';
import { Margins } from './Margins';
import { FinanceHome, financePage } from './home';
import { BankGaps } from './BankGaps';
import { CashThirteenWeeks } from './CashThirteenWeeks';
import { InstrumentExposure } from './InstrumentExposure';
import { TaxSocial } from './TaxSocial';
import { Receivables } from './Receivables';

export const SCREENS: AppScreens = {
  resume: { page: financePage(FinanceHome, 'weekly.title') },
  fiscalite: { page: financePage(TaxSocial, 'taxSocial.title') },
  creances: { page: financePage(Receivables, 'moneyReceivables.title') },
  instruments: { page: financePage(InstrumentExposure, 'exposure.title') },
  rapprochement: { page: financePage(BankGaps, 'bankGaps.title') },
  tresorerie: { page: financePage(CashThirteenWeeks, 'cashWeeks.title') },
  marges: { page: financePage(Margins, 'margins.title') },
};

export async function financeScreens(): Promise<AppScreens> {
  // The shell already has the Arabic menu labels when this lazy page first opens.
  if (currentLanguage() === 'ar') await loadArabicNamespace('accueil');
  return SCREENS;
}
