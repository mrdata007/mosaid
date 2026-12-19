// Capture (Mosaid Capture, Slice 1B): lazy-loaded phone-first upload and "À valider" review app.
// Gated strictly on capture:enabled (populated by capture.status().on === true in the shell).
import type { AppDef } from '../registry';

export const CAPTURE: AppDef = {
  id: 'capture',
  nameKey: 'capture:app',
  icon: 'documents',
  hue: 'indigo',
  needs: [],
  anyOf: ['inbox.submit', 'inbox.view'],
  capability: 'capture-enabled',
  menu: [
    { id: 'capturer', labelKey: 'capture:menu.upload', action: 'capturer' },
    { id: 'a-valider', labelKey: 'capture:menu.review', action: 'a-valider' },
  ],
  loadScreens: () => import('./screens').then((m) => m.SCREENS),
  actions: {
    capturer: { titleKey: 'capture:upload.title', needs: ['inbox.submit'], capability: 'capture-enabled', views: [] },
    'a-valider': { titleKey: 'capture:review.title', needs: [], anyOf: ['inbox.submit', 'inbox.view'], capability: 'capture-enabled', views: [] },
  },
};
