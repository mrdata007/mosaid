// "Envoyer par e-mail" on a quote or a confirmed invoice (flow gap #2; server: POST /v1/sales/send-document).
// Only on the person's click, and only after they have seen what leaves: From "<company> via Mosaid", Reply-To the
// company's own e-mail, To the customer's address (editable), the subject, a short message in French or Arabic
// (editable) and the PDF attachment. Refused with a plain sentence when the company or the customer has no e-mail.
// One send at a time: the button is blocked from the first tap (a ref, not only state) and the server refuses a
// second send of the same document that is running or has just left. A draft quote is marked "Envoyé" and numbered
// by the send itself.
import { SalesSendOutput, SalesSendPrepared, isProForma, salesMailSubject, salesPdfName } from '@erp/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { draftChanged } from '../../api/draft-revision';
import { ApiFailure } from '../../api/errors';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';
import { useLabel, usePermissions } from '../../shell/context';
import { formatDateValue } from '../../views/list/widgets';
import { Dialog } from '../../views/dialog/Dialog';
import { openPdf } from '../../views/preview/pdf';
import { ErrorState, Loading, useFailureReason, useToast } from '../../views/states/states';
import { QUOTE_REFUSALS } from './quote-refusals';
import { defaultSendMessage, type SendKind, type SendLang } from './send-document.messages';
import './send-document.css';

export const SEND_PREPARE_URL = '/v1/sales/send-document/prepare';
export const SEND_URL = '/v1/sales/send-document';

const ADDRESS = /^[^\s@,;<>"']+@[^\s@,;<>"']+\.[^\s@,;<>"']+$/;

type ErrorKey = 'inProgress' | 'quota' | 'unavailable' | 'failed' | 'failedMarked' | 'unknownDelivery' | 'unknownMarked' | 'badAddress' | 'noCompanyEmail' | 'forbidden' | 'changed' | 'tooLarge' | 'generic';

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
    case 'too_large':
      return 'tooLarge';
    default:
      return 'generic';
  }
}

