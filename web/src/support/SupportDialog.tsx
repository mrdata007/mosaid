import { useEffect, useId, useRef, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPhone } from '../i18n/format';
import { CloseIcon } from '../views/icons-shell';
import { mailtoHref, ONBOARDING_PRICING_URL, telHref, whatsappHref } from './contact';
import { useSupportContact } from './SupportContext';
import './support.css';

export default function SupportDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('common');
  const contact = useSupportContact();
  const box = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const before = useRef<Element | null>(null);
  const titleId = useId();

  const mail = mailtoHref(contact.email);
  const tel = telHref(contact.phone);
  const wa = whatsappHref(contact.whatsapp);

  useEffect(() => {
    before.current = document.activeElement;
    closeBtn.current?.focus();
    return () => {
      if (before.current instanceof HTMLElement) before.current.focus();
    };
  }, []);

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !box.current) return;
    const items = Array.from(box.current.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]'));
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first?.focus();
    }
  }

  return (
    <div
      className="mo-support-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={box} className="mo-support-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onKeyDown}>
        <header className="mo-support-dialog__header">
          <h2 id={titleId} className="mo-support-dialog__title">
            {t('support.title')}
          </h2>
          <button ref={closeBtn} type="button" className="mo-support-dialog__close" aria-label={t('support.close')} onClick={onClose}>
            <CloseIcon />
          </button>
        </header>
        <div className="mo-support-dialog__body">
          <p className="mo-support-dialog__intro">{t('support.intro')}</p>
          <ul className="mo-support-dialog__list">
            {mail && (
              <li className="mo-support-dialog__item">
                <span className="mo-support-dialog__label">{t('support.email')}</span>
                <a className="mo-support-dialog__action" href={mail}>
                  <bdi dir="ltr">{contact.email}</bdi>
                </a>
              </li>
            )}
            {tel && contact.phone && (
              <li className="mo-support-dialog__item">
                <span className="mo-support-dialog__label">{t('support.phone')}</span>
                <a className="mo-support-dialog__action" href={tel}>
                  <bdi dir="ltr">{formatPhone(contact.phone)}</bdi>
                </a>
              </li>
            )}
            {wa && contact.whatsapp && (
              <li className="mo-support-dialog__item">
                <span className="mo-support-dialog__label">{t('support.whatsapp')}</span>
                <a className="mo-support-dialog__action" href={wa} target="_blank" rel="noopener noreferrer">
                  <bdi dir="ltr">{formatPhone(contact.whatsapp)}</bdi>
                </a>
              </li>
            )}
            {contact.hours && (
              <li className="mo-support-dialog__item">
                <span className="mo-support-dialog__label">{t('support.hours')}</span>
                <p className="mo-support-dialog__hours">{contact.hours}</p>
              </li>
            )}
          </ul>
          <section className="mo-support-dialog__offer" aria-label={t('support.onboardingTitle')}>
            <h3 className="mo-support-dialog__offer-title">{t('support.onboardingTitle')}</h3>
            <p className="mo-support-dialog__offer-text">{t('support.onboardingOffer')}</p>
            <a className="mo-support-dialog__offer-link" href={ONBOARDING_PRICING_URL} target="_blank" rel="noopener noreferrer">
              {t('support.onboardingLink')}
            </a>
          </section>
        </div>
        <footer className="mo-support-dialog__footer">
          <button type="button" className="o-btn o-btn--secondary" onClick={onClose}>
            {t('support.close')}
          </button>
        </footer>
      </div>
    </div>
  );
}
