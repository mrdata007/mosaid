import { MoneyEmailDraft, MoneyEmailResult, type ReceivableRow, type z } from '@erp/contract';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';

type Status = z.output<typeof MoneyEmailResult>['status'];

// Mounted for one revision and company only. Review is a deliberate request,
// not a cached query. Neither query retries nor agent commits can send mail.
export function EmailReminder({ row, reload }: { row: ReceivableRow; reload: (status: Status) => void }) {
  const { t } = useTranslation('accueil');
  const client = useApiClient();
  const { transport } = useSession();
  const [draft, setDraft] = useState<z.output<typeof MoneyEmailDraft> | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'unavailable' | 'disabled'>('idle');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function request() {
    if (pending.current) return;
    const current = new AbortController();
    pending.current = current;
    setState('busy');
    const selection = { invoiceId: row.invoiceId, revision: row.revision };
    try {
      if (!draft) {
        const result = await client.route(() => transport.post('/v1/finance/review-email', selection, undefined, current.signal), MoneyEmailDraft);
        if (!current.signal.aborted) {
          setDraft(result);
          setState('idle');
        }
      } else {
        const body = { ...selection, approval: draft.approval, confirm: true };
        const result = await client.route(() => transport.post('/v1/finance/send-email', body), MoneyEmailResult);
        if (!current.signal.aborted) reload(result.status);
      }
    } catch (error) {
      if (current.signal.aborted) return;
      if (error instanceof ApiFailure && error.code === 'mail_unavailable') setState('disabled');
      else if (draft) reload('unknown');
      else setState('unavailable');
    } finally {
      if (!draft) pending.current = null;
    }
  }

  if (state === 'disabled') return <p role="status">{t('moneyReceivables.emailDisabled')}</p>;
  if (state === 'unavailable') return <p role="alert">{t('moneyReceivables.emailUnavailable')}</p>;
  return <>
    <small>{t('moneyReceivables.emailHint')}</small>
    {draft && <>
      <div>{t('moneyReceivables.from')} <bdi dir="ltr">{draft.from}</bdi></div>
      <div>{t('moneyReceivables.to')} <bdi dir="ltr">{draft.to}</bdi></div>
      <div>{t('moneyReceivables.subject')} <bdi lang={draft.language}>{draft.subject}</bdi></div>
      <p lang={draft.language} dir={draft.language === 'ar' ? 'rtl' : 'ltr'}>{draft.text}</p>
    </>}
    <button key={draft ? 'confirm' : 'review'} type="button" className="o-btn o-btn--primary" disabled={state === 'busy'}
      onClick={() => void request()}>
      {t(draft ? 'moneyReceivables.confirmEmail' : 'moneyReceivables.reviewEmail')}
    </button>
  </>;
}