/** `expectedRevision`: the quote as the person has it open (1608); a draft changed since is neither marked as sent nor mailed. */
export function SendDocumentDialog({ kind, id, onClose, credit = false, expectedRevision }: { kind: SendKind; id: string; onClose: () => void; credit?: boolean; expectedRevision?: string }) {
  const { t } = useTranslation('ventes');
  const label = useLabel();
  const client = useApiClient();
  const { transport } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const prep = useQuery({
    queryKey: ['sales-send-prepare', kind, id],
    queryFn: () => client.route(() => transport.post(SEND_PREPARE_URL, { kind, id }), SalesSendPrepared),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  const [to, setTo] = useState<string | null>(null);
  const [lang, setLang] = useState<SendLang | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const sharedReason = useFailureReason(failure);
  const [touched, setTouched] = useState(false);
  const [save, setSave] = useState(true);
  const canEditCustomer = usePermissions().has('partners.edit');
  const sending = useRef(false);
  // the answer is written at the end of a long window, above buttons that never scroll: bring it into view
  const answer = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) answer.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);
  const toField = useRef<HTMLInputElement>(null);
  const messageField = useRef<HTMLTextAreaElement>(null);
  const proForma = isProForma(kind);
  const title = credit ? t('factureForm.actions.sendPrint')
    : proForma ? t('devisForm.actions.proforma')
    : kind === 'order' ? t('send.titleOrder')
    : t(kind === 'quote' ? 'send.titleQuote' : 'send.titleInvoice');
  const [printError, setPrintError] = useState<unknown>(null);
  const print = credit ? [{
    label: t('factureForm.gear.print'), disabled: busy, onClick: () => {
      setPrintError(null);
      void openPdf(transport, 'invoice', id).catch(setPrintError);
    },
  }] : [];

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
  // refused before any form: no company e-mail = no Reply-To, nothing can leave, and the sentence says what to do
  if (p.companyEmail === null) {
    return (
      <Dialog title={title} onClose={onClose} buttons={[...print, { label: t('send.close'), primary: true, onClick: onClose }]} centered>
        <div className="o-send">
          {printError != null && <ErrorState error={printError} reveal />}
          <p className="o-send__alert" role="alert">
            {t('send.errors.noCompanyEmail')}
          </p>
        </div>
      </Dialog>
    );
  }

  const language = lang ?? p.language;
  const address = (to ?? p.customerEmail ?? '').trim();
  const noCardEmail = p.customerEmail === null;
  const wording = credit ? 'credit_note' : kind;
  const text = message ?? defaultSendMessage(wording, language, { customer: p.customerName, company: p.companyName, number: p.displayNumber });
  const subject = salesMailSubject(wording, language, p.displayNumber, p.companyName);
  const addressOk = ADDRESS.test(address);
  const textOk = text.trim() !== '';
  const draftQuote = kind === 'quote' && p.status === 'draft';
  const dir = language === 'ar' ? 'rtl' : 'ltr';
  // the quote PDF rule: a customer who prefers Arabic always gets the Arabic PDF, else it follows the message language
  const attachmentLang: SendLang = kind === 'quote' && p.language === 'ar' ? 'ar' : language;

  async function send() {
    if (sending.current) return;
    setTouched(true);
    if (!addressOk || !textOk) {
      // its sentence is under the field, which may be scrolled away
      (addressOk ? messageField : toField).current?.focus();
      return;
    }
    sending.current = true;
    setBusy(true);
    setError(null);
    let marked: boolean | undefined;
    let unknown = false;
    try {
      await client.route(async () => {
        const res = await transport.post(SEND_URL, { kind, id, to: address, language, message: text.trim(), saveToCustomer: canEditCustomer && noCardEmail && save, ...(expectedRevision ? { expectedRevision } : {}) });
        if (res.status >= 400 && res.body && typeof res.body === 'object') {
          if ('markedSent' in res.body && typeof res.body.markedSent === 'boolean') marked = res.body.markedSent;
          unknown = 'deliveryUnknown' in res.body && res.body.deliveryUnknown === true;
        }
        return res;
      }, SalesSendOutput);
      await qc.invalidateQueries();
      toast.success(t('send.sent', { to: address }));
      onClose();
    } catch (e) {
      const key = errorKeyOf(e);
      // Save the confirmed state before invalidating the preview. A refetch now shows a sent
      // quote, even when no PDF was delivered. Older API responses lack markedSent.
      const numbered = marked ?? (draftQuote && key === 'failed');
      const uncertain = unknown || (e instanceof ApiFailure && e.code === 'network');
      const warning = uncertain ? (marked ? 'unknownMarked' : 'unknownDelivery')
        : numbered ? 'failedMarked' : key;
      setError(warning);
      setFailure(e);
      const stale = draftChanged(e);
      sending.current = key === 'inProgress' || uncertain || stale;
      if (stale || numbered || key === 'failed' || uncertain) await qc.invalidateQueries();
    } finally {
      setBusy(false);
    }
  }

  // Refused (the quote has no line, its project is closed…): the reason, in the words of the quote's own screen or the shared ones; the
  // server refuses only before the mail leaves (sales-send/routes.ts), so nothing was sent. A failure nobody knows says "Réessayez".
  const own = kind === 'quote' && failure instanceof ApiFailure ? QUOTE_REFUSALS[failure.code] : undefined;
  const reason = own ? label(own) : sharedReason;
  const answerText = error === null ? null
    : error === 'generic' && reason ? `${reason} ${t('send.errors.nothingSent')}`
    : t(`send.errors.${error}`);

  return (
    <Dialog
      title={title}
      onClose={onClose}
      buttons={[
        { label: busy ? t('send.sending') : t('send.send'), primary: true, disabled: busy || draftChanged(failure) || error === 'inProgress' || error === 'unknownDelivery' || error === 'unknownMarked', onClick: () => void send() },
        ...print,
        { label: t('send.cancel'), onClick: onClose },
      ]}
      centered
    >
      <div className="o-send">
        {printError != null && <ErrorState error={printError} reveal />}
        <p className="o-send__note">{t('send.intro')}</p>
        {proForma && <p className="o-send__note">{t('send.proformaNote')}</p>}
        {draftQuote && <p className="o-send__note">{t('send.draftNote')}</p>}
        {noCardEmail && <p className="o-send__note">{t('send.noCardEmail')}</p>}
        {p.lastSentAt && (
          <p className="o-send__note" data-tone="warn">
            {t('send.lastSent', { date: formatDateValue(p.lastSentAt.slice(0, 10)) })}
          </p>
        )}
        <div className="o-send__field">
          <label className="o-send__label" htmlFor="send-to">
            {t('send.to')}
          </label>
          <input
            ref={toField}
            id="send-to"
            className="o-send__input"
            type="email"
            dir="ltr"
            inputMode="email"
            autoComplete="off"
            maxLength={254}
            value={to ?? p.customerEmail ?? ''}
            aria-invalid={touched && !addressOk ? true : undefined}
            aria-describedby={touched && !addressOk ? 'send-to-err' : undefined}
            onChange={(e) => setTo(e.target.value)}
          />
          {touched && !addressOk && (
            <span id="send-to-err" className="o-send__alert" role="alert">
              {t('send.errors.badAddress')}
            </span>
          )}
          {canEditCustomer && noCardEmail && (
            <label className="o-send__check">
              <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} /> {t('send.saveToCustomer')}
            </label>
          )}
        </div>
        <div className="o-send__field" role="group" aria-labelledby="send-lang-label">
          <span className="o-send__label" id="send-lang-label">
            {t('send.language')}
          </span>
          <div className="o-send__langs">
            {(['fr', 'ar'] as const).map((l) => (
              <button key={l} type="button" className="o-send__lang" aria-pressed={language === l} onClick={() => setLang(l)}>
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
            ref={messageField}
            id="send-message"
            className="o-send__text"
            dir={dir}
            lang={language}
            maxLength={2000}
            value={text}
            aria-invalid={touched && !textOk ? true : undefined}
            onChange={(e) => setMessage(e.target.value)}
          />
          {touched && !textOk && (
            <span className="o-send__alert" role="alert">
              {t('send.errors.emptyMessage')}
            </span>
          )}
        </div>
        <dl className="o-send__preview" aria-label={t('send.preview')} data-testid="send-preview">
          <p className="o-send__preview-title">{t('send.preview')}</p>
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
            <dd dir="ltr">{draftQuote ? t('send.attachmentAfterNumber') : salesPdfName(kind, p.displayNumber)}</dd>
          </div>
          {attachmentLang !== language && (
            <div className="o-send__row" data-testid="send-attachment-lang">
              <dt>{t('send.attachment')}</dt>
              <dd>{t(`send.attachmentLang.${attachmentLang}`)}</dd>
            </div>
          )}
          <dd className="o-send__body" dir={dir} lang={language} data-testid="send-preview-body">
            {text}
          </dd>
        </dl>
        {answerText && (
          <p className="o-send__alert" role="alert" ref={answer}>
            {answerText}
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
