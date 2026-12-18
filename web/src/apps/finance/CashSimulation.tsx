import { cashSimulationInput, simulateCash, type CashProjection } from '@erp/contract';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatLongDate } from '../../i18n/format';
import { normalizeDigits, normalizeNumberText } from '../../views/form/parse';
import { formatDateValue } from '../../views/list/widgets';
import { InfoHint } from '../../views/info/InfoHint';
import { Amount, Opening, Proof } from './CashProof';

const separator = ' · ';
const range = ' – ';
const frequencies = cashSimulationInput.shape.frequency.options;

function toCentimes(value: string) {
  const parts = /^(\d+)(?:[,.](\d{1,2}))?$/.exec(normalizeNumberText(value, ','));
  return parts ? (parts[1] + (parts[2] ?? '').padEnd(2, '0')).replace(/^0+/, '') : '';
}

function Minimum({ data, mode, point, dates, centimes, phase }: {
  data: CashProjection;
  mode: 'with' | 'without';
  point: { date: string; centimes: string };
  dates: readonly string[];
  centimes: string;
  phase: 'before' | 'after';
}) {
  const { t } = useTranslation('accueil');
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>
        {t(`cashSimulation.${phase}`)}{separator}<Amount value={point.centimes} />
        <small><bdi dir="ltr">{formatDateValue(point.date)}</bdi></small>
      </summary>
      {open && <>
        {data.opening && <Opening opening={data.opening} />}
        {data.weeks.flatMap(w => w.days).map(d => {
          if (d.day > point.date) return null;
          const rows = d.rows.filter(r => mode === 'with' || r.direction === 'out');
          const simulated = phase === 'after' && dates.includes(d.day);
          if (!rows.length && !simulated) return null;
          return (
            <div className="cash-weeks-day" key={d.day}>
              <bdi dir="ltr">{formatDateValue(d.day)}</bdi>
              {rows.length > 0 && <Proof rows={rows} />}
              {simulated && <p>{t('cashSimulation.added')}{separator}<Amount value={centimes} /></p>}
            </div>
          );
        })}
      </>}
    </details>
  );
}

export function CashSimulation({ data }: { data: CashProjection }) {
  const { t, i18n } = useTranslation('accueil');
  const dateHint = useId();
  const from = data.weeks[0]!.from;
  const to = data.weeks.at(-1)!.to;
  const [date, setDate] = useState(from);
  const [amount, setAmount] = useState('');
  const [frequency, setFrequency] = useState('once');
  const centimes = toCentimes(amount);
  const parsed = cashSimulationInput.safeParse({ date, frequency, centimes });
  const result = parsed.success ? simulateCash(data, parsed.data) : null;
  const invalidDate = !date || date < from || date > to || result?.state === 'outside';
  const invalidAmount = amount !== '' && !cashSimulationInput.shape.centimes.safeParse(centimes).success;
  const missing = data.basis !== 'ready' || !data.opening || result?.state === 'unavailable';
  return (
    <details className="cash-simulation">
      <summary>{t('cashSimulation.title')}</summary>
      {missing ? <p>{t('cashSimulation.missing')}</p> : <>
        <p>{t('cashSimulation.hint')}</p>
        <div className="cash-weeks-pair">
          <label>{t('cashSimulation.date')}
            <input className="o-field__input" type="date" dir="ltr" min={from} max={to} value={date}
              aria-describedby={dateHint} aria-invalid={invalidDate} onChange={e => setDate(e.target.value)} />
            <small id={dateHint}>
              {!invalidDate && <time dateTime={date}>{normalizeDigits(formatLongDate(new Date(date), i18n.language))}</time>}
              <bdi dir="ltr">{formatDateValue(from)}{range}{formatDateValue(to)}</bdi>
            </small>
          </label>
          <label>{t('cashSimulation.amount')}
            <input className="o-field__input" inputMode="decimal" dir="ltr" autoComplete="off" maxLength={32}
              aria-invalid={invalidAmount} value={amount} onChange={e => setAmount(e.target.value)}
              onBlur={e => setAmount(normalizeNumberText(e.target.value, ','))} />
          </label>
          <label>{t('cashSimulation.frequency')}
            <select className="o-field__input" value={frequency} onChange={e => setFrequency(e.target.value)}>
              {frequencies.map(k => <option key={k} value={k}>{t(`cashSimulation.${k}`)}</option>)}
            </select>
          </label>
        </div>
        {frequency === 'monthly' && <small>{t('cashSimulation.monthEnd')}</small>}
        <div aria-live="polite">
          {invalidDate && <p>{t('cashSimulation.invalidDate')}</p>}
          {invalidAmount && <p>{t('cashSimulation.invalidAmount')}</p>}
          {result?.state === 'ready' && (
            <div key={[date, frequency, centimes].join('/')}>
              <details>
                <summary>{t('cashSimulation.total')}{separator}<Amount value={result.totalCentimes} /></summary>
                <ul>{result.dates.map(day => <li key={day}><bdi dir="ltr">{formatDateValue(day)}</bdi><Amount value={centimes} /></li>)}</ul>
              </details>
              <h3>
                {t('cashSimulation.minimum')}
                <InfoHint label={t('cashSimulation.minimum')}>{t('cashSimulation.firstInfo')}</InfoHint>
              </h3>
              <small>{t('cashSimulation.first')}</small>
              <div className="cash-weeks-pair">
                {(['with', 'without'] as const).map(mode => (
                  <div key={mode}>
                    <strong>{t(`cashWeeks.${mode}`)}</strong>
                    {(['before', 'after'] as const).map(phase => (
                      <Minimum key={phase} data={data} mode={mode} point={result[mode][phase]}
                        phase={phase} dates={result.dates} centimes={centimes} />
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </>}
    </details>
  );
}
