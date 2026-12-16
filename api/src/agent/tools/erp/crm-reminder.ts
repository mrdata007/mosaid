import { activityTypesList, mePermissions, opportunitiesGet } from '@erp/contract';
import { reminderDate, validReminderDate } from '../../crm-reminder-request.js';
import { ToolStop, type Lang, type Prepared, type ReadOp } from './shared.js';

const displayable = (value: string) => value.trim() && value.length <= 200 &&
  !/[\p{C}\p{Zl}\p{Zp}]|(?![0-9])\p{Nd}/u.test(value);

export async function prepareCrmReminder(
  read: ReadOp, lang: Lang, input: { opportunityId: string; request: string }, now: Date,
): Promise<Prepared> {
  const dueDate = reminderDate(input.request);
  if (!dueDate || !validReminderDate(dueDate, now)) throw new ToolStop('invalid_date');
  const rights = await read(mePermissions, {});
  if (!rights.includes('crm.view') || !rights.includes('chatter.post')) throw new ToolStop('denied');
  const { opportunityId } = input;
  const card = await read(opportunitiesGet, { opportunityId });
  if (!card || card.id !== opportunityId) throw new ToolStop('not_found');
  if (card.archived || card.state !== 'open') throw new ToolStop('invalid_transition');
  const kinds = (await read(activityTypesList, {})).filter(k => k.active && k.key === 'reminder');
  const type = kinds[0];
  if (!type || kinds.length !== 1) throw new ToolStop('invalid_transition');
  if (!displayable(card.name) || !displayable(type.name)) throw new ToolStop('invalid_input');

  const ar = lang === 'ar';
  const title = ar ? 'إضافة تذكير شخصي' : 'Ajouter un rappel personnel';
  return {
    requiredPermission: 'chatter.post',
    payload: { opportunityId, activityTypeId: type.id, dueDate },
    preview: {
      title,
      summary: [ar ? 'التذكير مسند إليك فقط. لن يتم الاتصال بالعميل.' :
        'Ce rappel vous est attribué. Aucun message ne sera envoyé au client.'],
      diff: [
        { field: 'opportunity', label: ar ? 'الفرصة' : 'Opportunité', before: null, after: card.name },
        { field: 'activity', label: ar ? 'النشاط' : 'Activité', before: null, after: type.name },
        { field: 'dueDate', label: ar ? 'التاريخ' : 'Échéance', before: null, after: dueDate },
      ],
      amounts: [], needsPin: false, reversible: true,
      records: [{ type: 'opportunity', id: opportunityId, label: ar ? 'الفرصة' : 'Opportunité',
        route: '/a/crm/pipeline', change: 'update' }],
    },
  };
}
