// The Fabrication screens, loaded on first use of the app (its own chunk, bundle budget). Products / variants are
// the Ventes lists with the Inventaire product form (same items, same ops; F-20 / F-22 = I-30 / I-32); Rebut is the
// Inventaire screen (F-12 = I-21, same action in the reference).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/fabrication';
import '../../i18n/ns/compta';
import '../../i18n/ns/inventaire';
import '../../i18n/ns/ventes';
import '../../i18n/ns/views';
import { REBUT_LIST, SCRAP_FORM } from '../inventaire/transferts';
import { INV_PRODUIT_FORM } from '../inventaire/stock';
import type { AppScreens } from '../registry';
import { PRODUITS_KANBAN, PRODUITS_LIST, VARIANTES_KANBAN, VARIANTES_LIST } from '../ventes/produits.list';
import { AtelierPage, RunOverviewPage } from './apercu';
import { DECONSTRUCTION_LIST, NOMENCLATURES_LIST } from './configuration';
import { ConsommationsPage } from './consommations';
import { ORDRE_FORM, ORDRES_KANBAN, ORDRES_LIST } from './ordres';
import { FICHE_FORM, FICHES_LIST } from './produits';
import '../../views/bureau/bureau.css';
import './fabrication.css';

export const SCREENS: AppScreens = {
  ordres: { list: ORDRES_LIST, kanban: ORDRES_KANBAN, form: ORDRE_FORM },
  'vue-ensemble': { page: RunOverviewPage },
  deconstruction: { list: DECONSTRUCTION_LIST },
  rebut: { list: REBUT_LIST, form: SCRAP_FORM },
  consommations: { page: ConsommationsPage },
  atelier: { page: AtelierPage },
  produits: { list: PRODUITS_LIST, kanban: PRODUITS_KANBAN, form: INV_PRODUIT_FORM },
  variantes: { list: VARIANTES_LIST, kanban: VARIANTES_KANBAN, form: INV_PRODUIT_FORM },
  nomenclatures: { list: NOMENCLATURES_LIST },
  fiches: { list: FICHES_LIST, form: FICHE_FORM },
};
