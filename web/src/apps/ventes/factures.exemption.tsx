import { invoicesUpdate, ledgerDocumentOptionSet, SalesVatExemptionArticle } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { ApiFailure } from '../../api/errors';
import { useApiClient } from '../../api/query';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState, useToast } from '../../views/states/states';
import type { Invoice } from './factures.form';

const exemptionKinds = { '91': 'art91_without_deduction', '92': 'art92_with_deduction', '94': 'art94_suspension' } as const;

export function HistoricInvoiceExemptionDialog(props: { rec: Invoice; onClose: () => void }) {
  return <InvoiceExemptionDialog {...props} historic />;
}

export function InvoiceExemptionDialog({ rec, onClose, historic = false }: { rec: Invoice; onClose: () => void; historic?: boolean }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const submitting = useRef(false);
  const events = useRef(new Map<string, string>());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [choices, setChoices] = useState(() => Object.fromEntries(rec.lines.filter((line) => line.vatRateBp === 0).map((line) => [
    line.lineId,
    { article: line.vatExemptionArticle ?? '', reference: line.vatExemptionReference ?? '' },
  ])));
  const lines = rec.lines.filter((line) => line.vatRateBp === 0 && (!historic || !line.vatExemptionArticle));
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
      if (historic) {
        for (const proof of vatExemptions) {
          const key = JSON.stringify(proof);
          let clientEventId = events.current.get(key);
          if (!clientEventId) {
            clientEventId = crypto.randomUUID();
            events.current.set(key, clientEventId);
          }
          await client.callOp(ledgerDocumentOptionSet, {
            clientEventId, targetType: 'invoice_line', targetId: proof.lineId,
            option: 'exemption_kind', value: exemptionKinds[proof.article], reference: proof.reference,
          });
        }
      } else {
        await client.callOp(invoicesUpdate, { invoiceId: rec.id, vatExemptions });
      }
      await queryClient.invalidateQueries();
      toast.success(label(historic ? 'ventes:factureExemption.historicSaved' : 'ventes:factureExemption.saved'));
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
      { label: label('ventes:factureExemption.save'), primary: true, disabled: busy || !ready, onClick: () => void submit() },
      { label: label('views:dialog.cancel'), disabled: busy, onClick: onClose },
    ]}>
      <p>{label(historic ? 'ventes:factureExemption.historicBody' : 'ventes:factureExemption.body')}</p>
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
      {error !== null && (
        <ErrorState error={error} message={
          error instanceof ApiFailure && error.code === 'vat_exemption_out_of_scope'
            ? label('ventes:factureExemption.outOfScope')
            : undefined
        } />
      )}
    </Dialog>
  );
}
