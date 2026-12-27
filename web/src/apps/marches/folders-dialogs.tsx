// The windows of a folder (Marchés › Dossiers): create / edit, cancel, add an expense, note a product, file an existing
// record, choose what to invoice, choose the invoice paid. Each write is one server call; a refusal is said in plain words.
import {
  FileUploadAnswer,
  marcheFoldersAddExpense,
  marcheFoldersCandidates,
  marcheFoldersFile,
  marcheFoldersProducts,
  marcheFoldersProductSave,
  marcheFoldersSave,
  marcheFoldersSetStatus,
  meCompany,
  type OpInput,
} from '@erp/contract';
import { useId, useState, type ReactNode } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { ApiFailure } from '../../api/errors';
import { useSession } from '../../auth/session';
import { i18n } from '../../i18n';
import { formatNumber, isolated } from '../../i18n/format';
import { Money } from '../../i18n/Money';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { FilePicker } from '../../views/form/FilePicker';
import { Many2One } from '../../views/form/Many2One';
import { dateText, moneyInput, parseMoney, parseQty, qtyInput } from '../../views/form/parse';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { itemPickSource, usePaused } from '../items-pick';
import { PartnerPicker, type Partner } from '../partner-pick';
import { grants } from '../permissions';
import { ALLOWED_RATES_2026, todayMorocco } from '../vat-rates-2026';
import type { InvoiceFolder } from '../ventes/factures.new';
import { CONTENT_EVENT_MS, contentKey, withTenderEvent } from './events';
import { folderFields, folderForm, invoiceLines, payable, vatInside, type BillChoice, type Folder, type FolderInvoice, type FolderProblem, type FolderProduct } from './folders-logic';
import { mk, mt, Refusal, Row, useWrite } from './ui';

export const fk = (s: string) => mk(`folders.${s}`);
export const ft = (s: string, v?: Record<string, unknown>) => mt(`folders.${s}`, v);

/** A refusal of a folder's write, with this screen's own sentence when it has one. */
export function FolderRefusal({ error }: { error: unknown }) {
  const raw = error instanceof ApiFailure ? error.code : null;
  const own = raw && i18n.exists(`folders.errors.${raw}`, { ns: 'marches' }) ? { [raw]: ft(`errors.${raw}`) } : undefined;
  return <Refusal error={error} {...(own ? { texts: own } : {})} />;
}

const Problem = ({ text }: { text: string | null }) =>
  text === null ? null : (
    <p className="o-field__error" role="alert">
      {text}
    </p>
  );

function PartnerRow({ side, labelKey, value, onChange, invalid }: { side: 'customer' | 'supplier'; labelKey: string; value: Partner | null; onChange: (p: Partner | null) => void; invalid?: boolean }) {
  const label = useLabel();
  const [text, setText] = useState('');
  if (value) {
    return (
      <div className="o-field">
        <span className="o-field__label">{label(fk(labelKey))}</span>
        <div className="o-field__value o-mp-buttons">
          <bdi>{value.name}</bdi>
          <button type="button" className="o-link" onClick={() => (onChange(null), setText(''))}>
            {label(fk('change'))}
          </button>
        </div>
      </div>
    );
  }
  return (
    <PartnerPicker
      side={side}
      text={text}
      onText={setText}
      onPick={onChange}
      invalid={invalid ?? false}
      labels={{ field: label(fk(labelKey)), placeholder: label(fk('partner.search')), loading: label(fk('partner.loading')), none: label(fk('partner.none')), failed: label(fk('partner.failed')) }}
    />
  );
}

const rateText = (bp: number) => (bp === 0 ? ft('noVat') : ft('vatRate', { rate: formatNumber(bp / 100, { maximumFractionDigits: 2 }) }));

function VatSelect({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <select id={id} className="o-field__input" value={value} onChange={(e) => onChange(e.target.value)}>
      {[...ALLOWED_RATES_2026].reverse().map((bp) => (
        <option key={bp} value={bp}>
          {isolated(rateText(bp))}
        </option>
      ))}
    </select>
  );
}

// ---- create / edit ------------------------------------------------------------------------------------------

