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
  recordActionMenu: true,
  nameKey: 'parametres:app',
  icon: 'settings',
  hue: 'slate',
  needs: [],
  menu: [
    { id: 'general', labelKey: m('general'), action: 'general' },
    // 1130: who accepted which document (CGU, privacy, AI data, guidelines); any member sees their own
    { id: 'documents-acceptes', labelKey: m('documents-acceptes'), action: 'documents-acceptes' },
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
    {
      // audit S4: the AI assistants' connections and log (0098)
      id: 'assistants-ia',
      labelKey: m('assistants-ia'),
      children: [
        { id: 'mes-connexions-ia', labelKey: m('mes-connexions-ia'), action: 'mes-connexions-ia' },
        { id: 'connexions-ia', labelKey: m('connexions-ia'), action: 'connexions-ia' },
        { id: 'journal-ia', labelKey: m('journal-ia'), action: 'journal-ia' },
      ],
    },
  ],
  screenLoaders: { general: () => import('./general').then((m) => ({ general: { page: m.GeneralSettingsPage } })) },
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    general: { titleKey: 'parametres:general.title', needs: [], anyOf: ['users.manage', 'company.edit'], views: [] },
    'documents-acceptes': { titleKey: m('documents-acceptes'), needs: [], views: [] },
    // P-11: List (default) · Kanban
    utilisateurs: { titleKey: m('utilisateurs'), needs: [...MANAGE], views: ['list', 'kanban'], refViews: ['list', 'kanban'] },
    'nouvel-utilisateur': { titleKey: 'parametres:newPerson.title', needs: [...MANAGE], views: [] },
    roles: { titleKey: m('roles'), needs: [...MANAGE], views: ['list'], refViews: ['list'] },
    appareils: { titleKey: m('appareils'), needs: [...MANAGE], views: ['list'], refViews: ['list'] },
    // 0106: the phone sign-up links still usable, each can be cancelled (Mosaid only, no reference screen)
    inscriptions: { titleKey: m('inscriptions'), needs: [...MANAGE], views: ['list'], refViews: ['list'] },
    // P-20: List (default) · Kanban (one company: the list only)
    societes: { titleKey: m('societes'), needs: ['company.edit'], views: ['list'], refViews: ['list', 'kanban'] },
    // S4: any member sees his own assistant connections (the server refuses the shop phone); ai_log.view the rest
    'mes-connexions-ia': { titleKey: m('mes-connexions-ia'), needs: [], views: ['list'], refViews: ['list'] },
    'connexions-ia': { titleKey: m('connexions-ia'), needs: ['ai_log.view'], views: ['list'], refViews: ['list'] },
    'journal-ia': { titleKey: m('journal-ia'), needs: ['ai_log.view'], views: ['list'], refViews: ['list'] },
  },
};
