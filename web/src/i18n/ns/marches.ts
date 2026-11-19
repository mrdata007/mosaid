// The full "marches" catalogue, added when a screen that needs it loads (imported first by screens.ts; i18n/index.ts).
import data from '../fr/marches.json';
import { addNamespace } from '../index';

addNamespace('marches', data);
