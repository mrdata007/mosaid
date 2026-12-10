// Paiement (follow-up of the trial cutoffs): Mosaid's own bank account, the same for every client (one platform
// setting, admin only). Owners read it in the trial banners. Here the RIB is only ever shown as its last 4 digits
// (GET /admin/v1/payment-account); saving a new one asks the full 24 digits (key checked here and in the
// database) and a reason for the journal.
import { isValidRib, type AdminPaymentAccountAnswer, type z } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorState, Loading, useToast } from '../../views/states/states';
import { adminErrorKey } from '../api';
import { SafeReasonDialog } from '../SafeReasonDialog';
import { useSafeWrite } from '../useSafeWrite';
import { useAdminSession } from '../session';
import { AdminPage } from '../Shell';
import { useAdminGet } from '../useAdminGet';
import { normalizeDigits } from '../../views/form/parse';

type Account = z.output<typeof AdminPaymentAccountAnswer>;

export function PaymentPage() {
  const { t } = useTranslation('admin');
  const s = useAdminSession();
  const toast = useToast();
  const q = useAdminGet<Account>('/payment-account');
  const [open, setOpen] = useState(false);
  const safe = useSafeWrite(q.data, q.reload, t('payment.checkFirst'));
  const [rib, setRib] = useState('');
  const [clear, setClear] = useState(false);
  const [holder, setHolder] = useState('');
  const [bank, setBank] = useState('');

  const cleanRib = normalizeDigits(rib).replace(/\s+/g, '');
  const ribOk = clear || isValidRib(cleanRib);
  const holderOk = holder.trim().length >= 2 && holder.trim().length <= 120;
  const bankOk = bank.trim() === '' || (bank.trim().length >= 2 && bank.trim().length <= 80);

  function start() {
    if (safe.busy) return;
    safe.begin('rib');
    setRib('');
    setClear(false);
    setHolder(q.data?.holder ?? '');
    setBank(q.data?.bank ?? '');
    setOpen(true);
  }

  async function save(reason: string) {
    const done = await safe.run('rib', (clientEventId) =>
      s.api.write('/payment-account', { rib: clear ? null : cleanRib, holder: holder.trim(), bank: bank.trim() === '' ? null : bank.trim() }, { reason, clientEventId }),
    );
    if (!done) return;
    setOpen(false);
    toast.success(t('payment.saved'));
    q.reload();
  }

  return (
    <AdminPage title={t('menu.payment')}>
      {safe.error && !open && (
        <p className="mo-adm-alert" role="alert">
          {safe.error}
        </p>
      )}
      {q.loading && !q.data ? (
        <Loading />
      ) : q.error ? (
        <ErrorState error={q.error} message={t(adminErrorKey(q.error))} onRetry={q.reload} />
      ) : (
        <section aria-busy={q.loading || undefined}>
          <h2>{t('payment.title')}</h2>
          <p className="mo-adm-muted">{t('payment.intro')}</p>
          <dl>
            <dt>{t('payment.holder')}</dt>
            <dd>{q.data?.holder}</dd>
            <dt>{t('payment.bank')}</dt>
            <dd>{q.data?.bank ?? t('payment.bankNone')}</dd>
            <dt>{t('payment.rib')}</dt>
            <dd>{q.data?.last4 ? <bdi dir="ltr">{t('payment.ribMasked', { last4: q.data.last4 })}</bdi> : t('payment.ribNone')}</dd>
          </dl>
          {s.isAdmin && (
            <button type="button" className="o-btn o-btn--primary" onClick={start}>
              {t('payment.edit')}
            </button>
          )}
        </section>
      )}
      {open && (
        <SafeReasonDialog safe={safe} title={t('payment.editTitle')} ready={ribOk && holderOk && bankOk} onClose={() => setOpen(false)} onConfirm={(reason) => void save(reason)}>
          <div className="mo-auth__field">
            <label htmlFor="payment-holder">{t('payment.holderLabel')}</label>
            <input id="payment-holder" className="mo-adm-input" value={holder} onChange={(e) => setHolder(e.target.value)} />
          </div>
          <div className="mo-auth__field">
            <label htmlFor="payment-bank">{t('payment.bankLabel')}</label>
            <input id="payment-bank" className="mo-adm-input" value={bank} onChange={(e) => setBank(e.target.value)} />
          </div>
          <div className="mo-auth__field">
            <label htmlFor="payment-rib">{t('payment.ribLabel')}</label>
            <input
              id="payment-rib"
              className="mo-adm-input"
              inputMode="numeric"
              dir="ltr"
              autoComplete="off"
              disabled={clear}
              value={rib}
              onChange={(e) => setRib(e.target.value)}
            />
            <p className="mo-adm-reason__help">{t('payment.ribHelp')}</p>
            {!clear && cleanRib.length > 0 && !isValidRib(cleanRib) && (
              <p className="mo-adm-alert" role="alert">
                {t('payment.ribInvalid')}
              </p>
            )}
          </div>
          <label>
            <input type="checkbox" checked={clear} onChange={(e) => setClear(e.target.checked)} /> {t('payment.clear')}
          </label>
        </SafeReasonDialog>
      )}
    </AdminPage>
  );
}
