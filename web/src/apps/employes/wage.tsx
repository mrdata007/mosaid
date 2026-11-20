// Employés › "Coût horaire" (audit C4): the hourly cost of an employee (employees.set_wage, wages.edit; the money
// rule: the figure is the person's typed amount, the database keeps it and computes everything from it). The server
// sends no hourly cost back on any read, so the dialog never shows a current value: it sets a new one.
// The op takes no event id: it SETS one value, so the same answer lost and sent again writes the same thing; the
// typed amount stays in the dialog after a failure so a retry sends exactly the same body. A PIN asked by the server
// goes through the API client's step-up (a cancelled PIN is said, nothing is written).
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

/** The server's ceiling (contract: 100 000 000 centimes). */
const MAX_CENTIMES = 100_000_000;

/** employees.set_wage from the typed amount ("85,50" DH an hour), or the reason it cannot be sent. */
export function wageInput(employeeId: string, text: string): OpInput<typeof employeesSetWage> | 'required' | 'invalid' {
  if (!text.trim()) return 'required';
  const c = parseMoney(text);
  if (c === null || c < 0 || c > MAX_CENTIMES) return 'invalid';
  return { employeeId, hourlyCostCentimes: c };
}

/** The key of a refusal said with this screen's words, or undefined for the shared sentences (rights of the plan, unknown codes). */
export function wageRefusalKey(e: unknown): 'wage.invalid' | 'wage.notFound' | 'wage.forbidden' | 'wage.pin' | 'wage.network' | undefined {
  if (!(e instanceof ApiFailure)) return undefined;
  if (e.code === 'invalid_amount' || e.code === 'invalid_input') return 'wage.invalid';
  if (e.code === 'not_found') return 'wage.notFound';
  if (e.status === 403 && e.code === 'forbidden_role') return 'wage.forbidden';
  if (e.code === 'pin_required') return 'wage.pin';
  if (e.code === 'network' || e.status >= 500) return 'wage.network';
  return undefined;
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
  const sending = useRef(false);

  async function save() {
    const input = wageInput(rec.id, text);
    if (typeof input === 'string') {
      setBad(input);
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
      <p className="o-settings__desc">{t('wage.help')}</p>
      <div className="o-field">
        <label className="o-field__label" htmlFor={id}>
          {t('wage.field')}
        </label>
        <div className="o-field__value">
          <input id={id} className="o-field__input" dir="ltr" inputMode="decimal" aria-invalid={bad !== null || undefined} value={text} disabled={busy} onChange={(e) => (setText(e.target.value), setBad(null))} />
          <span className="o-settings__desc">{t('wage.suffix')}</span>
        </div>
      </div>
      {bad && (
        <div className="o-field__error" role="alert">
          {t(bad === 'required' ? 'wage.required' : 'wage.invalid')}
        </div>
      )}
      {failure !== null && <ErrorState error={failure} message={refusalKey ? t(refusalKey) : undefined} />}
    </Dialog>
  );
}
