// Paie C8: posted run bank files (SIMT 34 / configurable CSV), run payments (wages, CNSS, IR, CIMR)
// and employee mid-month advances (3431) with signed PDF receipt download.
import {
  meCompany,
  payrollAdvanceGive,
  payrollAdvancesList,
  payrollPaymentSources,
  payrollRunPay,
  payrollRunPaymentCancel,
  payrollRunPaymentsList,
  payrollTransferBatchesList,
  payrollTransferBatchVoid,
  type OpOutput,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure, failureFromAnswer } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { apiBase } from '../../api/transport';
import { useSession, type SessionValue } from '../../auth/session';
import { withStepUp } from '../../auth/step-up';
import { formatMoney } from '../../i18n/format';
import { Money } from '../../i18n/Money';
import { badDateIn } from '../../lib/bad-date';
import { usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { formatDateValue } from '../../views/list/widgets';
import { parseMoney } from '../../views/form/parse';
import { ErrorState, Loading, useToast } from '../../views/states/states';
import { invalidatePayroll, useEventFor, useWrite } from './fill';
import { payableCentimes, refusalDetailOf, refusalOf, type RefusalCode, type Run } from './logic';
import { Chip, RefusalLine, useWhen } from './ui';

type PaymentKind = 'wages' | 'cnss' | 'ir' | 'cimr';
type PayMethod = 'virement' | 'cheque' | 'especes';
type CsvSep = ';' | ',' | '\t' | '|';
type CsvDateFmt = 'DD/MM/YYYY' | 'YYYY-MM-DD' | 'YYYYMMDD';
type CsvAmtFmt = 'decimal_dot' | 'decimal_comma' | 'centimes';
type CsvCol = (typeof CSV_COLUMNS)[number];
type PaymentsSummary = OpOutput<typeof payrollRunPaymentsList>;

const CSV_COLUMNS = [
  'employee_name', 'rib', 'amount', 'reference', 'motif', 'payslip_number', 'execution_date', 'emitter_rib',
] as const;

const SEP_KEY: Record<CsvSep, 'semicolon' | 'comma' | 'tab' | 'pipe'> = {
  ';': 'semicolon',
  ',': 'comma',
  '\t': 'tab',
  '|': 'pipe',
};

function bankLabel(b: { label: string; bankName?: string; ribLast4: string | null }, withBankName = false): string {
  const base = withBankName && b.bankName ? `${b.label} — ${b.bankName}` : b.label;
  return b.ribLast4 ? `${base} (···· ${b.ribLast4})` : base;
}

function centimesToDhInput(centimes: number): string {
  const whole = Math.floor(centimes / 100);
  const dec = String(centimes % 100).padStart(2, '0');
  return `${whole},${dec}`;
}

type DownloadRefusal = {
  code: RefusalCode;
  detail?: string;
  lastBatchDate?: string;
  lastBatchTotalCentimes?: number;
};

function parseTransferExistsConflict(answer: unknown, detail?: string): { lastBatchDate?: string; lastBatchTotalCentimes?: number } {
  const rec = typeof answer === 'object' && answer !== null ? (answer as Record<string, unknown>) : {};
  const [dPart, tPart] = (detail ?? '').split('|');
  const lastBatchDate = typeof rec.lastBatchDate === 'string' && rec.lastBatchDate ? rec.lastBatchDate : (dPart || undefined);
  const lastBatchTotalCentimes = typeof rec.lastBatchTotalCentimes === 'number'
    ? rec.lastBatchTotalCentimes
    : (tPart && /^[0-9]+$/.test(tPart) ? Number(tPart) : undefined);
  return { lastBatchDate, lastBatchTotalCentimes };
}

function usePayrollDownload(session?: Pick<SessionValue, 'requestStepUp'>) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<DownloadRefusal | null>(null);

  async function download(path: string, body: object, fallbackName: string, successText?: string) {
    if (busy) return false;
    setBusy(true);
    setRefusal(null);
    try {
      const request = async () => {
        const res = await fetch(apiBase() + path, {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'X-Mosaid-Web': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const answer: unknown = res.ok ? null : await res.json().catch(() => null);
        if (session && res.status === 401) {
          const err = failureFromAnswer(res.status, answer);
          if (err.code === 'pin_required') throw err;
        }
        return { res, answer };
      };
      const { res, answer } = session ? await withStepUp(session, request) : await request();
      if (!res.ok) {
        const err = failureFromAnswer(res.status, answer);
        const code = refusalOf(err);
        const detail = refusalDetailOf(err);
        const meta = code === 'transfer_exists' ? parseTransferExistsConflict(answer, detail) : {};
        setRefusal({ code, detail, ...meta });
        return false;
      }
      const cd = res.headers.get('Content-Disposition') ?? '';
      const name = /filename="([^"]+)"/.exec(cd)?.[1] ?? fallbackName;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
      await invalidatePayroll(queryClient);
      if (successText) toast.success(successText);
      return true;
    } catch (e) {
      const err = e instanceof ApiFailure ? e : null;
      setRefusal({ code: err ? refusalOf(err) : 'network', detail: refusalDetailOf(err) });
      return false;
    } finally {
      setBusy(false);
    }
  }

  function clear() {
    setRefusal(null);
  }

  return { download, clear, busy, refusal };
}

