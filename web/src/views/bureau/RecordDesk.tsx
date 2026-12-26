import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Money } from '../../i18n/Money';
import { useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { Shape } from '../../mosaid/Shape';
import { Dropdown } from '../Dropdown';
import { Cell } from '../form/LinesEditor';
import { parseMoney } from '../form/parse';
import type { FormContext, FormDef, LinesDef } from '../form/types';
import type { RecordPreview } from '../list/types';
import { Statusbar } from '../form/Statusbar';
import { RecordTotals, type AmountRow } from './Bureau';
import './desk.css';

type Option = { id: string; name: ReactNode; run: () => void; danger?: boolean; disabled?: boolean };
const icons = {
  search: 'M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0',
  down: 'm6 9 6 6 6-6',
  back: 'M20 12H4m7-7-7 7 7 7',
  next: 'm9 6 6 6-6 6',
  dots: 'M5 12h.2m6.7 0h.2m6.7 0h.2',
  plus: 'M5 12h14M12 5v14',
  edit: 'm4 16 12-12a2 2 0 0 1 4 4L8 20l-5 1zM14 6l4 4',
};

function Icon({ name }: { name: keyof typeof icons }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={name === 'dots' ? 3.5 : 1.8} fill="none" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]} /></svg>;
}

/** The neighbours of the open document. `framed` (computer): a panel beside it, inside the app; the form's pager is the
 * previous / next there. Else (phone): the bar of the full-screen reading page. */
function Queue({ ids, index, title, go, framed }: { ids: string[]; index: number; title: string; go: (i: number) => void; framed?: boolean }) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const { action } = useAction();
  const op = action.list?.op.name;
  const describe = action.list?.recordPreview;
  const cache = useQueryClient();
  // Read only the page used by the native pager. No background or cross-page fetch.
  const [page] = useState(() => {
    if (!op || !describe) return [];
    const pages = cache.getQueriesData<{ rows: never[] }>({ queryKey: [op] });
    for (const [, data] of pages) {
      if (!data?.rows || data.rows.length !== ids.length) continue;
      const rows: RecordPreview[] = data.rows.map(describe);
      if (rows.every((r,i) => r.id === ids[i])) return rows;
    }
    return [];
  });
  const current = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { current.current?.scrollIntoView?.({ block: 'nearest' }); }, [index]);
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const visible = page.map((row, i) => ({ row, i })).filter(({ row }) =>
    [row.name, row.number || t('bureau.draft')].some(value => value.toLowerCase().includes(term)));
  const brand = 'Mosaid';
  if (framed && page.length < 2) return null;
  return <aside className="o-desk-rail" aria-label={framed ? title : undefined}>
    {framed ? <strong className="o-desk-heading">{title}</strong> : <>
    <span className="o-desk-logo" dir="ltr"><img src="/favicon.svg" alt={''} aria-hidden="true" />{brand}</span>
    <nav aria-label={title}>
      <strong>{title}</strong>
      {/* one unit: a long list name takes its own line and these stay together under it */}
      <div className="o-desk-step">
        <div className="o-desk-position">
          <bdi dir="ltr">{t('form.record', { index: index + 1, count: ids.length })}</bdi>
          {page.length > 1 && <>
            <Icon name="down" />
            <select aria-label={t('bureau.switch')} value={index} onChange={e => go(Number(e.target.value))}>
              {page.map((row,i) => <option key={row.id} value={i}>{[row.name, row.number || t('bureau.draft')].join(' · ')}</option>)}
            </select>
          </>}
        </div>
        <button type="button" aria-label={t('pager.previous')} disabled={index === 0} onClick={() => go(index - 1)}><Icon name="next" /></button>
        <button type="button" aria-label={t('pager.next')} disabled={index + 1 >= ids.length} onClick={() => go(index + 1)}><Icon name="next" /></button>
      </div>
    </nav>
    </>}
    {page.length > 1 && <label className="o-desk-find">
      <Icon name="search" />
      <input type="search" aria-label={t('bureau.find')} placeholder={t('search.placeholder')} value={query}
        onChange={e => setQuery(e.target.value)} />
    </label>}
    <div className="o-desk-queue">
      {term && !visible.length && <p role="status">{t('bureau.noMatch')}</p>}
      {visible.map(({row,i}) => <button key={row.id} type="button" aria-current={i === index ? 'page' : undefined}
        title={row.name} ref={i === index ? current : undefined} onClick={() => go(i)}>
        <strong dir="auto">{row.name}</strong>
        <span><i data-status={row.status} /><bdi>{row.number || t('bureau.draft')}</bdi></span>
        {row.badge && <span className="o-badge" data-tone={row.badge.tone} data-s={row.badge.s}>{row.badge.s && <Shape s={row.badge.s} />}{label(row.badge.labelKey)}</span>}
      </button>)}
    </div>
  </aside>;
}

