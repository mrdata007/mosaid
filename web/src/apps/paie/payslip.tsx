// Paie C7: "Bulletin de paie (PDF)" on a posted run (the list of its payslips) and on a person's card. The server
// makes the PDF from the payslip as it was posted (POST /v1/payroll/payslips/:id/pdf) and sends it back; the browser
// saves it. Nothing is stored and nothing is computed here. The first print asks for the payment date (it is frozen
// with the payslip's mentions); a mention missing on the employee's or the company's card is said by name, never
// printed half-empty. Pay data never goes to the assistant (assistant/page-context.ts drops /a/paie/*).
import { PayslipPdfAnswer, payrollPayslipsList, payslipMissing, type OpOutput, type PayslipMentionCode } from '@erp/contract';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { request } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { useOp } from '../../api/query';
import type { Transport } from '../../api/transport';
import { useSession } from '../../auth/session';
import { Money } from '../../i18n/Money';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { InfoHint } from '../../views/info/InfoHint';
import { refusalOf, type RefusalCode, type Run } from './logic';
import { Chip, RefusalLine } from './ui';

type Slip = OpOutput<typeof payrollPayslipsList>[number];

/** The PDF of one posted payslip (paidOn only at the first print). */
export function payslipPdf(transport: Transport, payslipId: string, paidOn: string | null) {
  return request(() => transport.post(`/v1/payroll/payslips/${payslipId}/pdf`, paidOn ? { paidOn } : {}), PayslipPdfAnswer, false);
}

/** Saves the PDF the server sent ("Bulletin de paie - BP-2026-0001.pdf"). A download is not a popup. */
export function savePdf(answer: { fileName: string; pdfBase64: string }): void {
  const raw = atob(answer.pdfBase64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = answer.fileName;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Today in Casablanca, ISO (the payment date suggested at the first print). */
function todayIso(): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const get = (k: string) => parts.find((p) => p.type === k)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function MissingLine({ codes }: { codes: PayslipMentionCode[] }) {
  const { t } = useTranslation('paie');
  if (codes.length === 0) return null;
  return (
    <div className="o-pa-note" data-tone="danger" role="alert">
      <strong>{t('payslip.missingTitle')}</strong>
      <ul className="o-pa-missing">
        {codes.map((c) => (
          <li key={c}>{t(`payslip.field.${c}`)}</li>
        ))}
      </ul>
      <span>{t('payslip.missingHelp')}</span>
    </div>
  );
}

/** "Bulletin de paie (PDF)": prints one posted payslip; asks the payment date the first time. */
export function PayslipPdfButton({ payslipId, describedBy }: { payslipId: string; describedBy?: string }) {
  const { t } = useTranslation('paie');
  const session = useSession();
  const dateId = useId();
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState<PayslipMentionCode[]>([]);
  const [refusal, setRefusal] = useState<RefusalCode | null>(null);
  const [asking, setAsking] = useState(false);
  const [paidOn, setPaidOn] = useState<string | null>(null);

  async function print(date: string | null) {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    setMissing([]);
    try {
      savePdf(await payslipPdf(session.transport, payslipId, date));
      setAsking(false);
    } catch (e) {
      if (e instanceof ApiFailure && e.code === 'payslip_incomplete') {
        const codes = payslipMissing(e.detail);
        const cards = codes.filter((c) => c !== 'paid_on');
        // Only the payment date is missing: ask it. A card to complete first: say which field.
        if (cards.length === 0 && codes.includes('paid_on')) {
          setPaidOn((d) => d ?? todayIso());
          setAsking(true);
        } else setMissing(cards.length > 0 ? cards : codes);
      } else setRefusal(refusalOf(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="o-btn o-btn--secondary" disabled={busy} aria-describedby={describedBy} onClick={() => void print(null)}>
        {t('payslip.pdf')}
      </button>
      {!asking && <MissingLine codes={missing} />}
      {!asking && <RefusalLine code={refusal} />}
      {asking && (
        <Dialog
          title={t('payslip.paidOnTitle')}
          onClose={() => setAsking(false)}
          buttons={[
            { label: t('payslip.print'), primary: true, disabled: busy || !paidOn, onClick: () => void print(paidOn) },
            { label: t('payslip.cancel'), disabled: busy, onClick: () => setAsking(false) },
          ]}
        >
          <div className="o-pa-form">
            <div className="o-field o-pa-field">
              <div className="o-field__head">
                <label className="o-field__label" htmlFor={dateId}>
                  {t('payslip.paidOnLabel')}
                </label>
                <InfoHint label={t('payslip.paidOnLabel')}>{t('payslip.paidOnInfo')}</InfoHint>
              </div>
              <div className="o-field__value">
                <DateInput id={dateId} value={paidOn} onChange={setPaidOn} required formatHint />
              </div>
              <p className="o-pa-help">{t('payslip.paidOnHelp')}</p>
            </div>
            <MissingLine codes={missing} />
            <RefusalLine code={refusal} />
          </div>
        </Dialog>
      )}
    </>
  );
}

/** The payslips of a posted (or reversed) run, each with its PDF. */
export function PayslipsCard({ run }: { run: Run }) {
  const { t } = useTranslation('paie');
  const q = useOp(payrollPayslipsList, { runId: run.id });
  return (
    <section className="o-pa-card" aria-labelledby="pa-payslips">
      <h3 id="pa-payslips" className="o-pa-card__title">
        {t('payslip.title')}
      </h3>
      {q.isPending ? (
        <Loading rows={2} />
      ) : q.isError ? (
        <ErrorState error={q.error} message={t(`errors.${refusalOf(q.error)}`)} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <Empty title={t('payslip.none')} />
      ) : (
        <ul className="o-pa-slips" aria-label={t('payslip.title')}>
          {q.data.map((s: Slip) => (
            <li key={s.id} className="o-pa-slip">
              <span className="o-pa-slip__who">
                <strong>{s.displayName}</strong>
                <span dir="ltr">{s.number}</span>
                {s.status === 'annule' && <Chip tone="neutral">{t('payslip.cancelled')}</Chip>}
              </span>
              <span className="o-pa-slip__net">
                <Money centimes={s.netToPayCentimes} />
              </span>
              <PayslipPdfButton payslipId={s.id} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** A person's payslip of a posted run, on the person's card: its PDF (nothing while it loads). */
export function PersonPayslip({ run, employeeId }: { run: Run; employeeId: string }) {
  const { t } = useTranslation('paie');
  const q = useOp(payrollPayslipsList, { runId: run.id });
  if (q.isError) return <RefusalLine code={refusalOf(q.error)} />;
  const slip = q.data?.find((s) => s.employeeId === employeeId);
  if (!slip) return null;
  return (
    <span className="o-pa-slip__who">
      <span dir="ltr">{slip.number}</span>
      {slip.status === 'annule' && <Chip tone="neutral">{t('payslip.cancelled')}</Chip>}
      <PayslipPdfButton payslipId={slip.id} />
    </span>
  );
}
