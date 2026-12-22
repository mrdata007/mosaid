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

type Sums = { htCentimes: number | null; ttcCentimes: number | null; openCentimes?: number | null; openingCentimes?: number };
type SumKey = 'htCentimes' | 'ttcCentimes' | 'openingCentimes' | 'openCentimes';

/**
 * The figures of the bar, side by side. invoices.list / bills.list put the imported opening balances (one amount, no
 * HT / VAT split) inside ttcCentimes but not in htCentimes: shown as is, "Total HT 149,00" sat next to "Total TTC
 * 311 203,80" over two different sets. When the server gives openingCentimes, the TTC shown is the invoices' own
 * (ttc - openings, the same documents as the HT; none when there is no HT) and the openings come as their own figure,
 * so TTC + openings = the Total column. Display only: the server's sums are not changed.
 */
export function summaryFigures(totals: Sums): { key: SumKey; amount: number | null | undefined }[] {
  const opening = typeof totals.openingCentimes === 'number' && totals.openingCentimes !== 0 ? totals.openingCentimes : null;
  const ttc = opening === null || typeof totals.ttcCentimes !== 'number' ? totals.ttcCentimes
    : totals.htCentimes === null ? null : totals.ttcCentimes - opening;
  return [
    { key: 'htCentimes', amount: totals.htCentimes },
    { key: 'ttcCentimes', amount: ttc },
    { key: 'openingCentimes', amount: opening },
    { key: 'openCentimes', amount: totals.openCentimes },
  ];
}

export function ListSummary({ count, totals, allowed, only, collapseNet }: {
  collapseNet?: boolean;
  count: ReactNode;
  totals: Sums;
  allowed: readonly Pick<ColumnDef<unknown>, 'groupSum' | 'groupSumLabelKey'>[];
  only?: 'confirmed' | 'posted';
}) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const [expanded, setExpanded] = useState(false);
  const sums = summaryFigures(totals).flatMap(({ key, amount }) => {
    // the openings are part of the Total column: shown when that column is
    const column = allowed.find(c => c.groupSum === (key === 'openingCentimes' ? 'ttcCentimes' : key));
    if (!column || typeof amount !== 'number') return [];
    const name = key === 'openingCentimes' ? t('bureau.openingCentimes') : column.groupSumLabelKey ? label(column.groupSumLabelKey) : t(`bureau.${key}`);
    return [{ key, amount, name }];
  });
  if (sums.length === 0) return null;
  // A-30: HT folds behind a small toggle inside the TTC cell; with no TTC to hold it, HT just shows.
  const foldNet = !!collapseNet && sums.some(r => r.key === 'htCentimes') && sums.some(r => r.key === 'ttcCentimes');
  return <section className="o-bureau-summary" aria-label={t('bureau.summary')}>
    {only && <span>{t(only === 'confirmed' ? 'list.totalConfirmed' : 'list.totalPosted')}</span>}
    <dl>
      <div><dt>{only === 'confirmed' ? t('confirmedCount') : t('bureau.count')}</dt><dd>{count}</dd></div>
      {sums.filter(r => !foldNet || expanded || r.key !== 'htCentimes').map(({ key, amount, name }) => <div key={key} data-sum={key} data-toggle={(foldNet && key === 'ttcCentimes') || undefined}><dt>{name}</dt>
        <dd><Money centimes={amount} /></dd>
        {foldNet && key === 'ttcCentimes' && <dd className="o-bureau-summary__net"><button type="button" className="o-btn o-btn--secondary" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{t('bureau.htCentimes')}</button></dd>}
      </div>)}
    </dl>
  </section>;
}

/** `pending`: no amount yet, a line must be fixed first (« à corriger », muted): the totals area keeps its place. */
/** `keep`: a document number inside `name` drawn whole (never cut at its hyphens); `deduction`: a deposit taken off. */
/** `wide`: a line taken off after the total (a credit note, its payment): on a phone the row takes the whole width. */
export type AmountRow = { name: string; centimes: number; big?: boolean; due?: boolean; pending?: boolean; keep?: string; deduction?: boolean; wide?: boolean };

/** The label, its `keep` part in an unbreakable span (the words around it still wrap; the language's word order kept). */
function RowName({ name, keep }: { name: string; keep?: string }) {
  const at = keep ? name.indexOf(keep) : -1;
  if (!keep || at < 0) return <>{name}</>;
  return <>{name.slice(0, at)}<span className="o-totals__keep">{keep}</span>{name.slice(at + keep.length)}</>;
}

export function RecordTotals({ rows, card, editor }: { rows: AmountRow[]; card: boolean; editor?: boolean }) {
  const { t } = useTranslation('views');
  const [expanded, setExpanded] = useState(false);
  const compact = editor && rows.length > 1 && rows.filter(r => r.big).length === 1;
  // B03: something is still to pay: the folded phone bar shows that row in place of the document's total (bureau.css)
  const owed = rows.some(r => r.due && r.centimes > 0);
  const list = <dl className="o-totals">
    {rows.map((x, i) => <div key={i} className="o-totals__row" data-big={x.big || undefined} data-due={x.due || undefined} data-pending={x.pending || undefined} data-deduction={x.deduction || undefined} data-wide={x.wide || undefined}>
      <dt><RowName name={x.name} keep={x.keep} /></dt>
      <dd style={card && x.big ? { ['--bureau-chars' as string]: (x.pending ? t('bureau.toFix') : formatMoney(x.centimes)).length } : undefined}>
        {x.pending ? t('bureau.toFix') : <Money centimes={x.centimes} />}
      </dd>
    </div>)}
  </dl>;
  if (!card) return list;
  return <aside className="o-bureau-totals" aria-label={t('bureau.summary')} data-compact={compact || undefined} data-owed={owed || undefined} data-expanded={expanded || undefined}>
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
