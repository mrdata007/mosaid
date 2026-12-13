import { useState } from 'react';
import type { quotesList, OpOutput } from '@erp/contract';
import { useAction } from '../../../shell/ActionPage';
import { toggleFilter, setSearch } from '../../../views/search/model';
import { DEVIS_LIST } from '../devis.list';
import { Amount, Commands, DateValue, Icon, Status, useWords, Wordmark, Workspace, Flourish, Initials } from './shared';

type Row = OpOutput<typeof quotesList>['rows'][number];
type Props = {
  rows: Row[];
  active: Set<string>;
  count: number;
  totals: { htCentimes: number | null; ttcCentimes: number | null } | null;
  pending: boolean;
  failed: boolean;
  retry: () => void;
  classic: () => void;
  create?: () => void;
  open: (id: string) => void;
  sort: (field: string) => void;
};

export default function Index(p: Props) {
  const { rows, count, totals, create, active, pending, failed, retry, classic } = p;
  const word = useWords();
  const a = useAction();
  const { state, setState } = a;
  const [text, type] = useState(state.search[0]?.text ?? '');
  const mine = active.has('mine');
  const all = [...active].every(k => k === 'mine');
  const clear = () => { type(''); setState({ ...state, filters: [], search: [], page: 1 }); };
  const filters = <div className="dq-chips" role="group" aria-label={word('filters')}>
    {['all','draft','sent','accepted','expired','refused'].map(key =>
      <button key={key} aria-pressed={key === 'all' ? all : active.has(key)} onClick={() =>
        setState({ ...state, ...(key === 'all' ? { filters: mine ? ['mine'] : [] } : toggleFilter(DEVIS_LIST.search, state, key)), page: 1 })}>
        <span>{word(key)}</span>
      </button>)}
  </div>;
  const search = <form className="dq-search" role="search" onSubmit={e => {
    e.preventDefault();
    setState({ ...state, ...setSearch(DEVIS_LIST.search, state, 'customer', text), page: 1 });
  }}>
    <button aria-label={word('search')}><Icon name="search" /></button>
    <input value={text} type="search" placeholder={word('find')} aria-label={word('find')} onChange={e => {
      type(e.target.value);
      if (!e.target.value) setState({ ...state, search: [], page: 1 });
    }} />
  </form>;
  const title = <div className="dq-list-title">
    <div><span>{word('sales')}</span><h1>{mine ? word('mine') : word('quotes')}</h1></div>
    <Commands primary={create ? { name: <><Icon name="plus" />{word('newQuote')}</>, run: create } : null}
      choices={[{ name: word(mine ? 'all' : 'mine'), run: () => setState({ ...state, ...toggleFilter(DEVIS_LIST.search, state, 'mine'), page: 1 }) },
        { name: word('reset'), run: clear }]} classic={classic} />
  </div>;
  const metrics = <div className="dq-metrics" aria-busy={pending}>
    <div><span>{word('count')}</span><strong>{pending || failed ? '—' : count}</strong></div>
    <div><span>{word('ht')}</span><strong><Amount value={totals?.htCentimes} /></strong></div>
    <div><span>{word('ttc')}</span><strong><Amount value={totals?.ttcCentimes} /></strong></div>
  </div>;
  const sort = (key: string, name: string) =>
    <button onClick={() => p.sort(key)} data-sort={state.sort?.field === key ? state.sort.dir : undefined}>
      {word(name)}<Icon name={state.sort?.field === key || (!state.sort && key === 'date') ? 'down' : 'sort'} />
    </button>;
  const size = DEVIS_LIST.pageSize;
  const table = <div className="dq-table">
    <div className="dq-heading">{sort('customer','client')}{sort('number','number')}{sort('date','date')}{sort('status','status')}{sort('total','ttc')}</div>
    {pending ? <div className="dq-skel" aria-busy="true">{Array.from({length: 6}, (_,i) => <span key={i} />)}</div>
      : failed ? <div className="dq-empty" role="alert">{word('error')}<button onClick={retry}>{word('retry')}</button></div>
      : rows.length === 0 ? <div className="dq-empty"><Icon name="doc" /><h2>{word('empty')}</h2>{create && word('emptyBody')}
        {(!all || mine || state.search.length > 0) ? <button onClick={clear}>{word('reset')}</button> : create && <button onClick={create}>{word('newQuote')}</button>}</div>
      : <>
        {rows.map(row =>
          <button className="dq-row" key={row.id} onClick={() => p.open(row.id)}>
            <span className="dq-person"><Initials name={row.customerName} /><b dir="auto">{row.customerName}</b></span>
            <bdi className="dq-ref">{row.displayNumber || word('draft')}</bdi>
            <span className="dq-when"><DateValue date={row.quoteDate ?? row.createdAt} /></span>
            <span className="dq-state"><Status status={row.status} />
              {row.activityState === 'overdue' && <span className="dq-late"><Icon name="clock" />{word('late')}</span>}
            </span>
            <strong><Amount value={row.ttcCentimes} /></strong>
          </button>)}
        <div className="dq-bottom"><b>{word('ttc')}</b><Amount value={totals?.ttcCentimes} /></div>
      </>}
    {count > size && <div className="dq-pages">
      <button disabled={state.page <= 1} onClick={() => setState({ ...state, page: state.page - 1 })}>{word('before')}</button>
      <bdi>{state.page}</bdi>
      <button disabled={state.page * size >= count} onClick={() => setState({ ...state, page: state.page + 1 })}>{word('after')}</button>
    </div>}
  </div>;
  return <Workspace>
    <div className="dq-journal">
      <div className="dq-cover">
        <Flourish />
        <header className="dq-bar"><div className="dq-bar-inner"><Wordmark />{title}</div></header>
        {metrics}
      </div>
      <main className="dq-register">
        <div className="dq-paper"><div className="dq-filter">{filters}{search}</div>{table}</div>
      </main>
    </div>
  </Workspace>;
}
