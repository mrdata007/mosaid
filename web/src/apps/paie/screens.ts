// The Paie screens, loaded on first use of the app (its own chunk, bundle budget).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/paie';
import '../../i18n/ns/views';
import type { AppScreens } from '../registry';
import { PaieSettingsPage } from './reglages';
import { OccasionalPage } from './occasionnels';
import { DeclarationPage } from './declaration';
import { PaiePage } from './runs';

export const SCREENS: AppScreens = {
  mois: { page: PaiePage },
  reglages: { page: PaieSettingsPage },
  occasionnels: { page: OccasionalPage },
  declaration: { page: DeclarationPage },
};
