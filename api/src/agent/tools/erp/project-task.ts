import { mePermissions, projectsGet, taskStagesList } from '@erp/contract';
import { ToolStop, type Lang, type Prepared, type ReadOp } from './shared.js';

function label(s: string) {
  if (!s.trim() || s.length > 200 || /[\p{C}\p{Zl}\p{Zp}]|(?![0-9])\p{Nd}/u.test(s))
    throw new ToolStop('invalid_input');
  return s;
}

export async function prepareProjectTask(read: ReadOp, lang: Lang, input: { projectId: string; title: string }): Promise<Prepared> {
  if (!(await read(mePermissions, {})).includes('tasks.manage')) throw new ToolStop('denied');
  const { projectId, title } = input;
  const project = await read(projectsGet, { projectId });
  if (!project || project.id !== projectId || !['draft', 'accepted'].includes(project.status)) throw new ToolStop('invalid_transition');
  const stage = (await read(taskStagesList, { projectId }))[0];
  if (!stage || stage.isClosed) throw new ToolStop('invalid_transition');
  const ar = lang === 'ar';
  const heading = ar ? 'إنشاء مهمة' : 'Créer une tâche';
  return {
    requiredPermission: 'tasks.manage',
    payload: { projectId, title, stageId: stage.id },
    preview: {
      title: heading,
      summary: [ar ? 'مهمة بدون إسناد أو موعد نهائي.' : 'Tâche sans affectation ni échéance.'],
      diff: [
        { field: 'project', label: ar ? 'المشروع' : 'Projet', before: null, after: label(project.name) },
        { field: 'title', label: ar ? 'المهمة' : 'Tâche', before: null, after: label(title) },
        { field: 'stage', label: ar ? 'المرحلة' : 'Étape', before: null, after: label(stage.name) },
      ],
      amounts: [], needsPin: false, reversible: false,
      records: [{ type: 'project_task', id: null, label: heading, route: '/a/projet/taches', change: 'create' }],
    },
  };
}
