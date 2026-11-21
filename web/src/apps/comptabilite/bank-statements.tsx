import {
  bankConfirm, bankMarkPersonal, bankMatches, bankStatementGrid, bankStatementLines,
  bankStatementProposals, bankStatementsList, bankUndo, bankVoid, parseCsv, parseMoney,
  statementAccounts, type OpInput,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Empty, ErrorState, Loading } from '../../views/states/states';

function amountText(value: string) {
  const n = BigInt(value);
  const cents = n < 0n ? -n : n;
  return (n < 0n ? '−' : '') + (cents / 100n).toLocaleString('fr-FR') + ',' + (cents % 100n).toString().padStart(2, '0') + ' DH';
}

// An uncertain response must be retried with the same event. A changed
// selection gets a distinct event before it can reach the API.
function useBankWrite() {
  const pending = useRef(false);
  const events = useRef(new Map<string,string>());
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function run(key: string, submit: (event: string) => Promise<unknown>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const event = events.current.get(key) ?? crypto.randomUUID();
      events.current.set(key,event);
      await submit(event);
      events.current.delete(key);
      await cache.invalidateQueries({predicate: q => String(q.queryKey[0]).startsWith('bank_statements.')});
    } catch (e) {
      setError(e);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return {run, busy, error};
}

function EntryGrid({accounts, onSaved}: {accounts: {id:string; label:string}[]; onSaved: (id:string)=>void}) {
  const {t} = useTranslation('compta', {keyPrefix:'sage-task-3'});
  const client = useApiClient();
  const write = useBankWrite();
  const [bad, setBad] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const get = (key: string) => String(form.get(key) ?? '');
    const money = (value: string) => {
      const parsed = parseMoney(value);
      if (!parsed.ok) throw new Error('invalid_amount');
      return String(parsed.centimes);
    };
    let input: Omit<OpInput<typeof bankStatementGrid>,'clientEventId'>;
    try {
      const rows = parseCsv(get('rows')).filter(row=>row.some(Boolean)).map(row=>{
        if (row.length < 3 || row.length > 4) throw new Error('invalid_input');
        return [row[0]!,row[1]!,money(row[2]!),row[3] ? money(row[3]) : null] as [string,string,string,string|null];
      });
      input = {accountId:get('account'), start:get('start'), end:get('end'), opening:money(get('opening')), closing:money(get('closing')), rows};
      setBad(false);
    } catch {
      setBad(true);
      return;
    }
    await write.run(JSON.stringify(input), async clientEventId=>{
      const saved = await client.callOp(bankStatementGrid,{...input,clientEventId});
      onSaved(saved.id);
    });
  }
  return <details><summary>{t('enter')}</summary><form onSubmit={e=>void submit(e)}>
    <label>{t('account')} <select name="account" required>{accounts.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
    <label>{t('start')} <input name="start" type="date" required/></label>
    <label>{t('end')} <input name="end" type="date" required/></label>
    <label>{t('opening')} <input name="opening" inputMode="decimal" required/></label>
    <label>{t('closing')} <input name="closing" inputMode="decimal" required/></label>
    <label>{t('grid')} <textarea name="rows" rows={5} required/></label>
    {bad && <p role="alert">{t('invalidGrid')}</p>}
    {write.error != null && <ErrorState error={write.error}/>}
    <button className="o-btn o-btn--primary" disabled={write.busy}>{t('check')}</button>
  </form></details>;
}

function Matches({lineId, balanced}: {lineId:string; balanced:boolean}) {
  const {t} = useTranslation('compta', {keyPrefix:'sage-task-3'});
  const client = useApiClient();
  const perms = usePermissions();
  const mayConfirm = perms.has('bank.reconcile') && perms.has('cash.manage');
  const choices = useOp(bankStatementProposals,{lineId},{enabled:balanced});
  const matches = useOp(bankMatches,{lineId});
  const write = useBankWrite();
  return <section aria-label={t('choices')}>
    {balanced && choices.isError && <ErrorState error={choices.error}/>}
    {balanced && choices.isSuccess && choices.data.length===0 && <p>{t('none')}</p>}
    {choices.data?.map(p=><p key={p.kind+p.id+p.action}>
      <strong>{t(p.kind)} {p.reference}</strong>{' · '}{amountText(p.amount)}{' · '}{t(p.action)}{' '}
      {mayConfirm && <button type="button" className="o-btn" disabled={write.busy} onClick={()=>void write.run(
        JSON.stringify([lineId,p]),clientEventId=>client.callOp(bankConfirm,{clientEventId,lineId,
          items:[{kind:p.kind,id:p.id,action:p.action,amount:p.amount}]}))}>{t('confirm')}</button>}
    </p>)}
    {matches.isError && <ErrorState error={matches.error}/>}
    {matches.data?.map(m=><p key={m.matchId}>{t('matched')}{' · '}{t(m.kind)}{' · '}{amountText(m.amount)}{' · '}{t(m.action)}{' '}
      {mayConfirm && m.action==='link' && <button type="button" disabled={write.busy}
        onClick={()=>void write.run(m.matchId,clientEventId=>client.callOp(bankUndo,{clientEventId,matchId:m.matchId}))}>{t('undo')}</button>}
    </p>)}
    {perms.has('bank.import') && <button type="button" disabled={write.busy}
      onClick={()=>void write.run('personal'+lineId,clientEventId=>client.callOp(bankMarkPersonal,{clientEventId,lineId}))}>{t('personal')}</button>}
    {write.error != null && <ErrorState error={write.error}/>}
  </section>;
}

export function BankStatements() {
  const {t} = useTranslation('compta', {keyPrefix:'sage-task-3'});
  const action = useAction();
  const perms = usePermissions();
  const client = useApiClient();
  const write = useBankWrite();
  const statements = useOp(bankStatementsList,{});
  const accounts = useOp(statementAccounts,{});
  const [id, setId] = useState('');
  const [lineId, setLineId] = useState('');
  const selected = statements.data?.find(s=>s.id===id);
  const lines = useOp(bankStatementLines,{statementId:id},{enabled:Boolean(selected)});
  const select = (value:string) => {setId(value);setLineId('');};
  return <div className="o-pf-view"><ControlPanel start={<Breadcrumbs crumbs={action.crumbs}/>}/>
    <div className="o-content o-pf-content">
      {perms.has('bank.import') && <EntryGrid accounts={accounts.data ?? []} onSaved={select}/>}
      {accounts.isError && <ErrorState error={accounts.error}/>}
      {statements.isPending ? <Loading/> : statements.isError ? <ErrorState error={statements.error}/> :
        !statements.data.length ? <Empty help={t('empty')}/> :
        <ul>{statements.data.map(s=><li key={s.id}><button className="o-link" type="button" onClick={()=>select(s.id)}>
          {accounts.data?.find(a=>a.id===s.accountId)?.label ?? t('account')}{' · '}{s.start}{' – '}{s.end}{' · '}{t(s.status)}
        </button></li>)}</ul>}
      {selected && <>
        <p>{t('opening')} {amountText(selected.opening)}{' · '}{t('closing')} {amountText(selected.closing)}</p>
        {selected.checks.map((issue,i)=><p role="status" key={i}>{t('issue_'+issue.issue)}
          {'line' in issue && ' · '+issue.line}{'gap' in issue && ' · '+amountText(issue.gap)}</p>)}
        {lines.isPending ? <Loading/> : lines.isError ? <ErrorState error={lines.error}/> :
          <table className="o-list"><thead><tr><th>{t('date')}</th><th>{t('label')}</th><th>{t('amount')}</th></tr></thead>
          <tbody>{lines.data.map(l=><tr key={l.id}><td>{l.date}</td><td><button className="o-link" type="button"
            onClick={()=>setLineId(l.id)}>{l.label}</button></td><td>{amountText(l.amount)}</td></tr>)}</tbody></table>}
        {lineId && <Matches key={lineId} lineId={lineId} balanced={selected.status==='balanced'}/>}
        {perms.has('bank.reconcile') && perms.has('cash.manage') && selected.status!=='void' &&
          <details><summary>{t('voidAction')}</summary><button type="button" disabled={write.busy}
            onClick={()=>void write.run('void'+id,clientEventId=>client.callOp(bankVoid,{clientEventId,statementId:id}))}>{t('confirmVoid')}</button></details>}
        {write.error != null && <ErrorState error={write.error}/>}
      </>}
    </div>
  </div>;
}
