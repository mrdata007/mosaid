// GW3 — M-V-40 Mes clients / Ma commande: the rep's screen, phone width first, online only (the phone outbox
// is P2, after the pilot starts). rep.* ops only, plus the catalogue reads every member has (items.list,
// items.packaging) and the price proposal (prices.for_line, sale_prices.view, the rep's customers only).
// Never a cost, never an exposure amount: the card shows the colour and the open balance (rep.customers).
// Screens by the URL query: none = the cards; ?c=<customer> = his page (quotes, orders, new order);
// ?c=<customer>&q=new = a new draft; ?q=<quote> = that draft. "Envoyer au bureau" = rep.quote_submit: no
// number, the office sends and confirms.
import { itemsList, pricesForLine, repCustomers, repOrders, repQuoteCreate, repQuoteGet, repQuoteSubmit, repQuotes, repQuoteUpdate, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { draftChanged, expectedOf, forgetSave, found, saveDraft } from '../../../api/draft-revision';
import { ApiFailure } from '../../../api/errors';
import { useApiClient, useOp } from '../../../api/query';
import { i18n } from '../../../i18n';
import { formatMoney } from '../../../i18n/format';
import { Money } from '../../../i18n/Money';
import { useLabel } from '../../../shell/context';
import { ArrowStartIcon, CheckIcon, ChevronIcon, ClockIcon, InvoiceIcon, PersonIcon, PhoneIcon, PlusIcon, SearchIcon, TruckIcon } from '../../../views/icons';
import { DraftChanged } from '../../../views/form/DraftChanged';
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
import { SectionTitle, WholesalePage } from './WholesalePage';

const k = (s: string) => `ventes:reps.mine.${s}` as LabelKey;

/** A rep write's sentence: the wholesale ones, plus "already submitted" and "no line". */
function repError(e: unknown): string {
  if (e instanceof ApiFailure && (e.code === 'already_decided' || e.code === 'empty_document')) return i18n.t(`reps.errors.${e.code}`, { ns: 'ventes' });
  return wholesaleError(e);
}

// ---- the cards -----------------------------------------------------------------------------------

function ColourChip({ id, colour }: { id: string; colour: RepCustomer['colour'] }) {
  return (
    <span id={id} className="o-credit-chip" data-colour={colour}>
      {colourLabel(colour)}
    </span>
  );
}

function CustomerInfo({ customer, hold, detail }: { customer: RepCustomer; hold: ReturnType<typeof repHoldOf>; detail?: boolean }) {
  const label = useLabel();
  const location = [customer.city, customer.zoneName].filter(Boolean).join(' · ');
  return (
    <>
      <span className="mo-ws-identity">
        <span className="mo-ws-avatar" aria-hidden="true">{Array.from(customer.name.trim())[0]}</span>
        <span>
          <strong><bdi>{customer.name}</bdi></strong>
          {location && <span className="mo-ws-note"><bdi>{location}</bdi></span>}
          {detail && customer.phone && (
            <a href={`tel:${customer.phone}`}><PhoneIcon /><bdi dir="ltr">{customer.phone}</bdi></a>
          )}
          {customer.visitNote && <span className="mo-ws-visit"><ClockIcon /><bdi>{customer.visitNote}</bdi></span>}
          {hold && <span id={`rep-hold-${customer.id}`}><RepHoldBadge hold={hold} /></span>}
        </span>
      </span>
      {/* a credit hold is the worst status: it alone shows (the empty cell keeps the balance in its column) */}
      {hold ? <span aria-hidden="true" /> : <ColourChip id={`rep-credit-${customer.id}`} colour={customer.colour} />}
      <span id={`rep-balance-${customer.id}`} className="mo-ws-balance">
        <span>{label(k('balanceLabel'))}</span>
        <Money centimes={customer.openBalanceCentimes} />
      </span>
      {!detail && <ChevronIcon />}
    </>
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
    <section className="mo-ws-panel">
      <div className="mo-ws-directory">
        <SectionTitle icon={<PersonIcon />} title={label(k('directory'))} count={rows.length} />
        <div className="mo-ws-search">
          <SearchIcon />
          <input className="o-field__input" type="search" aria-label={label(k('search'))} placeholder={label(k('searchHint'))} value={text} onChange={(e) => setText(e.target.value)} />
        </div>
      </div>
      {rows.length === 0 && (
        <div className="mo-ws-empty">
          <p>{label(k('noMatch'))}</p>
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setText('')}>{label(k('clear'))}</button>
        </div>
      )}
      {rows.map((c) => {
        const hold = repHoldOf(holds.data, c.id);
        const description = [hold ? `rep-hold-${c.id}` : `rep-credit-${c.id}`, `rep-balance-${c.id}`];
        return (
          <button key={c.id} type="button" className="mo-ws-customer" aria-label={c.name} aria-describedby={description.join(' ')} onClick={() => onOpen(c.id)}>
            <CustomerInfo customer={c} hold={hold} />
          </button>
        );
      })}
    </section>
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
      <section className="mo-ws-panel">
        <div className="mo-ws-customer">
          <CustomerInfo customer={c} hold={repHoldOf(holds.data, c.id)} detail />
        </div>
        <div className="mo-ws-save">
          <button type="button" className="o-btn o-btn--primary" onClick={onNew}>
            <PlusIcon />{label(k('newOrder'))}
          </button>
        </div>
      </section>
      <section className="mo-ws-panel">
        <SectionTitle icon={<InvoiceIcon />} title={label(k('quotes'))} count={quotes.data && mine.length} />
        {quotes.isPending && <Loading rows={2} />}
        {quotes.isError && <ErrorState error={quotes.error} onRetry={() => void quotes.refetch()} />}
        {quotes.data && mine.length === 0 && <p className="mo-ws-empty">{label(k('noQuote'))}</p>}
        {mine.map((x) => (
          <button key={x.id} type="button" className="mo-ws-item" onClick={() => onQuote(x.id)}>
            <strong><bdi>{x.displayNumber ?? label(k('draftName'))}</bdi></strong>
            <span className="mo-ws-chip">{label(k(`state.${repQuoteState(x)}`))}</span>
            <Money centimes={x.ttcCentimes} />
            <ChevronIcon />
          </button>
        ))}
      </section>
      <section className="mo-ws-panel">
        <SectionTitle icon={<TruckIcon />} title={label(k('orders'))} count={orders.data && myOrders.length} />
        {orders.isPending && <Loading rows={2} />}
        {orders.isError && <ErrorState error={orders.error} onRetry={() => void orders.refetch()} />}
        {orders.data && myOrders.length === 0 && <p className="mo-ws-empty">{label(k('noOrder'))}</p>}
        {myOrders.map((o) => (
          <div key={o.id} className="mo-ws-item">
            <strong><bdi>{o.displayNumber ?? ''}</bdi></strong>
            <span className="mo-ws-chip">{label(k(`orderState.${o.status}`))}</span>
            <Money centimes={o.ttcCentimes} />
          </div>
        ))}
      </section>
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
    <div className="mo-ws-panel mo-ws-products">
      <div className="mo-ws-search">
        <SearchIcon />
        <input className="o-field__input" type="search" aria-label={label(k('product'))} placeholder={label(k('product'))} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {items.isPending && <Loading rows={2} />}
      {items.isError && <ErrorState error={items.error} onRetry={() => void items.refetch()} />}
      {items.data && hits.length === 0 && <p className="o-wholesale-muted">{label(k('noProduct'))}</p>}
      {hits.map((i) => (
        <button key={i.id} type="button" aria-label={`${i.name} · ${i.code}`} onClick={() => onPick({ id: i.id, name: i.name })}>
          <span>{i.name}</span>
          <bdi className="mo-ws-note">{i.code}</bdi>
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
  /** 1608, a saved draft: the quote these lines were read from, what to do when typing starts or ends, and how to show the latest one. */
  read?: SavedQuote;
  onTyping?: (typing: boolean) => void;
  onReload?: () => void;
}

type SavedQuote = NonNullable<OpOutput<typeof repQuoteGet>>;

function Draft({ pricesIncludeVat, customerId, customerName, quoteId, initial, editable, submitted, totals, onCreated, onDone: setDone, read, onTyping, onReload }: DraftProps) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [lines, setLines] = useState<RepLine[]>(initial);
  const [dirty, setDirty] = useState(false);
  const [picking, setPicking] = useState(initial.length === 0 && editable);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  // The create can succeed even when the subsequent submit response is lost.
  // Remember the saved draft until navigation replaces this editor.
  const [draftId, setDraftId] = useState(quoteId);
  const [error, setError] = useState<string | null>(null);
  // the office changed this draft since it was opened (1608): the lines typed stay, the message offers the latest version
  const [stale, setStale] = useState(false);
  useEffect(() => {
    onTyping?.(dirty || busy);
  }, [dirty, busy, onTyping]);
  // 0186: a held customer: the red strip; drafting and sending to the office stay allowed
  const hold = repHoldOf(useRepHolds().data, customerId);
  // the clientEventId of the last create or submit that got no answer: the same content resent keeps it (replay-safe)
  const pending = useRef<{ key: string; id: string } | null>(null);

  const priced = lines.filter((l): l is RepLine & { itemId: string } => l.itemId !== null && (parseQty(l.qty) ?? 0) > 0);
  const prices = useOp(pricesForLine, { customerId, date: null, pricesIncludeVat, lines: priced.map((l) => ({ itemId: l.itemId, unitId: l.unitId, qty: parseQty(l.qty)! })) }, { enabled: priced.length > 0, keepPrevious: true });
  const fresh = prices.data !== undefined && !prices.isPlaceholderData;
  // the server answers the lines in the order asked
  const proposals = new Map<string, Proposal>();
  if (fresh) priced.forEach((l, i) => prices.data!.lines[i] && proposals.set(l.key, prices.data!.lines[i]!));
  const maxBp = prices.data?.maxDiscountBp ?? 0;
  const input = fresh || (lines.length > 0 && priced.length === 0) ? repLinesInput(lines, proposals, draftId ? read?.lines ?? [] : undefined) : null;
  const invalidDiscount = lines.some((l) => l.manualDiscount && parsePercentBp(l.discount) === 'invalid');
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
    if (draftId && !dirty) return draftId;
    let id = draftId;
    if (id) {
      const quoteId = id;
      // without `read`: the draft made on this screen, before the page reads it back under its id
      const from: Pick<SavedQuote, 'lines' | 'revision'> = read ?? { lines: [] };
      await saveDraft(from, async () => found(await client.callOp(repQuoteGet, { quoteId, withRevision: true })),
        (base) => ({ quoteId, lines: repLinesInput(lines, proposals, base.lines)!, deviceAt: deviceNow() }), (sent) => client.callOp(repQuoteUpdate, sent));
    } else {
      id = (await client.callOp(repQuoteCreate, { clientEventId: eventId('create', customerId), customerId, lines: input, deviceAt: deviceNow() })).id;
      pending.current = null;
    }
    setDraftId(id);
    setDirty(false);
    return id;
  }

  async function run(submit: boolean) {
    if (saving.current) return;
    if (invalidDiscount || tooLow) {
      setError(invalidDiscount ? label(k('invalidDiscount')) : i18n.t('reps.mine.overLimit', { ns: 'ventes', max: percentText(maxBp) }));
      return;
    }
    saving.current = true;
    setBusy(true);
    setError(null);
    setStale(false);
    setDone(null);
    let leavingDraft = false;
    try {
      const id = await save();
      if (!id) return;
      if (submit) {
        const key = contentKey('submit', id, null);
        if (pending.current?.key !== key) pending.current = { key, id: crypto.randomUUID() };
        await client.callOp(repQuoteSubmit, { clientEventId: pending.current.id, quoteId: id, deviceAt: deviceNow(), ...(read ? expectedOf(read) : {}) });
        pending.current = null;
      }
      await queryClient.invalidateQueries();
      setDone(label(k(submit ? 'submittedDone' : 'savedDone')));
      if (!quoteId) onCreated(id);
      // A new quote opens under its ID. After submission the read-only view replaces
      // this draft. Keep both buttons locked until that transition has committed.
      leavingDraft = !quoteId || submit;
      if (leavingDraft) onTyping?.(false);
    } catch (e) {
      if (onReload && draftChanged(e)) setStale(true);
      else setError(e instanceof ApiFailure && e.code === 'discount_over_limit' ? i18n.t('reps.mine.overLimit', { ns: 'ventes', max: percentText(maxBp) }) : repError(e));
    } finally {
      if (!leavingDraft) {
        saving.current = false;
        setBusy(false);
      }
    }
  }

  // after a save, until the quote is read again: the totals read before it are not those of the lines on the screen
  const totalsStand = !dirty && (!read || expectedOf(read).expectedRevision === read.revision);

  return (
    <>
      <RepHoldStrip hold={hold} />
      <div className="mo-ws-panel mo-ws-draft">
        <h2 className="mo-ws-title"><bdi>{customerName}</bdi></h2>
        <span className="mo-ws-chip">{label(k(submitted ? 'state.submitted' : editable ? 'state.draft' : 'readOnly'))}</span>
      </div>
      {lines.length === 0 && !picking && <p className="o-wholesale-muted">{label(k('noLine'))}</p>}
      {lines.map((l) => {
        const p = proposals.get(l.key);
        const f = lineFigures(l, p);
        const shown = discountShown(l, p);
        const canEditDiscount = l.manualDiscount || f !== null;
        return (
          <div key={l.key} className="o-rep-line mo-ws-panel" data-testid="rep-line">
            <div className="o-rep-line__row">
              <strong><bdi>{l.name}</bdi></strong>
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
              <span className="mo-ws-balance">
                <span>{label(k('unitPrice'))}</span>
                <span data-testid="rep-price">{f ? <Money centimes={f.net} /> : l.manualDiscount && parsePercentBp(l.discount) === 'invalid' ? '—' : prices.isFetching ? '…' : label(k('noPrice'))}</span>
              </span>
              <label className="o-rep-qty">
                <span className="o-wholesale-muted">{label('ventes:wholesale.line.discount')}</span>
                <input className="o-field__input" inputMode="decimal" aria-label={`${label('ventes:wholesale.line.discount')} ${l.name}`} value={shown} disabled={!editable || busy || !canEditDiscount} onChange={(e) => change(l.key, { discount: e.target.value, manualDiscount: true })} />
              </label>
            </div>
          </div>
        );
      })}
      {editable && (picking ? <ProductPicker onPick={(i) => (setLines((ls) => [...ls, { key: newKey(), itemId: i.id, name: i.name, unitId: null, qty: '1', discount: '', manualDiscount: false }]), setDirty(true), setPicking(false))} /> : (
        <button type="button" className="o-btn o-btn--secondary mo-ws-add" onClick={() => setPicking(true)}>
          <PlusIcon />{label(k('addProduct'))}
        </button>
      ))}
      {totals && totalsStand && <p className="mo-ws-totals">{i18n.t('reps.mine.totals', { ns: 'ventes', ht: `\u2066${formatMoney(totals.ht)}\u2069`, ttc: `\u2066${formatMoney(totals.ttc)}\u2069` })}</p>}
      {editable && (
        <div className="mo-ws-save mo-ws-panel">
          <button type="button" className="o-btn o-btn--secondary" disabled={busy || (!input && !invalidDiscount) || (!dirty && quoteId !== null)} onClick={() => void run(false)}>
            {label(k('save'))}
          </button>
          <button type="button" className="o-btn o-btn--primary" disabled={busy || (!input && !invalidDiscount) || lines.length === 0} onClick={() => void run(true)}>
            {label(k('submit'))}
          </button>
        </div>
      )}
      {editable && lines.length > 0 && fresh && !input && !invalidDiscount && <p className="mo-ws-alert">{label(k('cannotSend'))}</p>}
      {error && (
        <p className="mo-ws-alert" role="alert">
          {error}
        </p>
      )}
      {stale && onReload && <DraftChanged to={`?c=${customerId}&q=${quoteId}`} typed={dirty} busy={busy} onReload={onReload} />}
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
  const queryClient = useQueryClient();
  const q = useOp(repQuoteGet, { quoteId, withRevision: true });
  // While lines are being typed the quote stays the one they were read from: a refetch that brings the office's change
  // would otherwise replace them without a word (1608).
  const [held, setHeld] = useState<SavedQuote | null>(null);
  const [reloads, setReloads] = useState(0);
  const latest = q.data ?? null;
  const onTyping = useCallback((typing: boolean) => setHeld((h) => (typing ? h ?? latest : null)), [latest]);
  if (q.isPending) return <Loading rows={3} />;
  // a re-read that failed never takes away what is being typed
  if (q.isError && !held) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = held ?? q.data;
  if (!d) return <Empty title={label(k('notMine'))} />;
  const initial: RepLine[] = d.lines
    .map((l) => ({ key: l.quoteLineId ?? String(l.position), saved: l, itemId: l.itemId, name: l.description, unitId: l.unitId, qty: qtyInput(l.qty),
      discount: percentInput(l.discountBp), manualDiscount: l.priceSource === 'manual' }));
  return (
    <Draft
      key={`${reloads}|${d.id}|${d.submittedAt ?? ''}|${JSON.stringify(d.lines)}`}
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
      read={d}
      onTyping={onTyping}
      onReload={() => {
        forgetSave(d);
        setHeld(null);
        setReloads((n) => n + 1);
        void queryClient.invalidateQueries();
      }}
    />
  );
}

export function MesClientsPage() {
  const label = useLabel();
  const [params, setParams] = useSearchParams();
  const customerId = params.get('c');
  const quote = params.get('q');
  const [notice, setNotice] = useState<string | null>(null);
  const go = (next: Record<string, string>) => (setNotice(null), setParams(next));
  const body = () => {
    if (quote === 'new' && customerId) return <NewDraft key={customerId} customerId={customerId} onDone={setNotice} onCreated={(id) => setParams({ c: customerId, q: id }, { replace: true })} />;
    if (quote) return <SavedDraft quoteId={quote} onDone={setNotice} />;
    if (customerId) return <CustomerPage customerId={customerId} onNew={() => go({ c: customerId, q: 'new' })} onQuote={(id) => go({ c: customerId, q: id })} />;
    return <CustomerCards onOpen={(id) => go({ c: id })} />;
  };
  return (
    <WholesalePage>
      <div className="mo-ws-context">
        {(customerId || quote) && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => go(quote && customerId ? { c: customerId } : {})}>
            <ArrowStartIcon />{label(k(customerId && quote ? 'backCustomer' : 'back'))}
          </button>
        )}
        <p className="mo-ws-note">{label(k('online'))}</p>
      </div>
      {notice && <p className="mo-ws-confirm" role="status"><CheckIcon />{notice}</p>}
      {body()}
    </WholesalePage>
  );
}
