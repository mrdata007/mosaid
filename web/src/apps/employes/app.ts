// Employés (catalogue employes.md E-00 … E-36; plan 4b Block 3). Live: Employés (kanban / list / form on
// workers.list / workers.save, C2a) and the new-employee page. Ali's RH rules: employees.view reads, employees.edit
// changes, wages only with wages.view (changed with wages.edit), the ID card photo never here. Replica build only
// (no table in the database, gaps E-00): Départements, Organigramme, Contrats, the Configuration lists. Congés,
// Présences, Notes de frais and Paie are other apps (catalogued, not built).
import type { ActionDef, AppDef, LabelKey, MenuNode } from '../registry';

/** The Configuration lists of the reference (E-30 … E-36): replica build only. */
export const EMPLOYES_STUB_IDS = ['lieux', 'raisons-depart', 'postes', 'types-emploi', 'horaires', 'plans', 'badges'] as const;

const m = (id: string): LabelKey => `employes:menu.${id}` as LabelKey;
const stub = (id: string): MenuNode => ({ id, labelKey: m(id), action: id, replicaOnly: true });
const stubAction = (id: string): ActionDef => ({ titleKey: m(id), needs: ['employees.view'], views: ['list'], refViews: ['list'] });

export const EMPLOYES: AppDef = {
  id: 'employes',
  nameKey: 'employes:app',
  icon: 'documents',
  hue: 'violet',
  needs: ['employees.view'],
  menu: [
    { id: 'employes-menu', labelKey: m('employes-menu'), children: [{ id: 'employes', labelKey: m('employes'), action: 'employes' }, { id: 'photo-manquante', labelKey: m('photo-manquante'), action: 'photo-manquante' }, stub('organigramme'), stub('contrats')] },
    stub('departements'),
    {
      id: 'configuration',
      labelKey: m('configuration'),
      children: [
        { id: 'h-employe', labelKey: m('h-employe'), children: [stub('config-departements'), stub('lieux'), stub('raisons-depart')] },
        { id: 'h-recrutement', labelKey: m('h-recrutement'), children: [stub('postes'), stub('types-emploi')] },
        { id: 'h-contrats', labelKey: m('h-contrats'), children: [stub('horaires')] },
        { id: 'h-planning', labelKey: m('h-planning'), children: [stub('plans')] },
        { id: 'h-defis', labelKey: m('h-defis'), children: [stub('badges')] },
      ],
    },
  ],
  loadScreens: () => import('./screens').then((x) => x.SCREENS),
  actions: {
    // E-01 / E-02: Kanban (default) · Liste · Activité · Graphique · Pivot · Hiérarchie (only the first two built)
    // tabNeeds: the record form's Paie tab (payroll.view) says so to the assistant's page context (no pay to a model)
    employes: { titleKey: m('employes'), needs: ['employees.view'], views: ['kanban', 'list'], refViews: ['kanban', 'list', 'activity', 'graph', 'pivot'], tabNeeds: ['payroll.view'] },
    // 0198: employees still on the silhouette (made by an import); for who may add the photo
    'photo-manquante': { titleKey: m('photo-manquante'), needs: ['employees.edit'], views: ['list'], tabNeeds: ['payroll.view'] },
    nouveau: { titleKey: 'employes:new.title', needs: ['employees.edit'], views: [] },
    departements: stubAction('departements'),
    'config-departements': { ...stubAction('config-departements'), titleKey: m('departements') },
    organigramme: { titleKey: m('organigramme'), needs: ['employees.view'], views: [] },
    contrats: { titleKey: m('contrats'), needs: ['employees.view'], views: [] },
    ...(Object.fromEntries(EMPLOYES_STUB_IDS.map((id) => [id, stubAction(id)])) as Record<string, ActionDef>),
  },
};
