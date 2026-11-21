// Comptabilité › Analyse: Balance générale, Grand livre, Bilan, Compte de produits et charges (ledger.trial_balance,
// ledger.account_lines, ledger.balance_sheet, ledger.cpc; ledger.view). Read only, with date pickers and an export to
// CSV (amounts as plain decimals in dirhams, header "DH"). Every figure is the database's, shown as it comes: the web
// adds nothing up. There is no "as of the year end" choice for a closed year: the reports are used as they are (the
// bilan takes any day, the balance and the grand livre any period).
import { ledgerAccountLines, ledgerAccounts, ledgerBalanceSheet, ledgerCpc, ledgerSettings, ledgerTrialBalance, type OpOutput } from '@erp/contract';
import { useId, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { useLabel } from '../../shell/context';
import { DateInput } from '../../views/form/DateInput';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { amt, cat, exportCsv, fiscalYearStart, LedgerPage, QueryBody, Field, lk } from './ledger.shared';
import { todayIso } from './money';
import './ledger.css';
import '../../views/form/form.css';
import '../../views/list/list.css';
import './portfolio.css';

type Line = OpOutput<typeof ledgerBalanceSheet>[number];

/** The period the reports open on: the company's fiscal year so far. */
function usePeriod(): { from: string | null; to: string; setFrom: (v: string | null) => void; setTo: (v: string | null) => void; ready: boolean } {
  const settings = useOp(ledgerSettings, {});
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const today = todayIso();
  return {
    from: from ?? (settings.data ? fiscalYearStart(today, settings.data.fiscalStartMonth) : null),
    to: to ?? today,
    setFrom,
    setTo,
    ready: !settings.isPending,
  };
}

function Dates({ from, to, setFrom, setTo }: { from?: string | null; to: string; setFrom?: (v: string | null) => void; setTo: (v: string | null) => void }) {
  const ids = useId();
  return (
    <div className="o-pf-bar">
      {setFrom && (
        <Field id={`${ids}-f`} labelKey={lk('from')}>
          <DateInput id={`${ids}-f`} value={from ?? null} onChange={setFrom} invalid={false} />
        </Field>
      )}
      <Field id={`${ids}-t`} labelKey={lk(setFrom ? 'to' : 'asOf')}>
        <DateInput id={`${ids}-t`} value={to} onChange={setTo} invalid={false} />
      </Field>
    </div>
  );
}

function ExportButton({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
  const label = useLabel();
  return (
    <button type="button" className="o-btn o-btn--secondary" disabled={disabled} onClick={onClick}>
      {label(lk('exportCsv'))}
    </button>
  );
}

// ---- Balance générale ---------------------------------------------------------------------------------

const BALANCE_COLUMNS = ['openingDebit', 'openingCredit', 'periodDebit', 'periodCredit', 'closingDebit', 'closingCredit'] as const;

/** The grand livre of an account over a period (the balance's link). */
export const ledgerLink = (code: string, from: string, to: string) => `/a/comptabilite/grand-livre?c=${encodeURIComponent(code)}&from=${from}&to=${to}`;

export function BalanceGenerale() {
  const label = useLabel();
  const p = usePeriod();
  const [level, setLevel] = useState<number | null>(null);
  const ids = useId();
  const q = useOp(ledgerTrialBalance, { from: p.from ?? '2000-01-01', to: p.to, level }, { enabled: p.ready && p.from !== null, keepPrevious: true });
  const rows = q.data ?? [];
  return (
    <LedgerPage
      note={lk('balance.note')}
      buttons={
        <ExportButton
          disabled={rows.length === 0 || q.isFetching}
          onClick={() =>
            exportCsv(
              `balance-generale-${p.to}.csv`,
              [label(lk('balance.account')), label(lk('chart.name')), ...BALANCE_COLUMNS.map((c) => `${label(lk(`balance.${c}`))} (DH)`)],
              rows.map((r) => [r.accountCode, r.accountName, ...BALANCE_COLUMNS.map((c) => amt(r[c]))]),
            )
          }
        />
      }
    >
      <div className="o-pf-bar">
        <Dates {...p} />
        <Field id={`${ids}-l`} labelKey={lk('balance.level')}>
          <select id={`${ids}-l`} className="o-field__input" value={level ?? ''} onChange={(e) => setLevel(e.target.value === '' ? null : Number(e.target.value))}>
            <option value="">{label(lk('balance.allLevels'))}</option>
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <QueryBody q={p.ready ? q : { ...q, isPending: true }} empty={label(lk('balance.empty'))}>
        <div className="o-pf-scroll">
          <table className="o-list o-pf-table o-lg-balance" aria-label={label(lk('balance.title'))}>
            <thead>
              <tr>
                <th>{label(lk('balance.account'))}</th>
                {BALANCE_COLUMNS.map((c) => (
                  <th key={c} className="o-pf-col-money" data-num>
                    {label(lk(`balance.${c}`))}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.accountCode}>
                  <td>
                    <Link className="o-link" dir="ltr" to={ledgerLink(r.accountCode, p.from ?? '', p.to)}>
                      {r.accountCode}
                    </Link>
                    {cat(' ', r.accountName)}
                  </td>
                  {BALANCE_COLUMNS.map((c) => (
                    <td key={c} data-num>
                      {r[c] !== 0 && <Money centimes={r[c]} />}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </QueryBody>
    </LedgerPage>
  );
}

// ---- Grand livre --------------------------------------------------------------------------------------

const GL_PAGE = 100;

function LedgerRows({ accountId, from, to, after, last, onMore }: { accountId: string; from: string; to: string; after: string | null; last: boolean; onMore: (c: string) => void }) {
  const label = useLabel();
  const q = useOp(ledgerAccountLines, { accountId, from, to, after, limit: GL_PAGE });
  if (q.isPending)
    return (
      <tr>
        <td colSpan={6}>
          <Loading rows={2} />
        </td>
      </tr>
    );
  if (q.isError)
    return (
      <tr>
        <td colSpan={6}>
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        </td>
      </tr>
    );
  return (
    <>
      {q.data.map((r) => (
        <tr key={r.lineId}>
          <td>{formatDateValue(r.entryDate)}</td>
          <td dir="ltr">
            {r.journal}
            {r.number !== null ? ` ${r.number}` : ''}
          </td>
          <td>{r.label}</td>
          <td data-num>{r.debitCentimes !== 0 && <Money centimes={r.debitCentimes} />}</td>
          <td data-num>{r.creditCentimes !== 0 && <Money centimes={r.creditCentimes} />}</td>
          <td data-num data-strong>
            <Money centimes={r.runningCentimes} />
          </td>
        </tr>
      ))}
      {last && q.data.length === GL_PAGE && (
        <tr>
          <td colSpan={6}>
            <button type="button" className="o-btn o-btn--secondary" onClick={() => onMore(q.data.at(-1)!.cursor)}>
              {label(lk('entries.more'))}
            </button>
          </td>
        </tr>
      )}
    </>
  );
}

export function GrandLivre() {
  const label = useLabel();
  const ids = useId();
  const [params, setParams] = useSearchParams();
  const settings = useOp(ledgerSettings, {});
  const accounts = useOp(ledgerAccounts, {});
  const today = todayIso();
  const code = params.get('c') ?? '';
  const from = params.get('from') ?? (settings.data ? fiscalYearStart(today, settings.data.fiscalStartMonth) : '');
  const to = params.get('to') ?? today;
  const [typed, setTyped] = useState<string | null>(null);
  const [afters, setAfters] = useState<(string | null)[]>([null]);
  const byCode = useMemo(() => new Map((accounts.data ?? []).map((a) => [a.code, a])), [accounts.data]);
  const account = byCode.get(code) ?? null;
  const set = (patch: Record<string, string>) => {
    setParams((old) => {
      const n = new URLSearchParams(old);
      for (const [key, v] of Object.entries(patch)) n.set(key, v);
      return n;
    });
    setAfters([null]);
  };
  const unknown = typed !== null && typed !== '' && !byCode.get(typed);
  return (
    <LedgerPage note={lk('lines.note')}>
      <div className="o-pf-bar">
        <Field id={`${ids}-a`} labelKey={lk('lines.account')}>
          <input
            id={`${ids}-a`}
            className="o-field__input"
            list={`${ids}-list`}
            dir="ltr"
            aria-invalid={unknown || undefined}
            value={typed ?? code}
            onChange={(e) => {
              const v = e.target.value.trim();
              setTyped(v);
              if (byCode.get(v)) {
                setTyped(null);
                set({ c: v });
              }
            }}
          />
          <datalist id={`${ids}-list`}>
            {(accounts.data ?? [])
              .filter((a) => !a.isGroup)
              .map((a) => (
                <option key={a.id} value={a.code}>
                  {a.name}
                </option>
              ))}
          </datalist>
        </Field>
        <Field id={`${ids}-f`} labelKey={lk('from')}>
          <DateInput id={`${ids}-f`} value={from || null} onChange={(v) => v && set({ from: v })} invalid={false} />
        </Field>
        <Field id={`${ids}-t`} labelKey={lk('to')}>
          <DateInput id={`${ids}-t`} value={to} onChange={(v) => v && set({ to: v })} invalid={false} />
        </Field>
        {unknown && (
          <p className="o-money__refusal" role="alert">
            {label(lk('lines.unknown'))}
          </p>
        )}
      </div>
      {accounts.isError && <ErrorState error={accounts.error} onRetry={() => void accounts.refetch()} />}
      {!account && !accounts.isError && <Empty help={label(lk(code ? 'lines.unknown' : 'lines.pick'))} />}
      {account && from && (
        <>
          <h2 className="o-pf-band__title" dir="auto">
            {account.code} {account.name}
          </h2>
          <div className="o-pf-scroll">
            <table className="o-list o-pf-table" aria-label={label(lk('lines.title'))}>
              <thead>
                <tr>
                  <th className="o-pf-col-date">{label(lk('entries.date'))}</th>
                  <th>{label(lk('entries.number'))}</th>
                  <th>{label(lk('entries.label'))}</th>
                  <th className="o-pf-col-money" data-num>
                    {label(lk('entries.debit'))}
                  </th>
                  <th className="o-pf-col-money" data-num>
                    {label(lk('entries.credit'))}
                  </th>
                  <th className="o-pf-col-money" data-num>
                    {label(lk('lines.running'))}
                  </th>
                </tr>
              </thead>
              <tbody>
                {afters.map((after, i) => (
                  <LedgerRows key={`${account.id}-${from}-${to}-${after}`} accountId={account.id} from={from} to={to} after={after} last={i === afters.length - 1} onMore={(c) => setAfters((a) => [...a, c])} />
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </LedgerPage>
  );
}

// ---- Bilan and CPC --------------------------------------------------------------------------------------

/** A section's name from the catalogue; a section the catalogue does not know shows as the database sent it. */
function sectionName(label: (k: LabelKey) => string, section: string): string {
  return i18n.exists(`ledger.sections.${section}`, { ns: 'compta' }) ? label(lk(`sections.${section}`)) : section;
}

function ReportTable({ lines, titleKey }: { lines: Line[]; titleKey: string }) {
  const label = useLabel();
  const sorted = [...lines].sort((a, b) => a.ord - b.ord);
  return (
    <div className="o-pf-scroll">
      <table className="o-list o-pf-table o-lg-report" aria-label={label(lk(titleKey))}>
        <tbody>
          {sorted.map((l, i) => (
            <FragmentRow key={`${l.section}-${l.ord}`} line={l} first={i === 0 || sorted[i - 1]!.section !== l.section} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FragmentRow({ line, first }: { line: Line; first: boolean }) {
  const label = useLabel();
  return (
    <>
      {first && (
        <tr className="o-lg-section">
          <th colSpan={2} scope="colgroup">
            {sectionName(label, line.section)}
          </th>
        </tr>
      )}
      <tr data-kind={line.kind} data-strong={line.kind !== 'line' || undefined}>
        <td>{line.label}</td>
        <td data-num className="o-pf-col-money">
          <Money centimes={line.amountCentimes} />
        </td>
      </tr>
    </>
  );
}

function csvOf(label: (k: LabelKey) => string, file: string, lines: Line[]) {
  exportCsv(
    file,
    [label(lk('report.section')), label(lk('report.line')), `${label(lk('report.amount'))} (DH)`],
    [...lines].sort((a, b) => a.ord - b.ord).map((l) => [sectionName(label, l.section), l.label, amt(l.amountCentimes)]),
  );
}

export function Bilan() {
  const label = useLabel();
  const [asOf, setAsOf] = useState<string | null>(null);
  const day = asOf ?? todayIso();
  const q = useOp(ledgerBalanceSheet, { asOf: day }, { keepPrevious: true });
  return (
    <LedgerPage note={lk('bilan.note')} buttons={<ExportButton disabled={!q.data?.length || q.isFetching} onClick={() => csvOf(label, `bilan-${day}.csv`, q.data ?? [])} />}>
      <Dates to={day} setTo={setAsOf} />
      <QueryBody q={q} empty={label(lk('report.empty'))}>
        <ReportTable lines={q.data ?? []} titleKey="bilan.title" />
      </QueryBody>
    </LedgerPage>
  );
}

export function CompteResultat() {
  const label = useLabel();
  const p = usePeriod();
  const q = useOp(ledgerCpc, { from: p.from ?? '2000-01-01', to: p.to }, { enabled: p.ready && p.from !== null, keepPrevious: true });
  return (
    <LedgerPage note={lk('cpc.note')} buttons={<ExportButton disabled={!q.data?.length || q.isFetching} onClick={() => csvOf(label, `cpc-${p.to}.csv`, q.data ?? [])} />}>
      <Dates {...p} />
      <QueryBody q={p.ready ? q : { ...q, isPending: true }} empty={label(lk('report.empty'))}>
        <ReportTable lines={q.data ?? []} titleKey="cpc.title" />
      </QueryBody>
    </LedgerPage>
  );
}
