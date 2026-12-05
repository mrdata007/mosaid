// Calculateur › Tarifs (calc.price): the company's rate card (labour per trade, machines, subcontract, transport, key
// bought-in prices), each dated with its origin; and the indicative Moroccan prices Mosaid ships as hints (« prix
// indicatif, à vérifier », source and date). A hint is copied only by the person's tap; the engine never reads one (D6).
import { calcRatesAmounts, calcRatesHints, calcRatesSave, calcRatesUseHint } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { centimesOf } from './logic';
import { cat, money, Refusal, useCalcWrite } from './ui';
import './calc.css';

const KINDS = ['labour', 'machine', 'subcontract', 'transport', 'material', 'overhead', 'other'] as const;

export function RatesPage() {
  const { t, i18n } = useTranslation('calc');
  const a = useAction();
  const label = useLabel();
  const client = useApiClient();
  const amounts = useOp(calcRatesAmounts, {});
  const hints = useOp(calcRatesHints, {});
  const write = useCalcWrite();
  const [draft, setDraft] = useState({ labelFr: '', labelAr: '', unit: 'h', kind: 'labour' as (typeof KINDS)[number], amount: '' });
  const [bad, setBad] = useState(false);
  const ar = i18n.language === 'ar';

  async function add() {
    const c = centimesOf(draft.amount);
    const fr = draft.labelFr.trim();
    if (c === null || !fr) return setBad(true);
    setBad(false);
    const key = fr.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'tarif';
    const r = await write.run(() => client.callOp(calcRatesSave, { key: /^[a-z]/.test(key) ? key : `t_${key}`, kind: draft.kind, labelFr: fr, labelAr: draft.labelAr.trim() || fr, unit: draft.unit.trim() || 'u', amountCentimes: c }));
    if (r) setDraft({ labelFr: '', labelAr: '', unit: 'h', kind: 'labour', amount: '' });
  }

  let body;
  if (amounts.isPending || hints.isPending) body = <Loading rows={4} />;
  else if (amounts.isError) body = <ErrorState error={amounts.error} onRetry={() => void amounts.refetch()} message={t('errors.load')} />;
  else
    body = (
      <>
        <section className="o-calc-panel" aria-labelledby="calc-rate-card">
          <h2 id="calc-rate-card" className="o-calc-h2">{t('rates.card')}</h2>
          {amounts.data.length === 0 ? (
            <Empty title={t('rates.emptyTitle')} help={t('rates.emptyHelp')} />
          ) : (
            <table className="o-calc-sections">
              <thead><tr><th>{t('rates.name')}</th><th>{t('rates.amount')}</th><th>{t('rates.origin')}</th></tr></thead>
              <tbody>
                {amounts.data.map((r) => (
                  <tr key={r.id}>
                    <td>{ar ? r.labelAr : r.labelFr}</td>
                    <td><bdi dir="ltr">{money(r.amountCentimes)}</bdi> {t('editor.perUnit', { unit: r.unit })}</td>
                    <td>{t(`rates.origins.${r.origin}`, { date: r.originDate ?? r.validFrom })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <form className="o-calc-pricing" onSubmit={(e) => { e.preventDefault(); void add(); }}>
            <h3>{t('rates.add')}</h3>
            <label className="o-field__label">{t('rates.labelFr')}<input className="o-field__input" value={draft.labelFr} onChange={(e) => setDraft({ ...draft, labelFr: e.target.value })} /></label>
            <label className="o-field__label">{t('rates.labelAr')}<input className="o-field__input" dir="rtl" value={draft.labelAr} onChange={(e) => setDraft({ ...draft, labelAr: e.target.value })} /></label>
            <label className="o-field__label">{t('rates.kind')}
              <select className="o-field__input" value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as typeof draft.kind })}>
                {KINDS.map((k) => <option key={k} value={k}>{t(`rates.kinds.${k}`)}</option>)}
              </select>
            </label>
            <label className="o-field__label">{t('rates.unit')}<input className="o-field__input" dir="ltr" value={draft.unit} onChange={(e) => setDraft({ ...draft, unit: e.target.value })} /></label>
            <label className="o-field__label">{t('rates.amount')}<input className="o-field__input" dir="ltr" inputMode="decimal" value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} /></label>
            {bad && <p className="o-calc-note" data-tone="danger">{t('rates.bad')}</p>}
            <button type="submit" className="o-btn o-btn--primary" disabled={write.busy}>{t('rates.save')}</button>
          </form>
        </section>
        <section className="o-calc-panel" aria-labelledby="calc-hints">
          <h2 id="calc-hints" className="o-calc-h2">{t('rates.hints')}</h2>
          <p className="o-calc-help">{t('rates.hintsHelp')}</p>
          {(hints.data ?? []).length === 0 ? <p className="o-calc-help">{t('rates.noHints')}</p> : (
            <ul className="o-calc-rates">
              {hints.data!.map((h) => (
                <li key={h.rateKey} className="o-calc-hint" data-stale={h.stale || undefined}>
                  {cat(ar ? h.labelAr : h.labelFr, ' — ')}{t(h.stale ? 'editor.hintOld' : 'editor.hint', { price: money(h.amountCentimes), unit: h.unit, source: h.sourceLabel, date: h.sourceDate })}
                  {!h.stale && <button type="button" className="o-btn o-btn--link" onClick={() => void write.run(() => client.callOp(calcRatesUseHint, { rateKey: h.rateKey }))}>{t('editor.useHint')}</button>}
                </li>
              ))}
            </ul>
          )}
        </section>
        <Refusal code={write.refusal} />
      </>
    );
  return (
    <div className="o-list-view o-calc">
      <ControlPanel start={<Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />} />
      <div className="o-content">{body}</div>
    </div>
  );
}
