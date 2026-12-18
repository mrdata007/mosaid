// Employés › "Coût horaire" (audit C4): the hourly cost of an employee (employees.set_wage, wages.edit; the money
// rule: the figure is the person's typed amount, the database keeps it and computes everything from it). The server
// sends no hourly cost back on any read, so the dialog never shows a current value: it sets a new one.
// The op takes no event id: it SETS one value, so the same answer lost and sent again writes the same thing; the
// typed amount stays in the dialog after a failure so a retry sends exactly the same body.
// Typing rules of THIS field (it feeds project costs): a dot followed by exactly 3 digits ("12.500") is refused, not
// read as thousands (comma for the centimes); above 10 000 DH an hour is refused as implausible (the op's own
// ceiling stays the hard limit); 0 is saved only after a second click on a sentence that says so.
import { employeesSetWage, type OpInput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '../../api/query';
import { ApiFailure } from '../../api/errors';
import { Dialog } from '../../views/dialog/Dialog';
import { parseMoney } from '../../views/form/parse';
import { ErrorState, useToast } from '../../views/states/states';
import type { Employee } from './logic';
import { InfoHint } from '../../views/info/InfoHint';

/** Plausibility ceiling of an hourly cost: 10 000 DH (the contract's 100 000 000 centimes stays the hard limit). */
const MAX_CENTIMES = 1_000_000;
/** "12.500": a dot then exactly 3 digits, ambiguous (thousands or decimals): refused on this field. */
const DOT_THOUSANDS = /\.\d{3}(?!\d)/;

/** employees.set_wage from the typed amount ("85,50" DH an hour), or the reason it cannot be sent. */
export function wageInput(employeeId: string, text: string): OpInput<typeof employeesSetWage> | 'required' | 'invalid' {
  if (!text.trim()) return 'required';
  if (DOT_THOUSANDS.test(text)) return 'invalid';
  const c = parseMoney(text);
  if (c === null || c < 0 || c > MAX_CENTIMES) return 'invalid';
  return { employeeId, hourlyCostCentimes: c };
}

/** The key of a refusal said with this screen's words, or undefined for the shared sentences (rights of the plan, unknown codes). */
export function wageRefusalKey(e: unknown): 'wage.invalid' | 'wage.notFound' | 'wage.forbidden' | 'wage.network' | undefined {
  if (!(e instanceof ApiFailure)) return undefined;
  if (e.code === 'invalid_amount' || e.code === 'invalid_input') return 'wage.invalid';
  if (e.code === 'not_found') return 'wage.notFound';
  if (e.status === 403 && e.code === 'forbidden_role') return 'wage.forbidden';
  if (e.code === 'network' || e.status >= 500) return 'wage.network';
  return undefined;
}

/** Mounted by the form: keyed by the employee, so text typed for one is never sent for another. */
export function HourlyCostAction({ rec, onClose }: { rec: Employee; onClose: () => void }) {
  return <HourlyCostDialog key={rec.id} rec={rec} onClose={onClose} />;
}

export function HourlyCostDialog({ rec, onClose }: { rec: Employee; onClose: () => void }) {
  const { t } = useTranslation('employes');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const id = useId();
  const [text, setText] = useState('');
  const [bad, setBad] = useState<'required' | 'invalid' | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  // 0 DH an hour: said first, saved on the second click
  const [zeroAsked, setZeroAsked] = useState(false);
  const sending = useRef(false);

  async function save() {
    const input = wageInput(rec.id, text);
    if (typeof input === 'string') {
      setBad(input);
      return;
    }
    if (input.hourlyCostCentimes === 0 && !zeroAsked) {
      setZeroAsked(true);
      return;
    }
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await client.callOp(employeesSetWage, input);
      await queryClient.invalidateQueries();
      toast.success(t('wage.saved'));
      onClose();
    } catch (e) {
      setFailure(e);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const refusalKey = wageRefusalKey(failure);
  return (
    <Dialog
      title={t('wage.title', { name: rec.displayName })}
      onClose={onClose}
      buttons={[
        { label: t('wage.save'), primary: true, disabled: busy, onClick: () => void save() },
        { label: t('new.cancel'), disabled: busy, onClick: onClose },
      ]}
    >
      <p className="o-settings__desc">
        {t('wage.help')} <InfoHint label={t('wage.field')}>{t('wage.info')}</InfoHint>
      </p>
      <div className="o-field">
        <label className="o-field__label" htmlFor={id}>
          {t('wage.field')}
        </label>
        <div className="o-field__value">
          <input id={id} className="o-field__input" dir="ltr" inputMode="decimal" aria-invalid={bad !== null || undefined} value={text} disabled={busy} onChange={(e) => (setText(e.target.value), setBad(null), setZeroAsked(false))} />
          <span className="o-settings__desc">{t('wage.suffix')}</span>
        </div>
      </div>
      {bad && (
        <div className="o-field__error" role="alert">
          {t(bad === 'required' ? 'wage.required' : 'wage.invalid')}
        </div>
      )}
      {zeroAsked && (
        <p className="o-field__error" role="alert">
          {t('wage.zeroConfirm')}
        </p>
      )}
      {failure !== null && <ErrorState error={failure} message={refusalKey ? t(refusalKey) : undefined} />}
    </Dialog>
  );
}
