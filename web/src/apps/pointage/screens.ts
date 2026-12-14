// The Pointage screens, loaded on first use of the app (its own chunk, bundle budget).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/pointage';
import '../../i18n/ns/views';
import type { AppScreens } from '../registry';
import { MonthPage, ProposalsPage, SheetsPage } from './office';
import { RollCallPage } from './rollcall';
import '../../views/bureau/bureau.css';
import './attendance.css';

export const SCREENS: AppScreens = {
  appel: { page: RollCallPage },
  'a-valider': { page: SheetsPage },
  journaliers: { page: ProposalsPage },
  mois: { page: MonthPage },
};
