// The Marchés screens, loaded on first use of the app (its own chunk, bundle budget).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/marches';
import '../../i18n/ns/compta';
import '../../i18n/ns/views';
import type { AppScreens } from '../registry';
import { AiCostsPage } from './ai-costs';
import { AnalysePage } from './analyse';
import { AiProposalPage } from './ai-review';
import { ConfigurationPage } from './config';
import { GUARANTEE_FORM, GUARANTEES_KANBAN, GUARANTEES_LIST } from './guarantees';
import { NOTICE_FORM, NOTICES_KANBAN, NOTICES_LIST } from './notices';
import { EcheancesPage, PiecesPage } from './pages';
import { RecoPage } from './reco';
import { TENDER_FORM, TENDERS_KANBAN, TENDERS_LIST } from './tenders';
import './marches.css';
import './notices.css';
import './reco.css';
import './analyse.css';

export const SCREENS: AppScreens = {
  'appels-offres': { kanban: TENDERS_KANBAN, list: TENDERS_LIST, form: TENDER_FORM },
  avis: { kanban: NOTICES_KANBAN, list: NOTICES_LIST, form: NOTICE_FORM },
  recommandes: { page: RecoPage },
  analyse: { page: AnalysePage },
  cautions: { list: GUARANTEES_LIST, kanban: GUARANTEES_KANBAN, form: GUARANTEE_FORM },
  echeances: { page: EcheancesPage },
  pieces: { page: PiecesPage },
  configuration: { page: ConfigurationPage },
  'couts-ia': { page: AiCostsPage },
  ia: { page: AiProposalPage },
};
