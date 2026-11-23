import { dashboardsList, dashboardsSelect, type DASHBOARD_OPS, type OpInput } from '@erp/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { queryAccessRefused, useApiClient } from '../../api/query';
import { ApiFailure } from '../../api/errors';
import { Loading } from '../../views/states/states';
import { boardTitle, BOARD_ICONS, type Board, type Boards } from './layout';
import type { TileId } from './logic';
import './boards.css';

const Editor = lazy(() => import('./BoardEditor').then(m => ({ default: m.BoardEditor })));
export interface Command { key: string; send: () => Promise<Boards> }
type PersonalOp = (typeof DASHBOARD_OPS)[number];
export type MakeCommand = <T extends PersonalOp>(op: T, input: Omit<OpInput<T>, 'clientEventId'>) => Command;
export type Perform = (command: Command) => Promise<Boards | undefined>;

interface Props {
  eligible: TileId[];
  preview: (id: TileId) => ReactNode;
  salesPanel: ReactNode;
  children: (board: Board) => ReactNode;
  workspace?: (controls: ReactNode, panel: ReactNode) => ReactNode;
  fallback?: () => ReactNode;
}

export function PersonalBoards({ eligible, preview, salesPanel, children, fallback,
  workspace = (controls, panel) => <>{controls}{panel}</>,
}: Props) {
  const { t } = useTranslation('accueil');
  const api = useApiClient();
  const cache = useQueryClient();
  const [epoch] = useState(() => crypto.randomUUID());
  const queryKey = [dashboardsList.name, epoch];
  // Pin the version visible when editing starts. An already-running focus refetch
  // must never rebase an open draft onto another device’s newer version.
  const [editingState, setEditingState] = useState<Boards | null>(null);
  const editing = editingState !== null;
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState<Command | null>(null);
  const [reloadRequired, setReloadRequired] = useState(false);
  const tabList = useRef<HTMLDivElement>(null);
  const [notice, setNotice] = useState('');
  const lock = useRef(false);
  const mounted = useRef(true);
  const editButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const query = useQuery({ queryKey, queryFn: () => api.callOp(dashboardsList, {clientEventId:epoch}),
    enabled: !editing && !busy && !retry, gcTime:0 });
  const refused = queryAccessRefused(cache, queryKey);
  if (refused && editingState) setEditingState(null);
  const state = refused ? undefined : editingState ?? query.data;
  const current = state?.dashboards.find(d => d.id === state.activeId);
  useEffect(() => {
    const list = tabList.current;
    const selected = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !selected) return;
    const bounds = list.getBoundingClientRect(), tab = selected.getBoundingClientRect();
    const left = tab.left < bounds.left ? tab.left - bounds.left : Math.max(0, tab.right - bounds.right);
    if (left) list.scrollBy?.({left});
  }, [current?.id, editing]);
  async function reload() {
    const result = await query.refetch();
    if (mounted.current && !result.isError) {
      setReloadRequired(false);
      requestAnimationFrame(() => editButton.current?.focus());
    }
  }
  const command: MakeCommand = (op,input) => {
    const clientEventId = crypto.randomUUID();
    return { key:JSON.stringify([op.name,input]), send:() => api.callOp(op,{...input,clientEventId} as OpInput<typeof op>) as Promise<Boards> };
  };
  const perform: Perform = async candidate => {
    if (lock.current) return;
    const job = retry?.key === candidate.key ? retry : candidate;
    lock.current = true;
    setBusy(true); setNotice('');
    try {
      await cache.cancelQueries({queryKey});
      const result = await job.send();
      if (mounted.current) {
        cache.setQueryData(queryKey,result);
        setEditingState(previous => previous ? result : null);
        setRetry(null);
      }
      return result;
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ApiFailure && (error.code === 'conflict' || error.code === 'not_found' || error.code === 'last_dashboard' || error.code === 'too_many')) {
        setRetry(null); setEditingState(null); setNotice(t('board.conflict'));
        setReloadRequired(true);
        await reload();
      } else { setRetry(job); setNotice(t('board.failed')); }
      return;
    } finally { lock.current = false; if (mounted.current) setBusy(false); }
  };
  function close() { setEditingState(null); requestAnimationFrame(() => editButton.current?.focus()); }
  if (!current || !state || reloadRequired) {
    const error = query.isError && <section role="alert" className="board-notice">
      <p>{t('board.loadFailed')}</p>
      <button type="button" onClick={() => void reload()}>{t('retry')}</button>
    </section>;
    return workspace(null, <>{error}{fallback ? fallback() : !error && <Loading rows={2}/>}</>);
  }
  const message = notice && <p className="board-notice" role="status">
    {notice}{!editing && retry && <button type="button" onClick={() => void perform(retry)}>{t('retry')}</button>}
  </p>;
  if (editing) return workspace(null, <>{message}<Suspense fallback={<Loading rows={2}/>}>
    <Editor key={current.id} state={state} board={current} eligible={eligible} command={command} perform={perform}
      busy={busy} failed={!!retry} close={close} preview={preview}/>{salesPanel}
  </Suspense></>);
  const controls = (
      <div className="board-tools">
        <div ref={tabList} className="board-tabs" role="tablist" aria-label={t('board.boards')}>
          {state.dashboards.map((board,i) => <button type="button" role="tab" key={board.id} id={`board-tab-${board.id}`} aria-controls={board.id === current.id ? `board-panel-${board.id}` : undefined} aria-selected={board.id === current.id}
            tabIndex={board.id === current.id ? 0 : -1} aria-disabled={busy || !!retry || undefined} onKeyDown={e => {
              const rtl = document.documentElement.dir === 'rtl';
              const dir = e.key === 'ArrowRight' ? (rtl ? -1 : 1) : e.key === 'ArrowLeft' ? (rtl ? 1 : -1) : 0;
              const n = state.dashboards.length;
              const index = e.key === 'Home' ? 0 : e.key === 'End' ? n-1 : (i+dir+n)%n;
              if (!dir && e.key !== 'Home' && e.key !== 'End') return;
              e.preventDefault();
              const target = e.currentTarget.parentElement?.children[index] as HTMLButtonElement | undefined;
              target?.focus(); target?.click();
            }} onClick={() => {
              if (busy || retry) return;
              if (board.id !== current.id) void perform(command(dashboardsSelect,{id:board.id}));
            }}>
            {board.icon && <span aria-hidden="true">{BOARD_ICONS[board.icon]} </span>}<bdi>{boardTitle(board, t('title'))}</bdi>
          </button>)}
        </div>
        <button className="o-btn o-btn--secondary" type="button" ref={editButton} disabled={busy || !!retry} onClick={() => { setNotice(''); setEditingState(state); }}>{t('board.edit')}</button>
      </div>
  );
  return workspace(controls, <>{message}
    <div className="board-panel" role="tabpanel" id={`board-panel-${current.id}`} aria-labelledby={`board-tab-${current.id}`}>
      {children(current)}
    </div>
  </>);
}
