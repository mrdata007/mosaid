import { dashboardsList, dashboardsSelect, type OpDef, type OpInput } from '@erp/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '../../api/query';
import { ApiFailure } from '../../api/errors';
import { Loading } from '../../views/states/states';
import { BOARD_ICONS, type Board, type Boards } from './layout';
import type { TileId } from './logic';
import './boards.css';

const Editor = lazy(() => import('./BoardEditor').then(m => ({ default: m.BoardEditor })));
export interface Command { key: string; send: () => Promise<Boards> }
export type MakeCommand = <T extends OpDef>(op: T, input: Omit<OpInput<T>, 'clientEventId'>) => Command;
export type Perform = (command: Command) => Promise<Boards | undefined>;

export function PersonalBoards({ eligible, preview, salesPanel, children }: { eligible: TileId[]; preview: (id:TileId) => ReactNode; salesPanel: ReactNode; children: (board: Board) => ReactNode }) {
  const { t } = useTranslation('accueil');
  const api = useApiClient();
  const cache = useQueryClient();
  const [epoch] = useState(() => crypto.randomUUID());
  const queryKey = [dashboardsList.name, epoch];
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState<Command | null>(null);
  const [notice, setNotice] = useState('');
  const lock = useRef(false);
  const mounted = useRef(true);
  const editButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const query = useQuery({ queryKey, queryFn: () => api.callOp(dashboardsList, {clientEventId:epoch}),
    enabled: !editing && !busy && !retry, gcTime:0 });
  const state = query.data;
  const current = state?.dashboards.find(d => d.id === state.activeId);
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
      if (mounted.current) { cache.setQueryData(queryKey,result); setRetry(null); }
      return result;
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ApiFailure && (error.code === 'conflict' || error.code === 'not_found' || error.code === 'last_dashboard' || error.code === 'too_many')) {
        setRetry(null); setEditing(false); setNotice(t('board.conflict'));
        await query.refetch(); requestAnimationFrame(() => editButton.current?.focus());
      } else { setRetry(job); setNotice(t('board.failed')); }
      return;
    } finally { lock.current = false; if (mounted.current) setBusy(false); }
  };
  function close() { setEditing(false); requestAnimationFrame(() => editButton.current?.focus()); }
  if (!current || !state) return query.isError
    ? <section role="alert"><p>{t('board.failed')}</p><button type="button" onClick={() => void query.refetch()}>{t('retry')}</button></section>
    : <Loading rows={2}/>;
  return <>
    {notice && <p className="board-notice" role="status">{notice}{!editing && retry && <button type="button" onClick={() => void perform(retry)}>{t('retry')}</button>}</p>}
    {editing ? <Suspense fallback={<Loading rows={2}/>}>
      <Editor key={current.id} state={state} board={current} eligible={eligible} command={command} perform={perform}
        busy={busy} failed={!!retry} close={close} preview={preview}/>{salesPanel}
    </Suspense> : <>
      <div className="board-tools">
        <div className="board-tabs" role="tablist" aria-label={t('board.boards')}>
          {state.dashboards.map((board,i) => <button type="button" role="tab" key={board.id} aria-selected={board.id === current.id}
            tabIndex={board.id === current.id ? 0 : -1} disabled={busy} onKeyDown={e => {
              const rtl = document.documentElement.dir === 'rtl';
              const dir = e.key === 'ArrowRight' ? (rtl ? -1 : 1) : e.key === 'ArrowLeft' ? (rtl ? 1 : -1) : 0;
              const n = state.dashboards.length;
              const index = e.key === 'Home' ? 0 : e.key === 'End' ? n-1 : (i+dir+n)%n;
              if (!dir && e.key !== 'Home' && e.key !== 'End') return;
              e.preventDefault();
              const target = e.currentTarget.parentElement?.children[index] as HTMLButtonElement | undefined;
              target?.focus(); target?.click();
            }} onClick={e => {
              e.currentTarget.scrollIntoView?.({block:'nearest',inline:'nearest'});
              if (board.id !== current.id) void perform(command(dashboardsSelect,{id:board.id}));
            }}>
            {board.icon && <span aria-hidden="true">{BOARD_ICONS[board.icon]} </span>}<bdi>{board.name}</bdi>
          </button>)}
        </div>
        <button className="o-btn o-btn--secondary" type="button" ref={editButton} disabled={busy} onClick={() => { setNotice(''); setEditing(true); }}>{t('board.edit')}</button>
      </div>
      {children(current)}
    </>}
  </>;
}
