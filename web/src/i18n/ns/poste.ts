// The full "poste" catalogue, added when the Poste de travail screen loads (imported first by screens.ts; i18n/index.ts).
import data from '../fr/poste.json';
import { addNamespace } from '../index';

addNamespace('poste', data);
