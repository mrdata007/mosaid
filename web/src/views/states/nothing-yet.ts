import type { OpDef, OpInput } from '@erp/contract';
import { useOp } from '../../api/query';
import { activeFilters, toListQuery, type SearchDef } from '../search/model';
import type { ViewState } from '../url-state';

/** What an app's own empty state is told: nothing exists at all, so no filter is to blame. */
export interface EmptyProps {
  nothing?: boolean;
  /** Opens the new record, as the list's Nouveau does; absent when the list has none. */
  create?: (() => void) | undefined;
}

interface Listed {
  op: OpDef;
  search: SearchDef;
  sortFields: readonly string[];
  defaultSort: { field: string; dir: 'asc' | 'desc' };
  pageSize: number;
  source?: unknown;
}

/**
 * An empty list whose only filters are the ones the screen starts with ("En cours", "Mes opportunités"): nobody
 * searched, so a new company must not read "remove the filter". Asks once whether anything exists without them.
 *   'yes'       nothing at all: the screen says what to do first
 *   'no'        something is filtered out (or the person searched): the screen offers to show everything
 *   'checking'  the question is on its way
 */
export function useNothingYet(def: Listed, state: ViewState, empty: boolean, extra?: object): 'yes' | 'no' | 'checking' {
  const searched = state.search.length > 0 || state.filters !== null;
  const defaults = activeFilters(def.search, state).length > 0;
  const ask = empty && !searched && defaults && !def.source;
  const all = { ...toListQuery(def.search, { ...state, filters: [], groupBy: [], page: 1 }, def), ...extra };
  const q = useOp(def.op, all as OpInput<OpDef>, { enabled: ask, retry: false });
  if (!empty) return 'no';
  if (!defaults && state.search.length === 0) return 'yes';
  // before isPending: a question that is not asked stays pending for ever
  if (!ask || q.isError) return 'no';
  if (q.isPending) return 'checking';
  return (q.data as { total?: number } | undefined)?.total === 0 ? 'yes' : 'no';
}
