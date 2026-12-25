// The Poste de travail screen, loaded on first use of the app (its own chunk, bundle budget).
// Catalogue first (i18n/index.ts): the text this screen reads loads with it.
import '../../i18n/ns/poste';
import '../../i18n/ns/views';
import type { AppScreens } from '../registry';
import { PostePage } from './poste';

export const SCREENS: AppScreens = {
  travail: { page: PostePage },
};
