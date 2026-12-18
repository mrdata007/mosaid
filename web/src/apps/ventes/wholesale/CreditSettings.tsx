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
import { useLabel } from '../../../shell/context';
import { CheckIcon, LockIcon, SlidersIcon } from '../../../views/icons';
import { ErrorState, Loading } from '../../../views/states/states';
import type { LabelKey } from '../../registry';
import { InfoHint } from '../../../views/info/InfoHint';
import { parseWarnPct } from './credit';
import { wholesaleError } from './errors';
import { SectionTitle, WholesalePage } from './WholesalePage';

const k = (s: string) => `ventes:credit.settings.${s}` as LabelKey;
const NO_ID = '00000000-0000-4000-8000-000000000000';
export const DEFAULT_WARN_PCT = 80;

function PctForm({ current, saved, setSaved }: { current: number | null; saved: boolean; setSaved: (saved: boolean) => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [text, setText] = useState(current === null ? '' : String(current));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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

  const invalid = text !== '' && v === 'invalid';
  return (
    <form className="mo-ws-panel mo-ws-credit" onSubmit={(e) => {
      e.preventDefault();
      if (v !== current) void save();
    }}>
      <div className="mo-ws-threshold">
        <SectionTitle icon={<SlidersIcon />} title={label(k(current === null ? 'fallback' : 'current'))} />
        <strong><bdi dir="ltr">{i18n.t('credit.settings.percent', { ns: 'ventes', pct: current ?? DEFAULT_WARN_PCT })}</bdi></strong>
        <progress aria-hidden="true" max={100} value={current ?? DEFAULT_WARN_PCT} />
        <p className="mo-ws-note">
          {label(k('help'))}
          <InfoHint label={label(k('infoLabel'))}>{label(k('info'))}</InfoHint>
        </p>
        {current === null && <p className="mo-ws-note">{i18n.t('credit.settings.default', { ns: 'ventes', pct: DEFAULT_WARN_PCT })}</p>}
      </div>
      <div className="mo-ws-edit">
        <label htmlFor="credit-warn-pct">{label(k('label'))}</label>
        <div className="mo-ws-percent">
          <input id="credit-warn-pct" className="o-field__input" inputMode="numeric" dir="ltr" required
            placeholder={String(DEFAULT_WARN_PCT)} value={text} aria-invalid={invalid || undefined}
            aria-describedby="credit-unit credit-range" onChange={(e) => (setText(e.target.value), setSaved(false))} />
          <span id="credit-unit">{label(k('suffix'))}</span>
        </div>
        <p id="credit-range" className={invalid ? 'o-field__error' : 'mo-ws-note'} aria-live="polite">{label(k('invalid'))}</p>
        {error && <p className="mo-ws-alert" role="alert">{error}</p>}
      </div>
      <div className="mo-ws-save">
        <span className="mo-ws-note"><LockIcon />{label(k('pin'))}</span>
        {saved && <span role="status"><CheckIcon />{label(k('saved'))}</span>}
        <button type="submit" className="o-btn o-btn--primary" disabled={busy || v === 'invalid' || v === current}>
          {label(k('save'))}
        </button>
      </div>
    </form>
  );
}

export function CreditSettingsPage() {
  const [saved, setSaved] = useState(false);
  const first = useOp(customersList, { filters: [], groupBy: null, search: null, sort: { field: 'name', dir: 'asc' }, offset: 0, limit: 1, groupKey: null });
  const firstId = first.data?.rows[0]?.id ?? null;
  const exposure = useOp(customersExposure, { customerId: firstId ?? NO_ID }, { enabled: firstId !== null });

  const body = () => {
    if (first.isPending || (firstId !== null && exposure.isPending)) return <Loading rows={2} />;
    if (first.isError) return <ErrorState error={first.error} onRetry={() => void first.refetch()} />;
    if (exposure.isError) return <ErrorState error={exposure.error} onRetry={() => void exposure.refetch()} />;
    const current = firstId === null ? null : (exposure.data?.warnPct ?? null);
    return <PctForm key={current ?? 'none'} current={current} saved={saved} setSaved={setSaved} />;
  };

  return <WholesalePage>{body()}</WholesalePage>;
}
