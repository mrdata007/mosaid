import { z } from '@erp/contract';
import { useState, type FormEvent } from 'react';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';
import type { Tender } from './logic';
import { mt } from './ui';

const sourceSchema = z.object({
  page: z.number(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]).nullable(),
});
const responseSchema = z.object({
  pages: z.array(z.object({ page: z.number(), widthPt: z.number(), heightPt: z.number() })),
  documentIssues: z.array(z.object({ reason: z.string() })),
  lots: z.array(
    z.object({
      lotNo: z.number(),
      estimateHtCentimes: z.string().nullable(),
      issues: z.array(z.object({ reason: z.string() })),
      priors: z.object({ source: z.string().optional() }),
      lines: z.array(
        z.object({
          priceNo: z.string(),
          designation: z.string(),
          quantity: z.string(),
          unit: z.string(),
          sources: z.array(sourceSchema),
        }),
      ),
      optimization: z
        .object({
          costHtCentimes: z.string(),
          bidHtCentimes: z.string(),
          lines: z.array(z.object({ priceNo: z.string(), unitPriceHtCentimes: z.string() })),
        })
        .nullable(),
    }),
  ),
});
type Result = z.infer<typeof responseSchema>;
type Source = z.infer<typeof sourceSchema>;
const separator = ' · ';
const price = (s: string) =>
  new Intl.NumberFormat('fr-MA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(s) / 100);
function base64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(',')[1]!);
    reader.readAsDataURL(file);
  });
}

