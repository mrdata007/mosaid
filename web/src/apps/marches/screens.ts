// The Marchés screens, loaded on first use of the app (its own chunk, bundle budget).
import type { AppScreens } from '../registry';
import { GUARANTEES_LIST } from './guarantees';
import { TENDER_FORM, TENDERS_KANBAN, TENDERS_LIST } from './tenders';
import './marches.css';

export const SCREENS: AppScreens = {
  'appels-offres': { kanban: TENDERS_KANBAN, list: TENDERS_LIST, form: TENDER_FORM },
  cautions: { list: GUARANTEES_LIST },
};
