// GW2c — customer form, tab Comptabilité (catalogue C-91 "LIMITES DE CRÉDIT", V-07 / K-10) + the M- credit
// card (M-V-31). payments.view reads customers.exposure: the limit, the maximum days late and the figures.
// credit.manage writes the two fields with customers.set_credit (fresh PIN, replay-safe clientEventId);
// everyone else reads them. Warn only (decision 9): nothing here blocks a document.
import { customersExposure, customersSetCredit } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApiClient, useOp } from '../../../api/query';
import { i18n } from '../../../i18n';
import { formatMoney } from '../../../i18n/format';
import { useLabel, usePermissions } from '../../../shell/context';
import { moneyInput, parseMoney } from '../../../views/form/parse';
import { ErrorState, Loading } from '../../../views/states/states';
import type { LabelKey } from '../../registry';
import { CustomerRefunds } from '../refund';
import { colourLabel, exposureBar, parseDays, parseLimit, type Exposure } from './credit';
import { wholesaleError } from './errors';
import './credit.css';
import './wholesale.css';

const k = (s: string) => `ventes:credit.${s}` as LabelKey;
const days = (n: number) => i18n.t('credit.daysValue', { ns: 'ventes', count: n });

function LimitsForm({ customerId, e }: { customerId: string; e: Exposure }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const canManage = usePermissions().has('credit.manage');
  const [limit, setLimit] = useState(e.creditLimitCentimes === null ? '' : moneyInput(e.creditLimitCentimes));
  const [maxDays, setMaxDays] = useState(e.maxOverdueDays === null ? '' : String(e.maxOverdueDays));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const l = parseLimit(limit, parseMoney);
  const d = parseDays(maxDays);
  const changed = l !== e.creditLimitCentimes || d !== e.maxOverdueDays;

  async function save() {
    if (busy || l === 'invalid' || d === 'invalid') return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await client.callOp(customersSetCredit, { clientEventId: crypto.randomUUID(), customerId, creditLimitCentimes: l, maxOverdueDays: d });
      await queryClient.invalidateQueries();
      setSaved(true);
    } catch (x) {
      setError(wholesaleError(x));
    } finally {
      setBusy(false);
    }
  }

  if (!canManage) {
    return (
      <div className="o-wholesale-form">
        <span className="o-field__label">{label(k('limit'))}</span>
        <span data-testid="credit-limit">{e.creditLimitCentimes === null ? label(k('noLimit')) : formatMoney(e.creditLimitCentimes)}</span>
        <span className="o-field__label">{label(k('maxDays'))}</span>
        <span>{e.maxOverdueDays === null ? label(k('noCheck')) : days(e.maxOverdueDays)}</span>
      </div>
    );
  }
  return (
    <>
      <div className="o-wholesale-form">
        <label className="o-field__label" htmlFor="credit-limit">
          {label(k('limit'))}
        </label>
        <input id="credit-limit" className="o-field__input" inputMode="decimal" placeholder={label(k('noLimit'))} value={limit} aria-invalid={l === 'invalid' || undefined} onChange={(x) => (setLimit(x.target.value), setSaved(false))} />
        <label className="o-field__label" htmlFor="credit-days">
          {label(k('maxDays'))}
        </label>
        <input id="credit-days" className="o-field__input" inputMode="numeric" placeholder={label(k('noCheck'))} value={maxDays} aria-invalid={d === 'invalid' || undefined} onChange={(x) => (setMaxDays(x.target.value), setSaved(false))} />
      </div>
      <p className="o-wholesale-muted">{label(k('limitHelp'))}</p>
      <div className="o-wholesale-actions">
        <button type="button" className="o-btn o-btn--primary" disabled={busy || !changed || l === 'invalid' || d === 'invalid'} onClick={() => void save()}>
          {label(k('save'))}
        </button>
        {saved && <span role="status">{label(k('saved'))}</span>}
      </div>
      {error && (
        <p className="o-field__error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function CreditCard({ e }: { e: Exposure }) {
  const label = useLabel();
  const bar = exposureBar(e);
  return (
    <div className="o-credit-card">
      <span className="o-credit-chip" data-colour={e.colour} data-testid="credit-colour">
        {colourLabel(e.colour)}
      </span>
      <div className="o-credit-bar" role="img" aria-label={label(k('card.bar'))}>
        {bar.parts.map((p) => (p.pct > 0 ? <span key={p.id} className="o-credit-swatch" data-part={p.id} style={{ inlineSize: `${p.pct}%` }} /> : null))}
        {bar.limitPct !== null && <span className="o-credit-bar__limit" style={{ insetInlineStart: `calc(${bar.limitPct}% - 1px)` }} />}
      </div>
      <div className="o-credit-legend">
        {bar.parts.map((p) => (
          <Row key={p.id} part={p.id} text={label(k(`card.${p.id}`))} centimes={p.centimes} />
        ))}
        {e.onAccountCentimes !== 0 && <Row text={label(k('card.onAccount'))} centimes={-e.onAccountCentimes} />}
        <Row text={label(k('card.exposure'))} centimes={e.exposureCentimes} strong />
        {e.creditLimitCentimes !== null && <Row text={label(k('limit'))} centimes={e.creditLimitCentimes} />}
      </div>
      <p>
        {[e.oldestOverdueDays === null ? label(k('card.noneLate')) : i18n.t('credit.card.oldestLate', { ns: 'ventes', count: e.oldestOverdueDays }), i18n.t('credit.card.warnPct', { ns: 'ventes', pct: e.warnPct })].join(' · ')}
      </p>
      {/* bounced cheques / LCN shown apart: their amount is already in the re-opened invoice */}
      {e.bouncedCount > 0 && (
        <p className="o-wholesale-warning" data-testid="credit-bounced">
          {i18n.t('credit.card.bounced', { ns: 'ventes', count: e.bouncedCount, amount: formatMoney(e.bouncedCentimes) })}
          {e.bouncedUnsettled ? ` ${label(k('card.unsettled'))}` : ''}
        </p>
      )}
    </div>
  );
}

function Row({ part, text, centimes, strong }: { part?: string; text: string; centimes: number; strong?: boolean }) {
  return (
    <>
      <span className="o-credit-swatch" data-part={part} />
      <span style={strong ? { fontWeight: 500 } : undefined}>{text}</span>
      <span data-num style={strong ? { fontWeight: 500 } : undefined}>
        {formatMoney(centimes)}
      </span>
    </>
  );
}

export function CustomerCreditPanel({ rec }: { rec: { id: string } }) {
  const label = useLabel();
  const q = useOp(customersExposure, { customerId: rec.id });
  if (q.isPending) return <Loading rows={3} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <div className="o-wholesale-customer">
      <div className="o-wholesale-section">{label(k('section'))}</div>
      <LimitsForm customerId={rec.id} e={q.data} />
      <div className="o-wholesale-section">{label(k('card.title'))}</div>
      <CreditCard e={q.data} />
      <CustomerRefunds customerId={rec.id} />
    </div>
  );
}