type LinesProps<D,L> = { heading: string; def: LinesDef<D,L>; draft: D; editable: boolean; change: (draft: D) => void; ctx: FormContext; error?: string };

function Items<D,L>({ heading, def, draft, editable, change, ctx, error }: LinesProps<D,L>) {
  const label = useLabel();
  const { t } = useTranslation('views');
  const rows = def.get(draft);
  const [active, setActive] = useState<string | null>(null);
  const editor = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (active !== null) {
      editor.current?.scrollIntoView?.({ block: 'nearest' });
      editor.current?.focus({ preventScroll: true });
    }
  }, [active]);
  const hidden = def.useHiddenColumns?.(rows);
  const cols = def.columns.filter(c => !hidden?.includes(c.id));
  const extra = def.extra;
  const fixed = typeof def.fixed === 'function' ? def.fixed(draft) : def.fixed;
  const Extra = extra;
  const times = ' × ';
  const add = () => {
    const line = def.newLine();
    change(def.set(draft, [...rows, line]));
    setActive(def.key(line));
  };
  const close = (i: number) => {
    setActive(null);
    requestAnimationFrame(() => list.current?.querySelectorAll<HTMLButtonElement>('.o-desk-read')[i]?.focus());
  };
  return <section className="o-desk-items" ref={list}>
    <h2>{heading}</h2>
    <div className="o-desk-columns"><span>{t('bureau.item')}</span><span>{t('bureau.price')}</span><span>{t('bureau.amount')}</span></div>
    {rows.map((line, i) => {
      const key = def.key(line);
      const col = (id: string) => cols.find(c => c.id === id);
      const value = (id: string) => col(id)?.get(line,ctx);
      const canEdit = editable && !def.lineReadOnly?.(line);
      const replace = (next: L) => change(def.set(draft,rows.map((old,n) => n === i ? next : old)));
      const field = (id: string) => {
        const c = col(id);
        return c && <Cell col={c} line={line} ctx={ctx} rowLabel={String(i + 1)} editable={false} onChange={replace} />;
      };
      if (canEdit && active === key) return <div className="o-desk-edit" ref={editor} tabIndex={-1} role="group" aria-label={t('bureau.edit')} key={key}>
        {cols.filter(c => c.id !== 'ht' && (c.optional !== 'hide' || (c.whenSet && c.get(line,ctx)))).map(c =>
          <div key={c.id} data-col={c.id}>
            <span>{label(c.labelKey)}{c.positive && ' *'}</span>
            <Cell col={c} line={line} ctx={ctx} rowLabel={String(i + 1)} editable onChange={replace} />
          </div>)}
        <footer>
          {!fixed && <button type="button" onClick={() => { change(def.set(draft,rows.filter((_,n) => n !== i))); close(i); }}>{t('form.deleteLine')}</button>}
          <button type="button" onClick={() => close(i)}>{t('bureau.done')}</button>
        </footer>
      </div>;
      // a discounted line reads quantity × price before discount, then the rate: an invoice's own price is already net
      const price = parseMoney(String(value('listPrice') || (value('price') ?? '')));
      const quantity = col('qty');
      const discount = value('discount');
      const content = <>
        <span className="o-desk-product"><bdi>{value('description') ? field('description') : field('product')}</bdi>{canEdit && <Icon name="edit" />}</span>
        <span className="o-desk-equation">
          {price === null && quantity ? <>{label(quantity.labelKey)} <bdi>{field('qty')}</bdi></>
            : <bdi dir="ltr">{field('qty')}{times}{price !== null && <Money centimes={price} />}</bdi>}
          {discount != null && discount !== '' && <small>{t('bureau.discount') + ' '}<bdi>{t('preview.discountRate', { rate: String(discount).replace(/,00$/, '') })}</bdi></small>}
        </span>
        <strong>{field('ht')}</strong>
      </>;
      return canEdit
        ? <button type="button" key={key} className="o-desk-line o-desk-read" onClick={() => setActive(key)}>{content}</button>
        : <div key={key} className="o-desk-line">{content}</div>;
    })}
    {error && <p role="alert" className="o-field__error">{t(('form.' + error) as 'form.noLines')}</p>}
    {editable && !fixed && !def.noAdd && <button className="o-desk-add" type="button" onClick={add}><Icon name="plus" />{t('bureau.add')}</button>}
    {Extra && <Extra draft={draft} editable={editable} onChange={change} />}
  </section>;
}

