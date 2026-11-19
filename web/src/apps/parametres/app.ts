// Paramètres (catalogue parametres.md P-00 … P-21; plan 4b Block 3, journey J06 users / access rights). Mosaid's
// account admin in the Odoo places: Paramètres généraux (P-01), Utilisateurs & Sociétés › Utilisateurs (people.*,
// P-11 / P-12), Rôles (roles.*, in the place of Odoo's Groupes P-13 / P-14: owner-only editing), Appareils (devices,
// enrolment links / QR, revocation; Mosaid only), Codes d'inscription (0106: unused links, cancel) and Sociétés (P-20 / P-21, me.company). Owners hold every code; a
// users.manage holder manages people within his own rights (the database decides per person: manageable). Never an
// e-mail invitation: a new device gets a one-time link / QR shown on the screen.
import type { AppDef, LabelKey } from '../registry';

const m = (id: string): LabelKey => `parametres:menu.${id}` as LabelKey;
const MANAGE = ['users.manage'] as const;

export const PARAMETRES: AppDef = {
  id: 'parametres',
  nameKey: 'parametres:app',
  icon: 'settings',
  hue: 'slate',
  needs: [],
  menu: [
    { id: 'general', labelKey: m('general'), action: 'general' },
    {
      id: 'utilisateurs-societes',
      labelKey: m('utilisateurs-societes'),
      children: [
        { id: 'utilisateurs', labelKey: m('utilisateurs'), action: 'utilisateurs' },
        { id: 'roles', labelKey: m('roles'), action: 'roles' },
        { id: 'appareils', labelKey: m('appareils'), action: 'appareils' },
        { id: 'inscriptions', labelKey: m('inscriptions'), action: 'inscriptions' },
        { id: 'societes', labelKey: m('societes'), action: 'societes' },
      ],
    },
  ],
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    general: { titleKey: 'parametres:general.title', needs: [], anyOf: ['users.manage', 'company.edit'], views: [] },
    // P-11: List (default) · Kanban
    utilisateurs: { titleKey: m('utilisateurs'), needs: [...MANAGE], views: ['list', 'kanban'], refViews: ['list', 'kanban'] },
    'nouvel-utilisateur': { titleKey: 'parametres:newPerson.title', needs: [...MANAGE], views: [] },
    roles: { titleKey: m('roles'), needs: [...MANAGE], views: ['list'], refViews: ['list'] },
    appareils: { titleKey: m('appareils'), needs: [...MANAGE], views: ['list'], refViews: ['list'] },
    // 0106: the phone sign-up links still usable, each can be cancelled (Mosaid only, no reference screen)
    inscriptions: { titleKey: m('inscriptions'), needs: [...MANAGE], views: ['list'], refViews: ['list'] },
    // P-20: List (default) · Kanban (one company: the list only)
    societes: { titleKey: m('societes'), needs: ['company.edit'], views: ['list'], refViews: ['list', 'kanban'] },
  },
};
