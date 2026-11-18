// The Ventes screens (list and form definitions), loaded on first use of the app: its own chunk
// (plan W-D4b §5 bundle budget). The registry keeps only the menu and the actions' rights.
import type { AppScreens } from '../registry';
import { DEVIS_FORM } from './devis.form';
import { DEVIS_KANBAN } from './devis.kanban';
import { DEVIS_LIST } from './devis.list';

export const SCREENS: AppScreens = {
  devis: { list: DEVIS_LIST, form: DEVIS_FORM, kanban: DEVIS_KANBAN },
};
