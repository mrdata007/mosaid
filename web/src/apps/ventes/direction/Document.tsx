import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLabel } from '../../../shell/context';
import { Cell } from '../../../views/form/LinesEditor';
import type { FormContext } from '../../../views/form/types';
import { parseMoney } from '../../../views/form/parse';
import { DEVIS_FORM, useCustomerBlock, useItemName, type LineDraft, type Quote, type QuoteDraft } from '../devis.form';
import { CompactCredit } from './mode';
import { Amount, Commands, DateValue, Icon, useWords, Wordmark, Workspace, type Tools, Initials } from './shared';
import { useLocation } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { quotesList, type OpOutput } from '@erp/contract';
import { useAction } from '../../../shell/ActionPage';

function Rail({ record }: { record: Quote | null }) {
  const word = useWords();
  const a = useAction();
  const location = useLocation();
  const ids = (location.state as { ids?: string[] } | null)?.ids ?? [];
  const entries = useQueryClient().getQueriesData<OpOutput<typeof quotesList>>({ queryKey: [quotesList.name] });
  const page = entries.map(([, data]) => data?.rows).find(rows => rows?.length && rows.length === ids.length && rows.every((r,i) => r.id === ids[i]));
  const index = ids.indexOf(record?.id ?? '');
  if (!page) return <aside className="dq-rail"><Wordmark /><h2>{word('quotes')}</h2><p>{record?.customerName}</p></aside>;
  return <aside className="dq-rail">
    <Wordmark />
    <div className="dq-switch">
      <h2>{word('quotes')}</h2>
      {index >= 0 && <bdi dir="ltr">{String(index + 1) + ' / ' + ids.length}</bdi>}
      <button aria-label={word('before')} disabled={index <= 0} onClick={() => a.openRecordFrom(ids[index - 1]!, ids)}><Icon name="next" /></button>
      <button aria-label={word('after')} disabled={index + 1 >= ids.length} onClick={() => a.openRecordFrom(ids[index + 1]!, ids)}><Icon name="next" /></button>
    </div>
    <div className="dq-queue">
      {page.map(row => <button key={row.id} aria-current={row.id === record?.id ? 'page' : undefined} onClick={() => a.openRecordFrom(row.id, ids)}>
        <strong><bdi dir="auto">{row.customerName}</bdi></strong><span><i data-status={row.status} /><bdi>{row.displayNumber ?? word('draft')}</bdi></span>
      </button>)}
    </div>
  </aside>;
}


type Props = Tools & {
  record: Quote | null;
  draft: QuoteDraft;
  change: (next: QuoteDraft) => void;
  editable: boolean;
  back: () => void;
  ctx: FormContext;
  totals: { centimes: number }[];
  notices: ReactNode;
  fields: ReactNode;
  error?: string;
};

const times = ' × ';
const percent = '%';
const space = ' ';
const lines = DEVIS_FORM.lines!;
const ht = lines.columns.find(c => c.id === 'ht')!;
const Extra = lines.extra;

function Track({ status }: { status: string }) {
  const word = useWords();
  const steps = ['draft', 'sent', ['refused', 'expired', 'cancelled'].includes(status) ? status : 'accepted'];
  const index = steps.indexOf(status);
  return <ol className="dq-track" aria-label={word('status')}>
    {steps.map((s, i) => <li key={s} aria-current={i === index ? 'step' : undefined} data-step={i < index ? 'past' : i === index ? 'now' : 'future'}>
      <span>{i < index ? <Icon name="check" /> : null}</span>{word(s)}
    </li>)}
  </ol>;
}

function ReadLine({ line, ctx, position, edit }: { line: LineDraft; ctx: FormContext; position: number; edit?: () => void }) {
  const word = useWords();
  const item = useItemName(line.item?.value ?? null);
  const name = line.description || item || line.item?.label || word('newLine');
  const value = ht.get(line, ctx);
  const content = <>
    <span className="dq-order" aria-hidden="true">{String(position).padStart(2, '0')}</span>
    <span className="dq-item"><b dir="auto">{name}</b>{edit && <Icon name="edit" />}</span>
    <span className="dq-calculation"><bdi dir="ltr">{line.qty || '—'}{times}<Amount value={parseMoney(line.price)} /></bdi>
      {line.discount && <small>{word('discount')}{space}<bdi dir="ltr">{line.discount}{percent}</bdi></small>}
    </span>
    <strong className="dq-amount"><Amount value={typeof value === 'number' ? value : null} /></strong>
  </>;
  return edit ? <button className="dq-line dq-line-trigger" onClick={edit}>{content}</button> : <div className="dq-line">{content}</div>;
}

