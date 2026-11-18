// Projet (catalogue projet.md PR-00 … PR-90; plan new-apps W8, Verdict PJ1 web brief). The tile, its menus and
// actions; the screens load on first use (screens.ts, one lazy chunk). Live: Projets (PR-01 kanban / PR-02 list,
// PR-10 form with Bilan / Journal / Feuilles de temps, PR-11 create dialog), the board of one project with the
// drag (PR-T05 … T08), Mes tâches / Toutes les tâches (PR-20 list, PR-21 cards, PR-23 calendar), the task form
// (PR-30 / PR-31), Feuilles de temps (FT-02 lines, FT-03 À valider, FT-10 line form, FT-20 per employee),
// Analyse des tâches (PR-40), Étiquettes (PR-50). Replica build only: Paramètres (PR-90), Types d'activités
// (PR-51), Plans d'activité (PR-52). Every member reads projects, tasks, stages and tags (§4); the writes are the
// server's (projects.manage, projects.close, tasks.manage, timesheets.log / approve, costs.view).
import type { PermissionCode } from '../permissions';
import type { ActionDef, AppDef, LabelKey, MenuNode, ViewType } from '../registry';

const m = (id: string): LabelKey => `projet:menu.${id}` as LabelKey;
const leaf = (id: string, action = id, replicaOnly = false): MenuNode => ({ id, labelKey: m(id), action, ...(replicaOnly ? { replicaOnly: true as const } : {}) });
const head = (id: string, children: MenuNode[]): MenuNode => ({ id, labelKey: m(id), children });
const act = (titleKey: LabelKey, needs: PermissionCode[], views: ViewType[] = [], refViews?: ViewType[]): ActionDef => ({ titleKey, needs, views, ...(refViews ? { refViews } : {}) });

/** PR-20: List · Kanban · Calendar · (Gantt · Carte: no view) · Pivot · Graphique · Activity. */
const TASK_VIEWS: ViewType[] = ['list', 'kanban', 'calendar', 'pivot', 'graph', 'activity'];

export const PROJET: AppDef = {
  id: 'projet',
  nameKey: 'projet:app',
  icon: 'documents',
  hue: 'pink',
  needs: [],
  menu: [
    leaf('projets'),
    head('taches-menu', [leaf('mes-taches'), leaf('taches')]),
    // Mosaid: the timesheets of the jobs live here (Odoo has them in its own app)
    head('feuilles-menu', [leaf('feuilles'), leaf('a-valider'), leaf('par-employe')]),
    head('analyse-menu', [leaf('analyse')]),
    head('configuration-menu', [
      leaf('parametres', 'parametres', true),
      leaf('config-projets'),
      leaf('etiquettes'),
      leaf('types-activites', 'types-activites', true),
      leaf('plans-activite', 'plans-activite', true),
    ]),
  ],
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    // PR-01 kanban (default) · PR-02 list
    projets: act(m('projets'), [], ['kanban', 'list'], ['kanban', 'list']),
    'config-projets': act(m('projets'), ['projects.manage'], ['list', 'kanban'], ['list', 'kanban']),
    // the board of one project (?p=<id>), opened from a project card or the "Tâches" smart button
    'taches-projet': act(m('taches'), []),
    'mes-taches': act(m('mes-taches'), [], ['kanban', 'list', 'calendar'], ['kanban', 'list', 'calendar', 'activity']),
    taches: act(m('taches'), [], ['list', 'kanban', 'calendar'], TASK_VIEWS),
    feuilles: act(m('feuilles'), ['timesheets.log'], ['list'], ['list']),
    'a-valider': act(m('a-valider'), ['timesheets.approve'], ['list'], ['list']),
    'par-employe': act(m('par-employe'), ['timesheets.log'], ['list'], ['list']),
    analyse: act(m('analyse'), []),
    etiquettes: act(m('etiquettes'), ['projects.manage']),
    parametres: act(m('parametres'), ['projects.manage']),
    'types-activites': act(m('types-activites'), ['projects.manage']),
    'plans-activite': act(m('plans-activite'), ['projects.manage']),
  },
};
