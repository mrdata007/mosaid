import type { OpInput, paymentsAllocate } from '@erp/contract';
import { parseMoney } from '../../views/form/parse';

type Evidence = NonNullable<OpInput<typeof paymentsAllocate>['fiscal']>;
export interface ProofForm {
  gross?: string;
  certificate?: string;
  exception?: Evidence['cashException'];
  reference?: string;
  betweenTraders?: boolean;
}

export function settlementEvidence(form: ProofForm): Evidence | undefined {
  const gross = form.gross?.trim();
  const proof: Evidence = {
    ...(gross ? { grossCentimes: parseMoney(gross) ?? 0 } : {}),
    ...(form.certificate?.trim() ? { certificateRef: form.certificate.trim() } : {}),
    ...(form.exception
      ? { cashException: form.exception, exceptionReference: form.reference?.trim(), betweenTraders: !!form.betweenTraders }
      : {}),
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
  return (
    <details>
      <summary>{text('title')}</summary>
      <fieldset disabled={disabled}>
        <label>
          {text('gross')}
          <input
            className="o-field__input"
            inputMode="decimal"
            value={value.gross ?? ''}
            onChange={(e) => change({ ...value, gross: e.target.value })}
          />
        </label>
        <label>
          {text('certificate')}
          <input
            className="o-field__input"
            maxLength={180}
            value={value.certificate ?? ''}
            onChange={(e) => change({ ...value, certificate: e.target.value })}
          />
        </label>
        <label>
          {text('exception')}
          <select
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
          <label>
            {text('reference')}
            <input
              className="o-field__input"
              maxLength={250}
              value={value.reference ?? ''}
              onChange={(e) => change({ ...value, reference: e.target.value })}
            />
          </label>
        )}
        {value.exception === 'RAW_AGRI' && (
          <label>
            <input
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
