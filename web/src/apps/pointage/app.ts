// Pointage (CW2; Mosaid only, no Odoo reference: replica-spec M-PT-00; plan-construction C-6 / C-7, M-CH-20..22).
// Site: Appel du jour (attendance.draft: the chief's roll call on the site phone, phone width first). Office
// (attendance.approve): Feuilles à valider, Nouveaux journaliers, État du mois (+ CSV export). Wages only with
// wages.view (the server sends no figure otherwise). The tile shows with either code.
import type { AppDef, LabelKey } from '../registry';

const m = (id: string): LabelKey => `pointage:menu.${id}` as LabelKey;

export const POINTAGE: AppDef = {
  id: 'pointage',
  nameKey: 'pointage:app',
  icon: 'documents',
  hue: 'teal',
  needs: [],
  menu: [
    { id: 'appel', labelKey: m('appel'), action: 'appel' },
    { id: 'a-valider', labelKey: m('aValider'), action: 'a-valider' },
    { id: 'journaliers', labelKey: m('journaliers'), action: 'journaliers' },
    { id: 'mois', labelKey: m('mois'), action: 'mois' },
  ],
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    appel: { titleKey: 'pointage:roll.title', needs: ['attendance.draft'], views: [] },
    'a-valider': { titleKey: 'pointage:office.sheetsTitle', needs: ['attendance.approve'], views: [] },
    journaliers: { titleKey: 'pointage:office.proposalsTitle', needs: ['attendance.approve'], views: [] },
    mois: { titleKey: 'pointage:month.title', needs: ['attendance.approve'], views: [] },
  },
};