export function FolderDialog({ folder, onClose, onSaved }: { folder: Folder | null; onClose: () => void; onSaved: (id: string) => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [d, setD] = useState(() => folderForm(folder, ALLOWED_RATES_2026));
  const [customer, setCustomer] = useState<Partner | null>(folder?.customerId ? { id: folder.customerId, name: folder.customerName ?? '' } : null);
  const [problem, setProblem] = useState<FolderProblem | null>(null);
  const contract = folder?.contractId != null;
  const put = (patch: Partial<typeof d>) => {
    setD((x) => ({ ...x, ...patch }));
    setProblem(null);
  };
  const submit = () => {
    const r = folderFields({ ...d, customerId: customer?.id ?? null }, folder);
    if ('problem' in r) return setProblem(r.problem);
    const content = { folderId: folder?.id ?? null, fields: r.fields };
    let id = '';
    void w.run(
      async () => {
        id = (await withTenderEvent(contentKey('folder', folder?.id ?? 'new', content), (clientEventId) => client.callOp(marcheFoldersSave, { clientEventId, ...content }), CONTENT_EVENT_MS)).id;
      },
      () => onSaved(id),
      fk(folder ? 'saved' : 'created'),
    );
  };
  return (
    <Dialog
      title={label(fk(folder ? 'form.edit' : 'form.new'))}
      onClose={onClose}
      buttons={[
        { label: label(fk(folder ? 'form.save' : 'form.create')), primary: true, disabled: w.busy, onClick: submit },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      {contract ? (
        <p className="o-mp-dialog__text">{ft('form.contractRules')}</p>
      ) : (
        <Row labelKey={fk('form.code')} hint={fk('form.codeHint')}>
          {(id) => <input id={id} className="o-field__input" maxLength={60} value={d.code} aria-invalid={problem === 'code' || undefined} onChange={(e) => put({ code: e.target.value })} />}
        </Row>
      )}
      <Row labelKey={fk('form.title')}>{(id) => <input id={id} className="o-field__input" maxLength={120} value={d.title} aria-invalid={problem === 'title' || undefined} onChange={(e) => put({ title: e.target.value })} />}</Row>
      {!contract && (
        <>
          <PartnerRow side="customer" labelKey="form.customer" value={customer} invalid={problem === 'customer'} onChange={(p) => (setCustomer(p), setProblem(null))} />
          <div className="o-mp-folder__pair">
            <Row labelKey={fk('form.startOn')}>{(id) => <DateInput id={id} value={d.startOn} onChange={(v) => put({ startOn: v })} />}</Row>
            <Row labelKey={fk('form.endOn')}>{(id) => <DateInput id={id} value={d.endOn} invalid={problem === 'dates'} onChange={(v) => put({ endOn: v })} />}</Row>
          </div>
          <div className="o-mp-folder__pair">
            <Row labelKey={fk('form.value')}>
              {(id) => <input id={id} className="o-field__input" inputMode="decimal" dir="ltr" value={d.value} aria-invalid={problem === 'value' || problem === 'valueNeeded' || undefined} onChange={(e) => put({ value: e.target.value })} />}
            </Row>
            <Row labelKey={fk('vat')}>{(id) => <VatSelect id={id} value={d.vatRateBp} onChange={(v) => put({ vatRateBp: v })} />}</Row>
          </div>
        </>
      )}
      <Row labelKey={fk('form.notes')}>{(id) => <textarea id={id} className="o-field__input o-field__textarea" maxLength={4000} value={d.notes} onChange={(e) => put({ notes: e.target.value })} />}</Row>
      {folder === null && (
        <label className="o-mp-folder__check">
          <input type="checkbox" checked={d.start} onChange={(e) => put({ start: e.target.checked })} />
          {label(fk('form.start'))}
        </label>
      )}
      <Problem text={problem && ft(`form.problem.${problem}`)} />
      <FolderRefusal error={w.error} />
    </Dialog>
  );
}

/** Complete, cancel (with a reason) or reopen: said first, then done. */
export function StatusDialog({ folder, status, onClose }: { folder: Folder; status: 'completed' | 'cancelled' | 'in_progress'; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const cancel = status === 'cancelled';
  const submit = () => {
    if (cancel && !reason.trim()) return setMissing(true);
    void w.run(() => client.callOp(marcheFoldersSetStatus, { folderId: folder.id, status, reason: cancel ? reason.trim() : null }), onClose, fk(`status.done.${status}`));
  };
  return (
    <Dialog
      title={label(fk(`status.do.${status}`))}
      onClose={onClose}
      buttons={[
        { label: label(fk(`status.do.${status}`)), ...(cancel ? { destructive: true } : { primary: true }), disabled: w.busy, onClick: submit },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text">{ft(`status.body.${status}`, { title: folder.title })}</p>
      {cancel && (
        <Row labelKey={fk('status.reason')}>
          {(id) => <textarea id={id} className="o-field__input o-field__textarea" maxLength={500} value={reason} aria-invalid={missing || undefined} onChange={(e) => (setReason(e.target.value), setMissing(false))} />}
        </Row>
      )}
      <Problem text={missing ? ft('status.reasonNeeded') : null} />
      <FolderRefusal error={w.error} />
    </Dialog>
  );
}

// ---- expense ------------------------------------------------------------------------------------------------

/** Boss's five kinds and equipment; the others (bank fees, penalties) come from the expense's own category. */
export const ADD_KINDS = ['materials', 'labour', 'transport', 'subcontracting', 'equipment', 'other'] as const;

export function ExpenseDialog({ folder, onClose, onAdded }: { folder: Folder; onClose: () => void; onAdded: (expenseId: string) => void }) {
  const label = useLabel();
  const client = useApiClient();
  const session = useSession();
  const w = useWrite();
  const suppliers = grants(usePermissions(), ['partners.view']);
  const [date, setDate] = useState<string | null>(todayMorocco());
  const [kind, setKind] = useState('');
  const [text, setText] = useState('');
  const [amount, setAmount] = useState('');
  const [rate, setRate] = useState('2000');
  const [supplier, setSupplier] = useState<Partner | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [fileId, setFileId] = useState(() => crypto.randomUUID());
  const [problem, setProblem] = useState<string | null>(null);
  const upload = session.transport.upload?.bind(session.transport);
  const submit = () => {
    const total = parseMoney(amount);
    const missing = !date ? 'date' : date > todayMorocco() ? 'future' : !kind ? 'kind' : !text.trim() ? 'text' : !total || total < 0 ? 'amount' : null;
    setProblem(missing);
    if (missing) return;
    const content: Omit<OpInput<typeof marcheFoldersAddExpense>, 'clientEventId'> = {
      folderId: folder.id, expenseDate: date!, kind: kind as (typeof ADD_KINDS)[number], description: text.trim(), totalCentimes: total!,
      vatCentimes: vatInside(total!, Number(rate)), vatRateBp: Number(rate) || null, supplierId: supplier?.id ?? null, receipt: file ? `file:${fileId}` : null,
    };
    let id = '';
    void w.run(
      async () => {
        // the same file id goes again after a lost answer: one file, one expense
        if (file) await client.route(() => upload!(`/v1/files?id=${fileId}&kind=document`, file), FileUploadAnswer);
        id = (await withTenderEvent(contentKey('folder.expense', folder.id, content), (clientEventId) => client.callOp(marcheFoldersAddExpense, { clientEventId, ...content }), CONTENT_EVENT_MS)).id;
      },
      () => onAdded(id),
      fk('expense.added'),
    );
  };
  return (
    <Dialog
      title={label(fk('expense.add'))}
      onClose={onClose}
      buttons={[
        { label: label(fk('expense.add')), primary: true, disabled: w.busy, onClick: submit },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={fk('expense.kind')}>
        {(id) => (
          <select id={id} className="o-field__input" value={kind} aria-invalid={problem === 'kind' || undefined} onChange={(e) => setKind(e.target.value)}>
            <option value="">{label(fk('choose'))}</option>
            {ADD_KINDS.map((k) => (
              <option key={k} value={k}>
                {label(fk(`kind.${k}`))}
              </option>
            ))}
          </select>
        )}
      </Row>
      <Row labelKey={fk('expense.text')}>{(id) => <input id={id} className="o-field__input" maxLength={300} value={text} aria-invalid={problem === 'text' || undefined} onChange={(e) => setText(e.target.value)} />}</Row>
      <div className="o-mp-folder__pair">
        <Row labelKey={fk('expense.amount')}>
          {(id) => <input id={id} className="o-field__input" inputMode="decimal" dir="ltr" value={amount} aria-invalid={problem === 'amount' || undefined} onChange={(e) => setAmount(e.target.value)} />}
        </Row>
        <Row labelKey={fk('vat')}>{(id) => <VatSelect id={id} value={rate} onChange={setRate} />}</Row>
      </div>
      <Row labelKey={fk('expense.date')}>{(id) => <DateInput id={id} value={date} invalid={problem === 'date' || problem === 'future'} onChange={setDate} />}</Row>
      {suppliers && <PartnerRow side="supplier" labelKey="expense.supplier" value={supplier} onChange={setSupplier} />}
      {upload && (
        <Row labelKey={fk('expense.receipt')}>
          {(id) => <FilePicker id={id} accept="image/*,application/pdf" fileName={file?.name ?? null} onChange={(e) => (setFile(e.target.files?.[0] ?? null), setFileId(crypto.randomUUID()))} />}
        </Row>
      )}
      <p className="o-mp-hint">{ft(folder.can.confirmExpense ? 'expense.nextConfirm' : 'expense.nextOther')}</p>
      <Problem text={problem && ft(`expense.problem.${problem}`)} />
      <FolderRefusal error={w.error} />
    </Dialog>
  );
}

// ---- product ------------------------------------------------------------------------------------------------

export const PRODUCT_STATUSES = ['in_production', 'finished', 'delivered'] as const;
const ITEMS = itemPickSource();

export function ProductDialog({ folder, product, onClose }: { folder: Folder; product: FolderProduct | null; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const costs = grants(usePermissions(), ['costs.view']);
  const [item, setItem] = useState<{ value: string; label: string } | null>(product?.itemId ? { value: product.itemId, label: product.label } : null);
  const [name, setName] = useState(product?.label ?? '');
  const [sku, setSku] = useState(product?.sku ?? '');
  const [qty, setQty] = useState(product ? qtyInput(product.qty) : '');
  const [unit, setUnit] = useState(product?.unit ?? '');
  const [date, setDate] = useState<string | null>(product?.on ?? todayMorocco());
  const [cost, setCost] = useState(product?.unitCostCentimes == null ? '' : moneyInput(product.unitCostCentimes));
  const [status, setStatus] = useState<(typeof PRODUCT_STATUSES)[number]>(product?.status ?? 'finished');
  const [notes, setNotes] = useState(product?.notes ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const submit = () => {
    const n = parseQty(qty);
    const c = cost.trim() === '' ? null : parseMoney(cost);
    const missing = !name.trim() ? 'name' : n === null || n <= 0 ? 'qty' : !date ? 'date' : date > todayMorocco() && status !== 'in_production' ? 'future' : cost.trim() !== '' && (c === null || c < 0) ? 'cost' : null;
    setProblem(missing);
    if (missing) return;
    const content = {
      folderId: folder.id,
      productId: product?.id ?? null,
      fields: { itemId: item?.value ?? null, label: name.trim(), sku: sku.trim() || null, qty: n!, unit: unit.trim() || null, madeOn: date!, status, notes: notes.trim(), ...(costs ? { unitCostCentimes: c } : {}) },
    };
    void w.run(() => withTenderEvent(contentKey('folder.product', folder.id, content), (clientEventId) => client.callOp(marcheFoldersProductSave, { clientEventId, ...content }), CONTENT_EVENT_MS), onClose, fk('product.saved'));
  };
  return (
    <Dialog
      title={label(fk(product ? 'product.edit' : 'product.add'))}
      onClose={onClose}
      buttons={[
        { label: label(fk(product ? 'form.save' : 'product.add')), primary: true, disabled: w.busy, onClick: submit },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text">{ft('product.rule')}</p>
      <Row labelKey={fk('product.item')}>
        {(id) => (
          <Many2One
            id={id}
            placeholder={label(fk('product.itemNone'))}
            value={item}
            onChange={(o) => {
              setItem(o);
              if (o) setName(o.label);
            }}
            source={ITEMS}
          />
        )}
      </Row>
      <div className="o-mp-folder__pair">
        <Row labelKey={fk('product.name')}>{(id) => <input id={id} className="o-field__input" maxLength={200} value={name} aria-invalid={problem === 'name' || undefined} onChange={(e) => setName(e.target.value)} />}</Row>
        <Row labelKey={fk('product.sku')}>{(id) => <input id={id} className="o-field__input" maxLength={60} value={sku} onChange={(e) => setSku(e.target.value)} />}</Row>
      </div>
      <div className="o-mp-folder__pair">
        <Row labelKey={fk('product.qty')}>{(id) => <input id={id} className="o-field__input" inputMode="decimal" dir="ltr" value={qty} aria-invalid={problem === 'qty' || undefined} onChange={(e) => setQty(e.target.value)} />}</Row>
        <Row labelKey={fk('product.unit')}>{(id) => <input id={id} className="o-field__input" maxLength={20} value={unit} onChange={(e) => setUnit(e.target.value)} />}</Row>
      </div>
      <div className="o-mp-folder__pair">
        <Row labelKey={fk('product.status')}>
          {(id) => (
            <select id={id} className="o-field__input" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
              {PRODUCT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {label(fk(`product.state.${s}`))}
                </option>
              ))}
            </select>
          )}
        </Row>
        <Row labelKey={fk('product.on')}>{(id) => <DateInput id={id} value={date} invalid={problem === 'date' || problem === 'future'} onChange={setDate} />}</Row>
      </div>
      {costs && (
        <Row labelKey={fk('product.cost')} hint={fk('product.costHint')}>
          {(id) => <input id={id} className="o-field__input" inputMode="decimal" dir="ltr" value={cost} aria-invalid={problem === 'cost' || undefined} onChange={(e) => setCost(e.target.value)} />}
        </Row>
      )}
      <Row labelKey={fk('product.notes')}>{(id) => <textarea id={id} className="o-field__input o-field__textarea" maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Row>
      <Problem text={problem && ft(`product.problem.${problem}`)} />
      <FolderRefusal error={w.error} />
    </Dialog>
  );
}

// ---- file an existing record --------------------------------------------------------------------------------

/** Rows to choose from: what it is, whose, when, how much, and one button. */
function Choices<T>({ rows, id, main, sub, button, busy, onPick }: { rows: readonly T[]; id: (r: T) => string; main: (r: T) => ReactNode; sub: (r: T) => ReactNode; button: string; busy: boolean; onPick: (r: T) => void }) {
  return (
    <ul className="o-mp-folder__choices">
      {rows.map((r) => (
        <li key={id(r)}>
          <span>
            <strong>{main(r)}</strong>
            <span className="o-mp-hint">{sub(r)}</span>
          </span>
          <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => onPick(r)}>
            {button}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function LinkDialog({ folder, kind, onClose }: { folder: Folder; kind: 'invoice' | 'cost' | 'run'; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const id = useId();
  const [text, setText] = useState('');
  const search = usePaused(text.trim(), 250);
  const q = useOp(marcheFoldersCandidates, { folderId: folder.id, kind, search }, { keepPrevious: true });
  return (
    <Dialog title={label(fk(`link.${kind}`))} onClose={onClose} buttons={[{ label: label(fk('close')), onClick: onClose }]}>
      <p className="o-mp-dialog__text">{ft(`link.${kind}Body`)}</p>
      <div className="o-field">
        <label className="o-field__label" htmlFor={id}>
          {label(fk('search'))}
        </label>
        <input id={id} type="search" className="o-field__input" maxLength={100} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {q.isPending ? (
        <Loading rows={3} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <Empty help={ft(search ? 'link.noneFound' : 'link.none')} />
      ) : (
        <Choices
          rows={q.data}
          id={(r) => r.id}
          main={(r) => <bdi>{r.label ?? r.who ?? ft('noName')}</bdi>}
          sub={(r) => (
            <>
              {r.who && <bdi>{r.who}</bdi>} {r.on && <bdi dir="ltr">{dateText(r.on)}</bdi>} {r.centimes !== null && <Money centimes={r.centimes} />}
            </>
          )}
          button={label(fk('link.do'))}
          busy={w.busy}
          onPick={(r) => void w.run(() => client.callOp(marcheFoldersFile, { folderId: folder.id, kind: r.kind, id: r.id, on: true }), () => {}, fk('link.done'))}
        />
      )}
      <FolderRefusal error={w.error} />
    </Dialog>
  );
}

// ---- invoice, payment ---------------------------------------------------------------------------------------

/** What to invoice: a share of the contract, what was made, or free lines. The next window is the usual new invoice. */
export function BillDialog({ folder, onClose, onNext }: { folder: Folder; onClose: () => void; onNext: (f: InvoiceFolder) => void }) {
  const label = useLabel();
  const company = useOp(meCompany, {});
  const products = useOp(marcheFoldersProducts, { folderId: folder.id });
  const made = (products.data ?? []).filter((p) => p.status !== 'in_production');
  const hasValue = (folder.valueCentimes ?? 0) > 0;
  const [choice, setChoice] = useState<BillChoice>(hasValue ? 'percent' : 'free');
  const [pct, setPct] = useState('');
  const [bad, setBad] = useState(false);
  const percent = parseQty(pct);
  const next = () => {
    if (choice === 'percent' && (percent === null || percent <= 0 || percent > 100)) return setBad(true);
    if (!company.data || !folder.customerId) return;
    const pricesIncludeVat = company.data.pricesIncludeVat;
    onNext({
      id: folder.id,
      customer: { id: folder.customerId, name: folder.customerName ?? '' },
      pricesIncludeVat,
      lines: invoiceLines(choice, folder, {
        percent: percent ?? 0, percentText: pct.trim(), products: made, pricesIncludeVat, rates: ALLOWED_RATES_2026,
        lineText: ft('bill.line', { pct: pct.trim(), code: folder.code ?? '', title: folder.title }),
      }),
    });
  };
  const options: { id: BillChoice; off: boolean }[] = [
    { id: 'percent', off: !hasValue },
    { id: 'products', off: made.length === 0 },
    { id: 'free', off: false },
  ];
  return (
    <Dialog
      title={label(fk('bill.title'))}
      onClose={onClose}
      buttons={[
        { label: label(fk('bill.next')), primary: true, disabled: !company.data, onClick: next },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      {folder.contractId && <p className="o-mp-dialog__text">{ft('bill.contract')}</p>}
      <fieldset className="o-mp-folder__options">
        <legend className="o-field__label">{label(fk('bill.what'))}</legend>
        {options.map((o) => (
          <label key={o.id} className="o-mp-folder__check" data-off={o.off || undefined}>
            <input type="radio" name="bill" checked={choice === o.id} disabled={o.off} onChange={() => setChoice(o.id)} />
            <span>
              {label(fk(`bill.${o.id}`))}
              <span className="o-mp-hint">{ft(o.off ? `bill.${o.id}Off` : `bill.${o.id}Hint`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {choice === 'percent' && (
        <Row labelKey={fk('bill.pct')}>
          {(id) => <input id={id} className="o-field__input" inputMode="decimal" dir="ltr" value={pct} aria-invalid={bad || undefined} onChange={(e) => (setPct(e.target.value), setBad(false))} />}
        </Row>
      )}
      <Problem text={bad ? ft('bill.pctBad') : null} />
    </Dialog>
  );
}

export function PickInvoiceDialog({ invoices, onClose, onPick }: { invoices: readonly FolderInvoice[]; onClose: () => void; onPick: (i: FolderInvoice) => void }) {
  const label = useLabel();
  const rows = payable(invoices);
  return (
    <Dialog title={label(fk('pay.title'))} onClose={onClose} buttons={[{ label: label(fk('close')), onClick: onClose }]}>
      <p className="o-mp-dialog__text">{ft(rows.length ? 'pay.which' : 'pay.none')}</p>
      <Choices
        rows={rows}
        id={(i) => i.id}
        main={(i) => <bdi dir="ltr">{i.number}</bdi>}
        sub={(i) => (
          <>
            {ft('pay.owed')} <Money centimes={i.owedCentimes ?? 0} />
          </>
        )}
        button={label(fk('pay.do'))}
        busy={false}
        onPick={onPick}
      />
    </Dialog>
  );
}