/** dd/mm/yyyy in both languages: ar-MA's own short date carries marks that turn it round. */
function formatIsoDay(isoDate: string | undefined): string {
  return isoDate ? formatDateValue(isoDate) : '';
}

// Bank / cash sources must have loaded for real before money moves: while they load or after
// they failed, show why and keep the confirm button disabled (never an empty bank list).
function SourcesStatus({ sources }: { sources: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown } }) {
  if (sources.isPending) return <Loading rows={1} />;
  if (sources.isError) return <ErrorState error={sources.error} onRetry={() => void sources.refetch()} />;
  return null;
}

export function TransferFileDialog({ runId, onClose }: { runId: string; onClose: () => void }) {
  const { t } = useTranslation('paie');
  const id = useId();
  const sources = useOp(payrollPaymentSources, {});
  const banks = sources.data?.bankAccounts ?? [];
  const defaultBank = sources.data?.defaultBankAccountId ?? banks[0]?.id ?? '';
  const serverToday = sources.data?.today ?? '';

  const [bankId, setBankId] = useState('');
  const [execDate, setExecDate] = useState('');
  const [format, setFormat] = useState<'simt34' | 'csv'>('csv');
  const [sep, setSep] = useState<CsvSep>(';');
  const [dateFmt, setDateFmt] = useState<CsvDateFmt>('DD/MM/YYYY');
  const [amtFmt, setAmtFmt] = useState<CsvAmtFmt>('decimal_dot');
  const [includeHeader, setIncludeHeader] = useState(true);
  const [columns, setColumns] = useState<CsvCol[]>([
    'employee_name', 'rib', 'amount', 'reference', 'motif', 'execution_date',
  ]);
  const [problem, setProblem] = useState<string | null>(null);
  const dl = usePayrollDownload(useSession());

  const chosenBank = bankId || defaultBank;
  const chosenDate = execDate || serverToday;

  function toggleCol(col: CsvCol) {
    dl.clear();
    setColumns((prev) => (prev.includes(col) ? prev.filter((c) => c !== col) : [...prev, col]));
  }

  async function submit(confirmReissue = false) {
    setProblem(null);
    if (format === 'csv' && columns.length === 0) {
      setProblem(t('transfer.needColumns'));
      return;
    }
    const payload = {
      format,
      bankAccountId: chosenBank || null,
      ...(chosenDate ? { executionDate: chosenDate } : {}),
      ...(confirmReissue ? { confirmReissue: true } : {}),
      ...(format === 'csv'
        ? { csv: { separator: sep, dateFormat: dateFmt, amountFormat: amtFmt, includeHeader, columns } }
        : {}),
    };
    await dl.download(
      `/v1/payroll/runs/${runId}/transfer-file`,
      payload,
      format === 'simt34' ? 'virement-simt34.txt' : 'virement.csv',
      t('transfer.downloaded'),
    );
  }

  const reissueConflict = dl.refusal?.code === 'transfer_exists' ? dl.refusal : null;

  return (
    <Dialog
      title={t('transfer.title')}
      onClose={onClose}
      buttons={[
        { label: t('transfer.download'), primary: !reissueConflict, saves: true, disabled: dl.busy || !sources.isSuccess, onClick: () => void submit(false) },
        { label: t('transfer.cancel'), disabled: dl.busy, onClick: onClose },
      ]}
    >
      <div className="o-pa-form">
        <SourcesStatus sources={sources} />
        <div className="o-pa-field">
          <label className="o-field__label" htmlFor={`${id}-bank`}>{t('transfer.bankAccount')}</label>
          <select id={`${id}-bank`} className="o-field__input" value={chosenBank} onChange={(e) => { dl.clear(); setBankId(e.target.value); }}>
            {banks.map((b) => (
              <option key={b.id} value={b.id}>
                {bankLabel(b, true)}
              </option>
            ))}
          </select>
        </div>

        <div className="o-pa-grid-2">
          <div className="o-pa-field">
            <label className="o-field__label" htmlFor={`${id}-date`}>{t('transfer.executionDate')}</label>
            <DateInput id={`${id}-date`} value={chosenDate || null} onChange={(iso) => { dl.clear(); setExecDate(iso ?? ''); }} required formatHint />
          </div>
          <div className="o-pa-field">
            <label className="o-field__label" htmlFor={`${id}-fmt`}>{t('transfer.format')}</label>
            <select id={`${id}-fmt`} className="o-field__input" value={format} onChange={(e) => { dl.clear(); setFormat(e.target.value as 'simt34' | 'csv'); }}>
              <option value="csv">{t('transfer.formats.csv')}</option>
              <option value="simt34">{t('transfer.formats.simt34')}</option>
            </select>
          </div>
        </div>

        {format === 'simt34' && (
          <p className="o-pa-note" data-tone="warning" role="status">
            {t('transfer.simtWarning')}
          </p>
        )}

        {format === 'csv' && (
          <div className="o-pa-card">
            <div className="o-pa-grid-2">
              <div className="o-pa-field">
                <label className="o-field__label" htmlFor={`${id}-sep`}>{t('transfer.separator')}</label>
                <select id={`${id}-sep`} className="o-field__input" value={sep} onChange={(e) => setSep(e.target.value as CsvSep)}>
                  {([';', ',', '\t', '|'] as const).map((s) => (
                    <option key={s} value={s}>{t(`transfer.separators.${SEP_KEY[s]}`)}</option>
                  ))}
                </select>
              </div>
              <div className="o-pa-field">
                <label className="o-field__label" htmlFor={`${id}-dfmt`}>{t('transfer.dateFormat')}</label>
                <select id={`${id}-dfmt`} className="o-field__input" value={dateFmt} onChange={(e) => setDateFmt(e.target.value as CsvDateFmt)}>
                  {(['DD/MM/YYYY', 'YYYY-MM-DD', 'YYYYMMDD'] as const).map((fmt) => (
                    <option key={fmt} value={fmt}>{t(`transfer.dateFormats.${fmt}`)}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="o-pa-field">
              <label className="o-field__label" htmlFor={`${id}-afmt`}>{t('transfer.amountFormat')}</label>
              <select id={`${id}-afmt`} className="o-field__input" value={amtFmt} onChange={(e) => setAmtFmt(e.target.value as CsvAmtFmt)}>
                <option value="decimal_dot">{t('transfer.amountFormats.decimal_dot')}</option>
                <option value="decimal_comma">{t('transfer.amountFormats.decimal_comma')}</option>
                <option value="centimes">{t('transfer.amountFormats.centimes')}</option>
              </select>
            </div>
            <label className="o-pa-check">
              <input type="checkbox" checked={includeHeader} onChange={(e) => setIncludeHeader(e.target.checked)} />
              <span>{t('transfer.includeHeader')}</span>
            </label>
            <fieldset className="o-pa-fieldset">
              <legend className="o-field__label">{t('transfer.columns')}</legend>
              <div className="o-pa-chips">
                {CSV_COLUMNS.map((col) => (
                  <label key={col} className="o-pa-check">
                    <input type="checkbox" checked={columns.includes(col)} onChange={() => toggleCol(col)} />
                    <span>{t(`transfer.cols.${col}`)}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
        )}

        {problem && <p className="o-pa-note" data-tone="danger" role="alert">{problem}</p>}
        {reissueConflict ? (
          <div className="o-pa-note" data-tone="warning" role="alert">
            <p>{t('transfer.reissuePrompt', { date: formatIsoDay(reissueConflict.lastBatchDate) })}</p>
            {reissueConflict.lastBatchTotalCentimes !== undefined && (
              <p>{t('transfer.reissueAmount', { total: formatMoney(reissueConflict.lastBatchTotalCentimes) })}</p>
            )}
            <button
              type="button"
              className="o-btn"
              data-variant="primary"
              disabled={dl.busy || !sources.isSuccess}
              onClick={(e) => { if (!badDateIn(e.currentTarget.closest('.o-pa-form'))) void submit(true); }}
            >
              {t('transfer.reissueConfirm')}
            </button>
          </div>
        ) : (
          <RefusalLine code={dl.refusal?.code ?? null} detail={dl.refusal?.detail} />
        )}
      </div>
    </Dialog>
  );
}

export function RecordPaymentDialog({
  runId,
  summary,
  onClose,
}: {
  runId: string;
  summary: PaymentsSummary | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation('paie');
  const id = useId();
  const client = useApiClient();
  const eventFor = useEventFor();
  const write = useWrite();
  const sources = useOp(payrollPaymentSources, {});
  const banks = sources.data?.bankAccounts ?? [];
  const cashBoxes = sources.data?.cashRegisters ?? [];
  const serverToday = sources.data?.today ?? '';

  const kinds: PaymentKind[] = summary && summary.totals.cimr.dueCentimes > 0
    ? ['wages', 'cnss', 'ir', 'cimr']
    : ['wages', 'cnss', 'ir'];
  const firstOpen = kinds.find((k) => (summary?.totals[k].remainingCentimes ?? 0) > 0) ?? 'wages';

  const [kind, setKind] = useState<PaymentKind>(firstOpen);
  const [method, setMethod] = useState<PayMethod>('virement');
  const [bankId, setBankId] = useState('');
  const [cashId, setCashId] = useState('');
  const [paidOn, setPaidOn] = useState('');
  const [amount, setAmount] = useState(() => {
    const rem = summary?.totals[firstOpen].remainingCentimes ?? 0;
    return rem > 0 ? centimesToDhInput(payableCentimes(firstOpen, rem)) : '';
  });
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const chosenBank = bankId || sources.data?.defaultBankAccountId || banks[0]?.id || '';
  const chosenCash = cashId || cashBoxes[0]?.id || '';
  const chosenDate = paidOn || serverToday;
  const dueRemaining = summary?.totals[kind].remainingCentimes ?? null;
  const payable = dueRemaining === null ? null : payableCentimes(kind, dueRemaining);

  function changeKind(next: PaymentKind) {
    setKind(next);
    if (next !== 'wages' && method === 'especes') setMethod('virement');
    const rem = summary?.totals[next].remainingCentimes ?? 0;
    if (rem > 0) setAmount(centimesToDhInput(payableCentimes(next, rem)));
  }

  function submit() {
    setProblem(null);
    const centimes = parseMoney(amount);
    if (centimes === null || centimes <= 0) {
      setProblem(t('payments.invalidAmount'));
      return;
    }
    if (dueRemaining !== null && centimes > dueRemaining && centimes !== payable) {
      setProblem(t('payments.exceedsDue'));
      return;
    }
    if (method === 'especes' && !chosenCash) {
      setProblem(t('payments.missingCash'));
      return;
    }
    if (!chosenDate) {
      setProblem(t('errors.invalid_date'));
      return;
    }
    const body = {
      runId,
      kind,
      method,
      paidOn: chosenDate,
      amountCentimes: centimes,
      bankAccountId: method === 'especes' ? null : (chosenBank || null),
      cashRegisterId: method === 'especes' ? chosenCash : null,
      reference: reference.trim() || null,
      note: note.trim() || null,
    };
    void write.run(
      () => client.callOp(payrollRunPay, { ...body, clientEventId: eventFor(body) }),
      t('payments.saved'),
      onClose,
    );
  }

  return (
    <Dialog
      title={t('payments.title')}
      onClose={onClose}
      buttons={[
        { label: t('payments.confirm'), primary: true, disabled: write.busy || !sources.isSuccess, onClick: submit },
        { label: t('payments.cancel'), disabled: write.busy, onClick: onClose },
      ]}
    >
      <div className="o-pa-form">
        <SourcesStatus sources={sources} />
        <div className="o-pa-grid-2">
          <div className="o-pa-field">
            <label className="o-field__label" htmlFor={`${id}-kind`}>{t('payments.kind')}</label>
            <select id={`${id}-kind`} className="o-field__input" value={kind} onChange={(e) => changeKind(e.target.value as PaymentKind)}>
              {kinds.map((k) => (
                <option key={k} value={k}>{t(`payments.kinds.${k}`)}</option>
              ))}
            </select>
          </div>
          <div className="o-pa-field">
            <label className="o-field__label" htmlFor={`${id}-method`}>{t('payments.method')}</label>
            <select id={`${id}-method`} className="o-field__input" value={method} onChange={(e) => setMethod(e.target.value as PayMethod)}>
              <option value="virement">{t('payments.methods.virement')}</option>
              <option value="cheque">{t('payments.methods.cheque')}</option>
              {kind === 'wages' && <option value="especes">{t('payments.methods.especes')}</option>}
            </select>
          </div>
        </div>

        <div className="o-pa-grid-2">
          <div className="o-pa-field">
            <label className="o-field__label" htmlFor={`${id}-amt`}>{t('payments.amount')}</label>
            <input id={`${id}-amt`} dir="ltr" inputMode="decimal" className="o-field__input" value={amount} onChange={(e) => setAmount(e.target.value)} />
            {kind === 'ir' && payable !== dueRemaining && <p className="o-pa-help">{t('payments.irRounded')}</p>}
          </div>
          <div className="o-pa-field">
            <label className="o-field__label" htmlFor={`${id}-date`}>{t('payments.paidOn')}</label>
            <DateInput id={`${id}-date`} value={chosenDate || null} onChange={(iso) => setPaidOn(iso ?? '')} required formatHint />
          </div>
        </div>

        {method === 'especes' ? (
          <div className="o-pa-field">
            <label className="o-field__label" htmlFor={`${id}-cash`}>{t('payments.cashRegister')}</label>
            <select id={`${id}-cash`} className="o-field__input" value={chosenCash} onChange={(e) => setCashId(e.target.value)}>
              {cashBoxes.length === 0 && <option value="">{t('payments.noCash')}</option>}
              {cashBoxes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
        ) : (
          <div className="o-pa-field">
            <label className="o-field__label" htmlFor={`${id}-bank`}>{t('payments.bankAccount')}</label>
            <select id={`${id}-bank`} className="o-field__input" value={chosenBank} onChange={(e) => setBankId(e.target.value)}>
              {banks.map((b) => (
                <option key={b.id} value={b.id}>
                  {bankLabel(b)}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="o-pa-grid-2">
          <div className="o-pa-field">
            <label className="o-field__label" htmlFor={`${id}-ref`}>{t('payments.reference')}</label>
            <input id={`${id}-ref`} maxLength={80} className="o-field__input" value={reference} onChange={(e) => setReference(e.target.value)} />
          </div>
          <div className="o-pa-field">
            <label className="o-field__label" htmlFor={`${id}-note`}>{t('payments.note')}</label>
            <input id={`${id}-note`} maxLength={300} className="o-field__input" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>

        {problem && <p className="o-pa-note" data-tone="danger" role="alert">{problem}</p>}
        <RefusalLine code={write.refusal} />
      </div>
    </Dialog>
  );
}

/** 1171 (P1-12): the owner voids an exported transfer file (a reason; the PIN comes with the op). */
export function VoidTransferDialog({ batchId, onClose }: { batchId: string; onClose: () => void }) {
  const { t } = useTranslation('paie');
  const id = useId();
  const client = useApiClient();
  const eventFor = useEventFor();
  const write = useWrite();
  const [reason, setReason] = useState('');

  function submit() {
    const body = { batchId, reason: reason.trim() };
    if (!body.reason) return;
    void write.run(
      () => client.callOp(payrollTransferBatchVoid, { ...body, clientEventId: eventFor(body) }),
      t('transfer.voided'),
      onClose,
    );
  }

  return (
    <Dialog
      title={t('transfer.void')}
      onClose={onClose}
      buttons={[
        { label: t('transfer.voidConfirm'), destructive: true, disabled: write.busy || reason.trim() === '', onClick: submit },
        { label: t('transfer.voidClose'), disabled: write.busy, onClick: onClose },
      ]}
    >
      <div className="o-pa-form">
        <p className="o-pa-note" data-tone="warning">{t('transfer.voidHelp')}</p>
        <div className="o-pa-field">
          <label className="o-field__label" htmlFor={`${id}-reason`}>{t('transfer.voidReason')}</label>
          <textarea id={`${id}-reason`} className="o-field__input" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <RefusalLine code={write.refusal} />
      </div>
    </Dialog>
  );
}

/** 1641: the owner cancels a wrong payment (a reason; the PIN comes with the op). */
function CancelPaymentDialog({ payment, onClose }: { payment: PaymentsSummary['payments'][number]; onClose: () => void }) {
  const { t } = useTranslation('paie');
  const id = useId();
  const client = useApiClient();
  const eventFor = useEventFor();
  const write = useWrite();
  const [reason, setReason] = useState('');

  function submit() {
    const body = { paymentId: payment.id, reason: reason.trim() };
    if (!body.reason) return;
    void write.run(
      () => client.callOp(payrollRunPaymentCancel, { ...body, clientEventId: eventFor(body) }),
      t('payments.undone'),
      onClose,
    );
  }

  return (
    <Dialog
      title={t('payments.undo')}
      onClose={onClose}
      buttons={[
        { label: t('payments.undo'), destructive: true, disabled: write.busy || reason.trim() === '', onClick: submit },
        { label: t('payments.undoClose'), disabled: write.busy, onClick: onClose },
      ]}
    >
      <div className="o-pa-form">
        <p className="o-pa-chips">
          <span>{t(`payments.kinds.${payment.kind}`)}</span>
          <span>{formatDateValue(payment.paidOn)}</span>
          <strong><Money centimes={payment.amountCentimes} /></strong>
        </p>
        <p className="o-pa-note" data-tone="warning">{t(payment.method === 'especes' ? 'payments.undoHelpCash' : 'payments.undoHelp')}</p>
        <div className="o-pa-field">
          <label className="o-field__label" htmlFor={`${id}-reason`}>{t('payments.undoReason')}</label>
          <textarea id={`${id}-reason`} className="o-field__input" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <RefusalLine code={write.refusal} />
      </div>
    </Dialog>
  );
}

export function PostedRunSettlements({ run }: { run: Run }) {
  const { t } = useTranslation('paie');
  const granted = usePermissions();
  const when = useWhen();
  const canPay = granted.has('payroll.pay');
  const paymentsQ = useOp(payrollRunPaymentsList, { runId: run.id });
  const batchesQ = useOp(payrollTransferBatchesList, { runId: run.id });
  const company = useOp(meCompany, {});
  const isOwner = company.data?.isOwner === true;
  const [showTransfer, setShowTransfer] = useState(false);
  const [showPayment, setShowPayment] = useState(false);
  const [voidBatch, setVoidBatch] = useState<string | null>(null);
  const [undo, setUndo] = useState<PaymentsSummary['payments'][number] | null>(null);

  const summary = paymentsQ.data;
  const rows: PaymentKind[] = summary && summary.totals.cimr.dueCentimes > 0
    ? ['wages', 'cnss', 'ir', 'cimr']
    : ['wages', 'cnss', 'ir'];
  const batches = batchesQ.data ?? [];

  return (
    <div className="o-pa-step-body">
      {canPay && (
        <div className="o-pa-actions">
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setShowTransfer(true)}>
            {t('transfer.openButton')}
          </button>
          <button type="button" className="o-btn o-btn--primary" disabled={!paymentsQ.isSuccess} onClick={() => setShowPayment(true)}>
            {t('payments.openButton')}
          </button>
        </div>
      )}

      {paymentsQ.isPending && <Loading rows={3} />}
      {paymentsQ.isError && <ErrorState error={paymentsQ.error} onRetry={() => void paymentsQ.refetch()} />}

      {summary && (
        <section className="o-pa-card" aria-labelledby="pa-settlements">
          <h3 id="pa-settlements" className="o-pa-card__title">{t('payments.summaryTitle')}</h3>
          <div className="o-pa-settlement-grid">
            {rows.map((k) => {
              const bal = summary.totals[k];
              return (
                <div key={k} className="o-pa-settlement-item">
                  <span className="o-pa-row__label">{t(`payments.kinds.${k}`)}</span>
                  <div className="o-pa-settlement-figs">
                    <span className="o-pa-chips"><span>{t('payments.due')}</span><Money centimes={bal.dueCentimes} /></span>
                    <span className="o-pa-chips"><span>{t('payments.paid')}</span><Money centimes={bal.paidCentimes} /></span>
                    <strong className="o-pa-chips"><span>{t('payments.remaining')}</span><Money centimes={bal.remainingCentimes} /></strong>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {summary && (
        <section className="o-pa-card" aria-labelledby="pa-pay-history">
          <h3 id="pa-pay-history" className="o-pa-card__title">{t('payments.historyTitle')}</h3>
          {summary.payments.length + summary.cancelled.length === 0 ? (
            <p className="o-pa-help">{t('payments.none')}</p>
          ) : (
            <ul className="o-pa-change-list">
              {summary.payments.map((p) => {
                const methodInfo = `${formatDateValue(p.paidOn)} · ${t(`payments.methods.${p.method}`)}`;
                const sourceInfo = [p.bankAccountLabel ?? p.cashRegisterName, p.reference].filter(Boolean).join(' · ');
                return (
                  <li key={p.id} className="o-pa-row">
                    <span className="o-pa-row__label">
                      <span className="o-pa-chips">
                        <Chip tone={p.kind === 'wages' ? 'success' : 'info'}>{t(`payments.kinds.${p.kind}`)}</Chip>
                        <span>{methodInfo}</span>
                      </span>
                      {sourceInfo && <span className="o-pa-row__detail">{sourceInfo}</span>}
                      {isOwner && canPay && (
                        <button type="button" className="o-btn o-btn--secondary" onClick={() => setUndo(p)}>
                          {t('payments.undo')}
                        </button>
                      )}
                    </span>
                    <span className="o-pa-row__amount"><Money centimes={p.amountCentimes} /></span>
                  </li>
                );
              })}
              {summary.cancelled.map((p) => (
                <li key={p.id} className="o-pa-row">
                  <span className="o-pa-row__label">
                    <span className="o-pa-chips">
                      <Chip tone="neutral">{t('payments.undoneChip')}</Chip>
                      <span>{[t(`payments.kinds.${p.kind}`), formatDateValue(p.paidOn), t(`payments.methods.${p.method}`)].join(' · ')}</span>
                    </span>
                    <span className="o-pa-row__detail">{t('payments.undoneLine', { reason: p.cancelReason })}</span>
                  </span>
                  <span className="o-pa-row__amount"><s><Money centimes={p.amountCentimes} /></s></span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {batchesQ.isError && <ErrorState error={batchesQ.error} onRetry={() => void batchesQ.refetch()} />}

      {batches.length > 0 && (
        <section className="o-pa-card" aria-labelledby="pa-batches">
          <h3 id="pa-batches" className="o-pa-card__title">{t('transfer.batchesTitle')}</h3>
          <ul className="o-pa-change-list">
            {batches.map((b) => {
              const meta = `${t('transfer.batchLine', { format: b.format.toUpperCase(), count: b.beneficiaryCount })} · ${when(b.createdAt)}`;
              return (
                <li key={b.id} className="o-pa-row">
                  <span className="o-pa-row__label">
                    <span className="o-pa-chips">
                      <span>{b.fileName}</span>
                      {b.voidedAt && <Chip tone="neutral">{t('transfer.voidedChip')}</Chip>}
                    </span>
                    <span className="o-pa-row__detail">{meta}</span>
                    {b.voidedAt && b.voidReason && (
                      <span className="o-pa-row__detail">{t('transfer.voidedLine', { reason: b.voidReason })}</span>
                    )}
                    {!b.voidedAt && isOwner && canPay && (
                      <button type="button" className="o-btn o-btn--secondary" onClick={() => setVoidBatch(b.id)}>
                        {t('transfer.void')}
                      </button>
                    )}
                  </span>
                  <span className="o-pa-row__amount"><Money centimes={b.totalCentimes} /></span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {showTransfer && <TransferFileDialog runId={run.id} onClose={() => setShowTransfer(false)} />}
      {showPayment && <RecordPaymentDialog runId={run.id} summary={summary} onClose={() => setShowPayment(false)} />}
      {undo && <CancelPaymentDialog payment={undo} onClose={() => setUndo(null)} />}
      {voidBatch && <VoidTransferDialog batchId={voidBatch} onClose={() => setVoidBatch(null)} />}
    </div>
  );
}

export function GiveAdvanceDialog({
  employeeId,
  employeeName,
  onClose,
}: {
  employeeId: string;
  employeeName: string;
  onClose: () => void;
}) {
  const { t } = useTranslation('paie');
  const id = useId();
  const client = useApiClient();
  const eventFor = useEventFor();
  const write = useWrite();
  const sources = useOp(payrollPaymentSources, {});
  const banks = sources.data?.bankAccounts ?? [];
  const cashBoxes = sources.data?.cashRegisters ?? [];
  const serverToday = sources.data?.today ?? '';

  const [amount, setAmount] = useState('');
  const [givenOn, setGivenOn] = useState('');
  const [method, setMethod] = useState<PayMethod>('especes');
  const [bankId, setBankId] = useState('');
  const [cashId, setCashId] = useState('');
  const [recoverMode, setRecoverMode] = useState<'next' | 'fixed'>('next');
  const [recoverAmt, setRecoverAmt] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const chosenBank = bankId || sources.data?.defaultBankAccountId || banks[0]?.id || '';
  const chosenCash = cashId || cashBoxes[0]?.id || '';
  const chosenDate = givenOn || serverToday;

  function submit() {
    setProblem(null);
    const centimes = parseMoney(amount);
    if (centimes === null || centimes <= 0) {
      setProblem(t('advances.invalidAmount'));
      return;
    }
    let recCentimes: number | null = null;
    if (recoverMode === 'fixed') {
      recCentimes = parseMoney(recoverAmt);
      if (recCentimes === null || recCentimes <= 0 || recCentimes > centimes) {
        setProblem(t('advances.invalidRecover'));
        return;
      }
    }
    if (method === 'especes' && !chosenCash) {
      setProblem(t('advances.missingCash'));
      return;
    }
    if (!chosenDate) {
      setProblem(t('errors.invalid_date'));
      return;
    }
    const body = {
      employeeId,
      amountCentimes: centimes,
      givenOn: chosenDate,
      method,
      bankAccountId: method === 'especes' ? null : (chosenBank || null),
      cashRegisterId: method === 'especes' ? chosenCash : null,
      recoverMode,
      recoverCentimes: recCentimes,
      note: note.trim() || null,
    };
    void write.run(
      () => client.callOp(payrollAdvanceGive, { ...body, clientEventId: eventFor(body) }),
      t('advances.saved'),
      onClose,
    );
  }

  return (
    <Dialog
      title={t('advances.dialogTitle', { name: employeeName })}
      onClose={onClose}
      buttons={[
        { label: t('advances.confirm'), primary: true, disabled: write.busy || !sources.isSuccess, onClick: submit },
        { label: t('advances.cancel'), disabled: write.busy, onClick: onClose },
      ]}
    >
      <div className="o-pa-form">
        <SourcesStatus sources={sources} />
        <div className="o-pa-grid-2">
          <div className="o-pa-field">
            <label className="o-field__label" htmlFor={`${id}-amt`}>{t('advances.amount')}</label>
            <input id={`${id}-amt`} dir="ltr" inputMode="decimal" className="o-field__input" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="o-pa-field">
            <label className="o-field__label" htmlFor={`${id}-date`}>{t('advances.givenOn')}</label>
            <DateInput id={`${id}-date`} value={chosenDate || null} onChange={(iso) => setGivenOn(iso ?? '')} required formatHint />
          </div>
        </div>

        <div className="o-pa-grid-2">
          <div className="o-pa-field">
            <label className="o-field__label" htmlFor={`${id}-method`}>{t('advances.method')}</label>
            <select id={`${id}-method`} className="o-field__input" value={method} onChange={(e) => setMethod(e.target.value as PayMethod)}>
              <option value="especes">{t('payments.methods.especes')}</option>
              <option value="virement">{t('payments.methods.virement')}</option>
              <option value="cheque">{t('payments.methods.cheque')}</option>
            </select>
          </div>
          {method === 'especes' ? (
            <div className="o-pa-field">
              <label className="o-field__label" htmlFor={`${id}-cash`}>{t('advances.cashRegister')}</label>
              <select id={`${id}-cash`} className="o-field__input" value={chosenCash} onChange={(e) => setCashId(e.target.value)}>
                {cashBoxes.length === 0 && <option value="">{t('payments.noCash')}</option>}
                {cashBoxes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          ) : (
            <div className="o-pa-field">
              <label className="o-field__label" htmlFor={`${id}-bank`}>{t('advances.bankAccount')}</label>
              <select id={`${id}-bank`} className="o-field__input" value={chosenBank} onChange={(e) => setBankId(e.target.value)}>
                {banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
              </select>
            </div>
          )}
        </div>

        <div className="o-pa-field">
          <label className="o-field__label" htmlFor={`${id}-rec`}>{t('advances.recoverMode')}</label>
          <select id={`${id}-rec`} className="o-field__input" value={recoverMode} onChange={(e) => setRecoverMode(e.target.value as 'next' | 'fixed')}>
            <option value="next">{t('advances.recoverModes.next')}</option>
            <option value="fixed">{t('advances.recoverModes.fixed')}</option>
          </select>
        </div>

        {recoverMode === 'fixed' && (
          <div className="o-pa-field">
            <label className="o-field__label" htmlFor={`${id}-recamt`}>{t('advances.recoverCentimes')}</label>
            <input id={`${id}-recamt`} dir="ltr" inputMode="decimal" className="o-field__input" value={recoverAmt} onChange={(e) => setRecoverAmt(e.target.value)} />
          </div>
        )}

        <div className="o-pa-field">
          <label className="o-field__label" htmlFor={`${id}-note`}>{t('advances.note')}</label>
          <input id={`${id}-note`} maxLength={300} className="o-field__input" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>

        {problem && <p className="o-pa-note" data-tone="danger" role="alert">{problem}</p>}
        <RefusalLine code={write.refusal} />
      </div>
    </Dialog>
  );
}

export function EmployeeAdvancesSection({
  employeeId,
  employeeName,
}: {
  employeeId: string;
  employeeName: string;
}) {
  const { t } = useTranslation('paie');
  const granted = usePermissions();
  const canPay = granted.has('payroll.pay');
  const q = useOp(payrollAdvancesList, { employeeId });
  const dl = usePayrollDownload();
  const [giving, setGiving] = useState(false);

  const list = q.data ?? [];

  return (
    <section className="o-pa-card" aria-labelledby="pa-person-advances">
      <div className="o-pa-card__head">
        <h3 id="pa-person-advances" className="o-pa-card__title">{t('advances.title')}</h3>
        {canPay && (
          <button type="button" className="o-btn o-btn--secondary" onClick={() => setGiving(true)}>
            {t('advances.giveButton')}
          </button>
        )}
      </div>
      {q.isPending ? (
        <Loading rows={2} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : list.length === 0 ? (
        <p className="o-pa-help">{t('advances.none')}</p>
      ) : (
        <ul className="o-pa-change-list">
          {list.map((a) => (
            <li key={a.id} className="o-pa-advance-row">
              <div className="o-pa-row__label">
                <div className="o-pa-chips">
                  <strong>{a.displayNumber}</strong>
                  <Chip tone={a.status === 'recovered' ? 'success' : 'warning'}>
                    {t(`advances.${a.status}`)}
                  </Chip>
                  <span>{a.givenOn}</span>
                </div>
                <span className="o-pa-row__detail o-pa-chips">
                  <Money centimes={a.amountCentimes} />
                  <span>{t(`payments.methods.${a.method}`)}</span>
                  {a.remainingCentimes > 0 && <span>{t('advances.remaining', { amount: formatMoney(a.remainingCentimes) })}</span>}
                </span>
              </div>
              <button
                type="button"
                className="o-btn o-btn--secondary"
                disabled={dl.busy}
                onClick={() => void dl.download(`/v1/payroll/advances/${a.id}/pdf`, {}, `recu-${a.displayNumber}.pdf`)}
              >
                {t('advances.receiptPdf')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <RefusalLine code={dl.refusal?.code ?? null} detail={dl.refusal?.detail} />
      {giving && <GiveAdvanceDialog employeeId={employeeId} employeeName={employeeName} onClose={() => setGiving(false)} />}
    </section>
  );
}
