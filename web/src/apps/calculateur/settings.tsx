// Calculateur › Réglages (calc.price): default pricing mode and rate, the minimum margin alert (10 % until set; 0 = off),
// the minimum job price and the price rounding.
import { calcSettingsGet, calcSettingsSave, type OpOutput } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { Money } from '../../i18n/Money';
import { ControlPanel } from '../../views/ControlPanel';
import { ErrorState, Loading } from '../../views/states/states';
import { bpOf, centimesOf } from './logic';
import { Refusal, useCalcWrite } from './ui';
import './calc.css';

export function SettingsPage() {
  const { t } = useTranslation('calc');
  const a = useAction();
  const label = useLabel();
  const q = useOp(calcSettingsGet, {});
  let body;
  if (q.isPending) body = <Loading rows={3} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} message={t('errors.load')} />;
  else body = <SettingsForm s={q.data} />;
  return (
    <div className="o-list-view o-calc">
      <ControlPanel start={<Breadcrumbs crumbs={[{ label: label(a.action.titleKey) }]} />} />
      <div className="o-content">{body}</div>
    </div>
  );
}

/** A fixed 100 DH cost, before the minimum and the rounding policy. */
export function examplePrice(mode: 'margin' | 'markup', rate: string) {
  const bp = bpOf(rate);
  if (bp == null || (mode === 'margin' && bp > 9500)) return null;
  return mode === 'markup' ? 10000 + bp : Math.round(100000000 / (10000 - bp));
}

function SettingsForm({ s }: { s: OpOutput<typeof calcSettingsGet> }) {
  const { t } = useTranslation('calc');
  const client = useApiClient();
  const write = useCalcWrite();
  const [d, setD] = useState({
    mode: s.defaultMode,
    rate: String(s.defaultRateBp / 100).replace('.', ','),
    min: String(s.minMarginBp / 100).replace('.', ','),
    minPrice: s.minJobPriceCentimes === null ? '' : (s.minJobPriceCentimes / 100).toFixed(2).replace('.', ','),
    rounding: s.priceRounding as 0 | 100 | 1000 | 10000,
    contribute: s.contributeMarket,
  });
  const [bad, setBad] = useState(false);
  const [saved, setSaved] = useState(false);
  const preview = examplePrice(d.mode, d.rate);
  async function save() {
    const rate = bpOf(d.rate);
    const min = bpOf(d.min, 10000);
    const minPrice = d.minPrice.trim() === '' ? null : centimesOf(d.minPrice);
    if (rate === null || min === null || (d.minPrice.trim() !== '' && minPrice === null) || (d.mode === 'margin' && rate > 9500)) return setBad(true);
    setBad(false);
    const r = await write.run(() => client.callOp(calcSettingsSave, { defaultMode: d.mode, defaultRateBp: rate, minMarginBp: min, minJobPriceCentimes: minPrice, priceRounding: d.rounding, contributeMarket: d.contribute }));
    setSaved(r !== null);
  }
  return (
      <form className="o-calc-panel o-calc-pricing o-calc-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <fieldset>
          <legend>{t('editor.mode')}</legend>
          {(['margin', 'markup'] as const).map((m) => (
            <label key={m} className="o-calc-inline"><input type="radio" name="calc-mode" checked={d.mode === m} onChange={() => setD({ ...d, mode: m })} /> {t(`editor.mode_${m}`)}</label>
          ))}
        </fieldset>
        <label className="o-field__label">{t('settings.defaultRate')}<input className="o-field__input" dir="ltr" inputMode="decimal" value={d.rate} onChange={(e) => setD({ ...d, rate: e.target.value })} /></label>
        {preview != null && <output className="o-calc-help">{t('samplePrice')} <strong><Money centimes={preview} /></strong></output>}
      <label className="o-field__label">{t('settings.minMargin')}<input className="o-field__input" dir="ltr" inputMode="decimal" value={d.min} onChange={(e) => setD({ ...d, min: e.target.value })} /></label>
        <p className="o-calc-help">{t('settings.minMarginHelp')}</p>
        <label className="o-field__label">{t('settings.minPrice')}<input className="o-field__input" dir="ltr" inputMode="decimal" value={d.minPrice} onChange={(e) => setD({ ...d, minPrice: e.target.value })} /></label>
        <label className="o-field__label">{t('editor.rounding')}
          <select className="o-field__input" value={d.rounding} onChange={(e) => setD({ ...d, rounding: Number(e.target.value) as 0 | 100 | 1000 | 10000 })}>
            {[0, 100, 1000, 10000].map((r) => <option key={r} value={r}>{r === 0 ? t('editor.noRounding') : t('editor.roundTo', { dh: r / 100 })}</option>)}
          </select>
        </label>
        <label className="o-calc-inline">
          <input type="checkbox" checked={d.contribute} onChange={(e) => setD({ ...d, contribute: e.target.checked })} /> {t('settings.contribute')}
        </label>
        <p className="o-calc-help">{t('settings.contributeHelp')}</p>
        {bad && <p className="o-calc-note" data-tone="danger">{t('settings.bad')}</p>}
        {saved && <p className="o-calc-note" data-tone="success" role="status">{t('settings.saved')}</p>}
        <Refusal code={write.refusal} />
        <button type="submit" className="o-btn o-btn--primary" disabled={write.busy}>{t('settings.save')}</button>
      </form>
  );
}
