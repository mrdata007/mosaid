// The Marchés screens, loaded on first use of the app (its own chunk, bundle budget).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/marches';
import '../../i18n/ns/compta';
import '../../i18n/ns/accueil';
import '../../i18n/ns/ventes';
import '../../i18n/ns/views';
import '../../i18n/ns/documents';
import type { AppScreens } from '../registry';
import { AiCostsPage } from './ai-costs';
import { AnalysePage } from './analyse';
import { AiProposalPage } from './ai-review';
import { ConfigurationPage } from './config';
import { CONTRACT_FORM, CONTRACTS_KANBAN, CONTRACTS_LIST } from './contracts';
import { ATTACHEMENT_FORM, DECOMPTE_FORM, DECOMPTES_LIST } from './decomptes';
import { DossierPage } from './dossier';
import { FoldersPage } from './folders';
import { GUARANTEE_FORM, GUARANTEES_KANBAN, GUARANTEES_LIST } from './guarantees';
import { NOTICE_FORM, NOTICES_KANBAN, NOTICES_LIST } from './notices';
import { EcheancesPage, PiecesPage } from './pages';
import { PaiementsPage } from './payments';
import { RecoPage } from './reco';
import { TENDER_FORM, TENDERS_KANBAN, TENDERS_LIST } from './tenders';
import '../../views/bureau/bureau.css';
import './marches.css';
import './notices.css';
import './reco.css';
import './analyse.css';
import './folders.css';

export const SCREENS: AppScreens = {
  'appels-offres': { kanban: TENDERS_KANBAN, list: TENDERS_LIST, form: TENDER_FORM },
  avis: { kanban: NOTICES_KANBAN, list: NOTICES_LIST, form: NOTICE_FORM },
  recommandes: { page: RecoPage },
  analyse: { page: AnalysePage },
  cautions: { list: GUARANTEES_LIST, kanban: GUARANTEES_KANBAN, form: GUARANTEE_FORM },
  echeances: { page: EcheancesPage },
  pieces: { page: PiecesPage },
  configuration: { page: ConfigurationPage },
  dossiers: { page: FoldersPage },
  contrats: { list: CONTRACTS_LIST, kanban: CONTRACTS_KANBAN, form: CONTRACT_FORM },
  decomptes: { list: DECOMPTES_LIST, form: DECOMPTE_FORM },
  paiements: { page: PaiementsPage },
  attachements: { form: ATTACHEMENT_FORM },
  dossier: { page: DossierPage },
  'couts-ia': { page: AiCostsPage },
  ia: { page: AiProposalPage },
};
