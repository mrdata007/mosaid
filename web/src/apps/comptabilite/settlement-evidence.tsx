import type { OpInput, paymentsAllocate } from '@erp/contract';
import { useId } from 'react';
import { parseMoney } from '../../views/form/parse';

type Evidence = NonNullable<OpInput<typeof paymentsAllocate>['fiscal']>;
export interface ProofForm {
  gross?: string;
  certificate?: string;
  exception?: Evidence['cashException'];
  reference?: string;
  betweenTraders?: boolean;
  /** What « Appliquer » filled, and for which amount: another amount makes it stale (withholding-line.tsx). */
  applied?: { gross: string; amountCentimes: number; certificate?: string };
}

/** The person declares a withholding: a gross other than the amount. */
export const declares = (form: ProofForm, amountCentimes: number): boolean => {
  const gross = form.gross?.trim();
  return !!gross && parseMoney(gross) !== amountCentimes;
};

/** `whole`: the person chose to pay a supplier without withholding the VAT due. */
export function settlementEvidence(form: ProofForm, whole = false): Evidence | undefined {
  const gross = whole ? '' : form.gross?.trim();
  const proof: Evidence = {
    ...(gross ? { grossCentimes: parseMoney(gross) ?? 0 } : {}),
    ...(form.certificate?.trim() ? { certificateRef: form.certificate.trim() } : {}),
    ...(form.exception
      ? { cashException: form.exception, exceptionReference: form.reference?.trim(), betweenTraders: !!form.betweenTraders }
      : {}),
    ...(whole ? { withoutWithholding: true as const } : {}),
  };
  return Object.keys(proof).length ? proof : undefined;
}

export function SettlementEvidence({
  value,
  change,
  disabled,
  text,
}: {
  value: ProofForm;
  change: (v: ProofForm) => void;
  disabled: boolean;
  text: (key: string) => string;
}) {
  const id = useId();
  return (
    <details open={value.gross ? true : undefined}>
      <summary>{text('title')}</summary>
      <fieldset disabled={disabled}>
        <label htmlFor={`${id}-gross`}>
          {text('gross')}
          <input
            id={`${id}-gross`}
            aria-label={text('gross')}
            className="o-field__input"
            inputMode="decimal"
            value={value.gross ?? ''}
            onChange={(e) => {
              const { applied: _applied, ...typed } = value;
              change({ ...typed, gross: e.target.value });
            }}
          />
        </label>
        <label htmlFor={`${id}-certificate`}>
          {text('certificate')}
          <input
            id={`${id}-certificate`}
            aria-label={text('certificate')}
            className="o-field__input"
            maxLength={180}
            value={value.certificate ?? ''}
            onChange={(e) => change({ ...value, certificate: e.target.value })}
          />
        </label>
        <label htmlFor={`${id}-exception`}>
          {text('exception')}
          <select
            id={`${id}-exception`}
            aria-label={text('exception')}
            className="o-field__input"
            value={value.exception ?? ''}
            onChange={(e) => change({ ...value, exception: e.target.value as Evidence['cashException'] })}
          >
            <option value="">{text('none')}</option>
            {(['RAW_AGRI', 'RETURNED_CHECK', 'DEPOT_BANCAIRE_JUSTIFIE'] as const).map((code) => (
              <option key={code} value={code}>
                {text(code)}
              </option>
            ))}
          </select>
        </label>
        {value.exception && (
          <label htmlFor={`${id}-reference`}>
            {text('reference')}
            <input
              id={`${id}-reference`}
              aria-label={text('reference')}
              className="o-field__input"
              maxLength={250}
              value={value.reference ?? ''}
              onChange={(e) => change({ ...value, reference: e.target.value })}
            />
          </label>
        )}
        {value.exception === 'RAW_AGRI' && (
          <label htmlFor={`${id}-traders`}>
            <input
              id={`${id}-traders`}
              type="checkbox"
              checked={!!value.betweenTraders}
              onChange={(e) => change({ ...value, betweenTraders: e.target.checked })}
            />
            {text('betweenTraders')}
          </label>
        )}
      </fieldset>
    </details>
  );
}
