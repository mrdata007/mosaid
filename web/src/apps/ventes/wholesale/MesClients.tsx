// GW3 — M-V-40 Mes clients / Ma commande: the rep's screen, phone width first, online only (the phone outbox
// is P2, after the pilot starts). rep.* ops only, plus the catalogue reads every member has (items.list,
// items.packaging) and the price proposal (prices.for_line, sale_prices.view, the rep's customers only).
// Never a cost, never an exposure amount: the card shows the colour and the open balance (rep.customers).
// Screens by the URL query: none = the cards; ?c=<customer> = his page (quotes, orders, new order);
// ?c=<customer>&q=new = a new draft; ?q=<quote> = that draft. "Envoyer au bureau" = rep.quote_submit: no
// number, the office sends and confirms.
import { itemsList, pricesForLine, repCustomers, repOrders, repQuoteCreate, repQuoteGet, repQuoteSubmit, repQuotes, repQuoteUpdate } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { ApiFailure } from '../../../api/errors';
import { useApiClient, useOp } from '../../../api/query';
import { i18n } from '../../../i18n';
import { formatMoney } from '../../../i18n/format';
import { Breadcrumbs, useAction } from '../../../shell/ActionPage';
import { useLabel } from '../../../shell/context';
import { ControlPanel } from '../../../views/ControlPanel';
import { parseQty, qtyInput } from '../../../views/form/parse';
import { Empty, ErrorState, Loading } from '../../../views/states/states';
import type { LabelKey } from '../../registry';
import { colourLabel } from './credit';
import { repHoldOf, RepHoldBadge, RepHoldStrip, useRepHolds } from './CreditHold';
import { wholesaleError } from './errors';
import { useItemPackaging } from './lines';
import { unitOptionsFor } from './packaging';
import { parsePercentBp, percentInput, percentText, type Proposal } from './pricing';
import { contentKey, deviceNow, discountShown, filterCustomers, lineFigures, overLimit, repCanEdit, repLinesInput, repQuoteState, sameRepBasis, stepQty, type RepCustomer, type RepLine } from './reps';
import './credit.css';
import './wholesale.css';

const k = (s: string) => `ventes:reps.mine.${s}` as LabelKey;

/** A rep write's sentence: the wholesale ones, plus "already submitted" and "no line". */
function repError(e: unknown): string {
  if (e instanceof ApiFailure && (e.code === 'already_decided' || e.code === 'empty_document')) return i18n.t(`reps.errors.${e.code}`, { ns: 'ventes' });
  return wholesaleError(e);
}

// ---- the cards -----------------------------------------------------------------------------------

function ColourChip({ colour }: { colour: RepCustomer['colour'] }) {
  return (
    <span className="o-credit-chip" data-colour={colour}>
      {colourLabel(colour)}
    </span>
  );
}

function CustomerCards({ onOpen }: { onOpen: (id: string) => void }) {
  const label = useLabel();
  const q = useOp(repCustomers, {});
  // 0186: the rep's own held customers, one call for the whole list (read-only)
  const holds = useRepHolds();
  const [text, setText] = useState('');
  if (q.isPending) return <Loading rows={4} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0) return <Empty title={label(k('empty'))} help={label(k('emptyHelp'))} />;
  const rows = filterCustomers(q.data, text);
  return (
    <>
      <input className="o-field__input" type="search" aria-label={label(k('search'))} placeholder={label(k('search'))} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="o-rep-cards">
        {rows.length === 0 && <p className="o-wholesale-muted">{label(k('noMatch'))}</p>}
        {rows.map((c) => (
          <button key={c.id} type="button" className="o-rep-card" aria-label={c.name} onClick={() => onOpen(c.id)}>
            <span className="o-rep-card__top">
              <span className="o-rep-card__name">{c.name}</span>
              <ColourChip colour={c.colour} />
            </span>
            <RepHoldBadge hold={repHoldOf(holds.data, c.id)} />
            <span className="o-wholesale-muted">{[c.city, c.zoneName].filter(Boolean).join(' · ')}</span>
            <span>{i18n.t('reps.mine.balance', { ns: 'ventes', amount: formatMoney(c.openBalanceCentimes) })}</span>
            {c.visitNote && <span className="o-wholesale-muted">{c.visitNote}</span>}
          </button>
        ))}
      </div>
    </>
  );
}

