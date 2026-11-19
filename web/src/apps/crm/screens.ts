// The CRM screens, loaded on first use of the app (its own chunk, bundle budget).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/crm';
import '../../i18n/ns/views';
import type { AppScreens } from '../registry';
import { PIPELINE_KANBAN } from './board';
import { ClientsRedirect, MesDevisRedirect, ReasonsPage, StagesPage, TagsPage } from './config';
import { ACTIVITES_LIST, ANALYSE_LIST, OPP_FORM, PIPELINE_LIST, PREVISION_KANBAN, PREVISION_LIST } from './opportunities';
import './crm.css';

export const SCREENS: AppScreens = {
  pipeline: { list: PIPELINE_LIST, kanban: PIPELINE_KANBAN, form: OPP_FORM },
  'mes-activites': { list: ACTIVITES_LIST, form: OPP_FORM },
  'mes-devis': { page: MesDevisRedirect },
  clients: { page: ClientsRedirect },
  prevision: { list: PREVISION_LIST, kanban: PREVISION_KANBAN, form: OPP_FORM },
  analyse: { list: ANALYSE_LIST, form: OPP_FORM },
  etapes: { page: StagesPage },
  etiquettes: { page: TagsPage },
  motifs: { page: ReasonsPage },
};
