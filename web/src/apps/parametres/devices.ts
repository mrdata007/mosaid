// Paramètres › Utilisateurs & Sociétés › Appareils (Mosaid: no Odoo screen; the list look of P-11): every enrolled
// device of the company (devices.list): personal phones, browsers, the shop phone and, from 0098 on, the AI
// assistants' connections (kind connector). "Révoquer" ends it for good (devices.revoke, PIN again); a new device
// is added from its person (enrolment link + QR on the person's form).
import { devicesList, devicesRevoke } from '@erp/contract';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import type { FieldDef, FormDef } from '../../views/form/types';
import { defineLocalList, type BadgeTone } from '../../views/list/types';
import type { Status } from '../../mosaid/Shape';
import type { LabelKey } from '../registry';
import { deviceKind, devicesPage, DEVICE_KINDS, type Device } from './logic';

const k = (s: string) => `parametres:devices.${s}` as LabelKey;
const MANAGE = ['users.manage'] as const;
const kindText = (d: Device) => i18n.t(`deviceKind.${deviceKind(d)}`, { ns: 'parametres' });

const STATE: Record<'active' | 'revoked', { tone: BadgeTone; s: Status; labelKey: LabelKey }> = {
  active: { tone: 'success', s: 'ok', labelKey: k('state.active') },
  revoked: { tone: 'neutral', s: 'danger', labelKey: k('state.revoked') },
};

export const DEVICES_LIST = defineLocalList({
  op: devicesList,
  key: 'parametres.devices.list',
  rowId: (d: Device) => d.id,
  columns: [
    { id: 'label', labelKey: k('columns.label'), widget: 'text', value: (d: Device) => d.label, sort: 'label', grow: true, strong: true },
    { id: 'person', labelKey: k('columns.person'), widget: 'text', value: (d: Device) => d.displayName, sort: 'person', width: 220 },
    { id: 'kind', labelKey: k('columns.kind'), widget: 'text', value: kindText, width: 200 },
    { id: 'enrolledAt', labelKey: k('columns.enrolledAt'), widget: 'date', value: (d: Device) => d.enrolledAt, sort: 'enrolledAt', optional: 'show', width: 170 },
    { id: 'lastSessionAt', labelKey: k('columns.lastSessionAt'), widget: 'date', value: (d: Device) => d.lastSessionAt, sort: 'lastSessionAt', optional: 'show', width: 170 },
    { id: 'state', labelKey: k('columns.state'), widget: 'badge', value: (d: Device) => (d.revokedAt ? 'revoked' : 'active'), badge: (d: Device) => STATE[d.revokedAt ? 'revoked' : 'active'], width: 110 },
  ],
  page: (all, query) => devicesPage(all, query),
  search: {
    filters: [...DEVICE_KINDS.map((x) => ({ id: x, labelKey: `parametres:deviceKind.${x}` as LabelKey, group: 1 })), { id: 'revoked', labelKey: k('filters.revoked'), group: 2 }],
    groupBys: [],
    searchFields: [
      { id: 'label', labelKey: k('search.label') },
      { id: 'person', labelKey: k('search.person') },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['label', 'person', 'enrolledAt', 'lastSessionAt'],
  defaultSort: { field: 'lastSessionAt', dir: 'desc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  // a device is added from its person (the enrolment link is made for someone)
  noCreate: true,
});

function useDevice(id: string | null) {
  const q = useOp(devicesList, {}, { enabled: id !== null });
  const data = id === null || q.data === undefined ? undefined : (q.data.find((d) => d.id === id) ?? null);
  return { data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
}

const ro = (id: string, get: (d: Device) => string | null, widget: 'char' | 'date' = 'char'): FieldDef<Record<string, never>, Device> => ({ id, labelKey: k(`fields.${id}`), widget, get: (_x, d) => (d ? get(d) : null), readOnly: () => true });

export const DEVICE_FORM: FormDef<Device, Record<string, never>> = {
  key: 'parametres.devices.form',
  createStub: true,
  editNeeds: MANAGE,
  useRecord: useDevice,
  recordId: (d) => d.id,
  title: (d) => d?.label ?? null,
  toDraft: () => ({}),
  validate: () => ({}),
  save: (_c, _d, rec) => Promise.resolve(rec?.id ?? ''),
  canEdit: () => false,
  status: () => '',
  steps: [],
  extraSteps: [],
  banner: (d) => (d.revokedAt ? { tone: 'info', labelKey: k('banner.revoked') } : deviceKind(d) === 'connector' ? { tone: 'info', labelKey: k('banner.connector') } : null),
  actions: (d) =>
    d && !d.revokedAt
      ? [{ id: 'revoke', destructive: true, readOnlyAllowed: true, labelKey: k('revoke'), needs: MANAGE, confirm: { titleKey: k('revokeTitle'), bodyKey: k('revokeBody'), values: (x) => ({ label: x.label }), confirmKey: k('revoke') }, run: (c, x) => c.callOp(devicesRevoke, { deviceId: x.id }), doneKey: k('revoked') }]
      : [],
  left: [ro('person', (d) => d.displayName), ro('kind', kindText)],
  right: [ro('enrolledAt', (d) => d.enrolledAt, 'date'), ro('lastSessionAt', (d) => d.lastSessionAt, 'date'), ro('revokedAt', (d) => d.revokedAt, 'date')],
  tabs: [],
};
