// Calculateur › Tarifs (calc.price): the company's rate card (labour per trade, machines, subcontract, transport, key
// bought-in prices), each dated with its origin. The company fills in every price (Ali 2026-12-05): Mosaid ships none;
// a rate not filled is « Coût manquant » on the lines that need it.
import { calcPriceBase, calcPriceBaseUseRate, calcRatesAmounts, calcRatesSave } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { BaseHint } from './editor';
import { centimesOf, dayText, unitText } from './logic';
import { money, Refusal, useCalcWrite, useStockValuedTtc } from './ui';
import './calc.css';

const KINDS = ['labour', 'machine', 'subcontract', 'transport', 'material', 'overhead', 'other'] as const;

/** The base figures for one rate key (client data when it exists, else the seed rows); one tap to use. */
function RateBase({ rateKey, onUse }: { rateKey: string; onUse: (key: string) => void }) {
  const q = useOp(calcPriceBase, { search: '', rateKeys: [rateKey], includeEstimates: false });
  const ttcStock = useStockValuedTtc();
  return <>{(q.data ?? []).filter((x) => x.rateCentimes !== null).map((x) => <BaseHint key={x.key} row={x} onUse={ttcStock ? undefined : () => onUse(x.key)} />)}</>;
}

export function RatesPage() {
  const { t, i18n } = useTranslation('calc');
  const a = useAction();
  const label = useLabel();
  const client = useApiClient();
  const amounts = useOp(calcRatesAmounts, {});
  const write = useCalcWrite();
  const toast = useToast();
  const [draft, setDraft] = useState({ labelFr: '', labelAr: '', unit: 'h', kind: 'labour' as (typeof KINDS)[number], amount: '' });
  const [bad, setBad] = useState(false);
  const ar = i18n.language === 'ar';
  // the proposed « h » is stored as typed but reads « ساعة » in Arabic, until the person types a unit of their own
  const [unitTyped, setUnitTyped] = useState(false);
  const shownUnit = unitTyped ? draft.unit : unitText(draft.unit, ar ? 'ar' : 'fr');

  async function add() {
    const c = centimesOf(draft.amount);
    const fr = draft.labelFr.trim();
    if (c === null || !fr) return setBad(true);
    setBad(false);
    const key = fr.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'tarif';
    const r = await write.run(() => client.callOp(calcRatesSave, { key: /^[a-z]/.test(key) ? key : `t_${key}`, kind: draft.kind, labelFr: fr, labelAr: draft.labelAr.trim() || fr, unit: draft.unit.trim() || 'u', amountCentimes: c }));
    if (r) {
      toast.success(t('rates.saved'));
      setDraft({ labelFr: '', labelAr: '', unit: 'h', kind: 'labour', amount: '' });
      setUnitTyped(false);
    }
  }

  let body;
  if (amounts.isPending) body = <Loading rows={4} />;
  else if (amounts.isError) body = <ErrorState error={amounts.error} onRetry={() => void amounts.refetch()} message={t('errors.load')} />;
  else
    body = (
      <>
        <section className="o-calc-panel" aria-labelledby="calc-rate-card">
          <h2 id="calc-rate-card" className="o-sr-only">{t('rates.card')}</h2>
          {amounts.data.length === 0 ? (
            <Empty title={t('rates.emptyTitle')} help={t('rates.emptyHelp')} />
          ) : (
            <table className="o-calc-sections">
              <thead><tr><th>{t('rates.name')}</th><th className="o-calc-num">{t('rates.amount')}</th><th>{t('rates.origin')}</th></tr></thead>
              <tbody>
                {amounts.data.map((r) => (
                  <tr key={r.id}>
                    <td>{ar ? r.labelAr : r.labelFr}</td>
                    <td className="o-calc-num"><bdi dir="ltr">{money(r.amountCentimes)}</bdi> {t('editor.perUnit', { unit: unitText(r.unit, ar ? 'ar' : 'fr') })}</td>
                    <td>
                      {t(`rates.origins.${r.origin}`, { date: dayText(r.originDate ?? r.validFrom) })}
                      <RateBase rateKey={r.key} onUse={(key) => void write.run(() => client.callOp(calcPriceBaseUseRate, { key })).then((r) => r && toast.success(t('rates.saved')))} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <form className="o-calc-pricing o-calc-form" onSubmit={(e) => { e.preventDefault(); void add(); }}>
            <h3>{t('rates.add')}</h3>
            <label className="o-field__label">{t('rates.labelFr')}<input className="o-field__input" required value={draft.labelFr} onChange={(e) => setDraft({ ...draft, labelFr: e.target.value })} /></label>
            <label className="o-field__label">{t('rates.labelAr')}<input className="o-field__input" dir="rtl" value={draft.labelAr} onChange={(e) => setDraft({ ...draft, labelAr: e.target.value })} /></label>
            <label className="o-field__label">{t('rates.kind')}
              <select className="o-field__input" value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as typeof draft.kind })}>
                {KINDS.map((k) => <option key={k} value={k}>{t(`rates.kinds.${k}`)}</option>)}
              </select>
            </label>
            <label className="o-field__label">{t('rates.unit')}<input className="o-field__input" dir="auto" value={shownUnit} onChange={(e) => { setUnitTyped(true); setDraft({ ...draft, unit: e.target.value }); }} /></label>
            <label className="o-field__label">{t('rateUnit', { unit: shownUnit.trim() || unitText('u', ar ? 'ar' : 'fr') })}<input required className="o-field__input" dir="ltr" inputMode="decimal" value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} /></label>
            {bad && <p className="o-calc-note" data-tone="danger">{t('rates.bad')}</p>}
            <button type="submit" className="o-btn o-btn--primary" disabled={write.busy}>{t('rates.save')}</button>
          </form>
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
