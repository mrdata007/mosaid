// Chantiers (construction plan §7, slice CW1; Mosaid only, no Odoo reference: replica-spec M-CW-00). A chantier
// IS a project (same id) with an address, lots, a team and a site store; the project's own screens stay in Projet
// (smart button). Live: Chantiers (M-CW-01 kanban / M-CW-02 list, M-CW-10 form with the tabs Lots, Équipe, Stock du
// chantier, Demandes; M-CW-11 "Nouveau chantier"), Sur le chantier (M-CW-30: the site chief's phone page, big
// buttons), Demandes de matériaux (M-CW-20 list, M-CW-21 form: Commander / Transférer / Refuser; M-CW-22 the
// phone request). Every read follows the site row rule of the database (a site the caller may not see is absent);
// every write is the server's (sites.manage, site_requests.draft, purchases.manage, stock.post + PIN).
// Not yet: the "construction pack" company setting that shows this tile (no field in me.company: gaps M-CW-00);
// today the tile follows sites.view.
import type { PermissionCode } from '../permissions';
import type { ActionDef, AppDef, LabelKey, MenuNode, ViewType } from '../registry';

const m = (id: string): LabelKey => `chantiers:menu.${id}` as LabelKey;
const leaf = (id: string, action = id): MenuNode => ({ id, labelKey: m(id), action });
const act = (titleKey: LabelKey, needs: PermissionCode[], views: ViewType[] = [], refViews?: ViewType[]): ActionDef => ({ titleKey, needs, views, ...(refViews ? { refViews } : {}) });

export const CHANTIERS: AppDef = {
  id: 'chantiers',
  nameKey: 'chantiers:app',
  icon: 'stock',
  hue: 'slate',
  needs: ['sites.view'],
  menu: [leaf('chantiers'), leaf('terrain'), leaf('demandes')],
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    // M-CW-01 kanban (default) · M-CW-02 list; the form M-CW-10 at /a/chantiers/chantiers/<projectId>
    chantiers: act(m('chantiers'), ['sites.view'], ['kanban', 'list'], ['kanban', 'list']),
    // M-CW-30: the site chief's phone page (?p=<projectId> = one site)
    terrain: act(m('terrain'), ['sites.view']),
    // M-CW-20 list, M-CW-21 form at /a/chantiers/demandes/<requestId>
    demandes: act(m('demandes'), ['sites.view'], ['list'], ['list']),
    // M-CW-22: a new request from the phone (?p=<projectId>); no menu entry (button on M-CW-30 / M-CW-20)
    demande: act(ck('request.new'), ['site_requests.draft']),
  },
};

function ck(s: string): LabelKey {
  return `chantiers:${s}` as LabelKey;
}
