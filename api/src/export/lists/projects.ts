import { column, type Column } from '../columns.js';
import { choice } from './labels.js';
import * as value from './values.js';

const fmtSwitchDate = (v: unknown): string => {
  const s = String(v ?? '');
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : s;
};

export const projects: Record<string, Column[]> = {
  'projects.list': [
    column('name', 'Projet', 'المشروع'),
    column('customer', 'Client', 'الزبون', 'text', 'customerName'),
    column('manager', 'Responsable', 'المسؤول', 'text', 'managerName'),
    column('allocated', 'Minutes allouées', 'الدقائق المخصصة', 'int', 'allocatedMinutes'),
    column('spent', 'Minutes passées', 'الدقائق المستهلكة', 'int', 'spentMinutes'),
    column('costBasis', 'Base des coûts', 'أساس التكاليف', 'text', (r, lang) => {
      if (!r.costBasisMarker || !r.costBasisSwitchDate) return null;
      const d = fmtSwitchDate(r.costBasisSwitchDate);
      if (r.costBasisMarker === 'ttc_before_switch') {
        return lang === 'fr' ? `Valorisé TTC (avant le ${d})` : `مُقيَّم مع الضريبة (قبل ${d})`;
      }
      if (r.costBasisMarker === 'restated_at_switch') {
        return lang === 'fr' ? `Passé en hors taxe le ${d}` : `مُحوَّل إلى دون الضريبة في ${d}`;
      }
      return null;
    }),
    choice('status', 'Statut', 'الحالة', 'project'),
    choice('health', 'Santé', 'وضع المشروع', 'health'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
  'tasks.list': [
    column('title', 'Tâche', 'المهمة'),
    column('name', 'Nom', 'الاسم', 'text', 'title'),
    column('project', 'Projet', 'المشروع', 'text', 'projectName'),
    column('stage', 'Étape', 'المرحلة', 'text', 'stageName'),
    column('assignees', 'Responsables', 'المسؤولون', 'text', value.assignees),
    column('deadline', 'Échéance', 'تاريخ الاستحقاق', 'date'),
    column('planned', 'Minutes prévues', 'الدقائق المقدرة', 'int', 'plannedMinutes'),
    column('spent', 'Minutes passées', 'الدقائق المستهلكة', 'int', 'spentMinutes'),
    choice('state', 'État', 'الحالة', 'taskState'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
  'timesheets.list': [
    column('date', 'Date', 'التاريخ', 'date', 'workDate'),
    column('employee', 'Employé', 'الموظف', 'text', 'employeeName'),
    column('project', 'Projet', 'المشروع', 'text', 'projectName'),
    column('task', 'Tâche', 'المهمة', 'text', 'taskTitle'),
    column('note', 'Description', 'الوصف'),
    column('hours', 'Durée (minutes)', 'المدة بالدقائق', 'int', 'minutes'),
    column('labour', 'Coût de main-d’œuvre', 'تكلفة اليد العاملة', 'money', 'labourCentimes', ['costs.view']),
    choice('overlap', 'Chevauchement', 'تداخل', 'yesNo', 'overlapsSteps'),
    choice('cost', 'Coût en attente', 'التكلفة قيد الانتظار', 'yesNo', 'costPending', ['costs.view']),
    choice('status', 'Statut', 'الحالة', 'lineStatus'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
  'chantiers.list': [
    choice('status', 'Statut', 'الحالة', 'chantierStatus', 'projectStatus'),
    column('number', 'Numéro', 'الرقم', 'code', value.number),
    column('name', 'Chantier', 'الورش'),
    column('city', 'Ville', 'المدينة'),
    column('chief', 'Chef de chantier', 'رئيس الورش', 'text', 'siteChiefName'),
    column('progress', 'Avancement (%)', 'نسبة التقدم', 'qty', value.progress),
    column('requests', 'Demandes ouvertes', 'الطلبات المفتوحة', 'int', 'openRequests'),
    column('start', 'Début prévu', 'البداية المتوقعة', 'date', 'plannedStart'),
    column('id', 'Identifiant', 'المعرف', 'code', 'projectId'),
  ],
  'site_requests.list': [
    column('number', 'Numéro', 'الرقم', 'code', 'displayNumber'),
    column('project', 'Chantier', 'الورش', 'text', 'projectName'),
    column('askedBy', 'Demandeur', 'صاحب الطلب', 'text', 'askedByName'),
    column('neededOn', 'Date de besoin', 'تاريخ الحاجة', 'date'),
    column('lines', 'Lignes', 'السطور', 'int', 'lineCount'),
    column('date', 'Création', 'الإنشاء', 'datetime', 'createdAt'),
    choice('status', 'Statut', 'الحالة', 'requestStatus'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
};
