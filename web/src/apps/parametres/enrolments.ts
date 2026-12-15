// Paramètres › Utilisateurs & Sociétés › Codes d'inscription (0106, Mosaid only; the list look of P-11): the phone
// sign-up links still usable (enrolments.list: not used, not expired, not cancelled; never the code itself). A
// link shown to the wrong person is withdrawn at once with "Annuler le lien" (enrolments.cancel, PIN again);
// manageable = the caller may cancel it (users.manage covering the person). Already cancelled or expired: ok
// (nothing done); already used: invalid_transition -> the list is read again. No client event (replay-safe).
import { enrolmentsCancel, enrolmentsList, type OpOutput } from '@erp/contract';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import type { FieldDef, FormDef } from '../../views/form/types';
import { defineLocalList, localPage, type LocalPage } from '../../views/list/types';
import type { ListQueryLike } from '../../views/search/model';
import type { LabelKey } from '../registry';

export type Enrolment = OpOutput<typeof enrolmentsList>[number];
const k = (s: string) => `parametres:enrolments.${s}` as LabelKey;
const MANAGE = ['users.manage'] as const;
const kindText = (e: Enrolment) => i18n.t(e.isShop ? 'users.kind.shop' : 'users.kind.person', { ns: 'parametres' });

export function enrolmentsPage(all: readonly Enrolment[], query: ListQueryLike): LocalPage<Enrolment> {
  const page = localPage([...all], { ...query, offset: 0, limit: all.length }, {
    search: { person: (e) => e.forName, label: (e) => e.label },
    sort: { person: (e) => e.forName, createdAt: (e) => e.createdAt, expiresAt: (e) => e.expiresAt },
  });
  const now = Date.now();
  const expired = (e: Enrolment) => Number(Date.parse(e.expiresAt) <= now);
  page.rows.sort((a, b) => expired(a) - expired(b));
  return { ...page, rows: page.rows.slice(query.offset, query.offset + query.limit) };
}

export const ENROLMENTS_LIST = defineLocalList({
  op: enrolmentsList,
  key: 'parametres.enrolments.list',
  rowId: (e: Enrolment) => e.id,
  columns: [
    { id: 'person', labelKey: k('columns.person'), widget: 'text', value: (e: Enrolment) => e.forName, sort: 'person', width: 220 },
    { id: 'label', labelKey: k('columns.label'), widget: 'text', value: (e: Enrolment) => e.label, grow: true },
    { id: 'createdBy', labelKey: k('columns.createdBy'), widget: 'text', value: (e: Enrolment) => e.createdByName, optional: 'show', width: 200 },
    { id: 'createdAt', labelKey: k('columns.createdAt'), widget: 'date', value: (e: Enrolment) => e.createdAt, sort: 'createdAt', optional: 'show', width: 170 },
    { id: 'state', labelKey: 'parametres:enrolStatus', widget: 'text', value: (e: Enrolment) => i18n.t(Date.parse(e.expiresAt) <= Date.now() ? 'codeExpired' : 'codeActive', { ns: 'parametres' }), width: 120 },
    { id: 'expiresAt', labelKey: k('columns.expiresAt'), widget: 'date', value: (e: Enrolment) => e.expiresAt, sort: 'expiresAt', width: 170 },
  ],
  page: (all, query) => enrolmentsPage(all, query),
  search: {
    filters: [],
    groupBys: [],
    searchFields: [
      { id: 'person', labelKey: k('search.person') },
      { id: 'label', labelKey: k('search.label') },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['person', 'createdAt', 'expiresAt'],
  defaultSort: { field: 'createdAt', dir: 'desc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  // a link is made from its person's form (Ajouter un appareil)
  noCreate: true,
  emptyHelp: { titleKey: 'parametres:listEmpty.enrolmentsTitle', bodyKeys: ['parametres:listEmpty.enrolmentsHelp'] },
});

function useEnrolment(id: string | null) {
  const q = useOp(enrolmentsList, {}, { enabled: id !== null });
  const data = id === null || q.data === undefined ? undefined : (q.data.find((e) => e.id === id) ?? null);
  return { data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
}

const ro = (id: string, get: (e: Enrolment) => string | null, widget: 'char' | 'date' = 'char'): FieldDef<Record<string, never>, Enrolment> => ({ id, labelKey: k(`fields.${id}`), widget, get: (_x, e) => (e ? get(e) : null), readOnly: () => true });

export const ENROLMENT_FORM: FormDef<Enrolment, Record<string, never>> = {
  key: 'parametres.enrolments.form',
  createStub: true,
  editNeeds: MANAGE,
  useRecord: useEnrolment,
  recordId: (e) => e.id,
  title: (e) => e?.label ?? null,
  toDraft: () => ({}),
  validate: () => ({}),
  save: (_c, _d, rec) => Promise.resolve(rec?.id ?? ''),
  canEdit: () => false,
  status: () => '',
  steps: [],
  extraSteps: [],
  banner: (e) => ({ tone: 'info', labelKey: k(e.manageable ? 'banner' : 'bannerNotYours') }),
  actions: (e) =>
    e?.manageable
      ? [
          {
            id: 'cancel',
            destructive: true,
            labelKey: k('cancel'),
            needs: MANAGE,
            confirm: { titleKey: k('cancelTitle'), bodyKey: k('cancelBody'), values: (x) => ({ label: x.label, name: x.forName }), confirmKey: k('cancel'), backKey: k('cancelBack') },
            run: (c, x) => c.callOp(enrolmentsCancel, { enrolmentId: x.id }),
            // used meanwhile: read again (it leaves the list)
            reloadOn: ['invalid_transition'],
            doneKey: k('cancelled'),
          },
        ]
      : [],
  left: [ro('person', (e) => e.forName), ro('kind', kindText), ro('createdBy', (e) => e.createdByName)],
  right: [ro('createdAt', (e) => e.createdAt, 'date'), ro('expiresAt', (e) => e.expiresAt, 'date')],
  tabs: [],
};
