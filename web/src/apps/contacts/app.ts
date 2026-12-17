// Contacts (catalogue contacts.md K-00 … K-27; plan 4b Block 3). One Odoo-look app over the two partner kinds the
// database keeps apart: Contacts = the customers (customers.list / customers.get, the Ventes screens) and
// Fournisseurs = the suppliers (suppliers.list / suppliers.get, the Comptabilité screens). There is no single
// partner list op, so the reference's one res.partner list becomes two menu entries (gaps K-00).
// Configuration groups the editable company directory and protected company bank accounts.
import type { PermissionCode } from '../permissions';
import type { ActionDef, AppDef, LabelKey, MenuNode, ViewType } from '../registry';

const m = (id: string): LabelKey => `contacts:menu.${id}` as LabelKey;
const stub = (id: string): MenuNode => ({ id, labelKey: m(id), action: id, replicaOnly: true });
const act = (titleKey: LabelKey, needs: PermissionCode[], views: ViewType[], refViews?: ViewType[]): ActionDef => ({ titleKey, needs, views, ...(refViews ? { refViews } : {}) });

/** Original list layouts used in the reference build. */
export const CONTACTS_STUBS = ['etiquettes', 'civilites', 'secteurs', 'pays', 'etats', 'groupes-pays', 'banques', 'comptes-bancaires'] as const;

export const CONTACTS: AppDef = {
  id: 'contacts',
  nameKey: 'contacts:app',
  icon: 'documents',
  hue: 'teal',
  needs: ['partners.view'],
  menu: [
    { id: 'contacts', labelKey: m('contacts'), action: 'contacts' },
    // Mosaid: the suppliers live on their own op (K-00 gaps: one list in the reference)
    { id: 'fournisseurs', labelKey: m('fournisseurs'), action: 'fournisseurs' },
    {
      id: 'configuration',
      labelKey: m('configuration'),
      children: [
        { id: 'classement', labelKey: 'contacts:config.hub', action: 'classement' },
        stub('etiquettes'),
        stub('civilites'),
        stub('secteurs'),
        { id: 'h-localisation', labelKey: m('h-localisation'), children: [stub('pays'), stub('etats'), stub('groupes-pays')] },
        { id: 'h-comptes', labelKey: m('h-comptes'), children: [stub('banques'), { id: 'comptes-bancaires', labelKey: m('comptes-bancaires'), action: 'comptes-bancaires' }] },
      ],
    },
  ],
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    // K-01 / K-02: Kanban (default) · Liste · Carte (never: it writes) · Activité (stub)
    contacts: act('contacts:menu.contacts', ['partners.view'], ['kanban', 'list'], ['kanban', 'list', 'activity']),
    // suppliers.list needs purchases.view (it carries the purchase counters)
    fournisseurs: act('contacts:menu.fournisseurs', ['partners.view', 'purchases.view'], ['kanban', 'list'], ['kanban', 'list', 'activity']),
    ...(Object.fromEntries(CONTACTS_STUBS.map((id) => [id, act(m(id), ['partners.view'], ['list'], ['list'])])) as Record<string, ActionDef>),
    classement: act('contacts:config.hub', ['partners.view', 'partners.edit'], []),
    'comptes-bancaires': act(m('comptes-bancaires'), ['partners.view', 'cash.manage'], []),
  },
};
