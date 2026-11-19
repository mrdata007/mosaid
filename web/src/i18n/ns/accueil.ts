// The full "accueil" catalogue, added when a screen that needs it loads (imported first by screens.ts; i18n/index.ts).
import data from '../fr/accueil.json';
import { addNamespace } from '../index';

addNamespace('accueil', data);
