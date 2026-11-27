import '../../i18n/ns/views';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePermissions } from '../../shell/context';
import { DateInput } from '../form/DateInput';
import { useExport } from './download';
import './export.css';

type Report = 'aged_customers' | 'aged_suppliers' | 'tax_report' | 'customer_statement';
export function ReportButtons({
  report,
  params,
  disabled = false,
}: {
  report: Report;
  params: object;
  disabled?: boolean;
}) {
  const { t } = useTranslation('views');
  const { start, busy, message } = useExport();
  return (
    <div className="o-export-buttons">
      {(['pdf', 'xlsx'] as const).map((format) => (
        <button
          key={format}
          type="button"
          className="o-btn o-btn--secondary"
          disabled={disabled || busy}
          onClick={() => void start('report', { report, params, format })}
        >
          {format === 'pdf' ? 'PDF' : 'Excel'}
        </button>
      ))}
      {busy && <span role="status">{t('exportFile.preparing')}</span>}
      {message && <span role="alert">{message}</span>}
    </div>
  );
}
export function AccountantCard({ year, month }: { year: number; month: number }) {
  const id = useId();
  const { t } = useTranslation('views'),
    permissions = usePermissions();
  const { start, busy, message } = useExport();
  const [from, setFrom] = useState<string | null>(new Date(Date.UTC(year, month - 1, 1)).toISOString().slice(0, 10));
  const [to, setTo] = useState<string | null>(new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10));
  if (!['vat.view', 'payments.view', 'supplier_payments.view'].every((r) => permissions.has(r))) return null;
  return (
    <section className="o-pf-band">
      <h2 className="o-pf-band__title">{t('exportFile.accountant')}</h2>
      <div className="o-pf-bar">
        <label>
          {t('exportFile.from')}
          <DateInput
            id={id + '-from'}
            invalid={!from || (!!to && from > to)}
            value={from}
            onChange={setFrom}
            required
          />
        </label>
        <label>
          {t('exportFile.to')}
          <DateInput id={id + '-to'} invalid={!to || (!!from && from > to)} value={to} onChange={setTo} required />
        </label>
        <button
          type="button"
          className="o-btn o-btn--primary"
          disabled={busy || !from || !to || from > to}
          onClick={() => void start('accountant', { from, to })}
        >
          {t('exportFile.download')}
        </button>
      </div>
      {busy && <span role="status">{t('exportFile.preparing')}</span>}
      {message && <p role="alert">{message}</p>}
    </section>
  );
}
