// Marchés publics (plan new-apps §6.6 M-MP-00; Verdict MP1 web brief W10a). The tile, its menus and actions; the
// screens load on first use (screens.ts, one lazy chunk). Live: Appels d'offres (M-MP-01 board with drag, M-MP-02
// list, M-MP-10 form, create dialog, M-MP-11 lost dialog), Cautions (W10b: M-MP-40 list / board / form with "Argent
// bloqué en banque"), Échéances (M-MP-03), Pièces à renouveler (vault.expiring, drive.view), Configuration (M-MP-90).
// MP3 (contracts and décomptes, contracts.view): Marchés (M-MP-20 list / board by status, M-MP-21 form), Décomptes
// (list, M-MP-31 form), Paiements (M-MP-50), and the attachement form (M-MP-30, no menu: opened from its contract).
// Dossier du marché (M-MP-22, 0185 contracts.dossier, no menu: the contract's smart button).
// Avis publiés (§6.10 M-MP-05 / 06, notices.tsx). Recommandés (M-MP-07 / 08, reco.tsx) and Analyse (M-MP-60, analyse.tsx;
// plan 2026-11-19 marches-recommendations). No Odoo reference: our own M- ids. Every right is the server's (tenders.view / manage / submit, contracts.view / manage / post, costs.view).
// Marchés AI (0140 / 0141): the review of an AI proposal (ia, opened from the tender's IA tab, not in the menu) and
// Configuration › Coûts IA (ai.usage_summary, owner only: the menu needs ai_log.view, which no template role holds,
// and the page itself shows nothing to anyone but the owner).
import type { PermissionCode } from '../permissions';
import type { ActionDef, AppDef, LabelKey, MenuNode, ViewType } from '../registry';
import { AlertsBadge } from './alerts-badge';

const m = (id: string): LabelKey => `marches:menu.${id}` as LabelKey;
const leaf = (id: string, replicaOnly = false): MenuNode => ({ id, labelKey: m(id), action: id, ...(replicaOnly ? { replicaOnly: true as const } : {}) });
const head = (id: string, children: MenuNode[]): MenuNode => ({ id, labelKey: m(id), children });
const act = (id: string, needs: PermissionCode[], views: ViewType[] = [], refViews?: ViewType[]): ActionDef => ({ titleKey: m(id), needs, views, ...(refViews ? { refViews } : {}) });

export const MARCHES: AppDef = {
  id: 'marches',
  recordActionMenu: true,
  nameKey: 'marches:app',
  icon: 'documents',
  hue: 'teal',
  needs: ['tenders.view'],
  menu: [
    // test report R7: Recommandés (with its alerts badge) and Avis publiés are top-level entries; the board stays first (the opening screen)
    leaf('appels-offres'),
    { ...leaf('recommandes'), badge: AlertsBadge },
    leaf('avis'),
    leaf('dossiers'),
    leaf('contrats'),
    leaf('cautions'),
    leaf('decomptes'),
    leaf('paiements'),
    leaf('echeances'),
    leaf('pieces'),
    leaf('analyse'),
    head('config-menu', [{ id: 'configuration', labelKey: m('parametres'), action: 'configuration' }, leaf('couts-ia')]),
  ],
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    // M-MP-01 board by stage (default) · M-MP-02 list
    'appels-offres': act('appels-offres', [], ['kanban', 'list'], ['kanban', 'list']),
    cautions: act('cautions', [], ['list', 'kanban'], ['list']),
    echeances: act('echeances', []),
    pieces: act('pieces', ['drive.view']),
    configuration: act('configuration', ['tenders.manage']),
    // M-MP-05 cards (default) · list; M-MP-06 notice sheet (notices.tsx)
    'couts-ia': act('couts-ia', ['ai_log.view']),
    ia: act('ia', []),
    avis: act('avis', [], ['kanban', 'list']),
    // M-MP-07 Recommandés (marches_reco.list; the board above stays the opening screen); M-MP-08 its side panel (reco.tsx)
    recommandes: act('recommandes', []),
    // Dossiers (1627): one folder per client contract or project (folders.tsx; ?id= opens one)
    dossiers: act('dossiers', ['contracts.view']),
    // M-MP-20 list (default) · board by status
    contrats: act('contrats', ['contracts.view'], ['list', 'kanban'], ['list', 'kanban']),
    decomptes: act('decomptes', ['contracts.view'], ['list'], ['list']),
    paiements: act('paiements', ['contracts.view']),
    // M-MP-30: the attachement form, opened from its contract (no menu entry)
    attachements: act('attachements', ['contracts.view']),
    // M-MP-22: the Dossier du marché of one contract, opened from its smart button (no menu entry)
    dossier: act('dossier', ['contracts.view']),
    analyse: act('analyse', []),
  },
};
