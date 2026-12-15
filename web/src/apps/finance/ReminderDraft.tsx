import { moneyReceivableCheck, type WeeklyMoneyRow } from '@erp/contract';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '../../api/query';
import { formatBigIntMoney } from '../../i18n/format';
import { Dialog } from '../../views/dialog/Dialog';
import { formatDateValue } from '../../views/list/widgets';

// Local draft only. No outgoing message, tracking event, URL or persistent storage.
export function ReminderDraft({ row, revision }: { row: WeeklyMoneyRow; revision: string }) {
  const { t } = useTranslation('accueil');
  const client = useApiClient();
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<'copied' | 'manual' | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  function close() {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
    setText(null);
    setFeedback(null);
  }

  // A promise or pause can change without changing the weekly balance revision.
  async function verify(copyText: string | null) {
    if (pending.current) return;
    const check = new AbortController();
    pending.current = check;
    setBusy(true);
    setFeedback(null);
    try {
      const { valid } = await client.callOp(moneyReceivableCheck, { invoiceId: row.id, revision }, check.signal);
      if (check.signal.aborted) return;
      if (!valid) return setBlocked(true);
      if (copyText === null) {
        setText(t('weekly.draft.body', {
          party: row.party, reference: row.reference, date: formatDateValue(row.dueDate), amount: formatBigIntMoney(row.centimes),
        }));
      } else {
        try {
          await navigator.clipboard.writeText(copyText);
          if (!check.signal.aborted) setFeedback('copied');
        } catch {
          if (!check.signal.aborted) setFeedback('manual');
        }
      }
    } catch {
      if (!check.signal.aborted) setBlocked(true);
    } finally {
      if (!check.signal.aborted) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  if (blocked) return <small role="alert">{t('weekly.draft.blocked')}</small>;
  return (
    <>
      <button type="button" className="o-weekly-draft" onClick={() => void verify(null)} aria-disabled={busy}
        aria-label={t('weekly.draft.forInvoice', { reference: row.reference })}>{t('weekly.draft.title')}</button>
      {text !== null && <Dialog title={t('weekly.draft.title')} onClose={close} centered buttons={[
        { label: t('weekly.draft.copy'), primary: true, disabled: busy || !text.trim(), onClick: () => void verify(text) },
        { label: t('weekly.draft.close'), onClick: close },
      ]}>
        <label className="o-finance-draft">
          {t('weekly.draft.hint')}
          <textarea className="o-field__input" rows={6} value={text} readOnly={busy}
            onChange={e => { setText(e.target.value); setFeedback(null); }} />
        </label>
        {feedback && <p role="status">{t(`weekly.draft.${feedback}`)}</p>}
      </Dialog>}
    </>
  );
}