function Editor({ line, index, p, close }: { line: LineDraft; index: number; p: Props; close: () => void }) {
  const word = useWords();
  const label = useLabel();
  const ref = useRef<HTMLDivElement>(null);
  const initial = useRef(!p.record && index === 0);
  useEffect(() => {
    if (initial.current) return;
    ref.current?.scrollIntoView({ block: 'nearest' });
    ref.current?.focus({ preventScroll: true });
  }, []);
  const replace = (next: LineDraft) => p.change(lines.set(p.draft, p.draft.lines.map(l => l.key === line.key ? next : l)));
  return <div className="dq-edit" ref={ref} tabIndex={-1} role="group" aria-label={word('edit')}>
    {lines.columns.filter(c => c.id !== 'ht' && c.optional !== 'hide').map(c =>
      <div key={c.id} data-col={c.id}>
        <span>{label(c.labelKey)}{['qty', 'price'].includes(c.id) && ' *'}</span>
        <Cell col={c} line={line} rowLabel={String(index + 1)} ctx={p.ctx} editable={p.editable} onChange={replace} />
      </div>)}
    <div className="dq-editor-actions">
      <button disabled={!p.editable} onClick={() => { p.change(lines.set(p.draft, p.draft.lines.filter(l => l.key !== line.key))); close(); }}>{word('remove')}</button>
      <button onClick={close}><Icon name="check" />{word('done')}</button>
    </div>
  </div>;
}

function Items({ p }: { p: Props }) {
  const { draft, editable, ctx, change } = p;
  const { t } = useTranslation('views');
  const word = useWords();
  const [selected, select] = useState<string | undefined>(p.record ? undefined : draft.lines[0]?.key);
  function add() {
    const line = lines.newLine();
    change(lines.set(draft, [...draft.lines, line]));
    select(line.key);
  }
  return <section className="dq-lines">
    <h2>{word('lines')}<span>{draft.lines.length}</span></h2>
    <div className="dq-cols"><span>{word('product')}</span><span>{word('unit')}</span><span>{word('amount')}</span></div>
    {draft.lines.map((line, index) => selected === line.key && editable
      ? <Editor key={line.key} line={line} p={p} index={index} close={() => select(undefined)} />
      : <ReadLine key={line.key} line={line} ctx={ctx} position={index + 1} edit={editable ? () => select(line.key) : undefined} />)}
    {p.error && <div className="o-field__error" role="alert">{t(('form.' + p.error) as 'form.noLines')}</div>}
    {editable && <button className="dq-add" onClick={add}><Icon name="plus" />{word('add')}</button>}
    {editable && Extra && <Extra draft={draft} editable={editable} onChange={change} />}
  </section>;
}

function Summary({ totals }: Pick<Props, 'totals'>) {
  const word = useWords();
  return <aside className="dq-summary" aria-label={word('summary')}>
    <h2><Icon name="doc" />{word('summary')}</h2>
    <dl aria-live="polite">{['ht','vat','ttc'].map((key, i) =>
      <div key={key}><dt>{word(key)}</dt><dd><Amount value={totals[i]?.centimes} /></dd></div>)}</dl>
  </aside>;
}

export default function Document(p: Props) {
  const { record, draft, editable, primary, classic, busy, choices, back } = p;
  const word = useWords();
  const address = useCustomerBlock(draft.customer);
  const status = record?.status ?? 'draft';
  const client = draft.customer?.label || word('newQuote');
  const number = status === 'draft' ? word('draft') : record?.displayNumber;
  const [editing, setEditing] = useState(!record);
  const actions = editable && record ? [{ name: word('editInfo'), run: () => setEditing(true) }, ...choices] : choices;
  const bar = <header className="dq-bar">
    <div className="dq-bar-inner">

      <button className="dq-back" onClick={back} aria-label={word('back')}><Icon name="back" /><span>{word('quotes')}</span></button>
      <Track status={status} />
      <Commands primary={primary} choices={actions} classic={classic} busy={busy} />
    </div>
  </header>;
  const info = <div className="dq-address">{address?.split('\n').map((line, i) => <span key={i}><bdi dir="auto">{line}</bdi></span>)}</div>;
  const dates = <div className="dq-dates">
    {record && <span>{word(record.quoteDate ? 'at' : 'created')}<strong><DateValue date={record.quoteDate ?? record.createdAt} /></strong></span>}
    <span>{word('until')}<strong><DateValue date={draft.validUntil} /></strong></span>
  </div>;
  const notices = <div className="dq-notes"><CompactCredit.Provider value>{p.notices}</CompactCredit.Provider></div>;
  const details = editing && editable && <div className="dq-fields">
    {p.fields}{record && <button className="dq-add" onClick={() => setEditing(false)}><Icon name="check" />{word('done')}</button>}
  </div>;
  const totals = <Summary totals={p.totals} />;
  return <Workspace>
    <div className="dq-bench">
      <Rail record={record} />
      <div className="dq-desk">
        {bar}
        <main className="dq-doc">
          <div className="dq-folder">
            <span><Icon name="doc" />{word('quote')}</span><h1><bdi>{number}</bdi></h1>
          </div>
          <div className="dq-party"><Initials name={client} /><div><h2><bdi dir="auto">{client}</bdi></h2>{info}</div>{dates}</div>
          <article className="dq-paper">{details}{notices}<Items p={p} /></article>
          {totals}
        </main>
      </div>
    </div>
  </Workspace>;
}
