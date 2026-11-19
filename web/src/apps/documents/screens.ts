// The Documents screens, loaded on first use of the app (its own chunk). DO-01 / DO-02 and the configuration
// lists are pages of their own (the workspace panel and the inspector are not generic views); M-DO-31 is a
// generic list over drive_documents.list; DO-90 a settings page; DO-21 / 22 / 23 stub lists (replica only).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/documents';
import '../../i18n/ns/compta';
import '../../i18n/ns/ventes';
import '../../i18n/ns/views';
import { driveDocumentsList } from '@erp/contract';
import { defineList, defineStubList, type ColumnDef, type RowOf } from '../../views/list/types';
import type { SettingsDef } from '../../views/settings/types';
import type { AppScreens, LabelKey } from '../registry';
import { DrivePage } from './DrivePage';
import { EspacesPage, ESPACE_FORM } from './espaces';
import { EtiquettesPage } from './etiquettes';
import './documents.css';

const k = (s: string) => `documents:${s}` as LabelKey;

type Doc = RowOf<typeof driveDocumentsList>;
const EXPIRY = {
  expired: { tone: 'danger', s: 'danger', labelKey: k('expiry.expired') },
  soon: { tone: 'warning', s: 'warning', labelKey: k('expiry.soon') },
  valid: { tone: 'success', s: 'ok', labelKey: k('expiry.valid') },
} as const;

/** M-DO-31 "Pièces de la société": the papers with their dates; red / orange / green from the server's expiryState. */
export const PIECES_LIST = defineList({
  op: driveDocumentsList,
  key: 'documents.pieces',
  rowId: (r: Doc) => r.id,
  columns: [
    { id: 'name', labelKey: k('pieces.columns.name'), widget: 'text', value: (r: Doc) => r.name, sort: 'name', grow: true, strong: true },
    { id: 'docType', labelKey: k('pieces.columns.docType'), widget: 'text', value: (r: Doc) => r.docType, width: 180 },
    { id: 'folder', labelKey: k('pieces.columns.folder'), widget: 'text', value: (r: Doc) => r.folderName, width: 140 },
    { id: 'issuedOn', labelKey: k('pieces.columns.issuedOn'), widget: 'date', value: (r: Doc) => r.issuedOn, width: 110 },
    { id: 'expiresOn', labelKey: k('pieces.columns.expiresOn'), widget: 'date', value: (r: Doc) => r.expiresOn, sort: 'expires', width: 110 },
    { id: 'expiry', labelKey: k('pieces.columns.expiry'), widget: 'badge', value: (r: Doc) => r.expiryState, badge: (r: Doc) => (r.expiryState ? EXPIRY[r.expiryState] : null), width: 120 },
  ] as ColumnDef<Doc>[],
  search: {
    filters: [
      { id: 'expiring', labelKey: k('filters.expiring'), group: 1 },
      { id: 'expired', labelKey: k('filters.expired'), group: 1 },
      { id: 'mine', labelKey: k('filters.mine'), group: 2 },
    ],
    groupBys: [
      { id: 'expiry', labelKey: k('pieces.groupBy.expiry') },
      { id: 'doc_type', labelKey: k('pieces.groupBy.docType') },
      { id: 'folder', labelKey: k('pieces.groupBy.folder') },
    ],
    searchFields: [{ id: 'name', labelKey: k('search.name') }],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['name', 'expires'],
  defaultSort: { field: 'expires', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  noCreate: true,
  rowOpens: false,
});

/** DO-21 Actions du flux de travail, DO-22 Partager les liens, DO-23 Modèles de feuille de calcul: no table (stubs). */
const stubCol = (id: string, o: { width?: number; grow?: boolean } = {}): ColumnDef<never> => ({ id, labelKey: k(`stubs.columns.${id}`), widget: 'text', value: () => null, ...o });
const noSearch = { filters: [], groupBys: [], searchFields: [], defaultFilters: [], maxGroupBys: 1 };
export const ACTIONS_LIST = defineStubList({ key: 'documents.actions', columns: [{ ...stubCol('handle'), widget: 'handle' }, stubCol('workspace', { width: 300 }), stubCol('button', { width: 400 }), stubCol('created', { grow: true })], search: noSearch, sortFields: [], defaultSort: { field: 'sequence', dir: 'asc' } });
export const PARTAGES_LIST = defineStubList({ key: 'documents.partages', columns: [stubCol('workspace', { width: 180 }), stubCol('name', { width: 180 }), stubCol('shareType', { width: 150 }), stubCol('allows', { width: 150 }), stubCol('createdBy', { width: 150 }), stubCol('created', { width: 150 }), stubCol('status', { grow: true })], search: noSearch, sortFields: [], defaultSort: { field: 'created', dir: 'desc' }, noCreate: true });
export const MODELES_LIST = defineStubList({ key: 'documents.modeles', columns: [stubCol('name', { width: 300 }), stubCol('createdBy', { width: 250 }), stubCol('created', { width: 250 }), stubCol('file', { grow: true })], search: noSearch, sortFields: [], defaultSort: { field: 'name', dir: 'asc' }, noCreate: true });

/** DO-90 Paramètres › Documents: "Délai de suppression" shown read only (30 days, the bin only hides today); the rest stubs. */
export const DOCS_PARAMETRES: SettingsDef = {
  key: 'documents.parametres',
  sidebar: [
    { id: 'general', labelKey: 'ventes:parametres.apps.general' },
    { id: 'documents', labelKey: 'shell:catalogueApps.documents', selected: true },
  ],
  sections: [
    {
      id: 'centralisation',
      labelKey: k('parametres.section'),
      boxes: [
        { id: 'retention', labelKey: k('parametres.retention'), descKey: k('parametres.retentionDesc'), checkbox: false, text: 'retention' },
        { id: 'sheets', labelKey: k('parametres.sheets'), descKey: k('parametres.sheetsDesc'), checkbox: false },
        { id: 'sign', labelKey: k('parametres.sign'), descKey: k('parametres.signDesc'), checkbox: false, linkKey: k('parametres.signLink') },
        { id: 'hr', labelKey: k('parametres.hr'), descKey: k('parametres.hrDesc') },
        { id: 'product', labelKey: k('parametres.product'), descKey: k('parametres.productDesc') },
        { id: 'accounting', labelKey: k('parametres.accounting'), descKey: k('parametres.accountingDesc') },
        { id: 'recruitment', labelKey: k('parametres.recruitment'), descKey: k('parametres.recruitmentDesc') },
      ],
    },
  ],
  live: {
    needs: ['drive.manage'],
    // the bin keeps documents; nothing purges them before the accountant's keeping period is known (Verdict D1 §8)
    useValues: () => ({ data: {}, texts: { retention: '30' }, isPending: false, error: null, refetch: () => undefined }),
    save: async () => undefined,
  },
};

export const SCREENS: AppScreens = {
  documents: { page: DrivePage },
  pieces: { list: PIECES_LIST },
  espaces: { page: EspacesPage, form: ESPACE_FORM },
  etiquettes: { page: EtiquettesPage },
  actions: { list: ACTIONS_LIST },
  partages: { list: PARTAGES_LIST },
  modeles: { list: MODELES_LIST },
  parametres: { settings: DOCS_PARAMETRES },
};
