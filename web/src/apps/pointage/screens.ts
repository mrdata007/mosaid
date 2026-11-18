// The Pointage screens, loaded on first use of the app (its own chunk, bundle budget).
import type { AppScreens } from '../registry';
import { MonthPage, ProposalsPage, SheetsPage } from './office';
import { RollCallPage } from './rollcall';

export const SCREENS: AppScreens = {
  appel: { page: RollCallPage },
  'a-valider': { page: SheetsPage },
  journaliers: { page: ProposalsPage },
  mois: { page: MonthPage },
};
