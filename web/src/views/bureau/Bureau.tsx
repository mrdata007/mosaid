import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { formatMoney } from '../../i18n/format';
import { Money } from '../../i18n/Money';
import { useLabel } from '../../shell/context';
import type { ColumnDef } from '../list/types';
import { showStubs } from '../replica';
import './bureau.css';

// Only the standard customer record and list engines opt in. Accounting is scoped to
// commercial documents, so ledger, closing and tax views keep their own presentation.
const modules = new Set(['ventes', 'achats', 'contacts', 'crm', 'documents', 'chantiers', 'projet', 'projets', 'marches', 'fabrication']);

export function bureauView(app: string, key: string) {
  if (showStubs()) return false;
  if (app === 'comptabilite') {
    // Opt in the commercial journals by key. Never include reports, configuration or taxes.
    return /^(ventes|achats|contacts)\./.test(key)
      || /^compta\.(invoices|credit_notes|bills|paiements|remises|portefeuille|fournisseurs)\./.test(key);
  }
  return modules.has(app);
}

type Sums = { htCentimes: number | null; ttcCentimes: number | null; openCentimes?: number | null };

export function ListSummary({ count, totals, allowed, only }: {
  count: number;
  totals: Sums;
  allowed: readonly Pick<ColumnDef<unknown>, 'groupSum' | 'groupSumLabelKey'>[];
  only?: 'confirmed' | 'posted';
}) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const sums = (['htCentimes', 'ttcCentimes', 'openCentimes'] as const).flatMap(key => {
    const column = allowed.find(c => c.groupSum === key);
    const amount = totals[key];
    if (!column || typeof amount !== 'number') return [];
    return [{ key, amount, name: column.groupSumLabelKey ? label(column.groupSumLabelKey) : t(`bureau.${key}`) }];
  });
  if (sums.length === 0) return null;
  return <section className="o-bureau-summary" aria-label={t('bureau.summary')}>
    {only && <span>{t(only === 'confirmed' ? 'list.totalConfirmed' : 'list.totalPosted')}</span>}
    <dl>
      <div><dt>{t('bureau.count')}</dt><dd>{count}</dd></div>
      {sums.map(({ key, amount, name }) => <div key={key}><dt>{name}</dt>
        <dd><Money centimes={amount} /></dd>
      </div>)}
    </dl>
  </section>;
}

/** `pending`: no amount yet, a line must be fixed first (« à corriger », muted): the totals area keeps its place. */
export type AmountRow = { name: string; centimes: number; big?: boolean; due?: boolean; pending?: boolean };

export function RecordTotals({ rows, card, editor }: { rows: AmountRow[]; card: boolean; editor?: boolean }) {
  const { t } = useTranslation('views');
  const [expanded, setExpanded] = useState(false);
  const compact = editor && rows.length > 1 && rows.filter(r => r.big).length === 1;
  const list = <dl className="o-totals">
    {rows.map((x, i) => <div key={i} className="o-totals__row" data-big={x.big || undefined} data-due={x.due || undefined} data-pending={x.pending || undefined}>
      <dt>{x.name}</dt>
      <dd style={card && x.big ? { ['--bureau-chars' as string]: (x.pending ? t('bureau.toFix') : formatMoney(x.centimes)).length } : undefined}>
        {x.pending ? t('bureau.toFix') : <Money centimes={x.centimes} />}
      </dd>
    </div>)}
  </dl>;
  if (!card) return list;
  return <aside className="o-bureau-totals" aria-label={t('bureau.summary')} data-compact={compact || undefined} data-expanded={expanded || undefined}>
    {compact && <button type="button" aria-expanded={expanded} aria-label={t('bureau.summary')}
      className="o-bureau-expand" onClick={() => setExpanded(!expanded)}>
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="m6 15 6-6 6 6" /></svg>
    </button>}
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
