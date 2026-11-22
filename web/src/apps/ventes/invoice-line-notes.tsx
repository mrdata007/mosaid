import { useTranslation } from 'react-i18next';
import type { InvoiceDraft, InvoiceLine } from './factures.form';

export function InvoiceLineNotes({
  draft,
  editable,
  onChange,
}: {
  draft: InvoiceDraft;
  editable: boolean;
  onChange: (draft: InvoiceDraft) => void;
}) {
  const { t } = useTranslation('ventes');
  const change = (line: InvoiceLine, field: 'vatExemptionCode' | 'vatExemptionNote', value: string) =>
    onChange({ ...draft, lines: draft.lines.map((l) => (l.key === line.key ? { ...l, [field]: value } : l)) });
  return (
    <>
      {draft.lines
        .filter((line) => line.vatRateBp === '0')
        .map((line) => (
          <fieldset key={line.key} disabled={!editable}>
            <legend>{line.description}</legend>
            <label>
              {t('newInvoice.exemptionCode')}{' '}
              <input
                value={line.vatExemptionCode ?? ''}
                maxLength={80}
                onChange={(e) => change(line, 'vatExemptionCode', e.target.value)}
              />
            </label>
            <label>
              {t('newInvoice.exemptionReason')}{' '}
              <input
                value={line.vatExemptionNote ?? ''}
                maxLength={500}
                onChange={(e) => change(line, 'vatExemptionNote', e.target.value)}
              />
            </label>
          </fieldset>
        ))}
    </>
  );
}
