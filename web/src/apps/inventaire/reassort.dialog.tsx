// Réassort › "Commander une fois" (audit N5): from the items under their minimum, pick the supplier and the quantity
// to buy of each, and open a NEW purchase request ("Demande de prix") already filled in. Nothing is written here:
// the buyer types the prices, checks the lines and saves with Enregistrer (purchase_orders.create, one event id,
// Achats). The quantity starts at what is missing to reach the minimum (in the item's own unit) and may be changed.
import { itemsList, stockReorder, type OpOutput } from '@erp/contract';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useOp } from '../../api/query';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { parseQty, qtyInput } from '../../views/form/parse';
import type { SelectionDialogProps } from '../../views/list/types';
import { useOpenable } from '../links';
import { PartnerPicker, type Partner } from '../partner-pick';
import type { LabelKey } from '../registry';
import './inventaire.css';
import { unitLabel } from '../../i18n/seed-label';

type ReorderRow = OpOutput<typeof stockReorder>[number];
const k = (s: string) => `inventaire:reorder.${s}` as LabelKey;
const round3 = (n: number) => Math.round(n * 1000) / 1000;
export const NEW_PO_PATH = '/a/achats/demandes/new';

/** What is missing to reach the minimum after counting open confirmed POs ("12,5"); 0 when covered. */
export function missingQty(r: Pick<ReorderRow, 'qtyBase' | 'minQtyBase' | 'onOrderQtyBase' | 'suggestedQtyBase'>): number {
  if (r.suggestedQtyBase !== undefined) return Math.max(round3(Number(r.suggestedQtyBase)), 0);
  const onOrder = r.onOrderQtyBase !== undefined ? Number(r.onOrderQtyBase) : 0;
  return Math.max(round3(Number(r.minQtyBase) - (Number(r.qtyBase) + onOrder)), 0);
}

export interface ReorderPlan {
  supplier: Partner;
  lines: { itemId: string; name: string; unitId: string; qty: string }[];
}

/** What the new request opens with (navigation state, not the URL: nobody can craft a link that fills the form). */
export function reorderState(plan: ReorderPlan): { prefill: string } {
  return { prefill: JSON.stringify({ supplier: { id: plan.supplier.id, name: plan.supplier.name }, lines: plan.lines }) };
}

export type ReorderCheck = { lines: ReorderPlan['lines'] } | { error: 'nothing' | 'invalid' };

/** The lines to buy from the typed quantities, each with the item's base unit (the quantities are in it). */
export function checkReorder(rows: readonly ReorderRow[], unitOf: ReadonlyMap<string, string>, typed: Readonly<Record<string, string>>): ReorderCheck {
  const lines: ReorderPlan['lines'] = [];
  for (const r of rows) {
    const text = (typed[r.itemId] ?? '').trim();
    if (text === '') continue;
    const q = parseQty(text);
    if (q === null || q < 0) return { error: 'invalid' };
    if (round3(q) === 0) continue;
    const unitId = unitOf.get(r.itemId);
    if (!unitId) return { error: 'invalid' };
    lines.push({ itemId: r.itemId, name: r.name, unitId, qty: qtyInput(String(round3(q))) });
  }
  return lines.length === 0 ? { error: 'nothing' } : { lines };
}

export function ReorderOrderDialog({ ids, onClose }: SelectionDialogProps) {
  const label = useLabel();
  const navigate = useNavigate();
  const openable = useOpenable();
  const reorder = useOp(stockReorder, {});
  const items = useOp(itemsList, {});
  const rows = (reorder.data ?? []).filter((r) => ids.includes(r.itemId));
  const unitOf = new Map((items.data ?? []).map((i) => [i.id, i.baseUnitId]));
  const [text, setText] = useState('');
  const [supplier, setSupplier] = useState<Partner | null>(null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<'supplier' | 'nothing' | 'invalid' | 'forbidden' | null>(null);
  const value = (r: ReorderRow) => typed[r.itemId] ?? qtyInput(String(missingQty(r)));

  function open() {
    if (!supplier) return setProblem('supplier');
    const checked = checkReorder(rows, unitOf, Object.fromEntries(rows.map((r) => [r.itemId, value(r)])));
    if ('error' in checked) return setProblem(checked.error);
    const to = openable(NEW_PO_PATH);
    if (!to) return setProblem('forbidden');
    onClose();
    void navigate(NEW_PO_PATH, { state: reorderState({ supplier, lines: checked.lines }) });
  }

  return (
    <Dialog
      title={label(k('title'))}
      onClose={onClose}
      centered
      buttons={[
        { label: label(k('open')), primary: true, disabled: reorder.isPending || items.isPending, onClick: open },
        { label: label(k('cancel')), onClick: onClose },
      ]}
    >
      <p className="o-dialog__text">{label(k('intro'))}</p>
      {supplier ? (
        <p className="o-dialog__text">
          <strong>{label(k('supplier'))}</strong>
          {SP}
          {supplier.name}
          {SP}
          <button type="button" className="o-link" onClick={() => setSupplier(null)}>
            {label(k('change'))}
          </button>
        </p>
      ) : (
        <PartnerPicker side="supplier" text={text} onText={setText} onPick={setSupplier} labels={{ field: label(k('supplier')), placeholder: label(k('search')), loading: label(k('loading')), none: label(k('none')), failed: label(k('failed')) }} />
      )}
      <ul className="o-reorder-lines">
        {rows.map((r) => (
          <li key={r.itemId} className="o-reorder-lines__row">
            <span className="o-reorder-lines__name">{r.name}</span>
            <input className="o-field__input o-reorder-lines__qty" inputMode="decimal" aria-label={`${label(k('qty'))} ${r.name}`} value={value(r)} onChange={(e) => setTyped((t) => ({ ...t, [r.itemId]: e.target.value }))} />
            <span className="o-reorder-lines__unit">{unitLabel(r.unitCode)}</span>
          </li>
        ))}
      </ul>
      {problem && (
        <p className="o-dialog__text" role="alert">
          {label(k(`refusal.${problem}`))}
        </p>
      )}
    </Dialog>
  );
}

const SP = ' ';