type Props<R,D,L> = {
  def: FormDef<R,D,L>;
  rec: R;
  draft: D;
  ctx: FormContext;
  ids: string[];
  index: number;
  go: (i: number) => void;
  title: string;
  parent: string;
  listPath: string;
  busy: boolean;
  editable: boolean;
  primary?: Option | null;
  blocked?: { id: string; whyId: string; why: ReactNode } | null;
  choices: Option[];
  change: (value: D) => void;
  totals: AmountRow[];
  related: ReactNode;
  notices: ReactNode;
  error?: string;
  details: () => void;
  /** Computer: drawn inside the form screen (app menu, top bar, path line); the phone keeps the full-screen page. */
  framed?: boolean;
  /** Computer: the sheet's state marks (ribbon, badge, chip) and its heading ("Facture d'acompte"), as the full form's. */
  corner?: ReactNode;
  chip?: ReactNode;
  heading?: string | null;
};

export default function RecordDesk<R,D,L>(p: Props<R,D,L>) {
  return p.framed ? <FramedDesk {...p} /> : <FullDesk {...p} />;
}

function partyOf<R,D,L>({ def, rec, draft }: Props<R,D,L>) {
  const name = def.document!.party(rec, draft);
  return { name, initials: name.trim().split(/\s+/).slice(0,2).map(v => v[0]).join('').toUpperCase() };
}

/** Who and when: the customer (or supplier), its address and the document's dates. */
function Party<R,D,L>({ p, related }: { p: Props<R,D,L>; related?: ReactNode }) {
  const label = useLabel();
  const { rec, draft } = p;
  const spec = p.def.document!;
  const { name, initials } = partyOf(p);
  return <article className="o-desk-party">
    <span className="o-desk-initials" aria-hidden="true">{initials}</span>
    <div><h2><bdi>{name}</bdi></h2><spec.details record={rec} draft={draft} /></div>
    <div className="o-desk-dates">{spec.dates(rec,draft).map(({labelKey,value}) =>
      <span key={labelKey}>{label(labelKey)}<b dir="ltr">{value ? value.slice(0,10).split('-').reverse().join('/') : '—'}</b></span>)}</div>
    {related}
  </article>;
}

function Lines<R,D,L>({ p }: { p: Props<R,D,L> }) {
  const label = useLabel();
  const { t } = useTranslation('views');
  const spec = p.def.document!;
  return p.def.lines ? <Items heading={spec.itemsLabelKey ? label(spec.itemsLabelKey) : t('bureau.items')}
    def={p.def.lines} draft={p.draft} editable={p.editable} change={p.change} ctx={p.ctx} error={p.error} /> : null;
}