// ---- one customer --------------------------------------------------------------------------------

function CustomerPage({ customerId, onNew, onQuote }: { customerId: string; onNew: () => void; onQuote: (id: string) => void }) {
  const label = useLabel();
  const customers = useOp(repCustomers, {});
  const quotes = useOp(repQuotes, {});
  const orders = useOp(repOrders, {});
  const holds = useRepHolds();
  if (customers.isPending) return <Loading rows={3} />;
  if (customers.isError) return <ErrorState error={customers.error} onRetry={() => void customers.refetch()} />;
  const c = customers.data.find((x) => x.id === customerId);
  // not his customer (or gone): nothing of it
  if (!c) return <Empty title={label(k('notMine'))} />;
  const mine = (quotes.data ?? []).filter((x) => x.customerId === customerId);
  const myOrders = (orders.data ?? []).filter((x) => x.customerId === customerId);
  return (
    <>
      <div className="o-rep-card" style={{ cursor: 'default' }}>
        <span className="o-rep-card__top">
          <span className="o-rep-card__name">{c.name}</span>
          <ColourChip colour={c.colour} />
        </span>
        <RepHoldBadge hold={repHoldOf(holds.data, c.id)} />
        <span className="o-wholesale-muted">{[c.city, c.zoneName].filter(Boolean).join(' · ')}</span>
        {c.phone && (
          <a href={`tel:${c.phone}`} className="o-wholesale-muted">
            {c.phone}
          </a>
        )}
        <span>{i18n.t('reps.mine.balance', { ns: 'ventes', amount: formatMoney(c.openBalanceCentimes) })}</span>
        {c.visitNote && <span className="o-wholesale-muted">{c.visitNote}</span>}
      </div>
      <div className="o-rep-bar">
        <button type="button" className="o-btn o-btn--primary" onClick={onNew}>
          {label(k('newOrder'))}
        </button>
      </div>
      <div className="o-wholesale-section">{label(k('quotes'))}</div>
      {quotes.isPending && <Loading rows={2} />}
      {quotes.isError && <ErrorState error={quotes.error} onRetry={() => void quotes.refetch()} />}
      {quotes.data && mine.length === 0 && <p className="o-wholesale-muted">{label(k('noQuote'))}</p>}
      <div className="o-rep-cards">
        {mine.map((x) => (
          <button key={x.id} type="button" className="o-rep-card" onClick={() => onQuote(x.id)}>
            <span className="o-rep-card__top">
              <span>{x.displayNumber ?? label(k('draftName'))}</span>
              <span>{formatMoney(x.ttcCentimes)}</span>
            </span>
            <span className="o-wholesale-muted">{label(k(`state.${repQuoteState(x)}`))}</span>
          </button>
        ))}
      </div>
      <div className="o-wholesale-section">{label(k('orders'))}</div>
      {orders.data && myOrders.length === 0 && <p className="o-wholesale-muted">{label(k('noOrder'))}</p>}
      {myOrders.map((o) => (
        <div key={o.id} className="o-rep-card__top">
          <span>{o.displayNumber ?? ''}</span>
          <span className="o-wholesale-muted">{label(k(`orderState.${o.status}`))}</span>
          <span>{formatMoney(o.ttcCentimes)}</span>
        </div>
      ))}
    </>
  );
}

// ---- the draft -----------------------------------------------------------------------------------

let nextKey = 1;
const newKey = () => `l${nextKey++}`;

