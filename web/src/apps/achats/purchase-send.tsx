// The attachment and address are previewed before a deliberate click. Only the mail route can
// record an RFQ delivery. Confirming a purchase order remains a separate, explicit operation.
import { PurchaseSendOutput, PurchaseSendPrepared, purchaseMailSubject, purchasePdfName } from '@erp/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { draftChanged, expectedOf } from '../../api/draft-revision';
import { ApiFailure } from '../../api/errors';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';
import { useLabel } from '../../shell/context';
import { formatDateValue } from '../../views/list/widgets';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState, Loading, useToast } from '../../views/states/states';
import type { PurchaseOrder } from './commandes.form';
import '../ventes/send-document.css';

const URL = '/v1/purchases/send-document';
type Lang = 'fr' | 'ar';

// The message language belongs to the recipient. Both templates travel with this lazy
// dialog even if the buyer has only loaded the French interface.
function purchaseMessage(kind: 'rfq' | 'purchase_order', lang: Lang, p: {
  supplierName: string; displayNumber: string | null; companyName: string;
}): string {
  const rfq = kind === 'rfq';
  const number = p.displayNumber ?? '';
  if (lang === 'ar') {
    const body = rfq
      ? 'يرجى تزويدنا بالأسعار وآجال التسليم للمواد الواردة في الملف المرفق.'
      : `نرفق لكم أمر الشراء ${number}. يرجى تأكيد الاستلام.`;
    return [`مرحباً ${p.supplierName}،`, '', body, '', p.companyName].join('\n');
  }
  const body = rfq
    ? 'Merci de nous communiquer vos prix et vos délais de livraison pour les articles du document joint.'
    : `Vous trouverez en pièce jointe notre bon de commande ${number}. Merci de nous confirmer sa réception.`;
  return [`Bonjour ${p.supplierName},`, '', body, '', p.companyName].join('\n');
}

const ADDRESS = /^[^\s@,;<>"']+@[^\s@,;<>"']+\.[^\s@,;<>"']+$/;

type ErrorKey = 'inProgress' | 'quota' | 'unavailable' | 'failed' | 'badAddress' | 'noCompanyEmail' | 'forbidden' | 'changed' | 'generic';

function errorKeyOf(e: unknown): ErrorKey {
  if (!(e instanceof ApiFailure)) return 'generic';
  switch (e.code) {
    case 'send_in_progress':
      return 'inProgress';
    case 'quota_exceeded':
      return 'quota';
    case 'mail_unavailable':
      return 'unavailable';
    case 'mail_send_failed':
      return 'failed';
    case 'invalid_input':
      return 'badAddress';
    case 'company_email_missing':
      return 'noCompanyEmail';
    case 'forbidden_role':
      return 'forbidden';
    case 'invalid_transition':
    case 'not_found':
      return 'changed';
    default:
      return 'generic';
  }
}

