import { ledgerAccounts, ledgerOdDrafts, ledgerPostManual, ledgerRules } from '@erp/contract';
import { useId, useMemo, useRef, useState } from 'react';
import { Link, useBlocker, useNavigate } from 'react-router';
import { useOp } from '../../../api/query';
import { CURRENCY_LABEL, formatBigIntMoney } from '../../../i18n/format';
import { useLabel, usePermissions } from '../../../shell/context';
import { Dialog } from '../../../views/dialog/Dialog';
import { DateInput } from '../../../views/form/DateInput';
import { ErrorState, Loading } from '../../../views/states/states';
import { PartnerPicker } from '../../partner-pick';
import type { LabelKey } from '../../registry';
import { todayIso } from '../money';
import { messageKey, useLedgerCommand } from './commands';
import { blankLine, manualAccounts, manualReview, suggestionLines, type DraftLine } from './manual';
import { reportUrl, type Range } from './model';

const k = (key: string) => ('compta:books.manual.' + key) as LabelKey;
const amount = (value: bigint) => <bdi dir="ltr">{formatBigIntMoney(value)}</bdi>;

export function ManualEntry({ start, range }: { start: string | null; range: Range }) {
  const drafts = useOp(ledgerOdDrafts, {});
  const [draftId, setDraftId] = useState<string | null>(null);
  const chart = useOp(ledgerAccounts, {});
  const rules = useOp(ledgerRules, {});
  const partners = usePermissions().has('partners.view');
  const accounts = useMemo(() => manualAccounts(chart.data ?? [], rules.data ?? [], partners), [chart.data, rules.data, partners]);
  const id = useId();
  const label = useLabel();
  const nav = useNavigate();
  const cmd = useLedgerCommand();
  const submitted = useRef(false);
  const initialDay = range.to > todayIso() ? todayIso() : range.to;
  const [date, setDate] = useState<string | null>(initialDay);
  const [typed, setTyped] = useState<string | null>(initialDay);
  const [title, setTitle] = useState('');
  const [reference, setReference] = useState('');
  const [lines, setLines] = useState(() => [blankLine(1), blankLine(2)]);
  const next = useRef(3);
  const [tried, setTried] = useState(false);
  const dirty = !!draftId || typed !== initialDay || !!title || !!reference || lines.some(r => r.account || r.debit || r.credit);
  const blocker = useBlocker(() => !submitted.current && (dirty || cmd.busy));
  const review = manualReview({ date: typed, ref: reference, label: title, lines }, accounts, todayIso(), start);
  const refusal = messageKey(cmd.error);

  function update(key: number, patch: Partial<DraftLine>) {
    setLines(rows => rows.map(row => row.key === key ? { ...row, ...patch } : row));
    cmd.clearError();
  }
  async function post() {
    setTried(true);
    const input = review.input;
    if (!input || cmd.busy || submitted.current) return;
    await cmd.run(JSON.stringify(input), k('done'), async clientEventId => {
      const entry = await cmd.client.callOp(ledgerPostManual, { ...input, clientEventId: draftId ?? clientEventId });
      submitted.current = true;
      const month = { from: input.date.slice(0, 7) + '-01', to: input.date };
      void nav(reportUrl('journal-cgnc', month, { entry: entry.id }), { replace: true });
    }, true);
  }
  if (chart.isError) return <ErrorState error={chart.error} onRetry={() => void chart.refetch()} />;
  if (rules.isError) return <ErrorState error={rules.error} onRetry={() => void rules.refetch()} />;
  if (chart.isPending || rules.isPending) return <Loading />;
  return (
    <section className="mo-od">
      <h2>{[label('compta:dashboard.newEntry'), label('compta:dashboard.misc')].join(' · ')}</h2>
      <p>{label(k('guide'))}</p>
      {draftId ? <p role="status">{label(k('draftLoaded'))}</p> : !dirty && lines.length === 2 && <>
        {drafts.isError && <ErrorState error={drafts.error} onRetry={() => void drafts.refetch()} />}
        {!!drafts.data?.length && <details>
          <summary>{label(k('drafts'))}</summary>
          {drafts.data.map(d => {
            const rows = suggestionLines(d, accounts);
            if (!rows) return null;
            return <div key={d.id} className="o-pf-bar">
              <bdi dir="ltr">{d.date}</bdi>
              <span>{label('compta:books.debit')} <bdi dir="ltr">{rows[0]!.account}</bdi></span>
              <span>{label('compta:books.credit')} <bdi dir="ltr">{rows[1]!.account}</bdi></span>
              {amount(BigInt(d.amountCentimes))}
              <button type="button" className="o-btn o-btn--secondary" disabled={cmd.busy} onClick={() => {
                setDraftId(d.id);
                setDate(d.date);
                setTyped(d.date);
                setLines(rows);
                setTried(false);
                cmd.clearError();
              }}>{label(k('loadDraft'))}</button>
            </div>;
          })}
        </details>}
      </>}
      <datalist id={id + '-chart'}>
        {[...accounts.values()].map(a => <option key={a.id} value={a.code}>{a.name}</option>)}
      </datalist>
      <fieldset className="mo-od-head" disabled={cmd.busy}>
        <div className="o-field">
          <label htmlFor={id + '-day'}>{label('compta:books.date')}</label>
          <DateInput id={id + '-day'} value={date} onChange={v => { setDate(v); setTyped(v); }}
            onDraftChange={v => { setTyped(v); cmd.clearError(); }} required disabled={cmd.busy} />
        </div>
        <label className="o-field"><span>{label('compta:books.label')}</span>
          <input className="o-field__input" value={title} maxLength={200} required
            onChange={e => { setTitle(e.target.value); cmd.clearError(); }} />
        </label>
        <label className="o-field">{label(k('ref'))}
          <input className="o-field__input" value={reference} maxLength={100}
            onChange={e => { setReference(e.target.value); cmd.clearError(); }} />
        </label>
      </fieldset>
      {lines.map((line, index) => {
        const account = accounts.get(line.account.trim());
        const partner = account?.partnerKind;
        const issue = review.issues[index];
        return <fieldset className="mo-od-line" key={line.key} disabled={cmd.busy}>
          <legend>{label(k('line'))} {index + 1}</legend>
          <label className="o-field"><span>{label('compta:books.account')}</span>
            <input className="o-field__input" value={line.account} list={id + '-chart'} required dir="ltr"
              placeholder={label('compta:books.search')} autoComplete="off"
              onChange={e => update(line.key, { account: e.target.value, partner: '', partnerId: '' })} />
            {account && <bdi>{account.name}</bdi>}
          </label>
          {(['debit', 'credit'] as const).map(side => <label className="o-field" key={side}>
            {label(side === 'debit' ? 'compta:books.debit' : 'compta:books.credit') + ' (' + CURRENCY_LABEL + ')'}
            <input className="o-field__input" dir="ltr" inputMode="decimal" value={line[side]}
              onChange={e => update(line.key, { [side]: e.target.value })} />
          </label>)}
          {lines.length > 2 && <button type="button" className="o-btn o-btn--secondary"
            onClick={() => { setLines(rows => rows.filter(r => r.key !== line.key)); cmd.clearError(); }}>{label(k('remove'))}</button>}
          {partner && <PartnerPicker side={partner} text={line.partner}
            onText={text => update(line.key, { partner: text, partnerId: '' })}
            onPick={p => update(line.key, { partner: p.name, partnerId: p.id })}
            labels={{ field: label(k(partner)), placeholder: label(k('find')), loading: label(k('loading')),
              none: label(k('none')), failed: label(k('failed')) }} />}
          {tried && issue && <p role="alert">{label(k(issue))}</p>}
        </fieldset>;
      })}
      <button type="button" className="o-btn o-btn--secondary" disabled={cmd.busy || lines.length >= 200}
        onClick={() => { const row = blankLine(next.current++); setLines(rows => [...rows, row]); cmd.clearError(); }}>{label(k('add'))}</button>
      <div className="o-pf-bar" role="status">
        <span>{label('compta:books.debit')} {amount(review.debit)}</span>
        <span>{label('compta:books.credit')} {amount(review.credit)}</span>
        <strong>{label(k('difference'))} {amount(review.debit - review.credit)}</strong>
      </div>
      {tried && review.issue && <p role="alert">{label(k(review.issue))}</p>}
      {cmd.error != null && (refusal ? <p role="alert">{label(refusal)}</p> : <ErrorState error={cmd.error} />)}
      <div className="o-pf-bar mo-od-actions">
        <button type="button" className="o-btn o-btn--primary" disabled={cmd.busy} onClick={() => void post()}>{label(k('post'))}</button>
        {!cmd.busy && <Link className="o-link" to={reportUrl('journal-cgnc', range, { journal: 'OD' })}>{label('compta:money.cancel')}</Link>}
      </div>
      {blocker.state === 'blocked' && <Dialog title={label(k('leave'))} onClose={blocker.reset}
        buttons={[
          { label: label(k('stay')), primary: true, onClick: blocker.reset },
          { label: label(k('discard')), destructive: true, disabled: cmd.busy, onClick: blocker.proceed },
        ]}><p>{label(k('unsaved'))}</p></Dialog>}
    </section>
  );
}
