import { invoicesPost, SalesVatExemptionArticle } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { ApiFailure } from '../../api/errors';
import { useApiClient } from '../../api/query';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState, useToast } from '../../views/states/states';
import type { Invoice } from './factures.form';

export function InvoiceExemptionDialog({ rec, onClose }: { rec: Invoice; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [choices, setChoices] = useState(() => Object.fromEntries(rec.lines.filter((line) => line.vatRateBp === 0).map((line) => [
    line.lineId,
    { article: line.vatExemptionArticle ?? '', reference: line.vatExemptionReference ?? '' },
  ])));
  const lines = rec.lines.filter((line) => line.vatRateBp === 0);
  const ready = lines.length > 0 && lines.every((line) => {
    const choice = choices[line.lineId];
    return choice && choice.article && choice.reference.trim();
  });

  async function submit() {
    if (!ready || submitting.current) return;
    const vatExemptions = lines.map((line) => ({
      lineId: line.lineId,
      article: SalesVatExemptionArticle.parse(choices[line.lineId]?.article),
      reference: choices[line.lineId]!.reference.trim(),
    }));
    submitting.current = true;
    setBusy(true);
    setError(null);
    try {
      await client.callOp(invoicesPost, { invoiceId: rec.id, deliverLocationId: null, vatExemptions });
      await queryClient.invalidateQueries();
      toast.success(label('ventes:factureForm.posted'));
      onClose();
    } catch (err) {
      if (err instanceof ApiFailure && err.code === 'already_decided') {
        await queryClient.invalidateQueries();
        onClose();
      } else {
        setError(err);
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog title={label('ventes:factureExemption.title')} onClose={onClose} buttons={[
      { label: label('ventes:factureForm.actions.post'), primary: true, disabled: busy || !ready, onClick: () => void submit() },
      { label: label('views:dialog.cancel'), disabled: busy, onClick: onClose },
    ]}>
      <p>{label('ventes:factureExemption.body')}</p>
      {lines.map((line) => (
        <fieldset key={line.lineId} disabled={busy}>
          <legend>{[line.position, line.description].join(' · ')}</legend>
          <label>
            {label('ventes:factureExemption.article')}
            <select className="o-field__input" required value={choices[line.lineId]?.article ?? ''} onChange={(event) => {
              const article = event.target.value;
              setChoices((all) => ({ ...all, [line.lineId]: { article, reference: all[line.lineId]?.reference ?? '' } }));
            }}>
              <option value="">{label('ventes:factureExemption.choose')}</option>
              <option value="91">{label('ventes:factureExemption.article91')}</option>
              <option value="92">{label('ventes:factureExemption.article92')}</option>
              <option value="94">{label('ventes:factureExemption.article94')}</option>
            </select>
          </label>
          <label>
            {label('ventes:factureExemption.reference')}
            <input className="o-field__input" required maxLength={300} value={choices[line.lineId]?.reference ?? ''} onChange={(event) => {
              const reference = event.target.value;
              setChoices((all) => ({ ...all, [line.lineId]: { article: all[line.lineId]?.article ?? '', reference } }));
            }} />
          </label>
        </fieldset>
      ))}
      {error !== null && <ErrorState error={error} />}
    </Dialog>
  );
}
