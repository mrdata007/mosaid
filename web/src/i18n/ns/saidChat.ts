// Lazy i18n namespace loader for the floating Said chat box (FR + AR).
import { addNamespace, i18n } from '../index';
import ar from '../ar/saidChat.json';
import fr from '../fr/saidChat.json';

addNamespace('saidChat', fr);
i18n.addResourceBundle('ar', 'saidChat', ar, true, true);
