// Calculateur — versions, « Et si… » and the « Aléas / risque » line (phase 2e).
//   * « Nouvelle version » asks why (optional); the reason shows in the version list and in the compare.
//   * Compare two versions: totals, cost categories, sections, changed lines; cost vs price vs margin, deltas B minus A.
//   * « Et si… »: temporary % per cost category, the engine's own answer on a throw-away copy (calc.whatif): nothing is
//     saved. « Créer une version avec ces changements » keeps the very same figures (calc.whatif_version).
//   * « Aléas / risque »: a percent line with its own category, after the frais généraux.
// No money is computed here: every figure comes from the server (calc.price only, never sent to an AI). Numbers stay LTR (bdi).
import {
  calcCompare,
  calcCostsSet,
  calcRevise,
  calcSave,
  calcVersions,
  calcWhatif,
  calcWhatifVersion,
  CALC_COST_CATEGORIES,
  type CalcDiff,
  type CalcEstimate,
} from '@erp/contract';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { formatLongDate, isolatePercents } from '../../i18n/format';
import { ErrorState, Loading } from '../../views/states/states';
import { bpOf, newLine, qtyShow, signedBpOf, signedPctText } from './logic';
import { CALC_PATH } from './page';
import { cat, money, Refusal, refusalCode, SP, StatusChip, useCalcWrite, WARN } from './ui';

type Category = (typeof CALC_COST_CATEGORIES)[number];
const ARROW = ' → ';
const PCT = ' %';

const signedMoney = (c: number): string => (c > 0 ? cat('+', money(c)) : money(c));
const pctOf = (bp: number | null): string => (bp === null ? '—' : cat((bp / 100).toFixed(1).replace('.', ','), PCT));
const toneOf = (n: number, goodWhenUp: boolean): 'good' | 'bad' | undefined => (n === 0 ? undefined : (n > 0) === goodWhenUp ? 'good' : 'bad');

/** A percent field saved when left (blur or Enter), like every number field of the calculator. */
function PctField({ value, onCommit, label, className }: { value: string; onCommit: (v: string) => void; label: string; className?: string }) {
  const [v, setV] = useState(value);
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    setV(value);
  }
  return (
    <input
      className={`o-field__input ${className ?? ''}`}
      aria-label={label}
      value={v}
      dir="ltr"
      inputMode="decimal"
      autoComplete="off"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== value && onCommit(v)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
    />
  );
}

// ---- « Nouvelle version » with its reason --------------------------------------------------------------------------

/** The button of a frozen calculation: asks why (optional), then makes version + 1 and opens it. */
export function NewVersionForm({ e }: { e: CalcEstimate }) {
  const { t } = useTranslation('calc');
  const client = useApiClient();
  const navigate = useNavigate();
  const write = useCalcWrite();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  // one event id per opening of the form: a double tap never makes two versions
  const event = useRef(crypto.randomUUID());
  const fieldId = useId();
  async function create() {
    const text = reason.trim();
    const r = await write.run(() => client.callOp(calcRevise, { clientEventId: event.current, id: e.id, ...(text ? { reason: text } : {}) }));
    if (r) navigate(`${CALC_PATH}?id=${r.id}`);
  }
  if (!open) {
    return (
      <button
        type="button"
        className="o-btn o-btn--secondary o-calc-version-action"
        onClick={() => {
          event.current = crypto.randomUUID();
          setOpen(true);
        }}
      >
        {t('editor.newVersion')}
      </button>
    );
  }
  return (
    <div className="o-calc-reason">
      <label className="o-field__label" htmlFor={fieldId}>
        {t('editor.reasonLabel')}
      </label>
      <textarea id={fieldId} className="o-field__input" rows={2} maxLength={300} value={reason} onChange={(x) => setReason(x.target.value)} />
      <p className="o-calc-help">{t('editor.reasonHelp')}</p>
      <div className="o-calc-actions">
        <button type="button" className="o-btn o-btn--primary" disabled={write.busy} onClick={() => void create()}>
          {t('editor.createVersion')}
        </button>
        <button type="button" className="o-btn" disabled={write.busy} onClick={() => setOpen(false)}>
          {t('editor.cancel')}
        </button>
      </div>
      <Refusal code={write.refusal} />
    </div>
  );
}