export default function PurchaseSendDialog({ rec, onClose }: { rec: PurchaseOrder; onClose: () => void }) {
  const { t, i18n } = useTranslation('ventes');
  const { t: buy } = useTranslation('achats');
  const kind = rec.status === 'draft' ? 'rfq' : 'purchase_order';
  const id = rec.id;
  const title = buy(kind === 'rfq' ? 'mail.titleRfq' : 'form.actions.emailPo');
  const client = useApiClient();
  const { transport } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const label = useLabel();
  const prep = useQuery({
    queryKey: ['purchase-send-prepare', kind, id],
    queryFn: () => client.route(() => transport.post(URL + '/prepare', { kind, id }), PurchaseSendPrepared),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const [to, setTo] = useState<string | null>(null);
  const [language, setLang] = useState<Lang>(() => i18n.language.startsWith('ar') ? 'ar' : 'fr');
  const [messages, setMessages] = useState<Partial<Record<Lang, string>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorKey | null>(null);
  // 1608: the draft is not the one this person read: it is not sent from here any more
  const [stale, setStale] = useState(false);
  const [touched, setTouched] = useState(false);
  const [save, setSave] = useState(false);
  const sending = useRef(false);
  const event = useRef<string | null>(null);
  if (prep.isPending) {
    return (
      <Dialog title={title} onClose={onClose} buttons={[{ label: t('send.close'), onClick: onClose }]} centered>
        <Loading rows={3} />
      </Dialog>
    );
  }
  if (prep.error) {
    return (
      <Dialog title={title} onClose={onClose} buttons={[{ label: t('send.close'), onClick: onClose }]} centered>
        <ErrorState error={prep.error} onRetry={() => void prep.refetch()} />
      </Dialog>
    );
  }

  const p = prep.data;
  if (!p.companyEmail) {
    return (
      <Dialog title={title} onClose={onClose} buttons={[{ label: t('send.close'), onClick: onClose }]} centered>
        <p className="o-send__alert" role="alert">{t('send.errors.noCompanyEmail')}</p>
      </Dialog>
    );
  }

  const address = (to ?? p.supplierEmail ?? '').trim();
  const noCardEmail = p.supplierEmail === null;
  const text = messages[language] ?? purchaseMessage(kind, language, p);
  const subject = purchaseMailSubject(kind, language, p.displayNumber, p.companyName);
  const addressOk = address.length <= 254 && ADDRESS.test(address);
  const textOk = text.trim() !== '';
  const dir = language === 'ar' ? 'rtl' : 'ltr';

  async function send() {
    if (sending.current) return;
    setTouched(true);
    if (!addressOk || !textOk) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    const clientEventId = event.current ??= crypto.randomUUID();
    try {
      const result = await client.route(() => transport.post(URL, {
        kind, id, to: address, language, message: text.trim(), clientEventId,
        saveToSupplier: noCardEmail && p.canSave && save, ...(kind === 'rfq' ? expectedOf(rec) : {}),
      }), PurchaseSendOutput);
      if (result.recorded) toast.success(t('send.sent', { to: address }));
      else toast.warning(buy('mail.historyUnavailable'));
      onClose();
      void qc.invalidateQueries();
    } catch (e) {
      if (draftChanged(e)) {
        setStale(true);
        void qc.invalidateQueries();
        return;
      }
      const key = errorKeyOf(e);
      setError(key);
      // A definite provider rejection closes the reservation. On an uncertain response keep its id.
      if (key === 'failed') event.current = null;
      sending.current = key === 'inProgress';
    } finally {
      setBusy(false);
    }
  }
  const failed = stale ? label('views:refusals.draft_changed') : error && t(`send.errors.${error}` as 'send.errors.generic');
  return (
    <Dialog
      title={title}
      onClose={onClose}
      busy={busy}
      buttons={[
        { label: busy ? t('send.sending') : t('send.send'), primary: true, disabled: busy || stale || error === 'inProgress', onClick: () => void send() },
        { label: t('send.cancel'), onClick: onClose },
      ]}
      centered
    >
      <div className="o-send">
        <p className="o-send__note">{buy(kind === 'rfq' ? 'mail.rfqIntro' : 'mail.orderIntro')}</p>
        {p.lastSentAt && (
          <p className="o-send__note" data-tone="warn">
            {t('send.lastSent', { date: formatDateValue(p.lastSentAt.slice(0, 10)) })}
          </p>
        )}
        <div className="o-send__field">
          <label className="o-send__label" htmlFor="send-to">
            {buy('mail.to')}
          </label>
          <input
            disabled={busy}
            id="send-to"
            className="o-send__input"
            type="email"
            dir="ltr"
            inputMode="email"
            autoComplete="off"
            maxLength={254}
            value={to ?? p.supplierEmail ?? ''}
            aria-invalid={touched && !addressOk ? true : undefined}
            aria-describedby={touched && !addressOk ? 'send-to-err' : undefined}
            onChange={(e) => setTo(e.target.value)}
          />
          {touched && !addressOk && (
            <span id="send-to-err" className="o-send__alert" role="alert">
              {t('send.errors.badAddress')}
            </span>
          )}
          {noCardEmail && p.canSave && (
            <label className="o-send__check">
              <input type="checkbox" disabled={busy} checked={save} onChange={(e) => setSave(e.target.checked)} /> {buy('mail.save')}
            </label>
          )}
        </div>
        <div className="o-send__field" role="group" aria-labelledby="send-lang-label">
          <span className="o-send__label" id="send-lang-label">
            {t('send.language')}
          </span>
          <div className="o-send__langs">
            {(['fr', 'ar'] as const).map((l) => (
              <button key={l} type="button" disabled={busy} className="o-send__lang" aria-pressed={language === l} onClick={() => setLang(l)}>
                {t(`send.lang.${l}`)}
              </button>
            ))}
          </div>
        </div>
        <div className="o-send__field">
          <label className="o-send__label" htmlFor="send-message">
            {t('send.message')}
          </label>
          <textarea
            disabled={busy}
            id="send-message"
            className="o-send__text"
            dir={dir}
            lang={language}
            maxLength={2000}
            value={text}
            aria-invalid={touched && !textOk ? true : undefined}
            onChange={(e) => setMessages({ ...messages, [language]: e.target.value })}
          />
          {touched && !textOk && (
            <span className="o-send__alert" role="alert">
              {t('send.errors.emptyMessage')}
            </span>
          )}
        </div>
        <div className="o-send__preview" data-testid="send-preview">
          <p className="o-send__preview-title">{t('send.preview')}</p>
          <dl aria-label={t('send.preview')}>
            <div className="o-send__row">
              <dt>{t('send.from')}</dt>
              <dd>{t('send.fromValue', { company: p.companyName })}</dd>
            </div>
            <div className="o-send__row">
              <dt>{t('send.replyTo')}</dt>
              <dd dir="ltr">{p.companyEmail}</dd>
            </div>
            <div className="o-send__row">
              <dt>{t('send.toShort')}</dt>
              <dd dir="ltr">{address}</dd>
            </div>
            <div className="o-send__row">
              <dt>{t('send.subject')}</dt>
              <dd dir={dir}>{subject}</dd>
            </div>
            <div className="o-send__row">
              <dt>{t('send.attachment')}</dt>
              <dd dir="ltr">{purchasePdfName(kind, p.displayNumber)}</dd>
            </div>
          </dl>
          <p className="o-send__body" dir={dir} lang={language} data-testid="send-preview-body">{text.trim()}</p>
        </div>
        {failed && (
          <p className="o-send__alert" role="alert">
            {failed}
          </p>
        )}
        {busy && (
          <p className="o-send__note" role="status">
            {t('send.sending')}
          </p>
        )}
      </div>
    </Dialog>
  );
}
