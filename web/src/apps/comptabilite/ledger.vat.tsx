// Comptabilité › Analyse › Rapport de taxes: the two tabs the ledger adds to the month's VAT table (ledger.view):
// "Déclaration de TVA" (ledger.vat_return: the figures of one VAT period with the flags in red; "Déclarer" =
// ledger.vat_declare, periods.close, PIN) and "Relevé des déductions" (ledger.vat_deductions: one row per bill
// payment or expense and rate, rows that miss an ICE / IF / number in red, and the CSV from ledger.vat_deductions_csv).
// The period follows the company's VAT setting (monthly: 1..12, quarterly: 1..4). Every figure is the database's.
import { ledgerSettings, ledgerVatDeductions, ledgerVatDeductionsCsv, ledgerVatDeclare, ledgerVatReturn, type OpOutput } from '@erp/contract';
import { useId, useState } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { useLabel, usePermissions } from '../../shell/context';
import { formatDateValue } from '../../views/list/widgets';
import type { LabelKey } from '../registry';
import { cat, ConfirmDialog, downloadCsv, Field, lk, QueryBody } from './ledger.shared';
import { todayIso } from './money';
import './ledger.css';
import '../../views/form/form.css';
import '../../views/list/list.css';
import './portfolio.css';

type VatLine = OpOutput<typeof ledgerVatReturn>[number];

/** Periods of a year for a VAT period kind. */
export const periodCount = (kind: 'monthly' | 'quarterly') => (kind === 'monthly' ? 12 : 4);

/** The VAT period (month or quarter) that contains today. */
export function currentVatPeriod(kind: 'monthly' | 'quarterly', today = todayIso()): { year: number; period: number } {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  return { year, period: kind === 'monthly' ? month : Math.ceil(month / 3) };
}

function codeText(label: (k: LabelKey) => string, group: string, code: string | null): string {
  if (!code) return '';
  return i18n.exists(`ledger.vat.${group}.${code}`, { ns: 'compta' }) ? label(lk(`vat.${group}.${code}`)) : code;
}

const rateText = (bp: number) => `${(bp / 100).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} %`;

/** The year / period pickers shared by both tabs. */
function usePeriodPicker() {
  const settings = useOp(ledgerSettings, {});
  const kind = settings.data?.vatPeriod ?? 'monthly';
  const [pick, setPick] = useState<{ year: number; period: number } | null>(null);
  const cur = pick ?? currentVatPeriod(kind);
  const period = Math.min(cur.period, periodCount(kind));
  return { settings, kind, year: cur.year, period, setYear: (year: number) => setPick({ year, period }), setPeriod: (p: number) => setPick({ year: cur.year, period: p }) };
}

function PeriodBar({ p }: { p: ReturnType<typeof usePeriodPicker> }) {
  const label = useLabel();
  const ids = useId();
  const [text, setText] = useState<string | null>(null);
  return (
    <div className="o-pf-bar">
      <Field id={`${ids}-p`} labelKey={lk(p.kind === 'monthly' ? 'vat.month' : 'vat.quarter')}>
        <select id={`${ids}-p`} className="o-field__input" value={p.period} onChange={(e) => p.setPeriod(Number(e.target.value))}>
          {Array.from({ length: periodCount(p.kind) }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>
              {p.kind === 'monthly' ? label(`compta:rapports.vat.months.${n}` as LabelKey) : `${label(lk('vat.quarterShort'))}${n}`}
            </option>
          ))}
        </select>
      </Field>
      <Field id={`${ids}-y`} labelKey={lk('vat.year')}>
        <input
          id={`${ids}-y`}
          className="o-field__input o-pf-days"
          inputMode="numeric"
          dir="ltr"
          value={text ?? p.year}
          onChange={(e) => {
            setText(e.target.value);
            const y = Number(e.target.value);
            if (/^\d{4}$/.test(e.target.value) && y >= 2000 && y <= 2100) {
              p.setYear(y);
              setText(null);
            }
          }}
          onBlur={() => setText(null)}
        />
      </Field>
    </div>
  );
}

