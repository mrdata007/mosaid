// Marchés publics (plan new-apps §6.6 M-MP-00; Verdict MP1 web brief W10a). The tile, its menus and actions; the
// screens load on first use (screens.ts, one lazy chunk). Live: Appels d'offres (M-MP-01 board with drag, M-MP-02
// list, M-MP-10 form, create dialog, M-MP-11 lost dialog), Cautions (W10b: M-MP-40 list / board / form with "Argent
// bloqué en banque"), Échéances (M-MP-03), Pièces à renouveler (vault.expiring, drive.view), Configuration (M-MP-90).
// MP3 (contracts and décomptes, contracts.view): Marchés (M-MP-20 list / board by status, M-MP-21 form), Décomptes
// (list, M-MP-31 form), Paiements (M-MP-50), and the attachement form (M-MP-30, no menu: opened from its contract).
// Replica build only (not built): Avis publiés (W10c, after MI1), Analyse (MP4). No Odoo reference: our own M- ids.
// Every right is the server's (tenders.view / manage / submit, contracts.view / manage / post, costs.view).
import type { PermissionCode } from '../permissions';
import type { ActionDef, AppDef, LabelKey, MenuNode, ViewType } from '../registry';

const m = (id: string): LabelKey => `marches:menu.${id}` as LabelKey;
const leaf = (id: string, replicaOnly = false): MenuNode => ({ id, labelKey: m(id), action: id, ...(replicaOnly ? { replicaOnly: true as const } : {}) });
const head = (id: string, children: MenuNode[]): MenuNode => ({ id, labelKey: m(id), children });
const act = (id: string, needs: PermissionCode[], views: ViewType[] = [], refViews?: ViewType[]): ActionDef => ({ titleKey: m(id), needs, views, ...(refViews ? { refViews } : {}) });

export const MARCHES: AppDef = {
  id: 'marches',
  nameKey: 'marches:app',
  icon: 'documents',
  hue: 'teal',
  needs: ['tenders.view'],
  menu: [
    head('ao-menu', [leaf('appels-offres'), leaf('avis', true)]),
    leaf('contrats'),
    leaf('cautions'),
    leaf('decomptes'),
    leaf('paiements'),
    leaf('echeances'),
    leaf('pieces'),
    leaf('analyse', true),
    leaf('configuration'),
  ],
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    // M-MP-01 board by stage (default) · M-MP-02 list
    'appels-offres': act('appels-offres', [], ['kanban', 'list'], ['kanban', 'list']),
    cautions: act('cautions', [], ['list', 'kanban'], ['list']),
    echeances: act('echeances', []),
    pieces: act('pieces', ['drive.view']),
    configuration: act('configuration', ['tenders.manage']),
    avis: act('avis', []),
    // M-MP-20 list (default) · board by status
    contrats: act('contrats', ['contracts.view'], ['list', 'kanban'], ['list', 'kanban']),
    decomptes: act('decomptes', ['contracts.view'], ['list'], ['list']),
    paiements: act('paiements', ['contracts.view']),
    // M-MP-30: the attachement form, opened from its contract (no menu entry)
    attachements: act('attachements', ['contracts.view']),
    analyse: act('analyse', []),
  },
};
