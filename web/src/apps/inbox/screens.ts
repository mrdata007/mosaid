// The Boîte de réception screens, loaded on first use of the app (its own chunk, bundle budget).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/inbox';
import '../../i18n/ns/views';
import type { AppScreens } from '../registry';
import { InboxPage } from './pages';
import { ProposalsPage } from './proposals';

export const SCREENS: AppScreens = {
  boite: { page: InboxPage },
  'propositions-ia': { page: ProposalsPage },
};
