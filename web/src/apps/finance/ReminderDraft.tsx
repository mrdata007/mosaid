import type { WeeklyMoneyRow } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatBigIntMoney } from '../../i18n/format';
import { Dialog } from '../../views/dialog/Dialog';
import { formatDateValue } from '../../views/list/widgets';

// Local draft only. No outgoing message, tracking event, URL or persistent storage.
export function ReminderDraft({ row, close }: { row: WeeklyMoneyRow; close: () => void }) {
  const { t } = useTranslation('accueil');
  const [text, setText] = useState(() => t('weekly.draft.body', {
    party: row.party, reference: row.reference, date: formatDateValue(row.dueDate), amount: formatBigIntMoney(row.centimes),
  }));
  const [feedback, setFeedback] = useState<'copied' | 'manual' | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback('copied');
    } catch {
      setFeedback('manual');
    }
  }
  return (
    <Dialog title={t('weekly.draft.title')} onClose={close} centered buttons={[
      { label: t('weekly.draft.copy'), primary: true, disabled: !text.trim(), onClick: () => void copy() },
      { label: t('weekly.draft.close'), onClick: close },
    ]}>
      <label className="o-finance-draft">
        {t('weekly.draft.hint')}
        <textarea className="o-field__input" rows={6} value={text}
          onChange={e => { setText(e.target.value); setFeedback(null); }} />
      </label>
      {feedback && <p role="status">{t(`weekly.draft.${feedback}`)}</p>}
    </Dialog>
  );
}
