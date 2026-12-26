// A small partner picker for dialogs (a customer or a supplier by name): the matches of what was typed, 2 characters at
// least, a few rows (customers.list / suppliers.list name search). The words are the caller's (its own catalogue).
import { customersList, suppliersList } from '@erp/contract';
import { useId, type ReactNode } from 'react';
import { useOp } from '../api/query';
import './partner-pick.css';

export interface Partner {
  id: string;
  name: string;
}

export type PartnerSide = 'customer' | 'supplier';

/** The partner search: a few matches of what was typed (2 characters at least). */
export function usePartnerSearch(side: PartnerSide, text: string) {
  const t = text.trim().slice(0, 100);
  const on = t.length >= 2;
  const common = { filters: ['active' as const], groupBy: null, offset: 0, limit: 8, groupKey: null, sort: { field: 'name' as const, dir: 'asc' as const } };
  const customers = useOp(customersList, { ...common, search: { field: 'name', text: t } }, { enabled: on && side === 'customer' });
  const suppliers = useOp(suppliersList, { ...common, search: { field: 'name', text: t } }, { enabled: on && side === 'supplier' });
  const q = side === 'customer' ? customers : suppliers;
  return { on, pending: on && q.isPending, error: q.error, rows: on ? (q.data?.rows ?? []).map((r): Partner => ({ id: r.id, name: r.name })) : [] };
}

export interface PartnerPickerLabels {
  field: string;
  placeholder: string;
  loading: string;
  none: string;
  failed: string;
}

/** invalid / describedBy (FW1): the field in error, tied to the caller's message (aria-invalid, aria-describedby).
 * error: that message, drawn right under the input. */
export function PartnerPicker({
  side,
  text,
  onText,
  onPick,
  labels,
  invalid = false,
  describedBy,
  error,
}: {
  side: PartnerSide;
  text: string;
  onText: (v: string) => void;
  onPick: (p: Partner) => void;
  labels: PartnerPickerLabels;
  invalid?: boolean;
  describedBy?: string | undefined;
  error?: ReactNode;
}) {
  const id = useId();
  const search = usePartnerSearch(side, text);
  return (
    <div className="o-field">
      <label className="o-field__label" htmlFor={id}>
        {labels.field}
      </label>
      <div className="o-field__value">
        <input id={id} className="o-field__input" type="search" value={text} placeholder={labels.placeholder} aria-invalid={invalid || undefined} aria-describedby={describedBy} onChange={(e) => onText(e.target.value)} />
        {error}
        {search.pending && <p role="status">{labels.loading}</p>}
        {search.error && <p role="alert">{labels.failed}</p>}
        {search.on && !search.pending && !search.error && search.rows.length === 0 && <p className="o-dialog__text">{labels.none}</p>}
        <ul className="o-money__partners">
          {search.rows.map((p) => (
            <li key={p.id}>
              <button type="button" className="o-link" onClick={() => onPick(p)}>
                {p.name}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
