// The full "views" catalogue, added when a screen that needs it loads (imported first by the view engines and screens.ts; i18n/index.ts).
import data from '../fr/views.json';
import { addNamespace } from '../index';

addNamespace('views', data);
