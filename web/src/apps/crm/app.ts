// CRM (plan 2026-11-18-plan-new-apps.md §5; contract ops/crm.ts; database 0145). The tile, its menus and actions;
// the screens load on first use (screens.ts, one lazy chunk). Live: Mon pipeline (CR-01 drag board by stage, CR-02
// list, CR-10 form), Mes activités (CR-04), Mes devis / Clients (the Ventes screens), Prévision (CR-20, cards by
// month of expected close), Analyse du pipeline (CR-21, grouped list with the server's sums), Étapes, Étiquettes
// (CR-31), Motifs de la perte (CR-32), Paramètres (CR-90) and the sales roster (CR-03 / CR-30). Rights:
// crm.view opens the app (own cards; crm.view_all every card), crm.manage writes cards and tags, crm.configure
// (admin template) the stages and lost reasons; the database decides.
import { showStubs } from '../../views/replica';
import type { PermissionCode } from '../permissions';
import type { ActionDef, AppDef, LabelKey, MenuNode, ViewType } from '../registry';

const m = (id: string): LabelKey => `crm:menu.${id}` as LabelKey;
const leaf = (id: string, action = id, replicaOnly = false): MenuNode => ({ id, labelKey: m(id), action, ...(replicaOnly ? { replicaOnly: true as const } : {}) });
const head = (id: string, children: MenuNode[]): MenuNode => ({ id, labelKey: m(id), children });
const act = (titleKey: LabelKey, needs: PermissionCode[], views: ViewType[] = [], extra: Partial<ActionDef> = {}): ActionDef => ({ titleKey, needs, views, ...extra });

export const CRM: AppDef = {
  id: 'crm',
  nameKey: 'crm:app',
  icon: 'sales',
  hue: 'teal',
  needs: ['crm.view'],
  menu: [
    head('ventes-menu', [
      leaf('pipeline'), leaf('mes-activites'), leaf('mes-devis'),
      // Keep the reference preview for a representative. Only roster managers may open the live editor.
      leaf('equipes', 'apercu-equipes', true),
      ...(showStubs() ? [] : [{ id: 'gestion-equipes', labelKey: m('equipes'), action: 'equipes' }]),
      leaf('clients'),
      // 1635: what Google and the phone brought, sorted by hand into Clients or Mes opportunités
      leaf('contacts-a-trier'),
    ]),
    head('analyse-menu', [leaf('prevision'), leaf('analyse')]),
    head('configuration-menu', [leaf('parametres'), leaf('etapes'), leaf('etiquettes'), leaf('motifs')]),
  ],
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    // CR-01 kanban (the drag board, default) · CR-02 list
    pipeline: act(m('pipeline'), ['crm.view'], ['kanban', 'list'], { refViews: ['kanban', 'list'] }),
    // CR-04: the cards where I have a planned activity
    'mes-activites': act(m('mes-activites'), ['crm.view'], ['list'], { refViews: ['list'] }),
    // the Ventes screens (opened in Ventes)
    'mes-devis': act(m('mes-devis'), ['crm.view', 'sales.view']),
    clients: act(m('clients'), ['crm.view', 'sales.view']),
    'contacts-a-trier': act(m('contacts-a-trier'), ['crm.view', 'crm.manage']),
    // CR-20: cards by month of expected close
    prevision: act(m('prevision'), ['crm.view'], ['kanban', 'list'], { refViews: ['kanban', 'list'], initialQuery: 'g=close_month' }),
    // CR-21: the pipeline grouped by stage (count and expected revenue per group from the server)
    analyse: act(m('analyse'), ['crm.view'], ['list'], { refViews: ['list'], initialQuery: 'g=stage' }),
    etapes: act(m('etapes'), ['crm.configure']),
    etiquettes: act(m('etiquettes'), ['crm.manage']),
    motifs: act(m('motifs'), ['crm.configure']),
    'apercu-equipes': act(m('equipes'), ['crm.manage'], [], { replicaOnly: true }),
    equipes: act(m('equipes'), ['crm.configure', 'crm.view_all', 'users.manage']),
    parametres: act(m('parametres'), ['crm.configure']),
  },
};
