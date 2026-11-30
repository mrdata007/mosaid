import labels from 'virtual:i18n-labels';
import plan from './fr/plan.json';
import shell from './fr/shell.json';
import { i18n } from './index';

i18n.addResourceBundle('fr', 'shell', shell, true, true);
i18n.addResourceBundle('fr', 'plan', plan, true, true);
for (const [ns, data] of Object.entries(labels)) {
  i18n.addResourceBundle('fr', ns, data, true, false);
}