/** The reason this version was made (everyone with calc.use sees it; it is text, not money). */
export function ReasonNote({ e }: { e: CalcEstimate }) {
  const { t } = useTranslation('calc');
  const q = useOp(calcVersions, { id: e.id }, { enabled: e.version > 1 });
  const row = q.data?.find((v) => v.id === e.id);
  if (!row?.reason) return null;
  return (
    <p className="o-calc-note" data-tone="info">
      {t('editor.reasonOf', { reason: row.reason })}
    </p>
  );
}

// ---- reading a diff (compare and « Et si… » share it) ----------------------------------------------------------------

function useCategoryLabel() {
  const { t } = useTranslation('calc');
  return (c: string) => t(`categories.${c}` as 'categories.material');
}

function DiffTotals({ d, labelA, labelB }: { d: CalcDiff; labelA: string; labelB: string }) {
  const { t } = useTranslation('calc');
  const rows: { key: string; a: string; b: string; delta: string; tone?: 'good' | 'bad' | undefined }[] = [
    { key: 'cost', a: money(d.a.costCentimes), b: money(d.b.costCentimes), delta: signedMoney(d.delta.costCentimes), tone: toneOf(d.delta.costCentimes, false) },
    { key: 'price', a: money(d.a.priceCentimes), b: money(d.b.priceCentimes), delta: signedMoney(d.delta.priceCentimes), tone: toneOf(d.delta.priceCentimes, true) },
    { key: 'margin', a: money(d.a.marginCentimes), b: money(d.b.marginCentimes), delta: signedMoney(d.delta.marginCentimes), tone: toneOf(d.delta.marginCentimes, true) },
    {
      key: 'marginPct',
      a: pctOf(d.a.marginBp),
      b: pctOf(d.b.marginBp),
      delta: d.delta.marginBp === null ? '—' : cat(d.delta.marginBp > 0 ? '+' : '', (d.delta.marginBp / 100).toFixed(1).replace('.', ','), SP, t('compare.points')),
      tone: d.delta.marginBp === null ? undefined : toneOf(d.delta.marginBp, true),
    },
    { key: 'markup', a: pctOf(d.a.markupBp), b: pctOf(d.b.markupBp), delta: '' },
  ];
  if (d.a.quoteHtCentimes !== null || d.b.quoteHtCentimes !== null) {
    rows.push({
      key: 'quoteHt',
      a: money(d.a.quoteHtCentimes),
      b: money(d.b.quoteHtCentimes),
      delta: d.a.quoteHtCentimes !== null && d.b.quoteHtCentimes !== null ? signedMoney(d.b.quoteHtCentimes - d.a.quoteHtCentimes) : '',
    });
  }
  return (
    <div className="o-calc-scroll" tabIndex={0}>
      <table className="o-calc-sections o-calc-diff">
        <thead>
          <tr>
            <th scope="col" />
            <th scope="col">{labelA}</th>
            <th scope="col">{labelB}</th>
            <th scope="col">{t('compare.delta')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">{t(`compare.${r.key}` as 'compare.cost')}</th>
              <td data-label={labelA}><bdi dir="ltr">{r.a}</bdi></td>
              <td data-label={labelB}><bdi dir="ltr">{r.b}</bdi></td>
              <td data-label={t('compare.delta')} data-tone={r.tone}><bdi dir="ltr">{r.delta}</bdi></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DiffCategories({ d }: { d: CalcDiff }) {
  const { t } = useTranslation('calc');
  const label = useCategoryLabel();
  if (d.categories.length === 0) return null;
  return (
    <>
      <h4 className="o-calc-h3">{t('compare.categories')}</h4>
      <div className="o-calc-scroll" tabIndex={0}>
        <table className="o-calc-sections o-calc-diff">
          <thead>
            <tr>
              <th scope="col">{t('compare.category')}</th>
              <th scope="col">{t('compare.cost')}</th>
              <th scope="col">{t('compare.delta')} {t('compare.cost')}</th>
              <th scope="col">{t('compare.delta')} {t('compare.price')}</th>
              <th scope="col">{t('compare.delta')} {t('compare.margin')}</th>
            </tr>
          </thead>
          <tbody>
            {d.categories.map((c) => (
              <tr key={c.category}>
                <th scope="row">{label(c.category)}</th>
                <td data-label={t('compare.cost')}><bdi dir="ltr">{cat(money(c.a.costCentimes), ARROW, money(c.b.costCentimes))}</bdi></td>
                <td data-label={cat(t('compare.delta'), SP, t('compare.cost'))} data-tone={toneOf(c.delta.costCentimes, false)}><bdi dir="ltr">{signedMoney(c.delta.costCentimes)}</bdi></td>
                <td data-label={cat(t('compare.delta'), SP, t('compare.price'))} data-tone={toneOf(c.delta.priceCentimes, true)}><bdi dir="ltr">{signedMoney(c.delta.priceCentimes)}</bdi></td>
                <td data-label={cat(t('compare.delta'), SP, t('compare.margin'))} data-tone={toneOf(c.delta.marginCentimes, true)}><bdi dir="ltr">{signedMoney(c.delta.marginCentimes)}</bdi></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {d.sections.some((s) => s.a !== null && s.b !== null) && <p className="o-calc-help">{t('compare.perUnitNote')}</p>}
    </>
  );
}

function DiffSections({ d }: { d: CalcDiff }) {
  const { t } = useTranslation('calc');
  if (d.sections.length === 0) return null;
  return (
    <>
      <h4 className="o-calc-h3">{t('compare.sections')}</h4>
      <div className="o-calc-scroll" tabIndex={0}>
        <table className="o-calc-sections o-calc-diff">
          <thead>
            <tr>
              <th scope="col">{t('compare.section')}</th>
              <th scope="col">{t('compare.statusCol')}</th>
              <th scope="col">{t('compare.cost')}</th>
              <th scope="col">{t('compare.price')}</th>
              <th scope="col">{t('compare.delta')} {t('compare.margin')}</th>
            </tr>
          </thead>
          <tbody>
            {d.sections.map((s, i) => (
              <tr key={`${s.title}-${i}`} data-status={s.status}>
                <th scope="row">
                  {s.title}
                  {s.titleBefore && <span className="o-calc-help">{SP}{t('compare.renamed', { title: s.titleBefore })}</span>}
                </th>
                <td data-label={t('compare.statusCol')}>{t(`compare.status.${s.status}` as 'compare.status.same')}</td>
                <td data-label={t('compare.cost')}><bdi dir="ltr">{cat(s.a ? money(s.a.costCentimes) : '—', ARROW, s.b ? money(s.b.costCentimes) : '—')}</bdi></td>
                <td data-label={t('compare.price')}><bdi dir="ltr">{cat(s.a ? money(s.a.priceCentimes) : '—', ARROW, s.b ? money(s.b.priceCentimes) : '—')}</bdi></td>
                <td data-label={cat(t('compare.delta'), SP, t('compare.margin'))} data-tone={toneOf(s.delta.marginCentimes, true)}><bdi dir="ltr">{signedMoney(s.delta.marginCentimes)}</bdi></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function DiffLines({ d }: { d: CalcDiff }) {
  const { t } = useTranslation('calc');
  const label = useCategoryLabel();
  if (d.lines.length === 0) return null;
  const qty = (x: { qty: string | null } | null) => (x?.qty ? qtyShow(x.qty) : '—');
  return (
    <details className="o-calc-advanced">
      <summary>{t('compare.lines', { shown: d.lines.length, total: d.linesTotal })}</summary>
      <div className="o-calc-scroll" tabIndex={0}>
        <table className="o-calc-sections o-calc-diff">
          <thead>
            <tr>
              <th scope="col">{t('compare.line')}</th>
              <th scope="col">{t('compare.statusCol')}</th>
              <th scope="col">{t('compare.qty')}</th>
              <th scope="col">{t('compare.unitCost')}</th>
              <th scope="col">{t('compare.delta')} {t('compare.cost')}</th>
            </tr>
          </thead>
          <tbody>
            {d.lines.map((l, i) => (
              <tr key={`${l.label}-${i}`}>
                <th scope="row">
                  {l.label}
                  <span className="o-calc-help">{SP}{label(l.category)}{l.perUnit ? cat(' · ', t('compare.perUnit')) : ''}</span>
                </th>
                <td data-label={t('compare.statusCol')}>{t(`compare.status.${l.status}` as 'compare.status.same')}</td>
                <td data-label={t('compare.qty')}><bdi dir="ltr">{l.a?.percentBp != null || l.b?.percentBp != null ? cat(pctOf(l.a?.percentBp ?? null), ARROW, pctOf(l.b?.percentBp ?? null)) : cat(qty(l.a), ARROW, qty(l.b))}</bdi></td>
                <td data-label={t('compare.unitCost')}><bdi dir="ltr">{cat(money(l.a?.unitCostCentimes ?? null), ARROW, money(l.b?.unitCostCentimes ?? null))}</bdi></td>
                <td data-label={cat(t('compare.delta'), SP, t('compare.cost'))} data-tone={toneOf(l.deltaCostCentimes, false)}><bdi dir="ltr">{signedMoney(l.deltaCostCentimes)}</bdi></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Gaps({ d }: { d: CalcDiff }) {
  const { t } = useTranslation('calc');
  const n = Math.max(d.a.costsMissing, d.b.costsMissing);
  if (n === 0) return null;
  return <p className="o-calc-note" data-tone="warning">{cat(WARN, t('compare.gaps', { count: n }))}</p>;
}

// ---- compare two versions -----------------------------------------------------------------------------------------

function CompareView({ a, b }: { a: string; b: string }) {
  const { t, i18n } = useTranslation('calc');
  const lang = i18n.language;
  const q = useOp(calcCompare, { a, b });
  if (q.isPending) return <Loading rows={3} />;
  if (q.isError) return <ErrorState error={q.error} message={t('compare.loadError')} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const same = d.delta.costCentimes === 0 && d.delta.priceCentimes === 0 && d.lines.length === 0 && d.categories.every((c) => c.delta.costCentimes === 0 && c.delta.priceCentimes === 0);
  const name = (s: CalcDiff['a']) => t('home.version', { n: s.version ?? 0 });
  return (
    <div className="o-calc-diffview">
      {d.b.reason && <p className="o-calc-note" data-tone="info">{t('compare.reason', { n: d.b.version ?? 0 })}{SP}<em>{lang === 'ar' ? isolatePercents(d.b.reason) : d.b.reason}</em></p>}
      <DiffTotals d={d} labelA={name(d.a)} labelB={name(d.b)} />
      {same && <p className="o-calc-help">{t('compare.same')}</p>}
      <Gaps d={d} />
      <DiffCategories d={d} />
      <DiffSections d={d} />
      <DiffLines d={d} />
    </div>
  );
}

/** The versions of the job (with the reason of each) and, with calc.price, the side-by-side compare. */
export function VersionsPanel({ e }: { e: CalcEstimate }) {
  const { t, i18n } = useTranslation('calc');
  const q = useOp(calcVersions, { id: e.id });
  const [pick, setPick] = useState<{ a: string; b: string } | null>(null);
  const idA = useId();
  const idB = useId();
  const versions = q.data ?? [];
  if (versions.length < 2) return null;
  // newest first: by default the version before this one against this one (or this one against the next, on the oldest)
  const i = Math.max(0, versions.findIndex((v) => v.id === e.id));
  const older = versions[i + 1];
  const newer = versions[i - 1];
  const dflt = older ? { a: older.id, b: e.id } : { a: e.id, b: (newer ?? versions[0]!).id };
  const sel = pick ?? dflt;
  const lang = i18n.language === 'ar' ? 'ar' : 'fr';
  const label = (v: (typeof versions)[number]) => cat(t('home.version', { n: v.version }), ' · ', t(`status.${v.status}` as 'status.draft'));
  return (
    <section className="o-calc-panel" aria-labelledby="calc-versions">
      <h2 id="calc-versions" className="o-calc-h2">{t('versions.title')}</h2>
      <ul className="o-calc-versions">
        {versions.map((v) => (
          <li key={v.id} data-current={v.id === e.id || undefined}>
            <div className="o-calc-versions__head">
              <strong>{t('home.version', { n: v.version })}</strong>
              <StatusChip status={v.status} />
              <span className="o-calc-help">{formatLongDate(new Date(v.createdAt), lang)}</span>
              {v.quoteNumber && v.quoteHtCentimes !== null && <span className="o-calc-help">{t('versions.quote', { number: v.quoteNumber })}</span>}
              {v.priceCentimes !== null && <bdi dir="ltr">{money(v.quoteHtCentimes ?? v.priceCentimes)}</bdi>}
              {v.id !== e.id && <Link to={`${CALC_PATH}?id=${v.id}`} className="o-btn o-btn--link">{t('versions.open')}</Link>}
            </div>
            <p className={v.reason ? 'o-calc-versions__reason' : 'o-calc-muted'}>{v.reason ? (lang === 'ar' ? isolatePercents(v.reason) : v.reason) : t('versions.noReason')}</p>
          </li>
        ))}
      </ul>
      {e.canPrice && (
        <>
          <h3 className="o-calc-h3">{t('compare.title')}</h3>
          <div className="o-calc-compare-pick">
            <label className="o-field__label" htmlFor={idA}>{t('compare.a')}</label>
            <select id={idA} className="o-field__input" value={sel.a} onChange={(x) => setPick({ ...sel, a: x.target.value })}>
              {versions.map((v) => <option key={v.id} value={v.id}>{label(v)}</option>)}
            </select>
            <label className="o-field__label" htmlFor={idB}>{t('compare.b')}</label>
            <select id={idB} className="o-field__input" value={sel.b} onChange={(x) => setPick({ ...sel, b: x.target.value })}>
              {versions.map((v) => <option key={v.id} value={v.id}>{label(v)}</option>)}
            </select>
          </div>
          <CompareView a={sel.a} b={sel.b} />
        </>
      )}
    </section>
  );
}

// ---- « Et si… » ----------------------------------------------------------------------------------------------------

const ORDER: readonly Category[] = CALC_COST_CATEGORIES;
const QUICK = [-10, -5, 5, 10] as const;

export function WhatIfPanel({ e }: { e: CalcEstimate }) {
  const { t } = useTranslation('calc');
  const client = useApiClient();
  const navigate = useNavigate();
  const write = useCalcWrite();
  const label = useCategoryLabel();
  // what was typed, per category ("+10"), applied when the field is left or Enter is pressed
  const [typed, setTyped] = useState<Partial<Record<Category, string>>>({});
  const [bad, setBad] = useState<Category | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const event = useRef(crypto.randomUUID());
  const present = ORDER.filter((c) => e.lines.some((l) => l.costCategory === c && l.costCentimes !== null));
  const changes = present.flatMap((c) => {
    const bp = signedBpOf(typed[c] ?? '');
    return bp === null || bp === 0 ? [] : [{ category: c, pctBp: bp }];
  });
  const key = JSON.stringify(changes);
  const q = useOp(calcWhatif, { id: e.id, changes }, { enabled: changes.length > 0, keepPrevious: true, retry: false });
  const suggestion = t('whatif.suggestReason', { list: changes.map((c) => cat(label(c.category), SP, signedPctText(c.pctBp), PCT)).join(', ') });
  const set = (c: Category, v: string) => {
    setTyped((o) => ({ ...o, [c]: v }));
    setBad(v.trim() !== '' && signedBpOf(v) === null ? c : null);
    event.current = crypto.randomUUID();
  };
  async function create() {
    const text = (reason ?? suggestion).trim();
    const r = await write.run(() => client.callOp(calcWhatifVersion, { clientEventId: event.current, id: e.id, changes, ...(text ? { reason: text } : {}) }));
    if (r) navigate(`${CALC_PATH}?id=${r.id}`);
  }
  if (present.length === 0) {
    return (
      <section className="o-calc-panel" aria-labelledby="calc-whatif">
        <h2 id="calc-whatif" className="o-calc-h2">{t('whatif.title')}</h2>
        <p className="o-calc-help">{t('whatif.noCosts')}</p>
      </section>
    );
  }
  return (
    <section className="o-calc-panel" aria-labelledby="calc-whatif">
      <h2 id="calc-whatif" className="o-calc-h2">{t('whatif.title')}</h2>
      <ul className="o-calc-whatif">
        {present.map((c) => (
          <li key={c}>
            <span className="o-calc-whatif__name">{label(c)}</span>
            <span className="o-calc-whatif__field">
              <PctField value={typed[c] ?? ''} label={t('whatif.pctOf', { category: label(c) })} onCommit={(v) => set(c, v)} className="o-calc-whatif__input" />
              <span className="o-calc-unit">{PCT}</span>
            </span>
            <span className="o-calc-chips">
              {QUICK.map((n) => (
                <button key={n} type="button" className="o-btn" aria-pressed={signedBpOf(typed[c] ?? '') === n * 100} onClick={() => set(c, signedPctText(n * 100))}>
                  <bdi dir="ltr">{cat(n > 0 ? '+' : '', n, PCT)}</bdi>
                </button>
              ))}
            </span>
          </li>
        ))}
      </ul>
      {bad && <p className="o-calc-note" data-tone="danger">{t('whatif.bad')}</p>}
      {changes.length > 0 && (
        <>
          {q.isError && <ErrorState error={q.error} message={t(refusalCode(q.error) === 'invalid_event' ? 'errors.whatif_no_cost' : 'whatif.failed')} onRetry={() => void q.refetch()} />}
          {q.data && (
            <div className="o-calc-diffview" data-stale={q.isPlaceholderData || undefined} key={key}>
              <DiffTotals d={q.data} labelA={t('compare.current')} labelB={t('compare.withChanges')} />
              <Gaps d={q.data} />
              <DiffCategories d={q.data} />
              <p className="o-calc-help">{t('whatif.notSaved')}</p>
            </div>
          )}
          {q.isPending && q.fetchStatus !== 'idle' && <Loading rows={2} />}
          <label className="o-field__label">
            {t('whatif.reasonLabel')}
            <input className="o-field__input" maxLength={300} value={reason ?? suggestion} onChange={(x) => setReason(x.target.value)} />
          </label>
          <div className="o-calc-actions">
            <button type="button" className="o-btn o-btn--primary" disabled={write.busy || !q.data} onClick={() => void create()}>
              {t('whatif.createVersion')}
            </button>
            <button
              type="button"
              className="o-btn"
              onClick={() => {
                setTyped({});
                setBad(null);
                setReason(null);
              }}
            >
              {t('whatif.reset')}
            </button>
          </div>
          {/* a change that touches no cost line is refused (invalid_event): said as such */}
          <Refusal code={write.refusal === 'invalid_event' ? 'whatif_no_cost' : write.refusal} />
        </>
      )}
    </section>
  );
}

// ---- « Aléas / risque » ----------------------------------------------------------------------------------------------

/** A percent line with its own category, put at the end of the last section so it counts everything before it. */
export function RiskPanel({ e }: { e: CalcEstimate }) {
  const { t } = useTranslation('calc');
  const client = useApiClient();
  const write = useCalcWrite();
  const [rate, setRate] = useState('');
  const [reason, setReason] = useState('');
  const [bad, setBad] = useState(false);
  const risk = e.lines.filter((l) => l.costCategory === 'risk' && l.kind === 'percent');
  const rateText = (bp: number | null) => (bp === null ? '' : String(bp / 100).replace('.', ','));

  async function add() {
    const bp = bpOf(rate);
    if (bp === null) return setBad(true);
    setBad(false);
    const sections = [...e.sections].sort((a, b) => a.position - b.position);
    const target = sections.filter((s) => s.mode === 'lines').at(-1);
    const sectionId = target?.id ?? crypto.randomUUID();
    const text = reason.trim();
    const base = t('risk.label');
    const line = { ...newLine(e, sectionId, 'percent', text ? `${base} — ${text}`.slice(0, 300) : base, crypto.randomUUID()), costCategory: 'risk' as const };
    await write.run(async () => {
      const r = await client.callOp(calcSave, {
        id: e.id,
        revision: e.revision,
        patch: {
          ...(target ? {} : { sections: { upsert: [{ id: sectionId, groupId: null, position: (sections.at(-1)?.position ?? 0) + 1, title: t('risk.sectionTitle'), mode: 'lines' as const, priceNo: null, unit: null, qty: null }], remove: [] } }),
          lines: { upsert: [line], remove: [] },
        },
      });
      await client.callOp(calcCostsSet, { id: e.id, revision: r.revision, lines: [{ lineId: line.id, percentBp: bp }] });
    });
    setRate('');
    setReason('');
  }
  const change = (lineId: string, v: string) => {
    const bp = bpOf(v);
    if (bp === null) return setBad(true);
    setBad(false);
    void write.run(() => client.callOp(calcCostsSet, { id: e.id, revision: e.revision, lines: [{ lineId, percentBp: bp }] }));
  };
  return (
    <section className="o-calc-panel" aria-labelledby="calc-risk">
      <h2 id="calc-risk" className="o-calc-h2">{t('risk.title')}</h2>
      {risk.map((l) => (
        <label key={l.id} className="o-field__label">
          {l.label}
          <span className="o-calc-whatif__field">
            <PctField value={rateText(l.percentBp)} label={l.label} onCommit={(v) => !e.frozen && change(l.id, v)} />
            <span className="o-calc-unit">{PCT}</span>
          </span>
        </label>
      ))}
      {!e.frozen && risk.length === 0 && (
        <div className="o-calc-risk-form">
          <label className="o-field__label">
            {t('risk.rate')}
            <input className="o-field__input" dir="ltr" inputMode="decimal" autoComplete="off" value={rate} onChange={(x) => setRate(x.target.value)} />
          </label>
          <label className="o-field__label">
            {t('risk.reason')}
            <input className="o-field__input" maxLength={200} value={reason} onChange={(x) => setReason(x.target.value)} />
          </label>
          <button type="button" className="o-btn" disabled={write.busy || rate.trim() === ''} onClick={() => void add()}>
            {t('risk.add')}
          </button>
        </div>
      )}
      {bad && <p className="o-calc-note" data-tone="danger">{t('risk.bad')}</p>}
      <Refusal code={write.refusal} />
    </section>
  );
}

/** What sits under the result: the aléas line, « Et si… », the versions and their compare (calc.price only). */
export function ResultTools({ e }: { e: CalcEstimate }) {
  if (!e.canPrice) return null;
  return (
    <>
      <RiskPanel e={e} />
      <WhatIfPanel e={e} />
      <VersionsPanel e={e} />
    </>
  );
}
