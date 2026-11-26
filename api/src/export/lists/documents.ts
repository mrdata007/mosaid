import { column, type Column } from '../columns.js';
import { choice } from './labels.js';

export const documents: Record<string, Column[]> = {
  'drive_documents.list': [
    column('name', 'Nom', 'الاسم'),
    column('docType', 'Type de document', 'نوع الوثيقة', 'text', 'docType'),
    column('folder', 'Dossier', 'المجلد', 'text', 'folderName'),
    column('issuedOn', 'Émis le', 'تاريخ الإصدار', 'date'),
    column('expiresOn', 'Échéance', 'تاريخ الانتهاء', 'date'),
    choice('expiry', 'Validité', 'الصلاحية', 'expiry', 'expiryState'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
  'activities.mine': [
    column('record', 'Document', 'المستند', 'text', 'recordLabel'),
    column('type', 'Type d’activité', 'نوع النشاط', 'text', 'typeName'),
    column('summary', 'Résumé', 'الملخص'),
    column('dueDate', 'Échéance', 'الأجل', 'date'),
    choice('state', 'État', 'الحالة', 'activity', 'dueState'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
};
