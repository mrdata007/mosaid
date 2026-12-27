// The Projet screens, loaded on first use of the app (its own chunk, bundle budget).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/projet';
import '../../i18n/ns/views';
import type { AppScreens } from '../registry';
import { ProjectBoard } from './board';
import { AnalysePage, TagsPage } from './config';
import { PROJECT_FORM, PROJETS_KANBAN, PROJETS_LIST } from './projects';
import { MES_TACHES_KANBAN, MES_TACHES_LIST, TACHES_CALENDAR, TACHES_KANBAN, TACHES_LIST, TASK_FORM } from './tasks';
import { LINE_FORM, LINES_LIST, PER_EMPLOYEE_LIST, TO_VALIDATE_LIST } from './timesheets';
import './projets.css';
import '../tag-colors.css';

export const SCREENS: AppScreens = {
  projets: { list: PROJETS_LIST, kanban: PROJETS_KANBAN, form: PROJECT_FORM },
  'config-projets': { list: PROJETS_LIST, kanban: PROJETS_KANBAN, form: PROJECT_FORM },
  'taches-projet': { page: ProjectBoard },
  'mes-taches': { list: MES_TACHES_LIST, kanban: MES_TACHES_KANBAN, calendar: { ...TACHES_CALENDAR, prefsKey: 'projet.mesTaches.calendar' }, form: TASK_FORM },
  taches: { list: TACHES_LIST, kanban: TACHES_KANBAN, calendar: TACHES_CALENDAR, form: TASK_FORM },
  feuilles: { list: LINES_LIST, form: LINE_FORM },
  'a-valider': { list: TO_VALIDATE_LIST, form: LINE_FORM },
  'par-employe': { list: PER_EMPLOYEE_LIST },
  analyse: { page: AnalysePage },
  etiquettes: { page: TagsPage },
};