export function CpsPricing({ rec }: { rec: Tender }) {
  const client = useApiClient();
  const { transport } = useSession();
  const [pdf, setPdf] = useState<File>();
  const [estimate, setEstimate] = useState('');
  const [quote, setQuote] = useState<File>();
  const [result, setResult] = useState<Result>();
  const [costs, setCosts] = useState<Record<string, string>>({});
  const [lotEstimates, setLotEstimates] = useState<Record<number, string>>({});
  const [scenario, setScenario] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [highlight, setHighlight] = useState<{ src: string; source: Source }>();
  const key = (lot: number, no: string) => JSON.stringify([lot, no]);
  async function calculate(event: FormEvent) {
    event.preventDefault();
    if (!pdf || busy) return;
    setBusy(true);
    setError('');
    setHighlight(undefined);
    try {
      const query = new URLSearchParams({ category: rec.nature });
      if (estimate) query.set('estimateHt', estimate);
      if (rec.portalUrl) {
        const org = new URL(rec.portalUrl).searchParams.get('orgAcronyme');
        if (org) query.set('orgAcronyme', org);
      }
      const entries = (result?.lots ?? []).flatMap((l) =>
        l.lines.flatMap((row) => {
          const amount = costs[key(l.lotNo, row.priceNo)]?.trim();
          return amount ? [{ lotNo: l.lotNo, priceNo: row.priceNo, unit: row.unit, unitCostHt: amount }] : [];
        }),
      );
      const form = new FormData(event.currentTarget as HTMLFormElement);
      const payload = {
        pdf: await base64(pdf),
        quote: quote ? await base64(quote) : undefined,
        costs: entries,
        lotEstimates: Object.entries(lotEstimates)
          .filter(([, amount]) => amount.trim())
          .map(([n, amount]) => ({ lotNo: Number(n), estimateHt: amount })),
        scenario: scenario
          ? {
              expectedCompetitorsLambda: Number(form.get('turnout')),
              compRatioMean: Number(form.get('ratio')) / 100,
              compRatioStd: Number(form.get('std')) / 100,
            }
          : undefined,
      };
      setResult(await client.route(() => transport.post('/v1/tenders/auto-cost-cps?' + query, payload), responseSchema));
      setDirty(false);
    } catch {
      setError(mt('cps.failed'));
      setDirty(true);
    } finally {
      setBusy(false);
    }
  }
  async function show(source: Source) {
    if (!pdf || !transport.upload || busy) return;
    setBusy(true);
    setError('');
    setHighlight(undefined);
    try {
      const answer = await client.route(
        () => transport.upload!('/v1/tenders/cps-page?page=' + source.page, pdf),
        z.object({ png: z.string() }),
      );
      setHighlight({ src: 'data:image/png;base64,' + answer.png, source });
    } catch {
      setError(mt('cps.failed'));
    } finally {
      setBusy(false);
    }
  }
  const size = result?.pages.find((p) => p.page === highlight?.source.page);
  const box = highlight?.source.bbox;
  return (
    <details className="o-mp-cps">
      <summary>{mt('cps.title')}</summary>
      <form onSubmit={calculate} onChange={() => setDirty(true)}>
        <fieldset disabled={busy}>
          <label>
            {mt('cps.pdf')}{' '}
            <input
              type="file"
              required
              accept="application/pdf,.pdf"
              onChange={(e) => {
                setPdf(e.target.files?.[0]);
                setResult(undefined);
                setHighlight(undefined);
                setCosts({});
                setLotEstimates({});
                setError('');
              }}
            />
          </label>
          <label>
            {mt('cps.estimate')}{' '}
            <input inputMode="decimal" value={estimate} onChange={(e) => setEstimate(e.target.value)} />
          </label>
          <label>
            {mt('cps.quote')} <input type="file" accept=".csv,.xlsx" onChange={(e) => setQuote(e.target.files?.[0])} />
          </label>
          <small>{mt('cps.columns')}</small>
          <label>
            <input type="checkbox" checked={scenario} onChange={(e) => setScenario(e.target.checked)} />{' '}
            {mt('cps.scenario')}
          </label>
          {scenario && (
            <div>
              {(['turnout', 'ratio', 'std'] as const).map((name, i) => (
                <label key={name}>
                  {mt('cps.' + name)}{' '}
                  <input
                    name={name}
                    type="number"
                    min={[0, 50, 0][i]}
                    max={[200, 150, 50][i]}
                    step="any"
                    required
                    defaultValue={[3, 100, 5][i]}
                  />
                </label>
              ))}
            </div>
          )}
          {result?.lots.map((lot) => (
            <section key={lot.lotNo}>
              <h4>{mt('cps.lot', { n: lot.lotNo })}</h4>
              {result.lots.length > 1 && (
                <label>
                  {mt('cps.lotEstimate')}{' '}
                  <input
                    inputMode="decimal"
                    value={lotEstimates[lot.lotNo] ?? ''}
                    onChange={(e) => setLotEstimates({ ...lotEstimates, [lot.lotNo]: e.target.value })}
                  />
                </label>
              )}
              {lot.estimateHtCentimes && <p>{mt('cps.estimateValue', { v: price(lot.estimateHtCentimes) })}</p>}
              {lot.lines.map((line, index) => (
                <div key={index} className="o-mp-cps__line">
                  <label>
                    {mt('cps.line', { no: line.priceNo, name: line.designation, qty: line.quantity, unit: line.unit })}{' '}
                    <input
                      aria-label={mt('cps.cost', { no: line.priceNo, unit: line.unit })}
                      placeholder={mt('cps.cost', { no: line.priceNo, unit: line.unit })}
                      inputMode="decimal"
                      value={costs[key(lot.lotNo, line.priceNo)] ?? ''}
                      onChange={(e) => setCosts({ ...costs, [key(lot.lotNo, line.priceNo)]: e.target.value })}
                    />
                  </label>
                  {line.sources
                    .filter((s) => s.bbox)
                    .map((s, i) => (
                      <button key={i} type="button" onClick={() => void show(s)}>
                        {mt('cps.source', { page: s.page })}
                      </button>
                    ))}
                  {!dirty && lot.optimization?.lines[index] && (
                    <span>{mt('cps.unitBid', { v: price(lot.optimization.lines[index].unitPriceHtCentimes) })}</span>
                  )}
                </div>
              ))}
              {!dirty && lot.optimization && (
                <p>
                  <strong>
                    {mt('cps.result', {
                      cost: price(lot.optimization.costHtCentimes),
                      bid: price(lot.optimization.bidHtCentimes),
                    })}
                  </strong>
                  {separator}
                  {mt(lot.priors.source === 'user_scenario' ? 'cps.assumed' : 'cps.observed')}
                </p>
              )}
              {lot.issues.map((issue, i) => (
                <p key={i}>
                  {mt(
                    'cps.' +
                      ([
                        'insufficient_history',
                        'missing_lot_estimate',
                        'sku_review_required',
                        'quote_unit_mismatch',
                      ].includes(issue.reason)
                        ? issue.reason
                        : 'review'),
                  )}
                </p>
              ))}
            </section>
          ))}
          {result?.documentIssues.length ? <p>{mt('cps.review')}</p> : null}
          <button type="submit" disabled={!pdf}>
            {mt(busy ? 'cps.busy' : 'cps.calculate')}
          </button>
        </fieldset>
      </form>
      {error && <p role="alert">{error}</p>}
      {box && size && highlight && (
        <figure>
          <figcaption>{mt('cps.source', { page: size.page })}</figcaption>
          <div className="o-mp-cps__page">
            <img src={highlight.src} alt={mt('cps.pdf')} />
            <span
              style={{
                left: (100 * box[0]) / size.widthPt + '%',
                top: (100 * box[1]) / size.heightPt + '%',
                width: (100 * (box[2] - box[0])) / size.widthPt + '%',
                height: (100 * (box[3] - box[1])) / size.heightPt + '%',
              }}
            />
          </div>
        </figure>
      )}
    </details>
  );
}
