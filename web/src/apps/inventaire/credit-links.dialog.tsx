// L3 review fix (lead decision d): on a draft supplier credit note, "Retours liés" lets the person pick, for each line
// that sends goods back, the posted supplier return that already took the goods out (supplier_returns.credit_links /
// supplier_returns.link_credit_note). A linked line moves no stock at confirmation (no double exit). With exactly one
// open return the server links it by itself; with several it refuses (supplier_return_link_required) until one is
// picked here. Used by Comptabilité › Fournisseurs (fournisseurs.ts): its texts are the compta catalogue's (loaded there).
import { supplierReturnsCreditLinks, supplierReturnsLinkCreditNote } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { dateText, qtyInput } from '../../views/form/parse';
import type { LabelKey } from '../registry';
import { stockCode } from './events';
import { unitLabel } from '../../i18n/seed-label';

const k = (s: string) => `compta:bills.supplierReturnLinks.${s}` as LabelKey;

type Candidate = { returnLineId: string; displayNumber: string | null; returnDate: string; receiptDisplayNumber: string | null; openQtyBase: string };

/** "RTF-2026-0003 · 25/11/2026 · BRF-2026-0041 · 4 ouverts" */
export function candidateLabel(c: Candidate, unit: string): string {
  return [c.displayNumber, dateText(c.returnDate), c.receiptDisplayNumber, i18n.t('bills.supplierReturnLinks.open', { ns: 'compta', qty: qtyInput(c.openQtyBase), unit })]
    .filter(Boolean)
    .join(' · ');
}

/** Only the lines whose choice changed (an empty choice unlinks). */
export function linkChanges(current: Record<string, string | null>, chosen: Record<string, string>): { lineId: string; supplierReturnLineId: string | null }[] {
  return Object.entries(chosen)
    .filter(([lineId, v]) => (v || null) !== (current[lineId] ?? null))
    .map(([lineId, v]) => ({ lineId, supplierReturnLineId: v || null }));
}

export function CreditReturnLinksDialog({ rec, onClose }: { rec: { id: string }; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const fid = useId();
  const q = useOp(supplierReturnsCreditLinks, { billId: rec.id });
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const lines = q.data ?? [];
  const current = Object.fromEntries(lines.map((l) => [l.lineId, l.supplierReturnLineId]));
  const changes = linkChanges(current, chosen);

  async function save() {
    if (busy || changes.length === 0) return;
    setBusy(true);
    setMessage(null);
    try {
      await client.callOp(supplierReturnsLinkCreditNote, { billId: rec.id, links: changes });
      await queryClient.invalidateQueries();
      onClose();
    } catch (e) {
      setMessage(label(k(stockCode(e) === 'supplier_return_link_invalid' ? 'invalid' : 'saveError')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={label(k('title'))}
      onClose={onClose}
      buttons={[
        { label: label(k('save')), primary: true, disabled: busy || changes.length === 0, onClick: () => void save() },
        { label: label(k('back')), onClick: onClose },
      ]}
    >
      <p className="o-dialog__text">{label(k('body'))}</p>
      {q.isPending && <p role="status">{label(k('loading'))}</p>}
      {!q.isPending && lines.length === 0 && <p className="o-state">{label(k('none'))}</p>}
      {lines.map((l) => (
        <div key={l.lineId} className="o-field">
          <label className="o-field__label" htmlFor={`${fid}-${l.lineId}`}>
            {i18n.t('bills.supplierReturnLinks.line', { ns: 'compta', item: l.itemName, qty: l.returnQtyBase ? qtyInput(l.returnQtyBase) : '', unit: unitLabel(l.unitCode, l.returnQtyBase) })}
          </label>
          <div className="o-field__value">
            <select
              id={`${fid}-${l.lineId}`}
              className="o-field__input"
              value={chosen[l.lineId] ?? l.supplierReturnLineId ?? ''}
              disabled={busy}
              onChange={(e) => setChosen({ ...chosen, [l.lineId]: e.target.value })}
            >
              <option value="">{label(k(l.candidates.length ? 'noLink' : 'noReturn'))}</option>
              {l.candidates.map((c) => (
                <option key={c.returnLineId} value={c.returnLineId}>{candidateLabel(c, unitLabel(l.unitCode))}</option>
              ))}
            </select>
          </div>
        </div>
      ))}
      {message && <p className="o-inv-refusal" role="alert">{message}</p>}
    </Dialog>
  );
}