export function VatReturnTab() {
  const label = useLabel();
  const client = useApiClient();
  const granted = usePermissions();
  const p = usePeriodPicker();
  const [declaring, setDeclaring] = useState(false);
  const q = useOp(ledgerVatReturn, { year: p.year, period: p.period, kind: null }, { enabled: !p.settings.isPending, keepPrevious: true });
  const flagged = (q.data ?? []).filter((l) => l.flag);
  return (
    <div className="o-lg">
      <p className="o-pf-legal" role="note">
        {label(lk('vat.returnNote'))}
      </p>
      <PeriodBar p={p} />
      {granted.has('periods.close') && (
        <div className="o-lg-yearbar">
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setDeclaring(true)}>
            {label(lk('vat.declare'))}
          </button>
        </div>
      )}
      {flagged.length > 0 && (
        <p className="o-money__refusal" role="alert">
          {cat(label(lk('vat.flagsFound')), ' (', flagged.length, ')')}
        </p>
      )}
      <QueryBody q={p.settings.isPending ? { ...q, isPending: true } : q} empty={label(lk('vat.returnEmpty'))}>
        <div className="o-pf-scroll">
          <table className="o-list o-pf-table" aria-label={label(lk('vat.returnTitle'))}>
            <thead>
              <tr>
                <th>{label(lk('vat.side'))}</th>
                <th>{label(lk('vat.line'))}</th>
                <th data-num>{label(lk('vat.rate'))}</th>
                <th className="o-pf-col-money" data-num>
                  {label(lk('vat.base'))}
                </th>
                <th className="o-pf-col-money" data-num>
                  {label(lk('vat.amount'))}
                </th>
                <th>{label(lk('vat.flag'))}</th>
              </tr>
            </thead>
            <tbody>
              {(q.data ?? []).map((l: VatLine, i) => (
                <tr key={`${l.side}-${l.line}-${l.vatRateBp}-${i}`} data-flag={l.flag ? 'bad' : undefined} data-strong={l.side === 'total' || undefined}>
                  <td>{codeText(label, 'side', l.side)}</td>
                  <td>{l.line}</td>
                  <td data-num>{l.vatRateBp === null ? '' : rateText(l.vatRateBp)}</td>
                  <td data-num>
                    <Money centimes={l.baseCentimes} />
                  </td>
                  <td data-num>
                    <Money centimes={l.vatCentimes} />
                  </td>
                  <td className={l.flag ? 'o-money__refusal' : undefined}>{codeText(label, 'flag', l.flag)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </QueryBody>
      {declaring && (
        <ConfirmDialog
          title={label(lk('vat.declareTitle'))}
          body={label(lk('vat.declareBody'))}
          confirm={label(lk('vat.declare'))}
          call={(clientEventId) => client.callOp(ledgerVatDeclare, { clientEventId, year: p.year, period: p.period })}
          onClose={() => setDeclaring(false)}
        />
      )}
    </div>
  );
}

export function VatDeductionsTab() {
  const label = useLabel();
  const client = useApiClient();
  const p = usePeriodPicker();
  const [exporting, setExporting] = useState<'idle' | 'busy' | 'failed'>('idle');
  const q = useOp(ledgerVatDeductions, { year: p.year, period: p.period, kind: null }, { enabled: !p.settings.isPending, keepPrevious: true });
  const excluded = (q.data ?? []).filter((r) => r.status === 'excluded').length;
  async function exportCsv() {
    if (exporting === 'busy') return;
    setExporting('busy');
    try {
      const r = await client.callOp(ledgerVatDeductionsCsv, { year: p.year, period: p.period, kind: null });
      downloadCsv(`releve-deductions-${p.year}-${p.period}.csv`, r.csv);
      setExporting('idle');
    } catch {
      setExporting('failed');
    }
  }
  return (
    <div className="o-lg">
      <p className="o-pf-legal" role="note">
        {label(lk('vat.releveNote'))}
      </p>
      <PeriodBar p={p} />
      <div className="o-lg-yearbar">
        <button type="button" className="o-btn o-btn--secondary" disabled={exporting === 'busy' || !q.data?.length} onClick={() => void exportCsv()}>
          {label(lk('exportCsv'))}
        </button>
        {exporting === 'failed' && (
          <span className="o-money__refusal" role="alert">
            {label(lk('vat.exportFailed'))}
          </span>
        )}
      </div>
      {excluded > 0 && (
        <p className="o-money__refusal" role="alert">
          {cat(label(lk('vat.excludedFound')), ' (', excluded, ')')}
        </p>
      )}
      <QueryBody q={p.settings.isPending ? { ...q, isPending: true } : q} empty={label(lk('vat.releveEmpty'))}>
        <div className="o-pf-scroll">
          <table className="o-list o-pf-table" aria-label={label(lk('vat.releveTitle'))}>
            <thead>
              <tr>
                <th data-num>{label(lk('vat.orderNo'))}</th>
                <th>{label(lk('vat.supplier'))}</th>
                <th>{label(lk('vat.invoiceNo'))}</th>
                <th>{label(lk('vat.paidOn'))}</th>
                <th data-num>{label(lk('vat.rate'))}</th>
                <th data-num>{label(lk('vat.ht'))}</th>
                <th data-num>{label(lk('vat.amount'))}</th>
                <th data-num>{label(lk('vat.ttc'))}</th>
                <th>{label(lk('vat.status'))}</th>
              </tr>
            </thead>
            <tbody>
              {(q.data ?? []).map((r) => (
                <tr key={`${r.orderNo}-${r.vatRateBp}`} data-flag={r.status === 'excluded' ? 'bad' : undefined}>
                  <td data-num>{r.orderNo}</td>
                  <td>
                    {r.supplierName}
                    {r.supplierIce && (
                      <span className="o-lg-accname" dir="ltr">
                        {cat('ICE ', r.supplierIce)}
                      </span>
                    )}
                  </td>
                  <td dir="ltr">{r.invoiceNo}</td>
                  <td>{r.paymentDate ? formatDateValue(r.paymentDate) : ''}</td>
                  <td data-num>{rateText(r.vatRateBp)}</td>
                  <td data-num>
                    <Money centimes={r.htCentimes} />
                  </td>
                  <td data-num>
                    <Money centimes={r.vatCentimes} />
                  </td>
                  <td data-num>
                    <Money centimes={r.ttcCentimes} />
                  </td>
                  <td className={r.status === 'excluded' || r.flag ? 'o-money__refusal' : undefined}>
                    {codeText(label, 'rowStatus', r.status)}
                    {r.missing ? ` : ${codeText(label, 'missing', r.missing)}` : ''}
                    {r.flag ? ` ${codeText(label, 'flag', r.flag)}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </QueryBody>
    </div>
  );
}
