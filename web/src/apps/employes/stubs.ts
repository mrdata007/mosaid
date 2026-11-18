// Employés lists the database has no table for (gaps E-00): Départements (E-20) and Configuration (E-30 … E-36).
// Stub lists of the replica build only (header and blank rows, never data); absent from the pilot build.
import { defineStubList, type ColumnDef, type ListViewDef, type NO_DATA } from '../../views/list/types';
import type { SearchDef } from '../../views/search/model';
import type { LabelKey } from '../registry';
import type { EMPLOYES_STUB_IDS } from './app';

const k = (s: string) => `employes:stubs.${s}` as LabelKey;
const col = (id: string, extra: Partial<ColumnDef<never>> = {}): ColumnDef<never> => ({ id, labelKey: k(`columns.${id}`), widget: 'text', value: () => null, stub: true, ...extra });
const SEARCH: SearchDef = { filters: [{ id: 'archived', labelKey: k('archived'), group: 1, stub: true }], groupBys: [], searchFields: [], defaultFilters: [], maxGroupBys: 1 };
const list = (key: string, columns: ColumnDef<never>[]) => defineStubList({ key: `employes.stubs.${key}`, columns, search: SEARCH, sortFields: [], defaultSort: { field: 'name', dir: 'asc' }, minRows: 4 });

/** E-20 list view: Département · Manager · Société. */
export const DEPARTEMENTS_LIST = list('departements', [col('department', { width: 500 }), col('manager', { width: 350 }), col('company', { grow: true })]);

export const EMPLOYES_STUBS: Record<(typeof EMPLOYES_STUB_IDS)[number], ListViewDef<typeof NO_DATA>> = {
  lieux: list('lieux', [col('workLocation', { width: 500 }), col('address', { grow: true })]),
  'raisons-depart': list('raisons', [col('reason', { grow: true })]),
  postes: list('postes', [col('job', { width: 500 }), col('department', { grow: true })]),
  'types-emploi': list('typesEmploi', [col('employmentType', { grow: true })]),
  horaires: list('horaires', [col('schedule', { width: 500 }), col('hoursPerWeek', { grow: true })]),
  plans: list('plans', [col('plan', { grow: true })]),
  badges: list('badges', [col('badge', { width: 500 }), col('description', { grow: true })]),
};
