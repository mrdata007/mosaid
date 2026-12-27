// Inventaire › Retours (wholesale GW5, plan 2026-11-18 G-10; catalogue I-11 "Retourner", I-15 list look; M-I-60
// for the dialog: the reference's own return wizard was never captured). A bon de retour (BR) takes goods back from
// a customer BEFORE the invoice, on one posted delivery note (delivery_returns.*, database 0168).
// - BL form, Fait: Retourner (sales.manage) opens the dialog of the note's lines (Livré, Déjà retourné, Qté à
//   retourner, Stock / Abîmé), the reason, date, location and a note; "Créer le retour" = delivery_returns.create
//   (one clientEventId per dialog, events.ts rule), then the BR form opens on the draft.
// - BR form: a draft is edited in place (delivery_returns.update, sales.manage: every line of the note is shown,
//   0 or empty = not returned); Valider = delivery_returns.post (sales.post, PIN, clientEventId): numbered
//   BR-YYYY-NNNN by the database, stock back; Annuler = delivery_returns.cancel (draft only, sales.manage). A posted
//   BR is read only, Imprimer = the server's PDF (kind delivery_return).
// - Refusals in plain French: over_returned, return_invoiced ("Déjà facturé : faites un avoir", Ali decision 2),
//   invalid_transition, invalid_date. Nothing is counted here: delivered / returned quantities are the server's.
// Not built (Left): batch choice per line (deliveries.get sends no batches: the server spreads over the note's
// batches), the BR chatter (record type not wired by the server lane).
import { showStubs } from '../../views/replica';
import { locationLabel } from './location-label';
import {
  deliveriesGet,
  deliveryReturnsCancel,
  deliveryReturnsCreate,
  deliveryReturnsGet,
  deliveryReturnsList,
  deliveryReturnsPost,
  deliveryReturnsUpdate,
  locationsList,
  type OpOutput,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useNavigate } from 'react-router';
import type { ApiClient } from '../../api/client';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { parseQty, qtyInput } from '../../views/form/parse';
import type { FieldDef, FormAction, FormDef, Option, SmartButton } from '../../views/form/types';
import { defineKanban } from '../../views/kanban/types';
import { defineList } from '../../views/list/types';
import { useToast } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { StockEvent, stockRefusal, withStockEvent } from './events';
import { PICKING_STATE, refusalText, useItemName, useUnitCode } from './receptions';
import { CustomerReturnsHint } from './retours-fournisseurs';

const k = (s: string) => `inventaire:returns.${s}` as LabelKey;
const p = (s: string) => `inventaire:picking.${s}` as LabelKey;
const NO_ID = '00000000-0000-4000-8000-000000000000';

type Note = NonNullable<OpOutput<typeof deliveriesGet>>;
type ReturnRow = OpOutput<typeof deliveryReturnsList>['rows'][number];
export type ReturnReason = ReturnRow['reason'];
export type ReturnTo = 'stock' | 'damaged';
/** The BR as the form shows it: the return and, for a draft, its note's lines (every line can be returned). */
export type DeliveryReturn = NonNullable<OpOutput<typeof deliveryReturnsGet>> & { noteLines: Note['lines'] | null };

export const RETURN_REASONS: readonly ReturnReason[] = ['refus', 'erreur', 'abime', 'perime', 'autre'];
const reasonLabel = (r: string) => i18n.t(`returns.reason.${r}` as 'returns.reason.refus', { ns: 'inventaire' });
const useReasonOptions = (): Option[] => RETURN_REASONS.map((r) => ({ value: r, label: reasonLabel(r) }));
const useReturnToOptions = (): Option[] => (['stock', 'damaged'] as const).map((r) => ({ value: r, label: i18n.t(`returns.returnTo.${r}`, { ns: 'inventaire' }) }));
/** Locations a return may go to: active, never the damaged one (that is the "Abîmé" line choice; the server refuses it). */
function useReturnLocations(): Option[] {
  const q = useOp(locationsList, {});
  return (q.data ?? []).filter((l) => l.active && l.kind !== 'damaged').map((l) => ({ value: l.id, label: locationLabel(l.name, l.isDefault) }));
}

/** The database's printed number (BR-YYYY-NNNN, 0168); "Brouillon" before posting. */
export const returnNumber = (r: { displayNumber: string | null }) => r.displayNumber ?? i18n.t('picking.status.draft', { ns: 'inventaire' });

// ---- list (I-15 look) -------------------------------------------------------------------------------

