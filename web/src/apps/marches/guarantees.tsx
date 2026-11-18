// Marchés › Cautions (M-MP-40, list only in W10a: the form, board, "Argent bloqué en banque" and "Demander la
// vérification" are W10b). The provisoires of the bids with their status from guarantees.list; a lost bid's caution
// shows "À libérer" here. Rows open nothing yet.
import { guaranteesList } from '@erp/contract';
import { defineList, type BadgeTone, type ColumnDef, type RowOf } from '../../views/list/types';
import { mk, mt } from './ui';

type GRow = RowOf<typeof guaranteesList>;
const STATUS_TONE: Record<GRow['status'], BadgeTone> = { a_constituer: 'warning', active: 'info', a_liberer: 'primary', mainlevee_demandee: 'primary', liberee: 'success', saisie: 'danger' };

export const GUARANTEES_LIST = defineList({
  op: guaranteesList,
  key: 'marches.guarantees',
  rowId: (r: GRow) => r.id,
  columns: [
    { id: 'tender', labelKey: mk('guarantees.tender'), widget: 'text', value: (r: GRow) => r.tenderReference, strong: true, width: 140 },
    { id: 'buyer', labelKey: mk('columns.buyer'), widget: 'text', value: (r: GRow) => r.buyerName, grow: true },
    { id: 'lot', labelKey: mk('papers.lot'), widget: 'text', value: (r: GRow) => (r.lotNo === null ? '' : String(r.lotNo)), width: 60 },
    { id: 'kind', labelKey: mk('guarantees.kind'), widget: 'text', value: (r: GRow) => mt(`guaranteeKind.${r.kind}`), width: 110 },
    { id: 'bank', labelKey: mk('guarantees.bank'), widget: 'text', value: (r: GRow) => r.bank, width: 150 },
    { id: 'reference', labelKey: mk('guarantees.reference'), widget: 'text', value: (r: GRow) => r.reference, width: 140, optional: 'show' },
    { id: 'amount', labelKey: mk('guarantees.amount'), widget: 'money', value: (r: GRow) => r.amountCentimes, sort: 'amount', width: 140 },
    { id: 'status', labelKey: mk('guarantees.status'), widget: 'badge', value: (r: GRow) => r.status, badge: (r: GRow) => ({ tone: STATUS_TONE[r.status], s: 'info', labelKey: mk(`guaranteeStatus.${r.status}`) }), width: 150 },
  ] as ColumnDef<GRow>[],
  search: {
    filters: [
      { id: 'to_set_up', labelKey: mk('guaranteeStatus.a_constituer'), group: 1 },
      { id: 'active', labelKey: mk('guaranteeStatus.active'), group: 1 },
      { id: 'to_release', labelKey: mk('guaranteeStatus.a_liberer'), group: 1 },
      { id: 'released', labelKey: mk('guaranteeStatus.liberee'), group: 1 },
      { id: 'called', labelKey: mk('guaranteeStatus.saisie'), group: 1 },
    ],
    groupBys: [
      { id: 'status', labelKey: mk('guarantees.status') },
      { id: 'bank', labelKey: mk('guarantees.bank') },
      { id: 'kind', labelKey: mk('guarantees.kind') },
    ],
    searchFields: [
      { id: 'tender', labelKey: mk('guarantees.tender') },
      { id: 'bank', labelKey: mk('guarantees.bank') },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['created', 'amount', 'release'],
  defaultSort: { field: 'created', dir: 'desc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  noCreate: true,
  rowOpens: false,
});
