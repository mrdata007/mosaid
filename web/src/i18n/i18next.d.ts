// Typed keys: t('app.nope') does not compile (plan W-D6). Resources come from the French catalogue.
import 'i18next';
import type { defaultNS, resources } from './index';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: typeof defaultNS;
    resources: (typeof resources)['fr'];
  }
}
