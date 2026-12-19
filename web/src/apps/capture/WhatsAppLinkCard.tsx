// Self-service WhatsApp phone linking card (1581 + 1584).
// Strictly scoped to the calling member's own numbers (whatsapp.my_links, whatsapp.link_set, whatsapp.link_revoke).
// Never exposes verifyCodeHash or raw backend error codes; uses Western digits (0-9) everywhere.
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { opKey, useOp, useOpMutation } from '../../api/query';
import { useToast } from '../../views/states/states';
import {
  normalizeWesternDigits,
  whatsappLinkRevoke,
  whatsappLinkSet,
  whatsappMyLinks,
  whatsappStatus,
  type WhatsAppMyLinkRow,
} from './ops';

const E164_RE = /^\+[1-9][0-9]{7,14}$/;
const LRI = '\u2066';
const PDI = '\u2069';

function isolateLtr(value: string): string {
  return `${LRI}${value}${PDI}`;
}

interface IssuedCode {
  phoneE164: string;
  verifyCode: string;
  verifyExpiresAt: string;
  issuedAtDataUpdatedAt: number;
}

function sanitizePhone(raw: string): string {
  return normalizeWesternDigits(raw).replace(/[\s\-().]/g, '');
}

function formatTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = String(d.getUTCFullYear());
  return `${dd}/${mo}/${yyyy}`;
}

function waErrorKey(err: unknown): string {
  if (err instanceof ApiFailure) {
    if (err.code === 'already_verified') return 'whatsapp.errors.alreadyVerified';
    if (err.code === 'invalid_input') return 'whatsapp.errors.invalidPhone';
    if (err.code === 'forbidden_role') return 'whatsapp.errors.forbidden';
    if (err.status === 0 || err.code === 'network') return 'whatsapp.errors.network';
  }
  return 'whatsapp.errors.generic';
}

function statusPillClass(status: WhatsAppMyLinkRow['status']): string {
  if (status === 'verified') return 'mo-cap-pill mo-cap-pill--ok';
  if (status === 'pending') return 'mo-cap-pill mo-cap-pill--warn';
  return 'mo-cap-pill mo-cap-pill--neutral';
}