export const RETOURS_LIST = defineList({
  op: deliveryReturnsList,
  key: 'inventaire.retours.list',
  phoneOrder: ['contact', 'reference', 'date', 'status', 'note', 'reason'],
  phoneCompact: true,
  rowId: (r: ReturnRow) => r.id,
  columns: [
    { id: 'reference', labelKey: p('columns.reference'), widget: 'text', value: returnNumber, sort: 'number', strong: true, width: 124 },
    { id: 'contact', labelKey: p('columns.contact'), widget: 'text', value: (r) => r.customerName, sort: 'customer', grow: true },
    { id: 'note', labelKey: k('columns.note'), widget: 'text', value: (r) => r.deliveryNoteNumber, width: 140 },
    { id: 'reason', labelKey: k('columns.reason'), widget: 'text', value: (r) => reasonLabel(r.reason), width: 110 },
    { id: 'date', labelKey: k('columns.date'), widget: 'date', value: (r) => r.returnDate, sort: 'date', width: 130 },
    { id: 'status', labelKey: p('columns.status'), widget: 'badge', value: (r) => r.status, badge: (r) => PICKING_STATE[r.status] ?? null, sort: 'status', width: showStubs() ? 100 : 130 },
  ],
  search: {
    filters: [
      { id: 'mine', labelKey: k('filters.mine'), group: 1 },
      { id: 'draft', labelKey: 'inventaire:filterSets.returnDraft', group: 2 },
      { id: 'posted', labelKey: 'inventaire:filterSets.returnDone', group: 2 },
      { id: 'cancelled', labelKey: 'inventaire:filterSets.returnCancelled', group: 2 },
    ],
    groupBys: [
      { id: 'reason', labelKey: k('columns.reason') },
      { id: 'status', labelKey: p('columns.status') },
      { id: 'customer', labelKey: p('columns.contact') },
    ],
    searchFields: [
      { id: 'number', labelKey: p('columns.reference') },
      { id: 'customer', labelKey: p('columns.contact') },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['date', 'number', 'customer', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  // a return is born on its delivery note (Retourner), never from the list: the list says so (L3 spec D)
  createStub: false,
  noCreate: true,
  banner: CustomerReturnsHint,
  emptyHelp: { titleKey: 'inventaire:listEmpty.returnsTitle', bodyKeys: ['inventaire:listEmpty.returnsHelp'] },
  // the server labels reason / status groups with their codes: said in French here
  groupLabel: (by, key, label) => (key === null ? label : by === 'reason' ? reasonLabel(key) : by === 'status' && PICKING_STATE[key] ? i18n.t(PICKING_STATE[key].labelKey.replace('inventaire:', '') as 'picking.status.draft', { ns: 'inventaire' }) : label),
});

export const RETOURS_KANBAN = defineKanban({
  list: RETOURS_LIST,
  title: (r) => returnNumber(r),
  subtitle: (r) => [r.customerName, reasonLabel(r.reason), r.returnDate.split('-').reverse().join('/')].join(' · '),
  badge: (r) => PICKING_STATE[r.status]!,
});

// ---- the dialog on the delivery note (M-I-60) --------------------------------------------------------

export interface ReturnLineInput {
  noteLineId: string;
  qty: string;
  returnTo: ReturnTo;
}
export interface ReturnHeaderInput {
  reason: ReturnReason | null;
  returnDate: string | null;
  locationId: string | null;
  note: string;
}

/** What the person typed -> the op's lines (lines left empty or at 0 are not returned), or the reason it cannot go. */
export function returnLinesInput(lines: readonly ReturnLineInput[]): { lines: { deliveryNoteLineId: string; qty: number; returnTo: ReturnTo }[] } | { error: 'noLine' | 'badQty' } {
  const out: { deliveryNoteLineId: string; qty: number; returnTo: ReturnTo }[] = [];
  for (const l of lines) {
    if (l.qty.trim() === '') continue;
    const q = parseQty(l.qty);
    if (q === null || q < 0) return { error: 'badQty' };
    if (q === 0) continue;
    out.push({ deliveryNoteLineId: l.noteLineId, qty: q, returnTo: l.returnTo });
  }
  return out.length ? { lines: out } : { error: 'noLine' };
}

/** The header of a create / update: the database picks the date (today) and the location (the note's) when null. */
export function returnHeaderInput(h: ReturnHeaderInput) {
  return { reason: h.reason ?? 'refus', returnDate: h.returnDate, locationId: h.locationId, note: h.note.trim() === '' ? null : h.note.trim() };
}

const createEvents = new Map<string, StockEvent>();
/** One delivery_returns.create event per dialog (its seed): a retry after a network failure makes no second BR. */
export function returnCreateEvent(seed: string): StockEvent {
  let e = createEvents.get(seed);
  if (!e) createEvents.set(seed, (e = new StockEvent()));
  return e;
}

export function ReturnDialog({ rec, onClose }: { rec: Note; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const fid = useId();
  const reasons = useReasonOptions();
  const destinations = useReturnToOptions();
  const locations = useReturnLocations();
  const [seed] = useState(() => crypto.randomUUID());
  const [lines, setLines] = useState<ReturnLineInput[]>(() => rec.lines.map((l) => ({ noteLineId: l.id, qty: '', returnTo: 'stock' })));
  const [head, setHead] = useState<ReturnHeaderInput>({ reason: 'refus', returnDate: null, locationId: rec.locationId, note: '' });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const setLine = (i: number, l: Partial<ReturnLineInput>) => setLines((all) => all.map((x, j) => (j === i ? { ...x, ...l } : x)));

  async function submit() {
    if (busy) return;
    const input = returnLinesInput(lines);
    if ('error' in input) return setMessage(label(k(`dialog.${input.error}`)));
    setBusy(true);
    setMessage(null);
    const event = returnCreateEvent(seed);
    try {
      const { id } = await client.callOp(deliveryReturnsCreate, { clientEventId: event.current, deliveryNoteId: rec.id, ...returnHeaderInput(head), lines: input.lines });
      if (createEvents.get(seed) === event) createEvents.delete(seed);
      await queryClient.invalidateQueries();
      toast.success(label(k('created')));
      onClose();
      navigate(`/a/inventaire/retours/${id}`);
    } catch (e) {
      event.afterFailure(stockRefusal(e));
      setMessage(refusalText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={label(k('dialog.title'))}
      onClose={onClose}
      buttons={[
        { label: label(k('dialog.save')), primary: true, disabled: busy, onClick: () => void submit() },
        { label: label(k('dialog.back')), onClick: onClose },
      ]}
    >
      <p className="o-dialog__text">{label(k('dialog.body'))}</p>
      <div className="o-br-head">
        <div className="o-field">
          <label className="o-field__label" htmlFor={`${fid}-reason`}>
            {label(k('fields.reason'))}
          </label>
          <div className="o-field__value">
            <select id={`${fid}-reason`} className="o-field__input" value={head.reason ?? ''} onChange={(e) => setHead({ ...head, reason: e.target.value as ReturnReason })}>
              {reasons.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="o-field">
          <label className="o-field__label" htmlFor={`${fid}-date`}>
            {label(k('fields.date'))}
          </label>
          <div className="o-field__value">
            <DateInput id={`${fid}-date`} value={head.returnDate} onChange={(v) => setHead({ ...head, returnDate: v })} invalid={false} />
            {head.returnDate === null && <div className="o-br-hint">{label(k('dialog.today'))}</div>}
          </div>
        </div>
        <div className="o-field">
          <label className="o-field__label" htmlFor={`${fid}-loc`}>
            {label(k('fields.location'))}
          </label>
          <div className="o-field__value">
            <select id={`${fid}-loc`} className="o-field__input" value={head.locationId ?? ''} onChange={(e) => setHead({ ...head, locationId: e.target.value || null })}>
              {locations.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
      <div className="o-br-lines mo-tfit">
        <table className="o-list o-lines__table mo-tstack" role="table">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader">{label(p('lines.product'))}</th>
              <th role="columnheader" data-num>{label(k('lines.delivered'))}</th>
              <th role="columnheader" data-num>{label(k('lines.returned'))}</th>
              <th role="columnheader" data-num>{label(k('lines.qty'))}</th>
              <th role="columnheader">{label(p('lines.unit'))}</th>
              <th role="columnheader">{label(k('lines.returnTo'))}</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {rec.lines.map((l, i) => (
              <NoteLineRow key={l.id} line={l} input={lines[i]!} row={i + 1} destinations={destinations} onChange={(x) => setLine(i, x)} />
            ))}
          </tbody>
        </table>
      </div>
      <div className="o-field">
        <label className="o-field__label" htmlFor={`${fid}-note`}>
          {label(k('fields.comment'))}
        </label>
        <div className="o-field__value">
          <textarea id={`${fid}-note`} className="o-field__input" value={head.note} maxLength={500} onChange={(e) => setHead({ ...head, note: e.target.value })} />
        </div>
      </div>
      {message && (
        <p className="o-inv-refusal" role="alert">
          {message}
        </p>
      )}
    </Dialog>
  );
}

function NoteLineRow({ line, input, row, destinations, onChange }: { line: Note['lines'][number]; input: ReturnLineInput; row: number; destinations: Option[]; onChange: (l: Partial<ReturnLineInput>) => void }) {
  const label = useLabel();
  const name = useItemName(line.itemId) || line.description;
  const unit = useUnitCode(line.unitId);
  const drafts = Number(line.draftReturnQty) > 0 ? i18n.t('returns.dialog.inDrafts', { ns: 'inventaire', qty: qtyInput(line.draftReturnQty) }) : null;
  return (
    <tr role="row" className="o-lines__row">
      <td role="cell" data-wrap="">{name}</td>
      <td role="cell" data-num data-label={label(k('lines.delivered'))}>{qtyInput(line.qty)}</td>
      <td role="cell" data-num data-label={label(k('lines.returned'))}>
        {qtyInput(line.returnedQty)}
        {drafts && <div className="o-br-hint">{drafts}</div>}
      </td>
      <td role="cell" data-num data-label={label(k('lines.qty'))}>
        <input className="o-field__input" inputMode="decimal" aria-label={`${label(k('lines.qty'))} ${row}`} value={input.qty} onChange={(e) => onChange({ qty: e.target.value })} />
      </td>
      <td role="cell" data-label={label(p('lines.unit'))}>{unit}</td>
      <td role="cell" data-label={label(k('lines.returnTo'))}>
        <select className="o-field__input" aria-label={`${label(k('lines.returnTo'))} ${row}`} value={input.returnTo} onChange={(e) => onChange({ returnTo: e.target.value as ReturnTo })}>
          {destinations.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </td>
    </tr>
  );
}

// ---- the BR form -------------------------------------------------------------------------------------

export interface ReturnLineDraft {
  key: string;
  noteLineId: string;
  itemId: string;
  description: string;
  unitId: string;
  delivered: string;
  returned: string;
  qty: string;
  returnTo: ReturnTo;
  batchId: string | null;
}
export interface ReturnDraft {
  reason: ReturnReason;
  returnDate: string | null;
  locationId: string;
  note: string;
  lines: ReturnLineDraft[];
}

/**
 * The form's draft. A draft BR shows every line of its note (what it returns, the others empty) so a line can be
 * added or taken out; a posted / cancelled BR shows its own lines. Figures are the server's (Decimal strings).
 */
export function returnDraft(r: DeliveryReturn | null): ReturnDraft {
  if (!r) return { reason: 'refus', returnDate: null, locationId: '', note: '', lines: [] };
  const own = new Map(r.lines.map((l) => [l.deliveryNoteLineId, l]));
  const lines: ReturnLineDraft[] =
    r.status === 'draft' && r.noteLines
      ? r.noteLines.map((n) => {
          const l = own.get(n.id);
          return { key: n.id, noteLineId: n.id, itemId: n.itemId, description: n.description, unitId: n.unitId, delivered: n.qty, returned: n.returnedQty, qty: l ? qtyInput(l.qty) : '', returnTo: l?.returnTo ?? 'stock', batchId: l?.batchId ?? null };
        })
      : r.lines.map((l) => ({ key: l.deliveryNoteLineId, noteLineId: l.deliveryNoteLineId, itemId: l.itemId, description: l.description, unitId: l.unitId, delivered: l.deliveredQty, returned: l.returnedQty, qty: qtyInput(l.qty), returnTo: l.returnTo, batchId: l.batchId }));
  return { reason: r.reason, returnDate: r.returnDate, locationId: r.locationId, note: r.note ?? '', lines };
}

export function validateReturn(d: ReturnDraft): Record<string, 'required' | 'invalidNumber' | 'noLines'> {
  const input = returnLinesInput(d.lines);
  if (!('error' in input)) return d.returnDate ? {} : { returnDate: 'required' };
  return { lines: input.error === 'badQty' ? 'invalidNumber' : 'noLines' };
}

export async function saveReturn(client: ApiClient, d: ReturnDraft, rec: DeliveryReturn | null): Promise<string> {
  const input = returnLinesInput(d.lines);
  if (!rec || 'error' in input) throw new Error('a bon de retour is created from its delivery note');
  // the batches the server chose stay as they are (a line keeps its batch; absent = spread by the server)
  const lines = input.lines.map((l) => {
    const batchId = d.lines.find((x) => x.noteLineId === l.deliveryNoteLineId)?.batchId;
    return batchId ? { ...l, batchId } : l;
  });
  await client.callOp(deliveryReturnsUpdate, { deliveryReturnId: rec.id, ...returnHeaderInput({ reason: d.reason, returnDate: d.returnDate, locationId: d.locationId || null, note: d.note }), lines });
  return rec.id;
}

/** Plain French for the refusals of a bon de retour (inventaire:errors.*). */
export const RETURN_ERRORS = {
  over_returned: 'inventaire:errors.over_returned',
  return_invoiced: 'inventaire:errors.return_invoiced',
  invalid_transition: 'inventaire:errors.invalid_transition',
  invalid_date: 'inventaire:errors.invalid_date',
  invalid_event: 'inventaire:errors.invalid_event',
  not_found: 'inventaire:errors.not_found',
} as const satisfies FormAction<DeliveryReturn>['errorKeys'];

const ra = (id: string, extra: Partial<FormAction<DeliveryReturn>> = {}): FormAction<DeliveryReturn> => ({ id, labelKey: p(`actions.${id}`), ...extra });

export const validateReturnAction = ra('validate', {
  primary: true,
  needs: ['sales.post'],
  doneKey: k('posted'),
  errorKeys: RETURN_ERRORS,
  run: (c, r) => withStockEvent(`return-post:${r.id}`, (clientEventId) => c.callOp(deliveryReturnsPost, { clientEventId, deliveryReturnId: r.id })),
});
export const cancelReturnAction = ra('cancel', { destructive: true,
  needs: ['sales.manage'],
  doneKey: k('cancelled'),
  errorKeys: RETURN_ERRORS,
  reloadOn: ['invalid_transition'],
  confirm: { titleKey: k('cancel.title'), bodyKey: k('cancel.body'), confirmKey: k('cancel.confirm'), backKey: k('cancel.back') },
  run: (c, r) => withStockEvent(`return-cancel:${r.id}`, (clientEventId) => c.callOp(deliveryReturnsCancel, { clientEventId, deliveryReturnId: r.id })),
});
const printReturnAction = ra('print', { pdf: 'delivery_return' });

/** Buttons by state: Brouillon = Valider (PIN) · Annuler; Fait = Imprimer (BR PDF); Annulé = none. */
export function returnActions(r: DeliveryReturn | null): FormAction<DeliveryReturn>[] {
  if (!r) return [];
  if (r.status === 'draft') return [validateReturnAction, cancelReturnAction];
  if (r.status === 'posted') return [printReturnAction];
  return [];
}

export function returnSmartButtons(r: DeliveryReturn): SmartButton[] {
  return [{ id: 'note', labelKey: k('smart.note'), count: null, icon: 'truck', fit: true, to: `/a/inventaire/livraisons/${r.deliveryNoteId}` }];
}

type RF = FieldDef<ReturnDraft, DeliveryReturn>;
const ro = () => true;

export const RETOUR_FORM: FormDef<DeliveryReturn, ReturnDraft, ReturnLineDraft> = {
  key: 'inventaire.return.form',
  // born on its delivery note (Retourner): no /new
  createStub: true,
  editNeeds: ['sales.manage'],
  useRecord(rid) {
    const q = useOp(deliveryReturnsGet, { deliveryReturnId: rid ?? NO_ID }, { enabled: rid !== null });
    const noteId = q.data?.status === 'draft' ? q.data.deliveryNoteId : null;
    const n = useOp(deliveriesGet, { deliveryNoteId: noteId ?? NO_ID }, { enabled: noteId !== null });
    const data = q.data ? { ...q.data, noteLines: noteId ? (n.data?.lines ?? null) : null } : q.data;
    return {
      data,
      isPending: q.isPending || (noteId !== null && n.isPending),
      error: q.error ?? (noteId !== null ? n.error : null),
      refetch: () => {
        void q.refetch();
        if (noteId) void n.refetch();
      },
    };
  },
  recordId: (r) => r.id,
  title: (r) => (r ? returnNumber(r) : null),
  titleStar: true,
  toDraft: returnDraft,
  validate: (d) => validateReturn(d),
  save: saveReturn,
  saveErrorKeys: RETURN_ERRORS,
  canEdit: (r) => r !== null && r.status === 'draft',
  status: (r) => r?.status ?? 'draft',
  steps: [
    { id: 'draft', labelKey: p('status.draft') },
    { id: 'posted', labelKey: p('status.done') },
  ],
  extraSteps: [{ id: 'cancelled', labelKey: p('status.cancelled') }],
  smartButtons: returnSmartButtons,
  actions: (r) => returnActions(r),
  left: [
    { id: 'customer', labelKey: k('fields.customer'), widget: 'many2one', get: (_d, r) => (r ? ({ value: r.customerId, label: r.customerName } satisfies Option) : null), readOnly: ro } satisfies RF,
    { id: 'deliveryNote', labelKey: k('fields.note'), widget: 'char', get: (_d, r) => r?.deliveryNoteNumber ?? null, readOnly: ro } satisfies RF,
    { id: 'reason', labelKey: k('fields.reason'), widget: 'selection', required: true, get: (d) => d.reason, set: (d, v) => ({ ...d, reason: ((v as string | null) ?? 'refus') as ReturnReason }), useOptions: useReasonOptions } satisfies RF,
  ],
  right: [
    { id: 'returnDate', labelKey: k('fields.date'), widget: 'date', required: true, get: (d) => d.returnDate, set: (d, v) => ({ ...d, returnDate: (v as string | null) ?? null }) } satisfies RF,
    { id: 'location', labelKey: k('fields.location'), widget: 'selection', get: (d) => d.locationId, set: (d, v) => ({ ...d, locationId: (v as string | null) ?? '' }), useOptions: useReturnLocations } satisfies RF,
    // G6: the note is on the sheet itself (it was behind a "Note" tab nobody opened)
    { id: 'note', labelKey: k('fields.comment'), widget: 'text', get: (d) => d.note, set: (d, v) => ({ ...d, note: String(v ?? '') }) } satisfies RF,
  ],
  tabs: [
    { id: 'operations', labelKey: p('tabs.operations') },
  ],
  lines: {
    get: (d) => d.lines,
    set: (d, lines) => ({ ...d, lines }),
    key: (l) => l.key,
    newLine: () => ({ key: '', noteLineId: '', itemId: '', description: '', unitId: '', delivered: '0', returned: '0', qty: '', returnTo: 'stock', batchId: null }),
    fixed: true,
    stubLinks: [],
    columns: [
      { id: 'product', labelKey: p('lines.product'), widget: 'many2one', wrap: true, get: (l) => ({ value: l.itemId, label: l.description }), useDisplay: (l) => useItemName(l.itemId) || l.description },
      { id: 'delivered', labelKey: k('lines.delivered'), widget: 'number', width: 90, get: (l) => qtyInput(l.delivered) },
      // the server's posted returns of the note line (a posted BR counts itself)
      { id: 'returned', labelKey: k('lines.returnedPosted'), widget: 'number', width: 130, get: (l) => qtyInput(l.returned) },
      { id: 'qty', labelKey: k('lines.qtyForm'), widget: 'number', width: 120, get: (l) => l.qty, set: (l, v) => ({ ...l, qty: String(v) }) },
      { id: 'unit', labelKey: p('lines.unit'), widget: 'many2one', width: 90, get: (l) => ({ value: l.unitId, label: '' }), useDisplay: (l) => useUnitCode(l.unitId) },
      { id: 'returnTo', labelKey: k('lines.returnTo'), widget: 'selection', width: 120, get: (l) => l.returnTo, set: (l, v) => ({ ...l, returnTo: v === 'damaged' ? 'damaged' : 'stock' }), useOptions: useReturnToOptions },
    ],
  },
};

/** For the BL form: the "Retours" smart button (count of its live returns) and the Retourner button's code checks. */
export function noteReturnsButton(rec: Note): SmartButton | null {
  const live = rec.returns.filter((r) => r.status !== 'cancelled');
  if (live.length === 0) return null;
  // one return: open it; several: the Retours list searched by the note's customer (no note filter in the list op)
  const to = live.length === 1 ? `/a/inventaire/retours/${live[0]!.id}` : `/a/inventaire/retours?q=${encodeURIComponent(`customer:${rec.customerName}`)}`;
  return { id: 'returns', labelKey: 'inventaire:deliveries.smart.returns' as LabelKey, count: live.length, icon: 'swap', fit: true, to };
}
