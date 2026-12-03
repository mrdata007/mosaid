// The Paie screens, loaded on first use of the app (its own chunk, bundle budget).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/paie';
import '../../i18n/ns/views';
import type { AppScreens } from '../registry';
import { PaieSettingsPage } from './reglages';
import { OccasionalPage } from './occasionnels';
import { CnssPage } from './cnss';
import { DeclarationPage } from './declaration';
import { ReprisePage } from './reprise';
import { PaiePage } from './runs';

export const SCREENS: AppScreens = {
  mois: { page: PaiePage },
  reglages: { page: PaieSettingsPage },
  occasionnels: { page: OccasionalPage },
  cnss: { page: CnssPage },
  declaration: { page: DeclarationPage },
  reprise: { page: ReprisePage },
};
