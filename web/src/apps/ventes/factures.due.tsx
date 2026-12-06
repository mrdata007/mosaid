// Top strip of a posted customer invoice: "Montant dû 7 040,00 DH · Échéance 16/12/2026" and, past due,
// "En retard de N jours". Display only: the figures are the invoice's own (openCentimes, dueDate, overdueDays);
// null without payments.view (then nothing is drawn, never a 0 of ours). Not drawn in the replica build.
import { useTranslation } from 'react-i18next';
import { Money } from '../../i18n/Money';
import { formatDateValue } from '../../views/list/widgets';
import { showStubs } from '../../views/replica';
import './factures.due.css';

export interface DueStripInvoice {
  kind?: string;
  status: string;
  openCentimes: number | null;
  dueDate: string | null;
  overdueDays: number | null;
}

/** Drawn for a posted invoice (not a credit note) that still has something owed. */
export const showDueStrip = (r: DueStripInvoice): boolean => r.status === 'posted' && r.kind !== 'credit_note' && r.openCentimes !== null && r.openCentimes > 0;

export function InvoiceDueStrip({ rec }: { rec: DueStripInvoice }) {
  const { t } = useTranslation('ventes');
  if (showStubs() || !showDueStrip(rec) || rec.openCentimes === null) return null;
  const late = rec.overdueDays !== null && rec.overdueDays > 0;
  return (
    <div className="mo-due-strip" role="status">
      <div className="mo-due-strip__main">
        <span className="mo-due-strip__label">{t('factureForm.amountDue')}</span>
        <strong className="mo-due-strip__amount">
          <bdi>
            <Money centimes={rec.openCentimes} />
          </bdi>
        </strong>
      </div>
      <div className="mo-due-strip__meta">
        {rec.dueDate && (
          <span className="mo-due-strip__date">
            {t('factureForm.dueOn')} <bdi>{formatDateValue(rec.dueDate)}</bdi>
          </span>
        )}
        {late && <span className="mo-due-strip__chip">{t('factureForm.lateBy', { count: rec.overdueDays ?? 0 })}</span>}
      </div>
    </div>
  );
}