function Totals<R,D,L>({ p }: { p: Props<R,D,L> }) {
  const { t } = useTranslation('views');
  return p.totals.length > 0 ? <RecordTotals rows={p.totals.map(row => row.big && row.labelKey?.endsWith('.ttc') ? { ...row, name: t('bureau.ttcCentimes') } : row)} card /> : null;
}

/** The reading page inside the app. The form screen around it keeps the status bar, its buttons and the messages. */
function FramedDesk<R,D,L>(p: Props<R,D,L>) {
  const { t } = useTranslation('views');
  const label = useLabel();
  return <div className="o-desk" data-framed>
    <Queue ids={p.ids} index={p.index} title={p.parent} go={p.go} framed />
    <div className="o-desk-sheet">
      {p.corner}
      <div className="o-desk-content">
        <div className="o-desk-paper">
          <div className="o-desk-id">
            <span>{p.heading ?? label(p.def.document!.labelKey)}</span>
            <h1 className="o-sheet__title"><bdi>{p.title}</bdi></h1>
            <button type="button" className="o-btn o-btn--secondary o-desk-more" onClick={p.details}><Icon name="edit" />{t('bureau.details')}</button>
          </div>
          {p.chip}
          <Party p={p} />
        </div>
        <article className="o-desk-lines"><Lines p={p} /></article>
        <Totals p={p} />
      </div>
    </div>
  </div>;
}

function FullDesk<R,D,L>(p: Props<R,D,L>) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const { def, rec, primary } = p;
  const spec = def.document!;
  const status = def.status(rec);
  const stage = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    stage.current?.focus({ preventScroll: true });
    // An open document owns the keyboard until it is closed. Leave dialogs and toasts available.
    const targets: HTMLElement[] = [];
    let el = stage.current?.parentElement;
    while (el && el !== document.body) {
      for (const next of el.parentElement?.children ?? []) {
        if (next instanceof HTMLElement && next !== el && !next.inert && !next.matches('script,style,link,[role="status"],[role="dialog"],.o-dialog-backdrop')) {
          next.inert = true;
          targets.push(next);
        }
      }
      el = el.parentElement;
    }
    return () => { for (const next of targets) next.inert = false; };
  }, []);
  return <div className="o-desk" ref={stage} tabIndex={-1}>
    <Queue ids={p.ids} index={p.index} title={p.parent} go={p.go} />
    <div className="o-desk-body">
      <header className="o-desk-bar">
        <Link to={p.listPath}><Icon name="back" />{p.parent}</Link>
        <Statusbar actions={[]} steps={[...def.steps, ...def.extraSteps.filter(s => s.id === status)]}
          current={status} busy={p.busy} onAction={() => {}} />
        <div className="o-desk-tools">
          {primary && <button type="button" className="o-btn o-btn--primary" disabled={p.busy || primary.disabled || p.blocked?.id === primary.id} aria-describedby={p.blocked?.id === primary.id ? p.blocked.whyId : undefined} onClick={primary.run}>{primary.name}</button>}
          {primary && p.blocked?.id === primary.id && p.blocked.why}
          <Dropdown label={t('actions')} button={<Icon name="dots" />} buttonClassName="o-btn o-btn--secondary" menuClassName="o-menu" align="end">
            {close => <>
              <button className="o-menu__item" type="button" role="menuitem" onClick={() => { close(); p.details(); }}>{t('bureau.details')}</button>
              {p.choices.map(x => <button className="o-menu__item" key={x.id} type="button" role="menuitem" disabled={p.busy || x.disabled}
                data-destructive={x.danger || undefined} onClick={() => { close(); x.run(); }}>{x.name}</button>)}
            </>}
          </Dropdown>
        </div>
      </header>
      <div className="o-desk-content">
        <div className="o-desk-paper">
          <div className="o-desk-id">
            <span>{label(spec.labelKey)}</span>
            <h1><bdi>{p.title}</bdi></h1>
          </div>
          <Party p={p} related={p.related} />
        </div>
        <article className="o-desk-lines">
          {p.notices}
          <Lines p={p} />
        </article>
        <Totals p={p} />
      </div>
    </div>
  </div>;
}
