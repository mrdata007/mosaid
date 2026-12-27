// The Documents screens, loaded on first use of the app (its own chunk). DO-01 / DO-02 and the configuration
// lists are pages of their own (the workspace panel and the inspector are not generic views); M-DO-31 is a
// generic list over drive_documents.list; DO-90 a settings page; DO-21 workspace workflows; DO-22 / 23 stub lists (replica only).
// Catalogues first (i18n/index.ts): the text these screens read loads with them.
import '../../i18n/ns/parametres';
import '../../i18n/ns/documents';
import '../../i18n/ns/compta';
import '../../i18n/ns/ventes';
import '../../i18n/ns/views';
import { driveDocumentsList, driveRetention, driveSetRetention, meCompany } from '@erp/contract';
import { useOp } from '../../api/query';
import { codeGroups } from '../../views/list/group-label';
import { defineList, defineStubList, type ColumnDef, type RowOf } from '../../views/list/types';
import type { SettingsDef } from '../../views/settings/types';
import type { AppScreens, LabelKey } from '../registry';
import { DrivePage } from './DrivePage';
import { EspacesPage, ESPACE_FORM } from './espaces';
import { EtiquettesPage } from './etiquettes';
import { docTypeName } from './Inspector';
import { PaperFilters } from './PaperFilters';
import { folderNameLabel } from './folder-label';
import { WorkspaceActionsPage } from './WorkspaceActions';
import '../../views/bureau/bureau.css';
import './documents.css';
import './library.css';
import { normalizeNumberText } from '../../views/form/parse';

const k = (s: string) => `documents:${s}` as LabelKey;

type Doc = RowOf<typeof driveDocumentsList>;
const EXPIRY = {
  expired: { tone: 'danger', s: 'danger', labelKey: k('expiry.expired') },
  soon: { tone: 'warning', s: 'warning', labelKey: k('expiry.soon') },
  valid: { tone: 'success', s: 'ok', labelKey: k('expiry.valid') },
} as const;
const expiryGroup = codeGroups({ expiry: k('expiry') });

/** M-DO-31 "Pièces de la société": the papers with their dates; red / orange / green from the server's expiryState. */
export const PIECES_LIST = defineList({
  banner: PaperFilters,
  op: driveDocumentsList,
  key: 'documents.pieces',
  phoneOrder: ['name', 'expiresOn', 'expiry', 'folder', 'docType', 'issuedOn'],
  rowId: (r: Doc) => r.id,
  columns: [
    { id: 'name', labelKey: k('pieces.columns.name'), widget: 'text', value: (r: Doc) => r.name, sort: 'name', grow: true, strong: true },
    // the type in words (FR / AR), not its code: a vault type's name, a free type's own code (audit 2026-12-01)
    { id: 'docType', labelKey: k('pieces.columns.docType'), widget: 'text', value: (r: Doc) => (r.docType ? docTypeName(r.docType) : null), width: 180 },
    { id: 'folder', labelKey: k('pieces.columns.folder'), widget: 'text', value: (r: Doc) => (r.folderName ? folderNameLabel(r.folderName) : null), width: 140 },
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
  groupLabel: (by, key, label) => (by === 'doc_type' && key ? docTypeName(key) : by === 'folder' && label ? folderNameLabel(label) : expiryGroup(by, key, label)),
  sortFields: ['name', 'expires'],
  defaultSort: { field: 'expires', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  noCreate: true,
  rowOpens: false,
  // nothing here yet: say where the papers come from (the list has no Nouveau)
  emptyHelp: { titleKey: k('pieces.empty.title'), bodyKeys: [k('pieces.empty.help')], link: { labelKey: k('menu.documents'), to: '/a/documents/documents' } },
});

/** DO-22 Partager les liens, DO-23 Modèles de feuille de calcul: no table (stubs). */
const stubCol = (id: string, o: { width?: number; grow?: boolean } = {}): ColumnDef<never> => ({ id, labelKey: k(`stubs.columns.${id}`), widget: 'text', value: () => null, ...o });
const noSearch = { filters: [], groupBys: [], searchFields: [], defaultFilters: [], maxGroupBys: 1 };
export const PARTAGES_LIST = defineStubList({ key: 'documents.partages', columns: [stubCol('workspace', { width: 180 }), stubCol('name', { width: 180 }), stubCol('shareType', { width: 150 }), stubCol('allows', { width: 150 }), stubCol('createdBy', { width: 150 }), stubCol('created', { width: 150 }), stubCol('status', { grow: true })], search: noSearch, sortFields: [], defaultSort: { field: 'created', dir: 'desc' }, noCreate: true });
export const MODELES_LIST = defineStubList({ key: 'documents.modeles', columns: [stubCol('name', { width: 300 }), stubCol('createdBy', { width: 250 }), stubCol('created', { width: 250 }), stubCol('file', { grow: true })], search: noSearch, sortFields: [], defaultSort: { field: 'name', dir: 'asc' }, noCreate: true });

/**
 * DO-90 Paramètres › Documents: "Délai de suppression" = the bin's keeping period from drive.retention (audit B3:
 * no fixed 30), changed with drive.set_retention (owner only, PIN: the client asks it on pin_required); the rest stubs.
 */
/** The page's own refusal (nothing sent): the typed number is not a whole number of days in the server's bounds. */
export const RETENTION_RANGE = 'retention_range';

/** "45" -> 45; anything else than a whole number from 7 to 3650 (drive.set_retention bounds) -> null. */
export function binDaysOf(text: string): number | null {
  const t = normalizeNumberText(text);
  if (!/^\d{1,4}$/.test(t)) return null;
  const n = Number(t);
  return n >= 7 && n <= 3650 ? n : null;
}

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
        { id: 'retention', labelKey: k('parametres.retention'), descKey: k('parametres.retentionDesc'), descAlways: true, checkbox: false, input: 'binDays', validateText: value => binDaysOf(value) === null ? k('parametres.errors.range') : null, ownerOnly: true },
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
    useValues() {
      const r = useOp(driveRetention, {});
      const me = useOp(meCompany, {});
      return {
        data: {},
        strings: r.data ? { binDays: String(r.data.binDays) } : undefined,
        isOwner: me.data?.isOwner ?? false,
        isPending: r.isPending || me.isPending,
        error: r.error ?? me.error,
        refetch: () => {
          void r.refetch();
          void me.refetch();
        },
      };
    },
    async save(client, _changed, changedStrings) {
      if (changedStrings.binDays === undefined) return;
      const binDays = binDaysOf(changedStrings.binDays);
      if (binDays === null) throw new Error(RETENTION_RANGE);
      await client.callOp(driveSetRetention, { binDays });
    },
    errorKeys: {
      [RETENTION_RANGE]: k('parametres.errors.range'),
      invalid_event: k('parametres.errors.range'),
      invalid_input: k('parametres.errors.range'),
      forbidden_role: k('parametres.errors.forbidden_role'),
      pin_required: k('parametres.errors.pin_required'),
    },
  },
};

export const SCREENS: AppScreens = {
  documents: { page: DrivePage },
  pieces: { list: PIECES_LIST },
  espaces: { page: EspacesPage, form: ESPACE_FORM },
  etiquettes: { page: EtiquettesPage },
  actions: { page: WorkspaceActionsPage },
  partages: { list: PARTAGES_LIST },
  modeles: { list: MODELES_LIST },
  parametres: { settings: DOCS_PARAMETRES },
};
