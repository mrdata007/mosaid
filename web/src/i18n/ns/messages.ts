// The full "messages" catalogue, loaded lazily with the Messages screens and the bar's counter (i18n/index.ts).
import data from '../fr/messages.json';
import { addNamespace } from '../index';

addNamespace('messages', data);