export function WhatsAppLinkCard() {
  const { t } = useTranslation('capture');
  const qc = useQueryClient();
  const toast = useToast();
  const inputId = useId();
  const titleId = useId();

  const [phoneInput, setPhoneInput] = useState('');
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [issued, setIssued] = useState<IssuedCode | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmPhone, setConfirmPhone] = useState<string | null>(null);

  const submittingRef = useRef(false);
  const revokingRef = useRef(false);

  const statusQuery = useOp(whatsappStatus, {}, { retry: false });
  const mosaidNumber = statusQuery.data?.enabled && statusQuery.data.displayNumber ? statusQuery.data.displayNumber : null;
  const waEnabled = mosaidNumber !== null;

  const linksQuery = useOp(whatsappMyLinks, {}, {
    retry: false,
    enabled: waEnabled,
  });
  const linkSet = useOpMutation(whatsappLinkSet);
  const linkRevoke = useOpMutation(whatsappLinkRevoke);

  const issuedResolved =
    issued !== null &&
    (linksQuery.data ?? []).some(
      (r) =>
        r.phoneE164 === issued.phoneE164 &&
        (r.status === 'verified' ||
          (r.status === 'revoked' && linksQuery.dataUpdatedAt > issued.issuedAtDataUpdatedAt)),
    );
  const activeIssued = issuedResolved ? null : issued;

  const hasPending = activeIssued !== null || (linksQuery.data ?? []).some((r) => r.status === 'pending');

  useEffect(() => {
    if (!waEnabled || !hasPending) return undefined;
    const id = window.setInterval(() => {
      void qc.invalidateQueries({ queryKey: opKey(whatsappMyLinks, {}) });
    }, 5000);
    return () => window.clearInterval(id);
  }, [waEnabled, hasPending, qc]);

  if (!mosaidNumber) {
    return null;
  }

  const activeLinks = (linksQuery.data ?? []).filter((row) => row.status !== 'revoked');

  function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    if (submittingRef.current || linkSet.isPending) return;
    setErrorKey(null);
    setCopied(false);

    const cleaned = sanitizePhone(phoneInput);
    if (!E164_RE.test(cleaned)) {
      setErrorKey('whatsapp.errors.invalidPhone');
      return;
    }

    submittingRef.current = true;
    linkSet.mutate(
      { phoneE164: cleaned },
      {
        onSuccess: (res) => {
          setIssued({
            phoneE164: res.phoneE164,
            verifyCode: res.verifyCode,
            verifyExpiresAt: res.verifyExpiresAt,
            issuedAtDataUpdatedAt: linksQuery.dataUpdatedAt,
          });
          setPhoneInput('');
          void qc.invalidateQueries({ queryKey: opKey(whatsappMyLinks, {}) });
        },
        onError: (err) => {
          setErrorKey(waErrorKey(err));
        },
        onSettled: () => {
          submittingRef.current = false;
        },
      },
    );
  }

  async function handleCopyCode() {
    if (!activeIssued) return;
    try {
      await navigator.clipboard.writeText(activeIssued.verifyCode);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  function handleRevoke(phoneE164: string) {
    if (revokingRef.current || linkRevoke.isPending) return;
    setErrorKey(null);
    revokingRef.current = true;
    linkRevoke.mutate(
      { phoneE164 },
      {
        onSuccess: () => {
          setConfirmPhone(null);
          if (issued?.phoneE164 === phoneE164) {
            setIssued(null);
            setCopied(false);
          }
          void qc.invalidateQueries({ queryKey: opKey(whatsappMyLinks, {}) });
          toast.success(t('whatsapp.removedToast'));
        },
        onError: (err) => {
          setErrorKey(waErrorKey(err));
        },
        onSettled: () => {
          revokingRef.current = false;
        },
      },
    );
  }

  return (
    <section className="mo-cap-card mo-cap-wa" aria-labelledby={titleId} data-testid="whatsapp-link-card">
      <div className="mo-cap-wa__head">
        <h2 className="mo-cap-wa__title" id={titleId}>{t('whatsapp.title')}</h2>
        <p className="mo-cap-wa__sub">
          {t('whatsapp.subtitle', { mosaidNumber: isolateLtr(mosaidNumber) })}
        </p>
        <p className="mo-cap-wa__hint">
          <span>{t('whatsapp.mosaidNumberLabel')}</span>
          <strong className="mo-cap-wa__phone" dir="ltr" data-testid="whatsapp-mosaid-number">{mosaidNumber}</strong>
        </p>
      </div>

      <form className="mo-cap-wa__form" onSubmit={handleGenerate} noValidate>
        <div className="mo-cap-field mo-cap-wa__input-wrap">
          <label className="mo-cap-field__label" htmlFor={inputId}>
            {t('whatsapp.phoneLabel')}
          </label>
          <input
            id={inputId}
            type="tel"
            dir="ltr"
            inputMode="tel"
            autoComplete="tel"
            className="mo-cap-input"
            value={phoneInput}
            placeholder={t('whatsapp.phonePlaceholder')}
            disabled={linkSet.isPending}
            onChange={(e) => {
              setPhoneInput(normalizeWesternDigits(e.target.value));
              if (errorKey) setErrorKey(null);
            }}
          />
        </div>
        <button
          type="submit"
          className="mo-cap__btn mo-cap__btn--primary"
          disabled={linkSet.isPending}
        >
          {linkSet.isPending ? t('whatsapp.generating') : t('whatsapp.generateBtn')}
        </button>
      </form>
      <p className="mo-cap-wa__hint">{t('whatsapp.phoneHint')}</p>

      {errorKey && (
        <div className="mo-cap-notice mo-cap-notice--danger" role="alert" data-testid="whatsapp-link-error">
          <span>{t(errorKey as 'whatsapp.errors.generic')}</span>
        </div>
      )}

      {activeIssued && (
        <div className="mo-cap-wa__code-box" role="status" data-testid="whatsapp-verify-code-box">
          <p className="mo-cap-wa__code-title">{t('whatsapp.codeTitle')}</p>
          <div className="mo-cap-wa__code-row">
            <span className="mo-cap-wa__code" dir="ltr" data-testid="whatsapp-verify-code">
              {activeIssued.verifyCode}
            </span>
            <button
              type="button"
              className="mo-cap__btn mo-cap__btn--secondary mo-cap__btn--sm"
              onClick={() => void handleCopyCode()}
            >
              {copied ? t('whatsapp.copied') : t('whatsapp.copyBtn')}
            </button>
          </div>
          <p className="mo-cap-wa__code-help">
            {t('whatsapp.codeInstructions', {
              phone: isolateLtr(activeIssued.phoneE164),
              mosaidNumber: isolateLtr(mosaidNumber),
            })}
          </p>
          <p className="mo-cap-wa__code-exp">
            {t('whatsapp.codeExpires', { time: formatTime(activeIssued.verifyExpiresAt) })}
          </p>
        </div>
      )}

      <div>
        <h3 className="mo-cap-wa__list-title">{t('whatsapp.listTitle')}</h3>
      </div>

      {linksQuery.isPending ? (
        <p className="mo-cap-wa__empty">{t('whatsapp.loading')}</p>
      ) : linksQuery.isError ? (
        <p className="mo-cap-wa__empty">{t('whatsapp.errors.generic')}</p>
      ) : activeLinks.length === 0 ? (
        <p className="mo-cap-wa__empty">{t('whatsapp.empty')}</p>
      ) : (
        <ul className="mo-cap-wa__list" aria-label={t('whatsapp.listTitle')}>
          {activeLinks.map((row) => {
            const confirming = confirmPhone === row.phoneE164;
            return (
              <li key={row.phoneE164} className="mo-cap-wa__item" data-testid={`whatsapp-link-${row.phoneE164}`}>
                <div className="mo-cap-wa__item-info">
                  <div className="mo-cap-wa__item-top">
                    <span className="mo-cap-wa__phone" dir="ltr">{row.phoneE164}</span>
                    <span className={statusPillClass(row.status)}>
                      {t(`whatsapp.status.${row.status}` as 'whatsapp.status.pending')}
                    </span>
                  </div>
                  <span className="mo-cap-wa__meta">
                    {row.status === 'verified'
                      ? t('whatsapp.verifiedAt', { date: formatDate(row.verifiedAt) })
                      : t('whatsapp.pendingExpires', { time: formatTime(row.verifyExpiresAt) })}
                  </span>
                </div>

                {!confirming && (
                  <button
                    type="button"
                    className="mo-cap__btn mo-cap__btn--danger mo-cap__btn--sm"
                    disabled={linkRevoke.isPending}
                    onClick={() => setConfirmPhone(row.phoneE164)}
                  >
                    {t('whatsapp.removeBtn')}
                  </button>
                )}

                {confirming && (
                  <div className="mo-cap-wa__confirm" role="group" aria-label={t('whatsapp.confirmTitle')}>
                    <span className="mo-cap-wa__meta">
                      {t('whatsapp.confirmBody', { phone: isolateLtr(row.phoneE164) })}
                    </span>
                    <div className="mo-cap-wa__confirm-actions">
                      <button
                        type="button"
                        className="mo-cap__btn mo-cap__btn--danger mo-cap__btn--sm"
                        disabled={linkRevoke.isPending}
                        onClick={() => handleRevoke(row.phoneE164)}
                      >
                        {linkRevoke.isPending ? t('whatsapp.removing') : t('whatsapp.confirmYes')}
                      </button>
                      <button
                        type="button"
                        className="mo-cap__btn mo-cap__btn--secondary mo-cap__btn--sm"
                        disabled={linkRevoke.isPending}
                        onClick={() => setConfirmPhone(null)}
                      >
                        {t('whatsapp.confirmCancel')}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
