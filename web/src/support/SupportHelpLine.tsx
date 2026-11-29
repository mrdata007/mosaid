import { useTranslation } from 'react-i18next';
import { formatPhone } from '../i18n/format';
import { mailtoHref, telHref, whatsappHref } from './contact';
import { useSupportContact } from './SupportContext';
import './support.css';

export function SupportHelpLine({ className, textOnly = false }: { className?: string; textOnly?: boolean }) {
  const { t } = useTranslation('common');
  const contact = useSupportContact();
  const mail = mailtoHref(contact.email);
  const tel = telHref(contact.phone);
  const wa = whatsappHref(contact.whatsapp);

  if (!mail && !tel && !wa) return null;

  return (
    <p className={className ? `mo-support-help ${className}` : 'mo-support-help'}>
      <span className="mo-support-help__prefix">{t('support.helpPrefix')}</span>
      {textOnly ? <bdi dir="ltr">{contact.email}</bdi> : mail && (
        <a className="mo-support-help__link" href={mail}>
          <bdi dir="ltr">{contact.email}</bdi>
        </a>
      )}
      {!textOnly && tel && contact.phone && (
        <a className="mo-support-help__link" href={tel}>
          <bdi dir="ltr">{formatPhone(contact.phone)}</bdi>
        </a>
      )}
      {!textOnly && wa && (
        <a className="mo-support-help__link" href={wa} target="_blank" rel="noopener noreferrer">
          {t('support.whatsapp')}
        </a>
      )}
    </p>
  );
}
