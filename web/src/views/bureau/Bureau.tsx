import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Money } from '../../i18n/Money';
import type { GroupSum } from '../list/types';
import { showStubs } from '../replica';
import './bureau.css';

// Only the standard customer record and list engines opt in. Accounting is scoped to
// commercial documents, so ledger, closing and tax views keep their own presentation.
const modules = new Set(['ventes', 'achats', 'contacts', 'crm', 'documents', 'chantiers', 'projet', 'projets', 'marches', 'fabrication']);

export function bureauView(app: string, key: string) {
  if (showStubs()) return false;
  if (app === 'comptabilite') return /^(ventes|achats|contacts)\./.test(key);
  return modules.has(app);
}

/** Decorative linework, separate from the labelled figures and never a chart. */
export function BureauMark() {
  return <svg aria-hidden="true" className="o-bureau-mark" viewBox="0 0 240 120" fill="none">
    {Array.from({ length: 16 }, (_, i) => <path key={i} stroke="currentColor" strokeWidth="1.2"
      transform={`translate(${i * 5} ${i * -1.8})`}
      d="M0 144V99a44 44 0 0 1 88 0v20-47a34 34 0 0 1 68 0v61" />)}
  </svg>;
}

type Sums = { htCentimes: number | null; ttcCentimes: number | null; openCentimes?: number | null };

export function ListSummary({ count, totals, allowed, only }: {
  count: number;
  totals: Sums;
  allowed: readonly { groupSum?: GroupSum }[];
  only?: 'confirmed' | 'posted';
}) {
  const { t } = useTranslation('views');
  const keys = (['htCentimes', 'ttcCentimes', 'openCentimes'] as const).filter(k =>
    typeof totals[k] === 'number' && allowed.some(c => c.groupSum === k));
  if (keys.length === 0) return null;
  return <section className="o-bureau-summary" aria-label={t('bureau.summary')}>
    {only && <span>{t(only === 'confirmed' ? 'list.totalConfirmed' : 'list.totalPosted')}</span>}
    <dl>
      <div><BureauMark /><dt>{t('bureau.count')}</dt><dd>{count}</dd></div>
      {keys.map(key => <div key={key}><dt>{t(('bureau.' + key) as 'bureau.htCentimes')}</dt>
        <dd><Money centimes={totals[key]!} /></dd>
      </div>)}
    </dl>
  </section>;
}

export type AmountRow = { name: string; centimes: number; big?: boolean; due?: boolean };

export function RecordTotals({ rows, card, editor }: { rows: AmountRow[]; card: boolean; editor?: boolean }) {
  const { t } = useTranslation('views');
  const [expanded, setExpanded] = useState(false);
  const compact = editor && rows.length > 1 && rows.filter(r => r.big).length === 1;
  const list = <dl className="o-totals">
    {rows.map((x, i) => <div key={i} className="o-totals__row" data-big={x.big || undefined} data-due={x.due || undefined}>
      <dt>{x.name}</dt><dd><Money centimes={x.centimes} /></dd>
    </div>)}
  </dl>;
  if (!card) return list;
  return <aside className="o-bureau-totals" aria-label={t('bureau.summary')} data-compact={compact || undefined} data-expanded={expanded || undefined}>
    {compact && <button type="button" aria-expanded={expanded} aria-label={t('bureau.summary')}
      className="o-bureau-expand" onClick={() => setExpanded(!expanded)}>
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="m6 15 6-6 6 6" /></svg>
    </button>}
    <BureauMark />
    <h2>
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
        <path d="M5 3h10l4 4v14H5zM14 3v5h5M8 12h8m-8 4h6" />
      </svg>
      {t('bureau.summary')}
    </h2>
    {list}
  </aside>;
}

export function DocumentFrame({ children, rows }: { children: ReactNode; rows: AmountRow[] | null }) {
  if (!rows) return <>{children}</>;
  // Do not reparent the editor when a price becomes parseable during a keystroke.
  return <div className={rows.length ? 'o-bureau-document' : undefined}>
    {children}
    {rows.length > 0 && <RecordTotals rows={rows} card editor />}
  </div>;
}
