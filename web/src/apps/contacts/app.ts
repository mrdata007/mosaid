// Contacts (catalogue contacts.md K-00 … K-27; plan 4b Block 3). One Odoo-look app over the two partner kinds the
// database keeps apart: Contacts = the customers (customers.list / customers.get, the Ventes screens) and
// Fournisseurs = the suppliers (suppliers.list / suppliers.get, the Comptabilité screens). There is no single
// partner list op, so the reference's one res.partner list becomes two menu entries (gaps K-00). Configuration
// (étiquettes, civilités, secteurs, pays, états, groupes de pays, banques, comptes bancaires): no table in the
// database: stub lists of the replica build only. The map view (K-03) is never built (it writes in the reference).
import type { PermissionCode } from '../permissions';
import type { ActionDef, AppDef, LabelKey, MenuNode, ViewType } from '../registry';

const m = (id: string): LabelKey => `contacts:menu.${id}` as LabelKey;
const stub = (id: string): MenuNode => ({ id, labelKey: m(id), action: id, replicaOnly: true });
const act = (titleKey: LabelKey, needs: PermissionCode[], views: ViewType[], refViews?: ViewType[]): ActionDef => ({ titleKey, needs, views, ...(refViews ? { refViews } : {}) });

/** The Configuration lists of the reference (K-20 … K-27): replica build only. */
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
        stub('etiquettes'),
        stub('civilites'),
        stub('secteurs'),
        { id: 'h-localisation', labelKey: m('h-localisation'), children: [stub('pays'), stub('etats'), stub('groupes-pays')] },
        { id: 'h-comptes', labelKey: m('h-comptes'), children: [stub('banques'), stub('comptes-bancaires')] },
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
  },
};
