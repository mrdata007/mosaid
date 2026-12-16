// GW2c — M- screen Ventes › Configuration › Alerte de crédit (credit.manage, fresh PIN): the company's orange
// threshold, 1..100 % of a customer's limit (company.set_credit_warn_pct; default 80). Warn only: over the
// limit a quote / order shows Odoo's alert and can still be confirmed (decision 9).
// The current % has no read of its own yet (me.company does not send companies.credit_warn_pct, which is not
// readable by the API role): it is read from customers.exposure of the first customer (warnPct, the same
// figure for every customer). No customer yet -> the default is said instead.
import { companySetCreditWarnPct, customersExposure, customersList } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApiClient, useOp } from '../../../api/query';
import { i18n } from '../../../i18n';
import { Breadcrumbs, useAction } from '../../../shell/ActionPage';
import { useLabel } from '../../../shell/context';
import { ControlPanel } from '../../../views/ControlPanel';
import { ErrorState, Loading } from '../../../views/states/states';
import type { LabelKey } from '../../registry';
import { parseWarnPct } from './credit';
import { wholesaleError } from './errors';
import './wholesale.css';

const k = (s: string) => `ventes:credit.settings.${s}` as LabelKey;
const NO_ID = '00000000-0000-4000-8000-000000000000';
export const DEFAULT_WARN_PCT = 80;

function PctForm({ current }: { current: number | null }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [text, setText] = useState(current === null ? '' : String(current));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const v = parseWarnPct(text);

  async function save() {
    if (busy || v === 'invalid') return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await client.callOp(companySetCreditWarnPct, { pct: v });
      await queryClient.invalidateQueries();
      setSaved(true);
    } catch (e) {
      setError(wholesaleError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="o-wholesale-actions">
        <label htmlFor="credit-warn-pct">{label(k('label'))}</label>
        <input id="credit-warn-pct" className="o-field__input o-wholesale-limit-input" inputMode="numeric" placeholder={String(DEFAULT_WARN_PCT)} value={text} aria-invalid={(text !== '' && v === 'invalid') || undefined} onChange={(e) => (setText(e.target.value), setSaved(false))} />
        <span>{label(k('suffix'))}</span>
        <button type="button" className="o-btn o-btn--primary" disabled={busy || v === 'invalid' || v === current} onClick={() => void save()}>
          {label(k('save'))}
        </button>
        {saved && <span role="status">{label(k('saved'))}</span>}
      </div>
      {text !== '' && v === 'invalid' && <p className="o-field__error">{label(k('invalid'))}</p>}
      {error && (
        <p className="o-field__error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

export function CreditSettingsPage() {
  const a = useAction();
  const label = useLabel();
  const first = useOp(customersList, { filters: [], groupBy: null, search: null, sort: { field: 'name', dir: 'asc' }, offset: 0, limit: 1, groupKey: null });
  const firstId = first.data?.rows[0]?.id ?? null;
  const exposure = useOp(customersExposure, { customerId: firstId ?? NO_ID }, { enabled: firstId !== null });

  const body = () => {
    if (first.isPending || (firstId !== null && exposure.isPending)) return <Loading rows={2} />;
    if (first.isError) return <ErrorState error={first.error} onRetry={() => void first.refetch()} />;
    if (exposure.isError) return <ErrorState error={exposure.error} onRetry={() => void exposure.refetch()} />;
    const current = firstId === null ? null : (exposure.data?.warnPct ?? null);
    return (
      <div className="o-wholesale-page">
        <p className="o-wholesale-muted">{label(k('help'))}</p>
        <PctForm key={current ?? 'none'} current={current} />
        {current === null && <p className="o-wholesale-muted">{i18n.t('credit.settings.default', { ns: 'ventes', pct: DEFAULT_WARN_PCT })}</p>}
      </div>
    );
  };

  return (
    <div className="o-view">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content">{body()}</div>
    </div>
  );
}
