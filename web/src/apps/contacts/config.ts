// Contacts › Configuration (catalogue K-20 … K-27): the reference's lists, no table in the database for any of
// them (gaps K-00). Stub lists of the replica build only: the header and blank rows, never a row of data; the
// pilot build has neither the menu entries nor the screens.
import { defineStubList, type ColumnDef, type ListViewDef, type NO_DATA } from '../../views/list/types';
import type { SearchDef } from '../../views/search/model';
import type { LabelKey } from '../registry';
import type { CONTACTS_STUBS } from './app';

const k = (s: string) => `contacts:config.${s}` as LabelKey;

const col = (screen: string, id: string, extra: Partial<ColumnDef<never>> = {}): ColumnDef<never> => ({
  id,
  labelKey: k(`${screen}.${id}`),
  widget: 'text',
  value: () => null,
  stub: true,
  ...extra,
});

const SEARCH: SearchDef = {
  filters: [{ id: 'archived', labelKey: k('archivedFilter'), group: 1, stub: true }],
  groupBys: [],
  searchFields: [],
  defaultFilters: [],
  maxGroupBys: 1,
};

const list = (key: string, columns: ColumnDef<never>[]) =>
  defineStubList({ key: `contacts.config.${key}`, columns, search: SEARCH, sortFields: [], defaultSort: { field: 'name', dir: 'asc' }, minRows: 4 });

// column widths of the K-2x table at 1280 (contacts.md)
export const CONFIG_LISTS: Record<(typeof CONTACTS_STUBS)[number], ListViewDef<typeof NO_DATA>> = {
  etiquettes: list('etiquettes', [col('etiquettes', 'name', { width: 782 }), col('etiquettes', 'color', { grow: true })]),
  civilites: list('civilites', [col('civilites', 'title', { width: 603 }), col('civilites', 'short', { grow: true })]),
  secteurs: list('secteurs', [col('secteurs', 'name', { width: 200 }), col('secteurs', 'fullName', { grow: true })]),
  pays: list('pays', [col('pays', 'name', { width: 861 }), col('pays', 'code', { grow: true })]),
  etats: list('etats', [col('etats', 'name', { width: 697 }), col('etats', 'code', { width: 297 }), col('etats', 'country', { grow: true })]),
  'groupes-pays': list('groupesPays', [col('groupesPays', 'name', { grow: true })]),
  banques: list('banques', [col('banques', 'name', { width: 402 }), col('banques', 'bic', { width: 402 }), col('banques', 'country', { grow: true })]),
  'comptes-bancaires': list('comptes', [
    { id: 'handle', labelKey: k('handle'), widget: 'handle', value: () => null, width: 34, stub: true },
    col('comptes', 'number', { width: 294 }),
    col('comptes', 'bank', { width: 294 }),
    col('comptes', 'holder', { width: 294 }),
    col('comptes', 'send', { grow: true }),
  ]),
};
