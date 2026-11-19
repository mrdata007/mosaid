// The full "verification" catalogue, added when a screen that needs it loads (imported first by screens.ts; i18n/index.ts).
import data from '../fr/verification.json';
import { addNamespace } from '../index';

addNamespace('verification', data);