function UnitPicker({ line, onChange, disabled }: { line: RepLine; onChange: (unitId: string | null) => void; disabled: boolean }) {
  const label = useLabel();
  const pack = useItemPackaging(line.itemId);
  if (!pack) return null;
  const options = unitOptionsFor(pack, 'sale', line.unitId);
  if (options.length < 2) return <span className="o-wholesale-muted">{options[0]?.label}</span>;
  return (
    <select className="o-field__input" aria-label={`${label(k('unit'))} ${line.name}`} value={line.unitId ?? pack.baseUnitId} disabled={disabled} onChange={(e) => onChange(e.target.value === pack.baseUnitId ? null : e.target.value)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function ProductPicker({ onPick }: { onPick: (item: { id: string; name: string }) => void }) {
  const label = useLabel();
  const items = useOp(itemsList, {});
  const [text, setText] = useState('');
  const s = text.trim().toLocaleLowerCase('fr');
  const hits = (items.data ?? []).filter((i) => i.active && (!s || i.name.toLocaleLowerCase('fr').includes(s) || i.code.toLocaleLowerCase('fr').includes(s))).slice(0, 30);
  return (
    <div className="o-rep-pick">
      <input className="o-field__input" type="search" aria-label={label(k('product'))} placeholder={label(k('product'))} value={text} onChange={(e) => setText(e.target.value)} />
      {items.isPending && <Loading rows={2} />}
      {items.isError && <ErrorState error={items.error} onRetry={() => void items.refetch()} />}
      {items.data && hits.length === 0 && <p className="o-wholesale-muted">{label(k('noProduct'))}</p>}
      {hits.map((i) => (
        <button key={i.id} type="button" aria-label={`${i.name} · ${i.code}`} onClick={() => onPick({ id: i.id, name: i.name })}>
          <span>{i.name}</span>
          <span className="o-wholesale-muted">{i.code}</span>
        </button>
      ))}
    </div>
  );
}

interface DraftProps {
  pricesIncludeVat?: boolean;
  customerId: string;
  customerName: string;
  quoteId: string | null;
  initial: RepLine[];
  editable: boolean;
  submitted: boolean;
  totals: { ht: number; ttc: number } | null;
  onCreated: (id: string) => void;
  /** The page keeps the sentence after a write (a new draft reopens under its id). */
  onDone: (text: string | null) => void;
}

function Draft({ pricesIncludeVat, customerId, customerName, quoteId, initial, editable, submitted, totals, onCreated, onDone: setDone }: DraftProps) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [lines, setLines] = useState<RepLine[]>(initial);
  const [dirty, setDirty] = useState(false);
  const [picking, setPicking] = useState(initial.length === 0 && editable);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 0186: a held customer: the red strip; drafting and sending to the office stay allowed
  const hold = repHoldOf(useRepHolds().data, customerId);
  // the clientEventId of the last write that got no answer: the same content resent keeps it (replay-safe)
  const pending = useRef<{ key: string; id: string } | null>(null);

  const priced = lines.filter((l): l is RepLine & { itemId: string } => l.itemId !== null && (parseQty(l.qty) ?? 0) > 0);
  const prices = useOp(pricesForLine, { customerId, date: null, pricesIncludeVat, lines: priced.map((l) => ({ itemId: l.itemId, unitId: l.unitId, qty: parseQty(l.qty)! })) }, { enabled: priced.length > 0, keepPrevious: true });
  const fresh = prices.data !== undefined && !prices.isPlaceholderData;
  // the server answers the lines in the order asked
  const proposals = new Map<string, Proposal>();
  if (fresh) priced.forEach((l, i) => prices.data!.lines[i] && proposals.set(l.key, prices.data!.lines[i]!));
  const maxBp = prices.data?.maxDiscountBp ?? 0;
  const input = fresh || (lines.length > 0 && priced.length === 0) ? repLinesInput(lines, proposals, quoteId !== null) : null;
  const invalidDiscount = lines.some((l) => l.manualListCentimes !== null && parsePercentBp(l.discount) === 'invalid');
  const tooLow = lines.some((l) => {
    const p = proposals.get(l.key);
    const f = lineFigures(l, p);
    if (!f || !p) return false;
    if (sameRepBasis(l) && f.net === l.saved?.unitPriceCentimes) return false;
    return overLimit(f.net, p.priceCentimes, maxBp);
  });

  const change = (key: string, patch: Partial<RepLine>) => {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
    setDirty(true);
    setError(null);
    setDone(null);
  };

  function eventId(kind: string, target: string): string {
    const key = contentKey(kind, target, input);
    if (pending.current?.key === key) return pending.current.id;
    pending.current = { key, id: crypto.randomUUID() };
    return pending.current.id;
  }

  /** Saves the lines (create or update); the quote's id, or null when refused. */
  async function save(): Promise<string | null> {
    if (!input) return null;
    if (quoteId && !dirty) return quoteId;
    const r = quoteId
      ? await client.callOp(repQuoteUpdate, { clientEventId: eventId('update', quoteId), quoteId, lines: input, deviceAt: deviceNow() })
      : await client.callOp(repQuoteCreate, { clientEventId: eventId('create', customerId), customerId, lines: input, deviceAt: deviceNow() });
    pending.current = null;
    setDirty(false);
    return r.id;
  }

  async function run(submit: boolean) {
    if (busy) return;
    if (invalidDiscount || tooLow) {
      setError(invalidDiscount ? label(k('invalidDiscount')) : i18n.t('reps.mine.overLimit', { ns: 'ventes', max: percentText(maxBp) }));
      return;
    }
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const id = await save();
      if (!id) return;
      if (submit) {
        const key = contentKey('submit', id, null);
        if (pending.current?.key !== key) pending.current = { key, id: crypto.randomUUID() };
        await client.callOp(repQuoteSubmit, { clientEventId: pending.current.id, quoteId: id, deviceAt: deviceNow() });
        pending.current = null;
      }
      await queryClient.invalidateQueries();
      setDone(label(k(submit ? 'submittedDone' : 'savedDone')));
      if (!quoteId) onCreated(id);
    } catch (e) {
      setError(e instanceof ApiFailure && e.code === 'discount_over_limit' ? i18n.t('reps.mine.overLimit', { ns: 'ventes', max: percentText(maxBp) }) : repError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <RepHoldStrip hold={hold} />
      <div className="o-rep-card__top">
        <span className="o-rep-card__name">{customerName}</span>
        <span className="o-wholesale-muted">{label(k(submitted ? 'state.submitted' : editable ? 'state.draft' : 'readOnly'))}</span>
      </div>
      {lines.length === 0 && !picking && <p className="o-wholesale-muted">{label(k('noLine'))}</p>}
      {lines.map((l) => {
        const p = proposals.get(l.key);
        const f = lineFigures(l, p);
        const shown = discountShown(l, p);
        const discountList = l.manualListCentimes ?? f?.list;
        return (
          <div key={l.key} className="o-rep-line" data-testid="rep-line">
            <div className="o-rep-line__row">
              <span>{l.name}</span>
              {editable && (
                <button type="button" className="o-btn o-btn--secondary" aria-label={`${label(k('remove'))} ${l.name}`} disabled={busy} onClick={() => (setLines((ls) => ls.filter((x) => x.key !== l.key)), setDirty(true))}>
                  {label(k('removeSign'))}
                </button>
              )}
            </div>
            <div className="o-rep-line__row">
              <span className="o-rep-qty">
                <button type="button" className="o-btn o-btn--secondary" aria-label={`${label(k('less'))} ${l.name}`} disabled={!editable || busy || (parseQty(l.qty) ?? 0) <= 1} onClick={() => change(l.key, { qty: stepQty(l.qty, -1) })}>
                  {label(k('minusSign'))}
                </button>
                <input className="o-field__input" inputMode="decimal" aria-label={`${label(k('qty'))} ${l.name}`} value={l.qty} disabled={!editable || busy} onChange={(e) => change(l.key, { qty: e.target.value })} />
                <button type="button" className="o-btn o-btn--secondary" aria-label={`${label(k('more'))} ${l.name}`} disabled={!editable || busy} onClick={() => change(l.key, { qty: stepQty(l.qty, 1) })}>
                  {label(k('plusSign'))}
                </button>
              </span>
              <UnitPicker line={l} disabled={!editable || busy} onChange={(unitId) => change(l.key, { unitId })} />
            </div>
            <div className="o-rep-line__row">
              <span data-testid="rep-price">{f ? formatMoney(f.net) : discountList !== undefined ? '—' : prices.isFetching ? '…' : label(k('noPrice'))}</span>
              <label className="o-rep-qty">
                <span className="o-wholesale-muted">{label('ventes:wholesale.line.discount')}</span>
                <input className="o-field__input" inputMode="decimal" aria-label={`${label('ventes:wholesale.line.discount')} ${l.name}`} value={shown} disabled={!editable || busy || discountList === undefined} onChange={(e) => { if (discountList !== undefined) change(l.key, { discount: e.target.value, manualListCentimes: discountList }); }} />
              </label>
            </div>
          </div>
        );
      })}
      {editable && (picking ? <ProductPicker onPick={(i) => (setLines((ls) => [...ls, { key: newKey(), itemId: i.id, name: i.name, unitId: null, qty: '1', discount: '', manualListCentimes: null }]), setDirty(true), setPicking(false))} /> : (
        <button type="button" className="o-btn o-btn--secondary" onClick={() => setPicking(true)}>
          {label(k('addProduct'))}
        </button>
      ))}
      {totals && !dirty && <p>{i18n.t('reps.mine.totals', { ns: 'ventes', ht: formatMoney(totals.ht), ttc: formatMoney(totals.ttc) })}</p>}
      {editable && (
        <div className="o-rep-bar">
          <button type="button" className="o-btn o-btn--secondary" disabled={busy || (!input && !invalidDiscount) || (!dirty && quoteId !== null)} onClick={() => void run(false)}>
            {label(k('save'))}
          </button>
          <button type="button" className="o-btn o-btn--primary" disabled={busy || (!input && !invalidDiscount) || lines.length === 0} onClick={() => void run(true)}>
            {label(k('submit'))}
          </button>
        </div>
      )}
      {editable && lines.length > 0 && fresh && !input && !invalidDiscount && <p className="o-rep-said">{label(k('cannotSend'))}</p>}
      {error && (
        <p className="o-field__error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function NewDraft({ customerId, onCreated, onDone }: { customerId: string; onCreated: (id: string) => void; onDone: (text: string | null) => void }) {
  const label = useLabel();
  const customers = useOp(repCustomers, {});
  if (customers.isPending) return <Loading rows={2} />;
  if (customers.isError) return <ErrorState error={customers.error} onRetry={() => void customers.refetch()} />;
  const c = customers.data.find((x) => x.id === customerId);
  if (!c) return <Empty title={label(k('notMine'))} />;
  return <Draft customerId={c.id} customerName={c.name} quoteId={null} initial={[]} editable submitted={false} totals={null} onCreated={onCreated} onDone={onDone} />;
}

function SavedDraft({ quoteId, onDone }: { quoteId: string; onDone: (text: string | null) => void }) {
  const label = useLabel();
  const q = useOp(repQuoteGet, { quoteId });
  if (q.isPending) return <Loading rows={3} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Empty title={label(k('notMine'))} />;
  const d = q.data;
  const initial: RepLine[] = d.lines
    .map((l) => ({ key: l.quoteLineId ?? String(l.position), saved: l, itemId: l.itemId, name: l.description, unitId: l.unitId, qty: qtyInput(l.qty),
      discount: percentInput(l.discountBp), manualListCentimes: l.priceSource === 'manual' ? l.listPriceCentimes ?? l.unitPriceCentimes : null }));
  return (
    <Draft
      key={`${d.id}|${d.submittedAt ?? ''}|${JSON.stringify(d.lines)}`}
      pricesIncludeVat={d.pricesIncludeVat}
      customerId={d.customerId}
      customerName={d.customerName}
      quoteId={d.id}
      initial={initial}
      editable={repCanEdit(d)}
      submitted={d.submittedAt !== null}
      totals={{ ht: d.htCentimes, ttc: d.ttcCentimes }}
      onCreated={() => undefined}
      onDone={onDone}
    />
  );
}

export function MesClientsPage() {
  const a = useAction();
  const label = useLabel();
  const [params, setParams] = useSearchParams();
  const customerId = params.get('c');
  const quote = params.get('q');
  const [notice, setNotice] = useState<string | null>(null);
  const go = (next: Record<string, string>) => (setNotice(null), setParams(next));
  const body = () => {
    if (quote === 'new' && customerId) return <NewDraft customerId={customerId} onDone={setNotice} onCreated={(id) => setParams({ c: customerId, q: id }, { replace: true })} />;
    if (quote) return <SavedDraft quoteId={quote} onDone={setNotice} />;
    if (customerId) return <CustomerPage customerId={customerId} onNew={() => go({ c: customerId, q: 'new' })} onQuote={(id) => go({ c: customerId, q: id })} />;
    return <CustomerCards onOpen={(id) => go({ c: id })} />;
  };
  return (
    <div>
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content">
        <div className="o-rep">
          {(customerId || quote) && (
            <div>
              <button type="button" className="o-btn o-btn--secondary" onClick={() => go(quote && customerId ? { c: customerId } : {})}>
                {label(k(customerId && quote ? 'backCustomer' : 'back'))}
              </button>
            </div>
          )}
          <p className="o-wholesale-muted">{label(k('online'))}</p>
          {body()}
          {notice && <p role="status">{notice}</p>}
        </div>
      </div>
    </div>
  );
}
