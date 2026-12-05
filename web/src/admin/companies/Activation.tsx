// The activation link on the admin screens (1380; contract/src/activation.ts). From our own records, no tracking pixel:
// Envoyé / Ouvert / Activé / Expiré (+ Non envoyé, Fiche d'accès), the address masked, and the one-click
// « Renvoyer le lien » (admin, the program sending mail): the old link dies, a new one is made and mailed; a corrected
// address can be typed (a typo only means "never activated"). Shown on the company page and on a converted request.
// The token never reaches this screen.
import { AdminActivationAnswer, AdminResendActivationAnswer, SetupEmail, type AdminActivationRow, type z } from '@erp/contract';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '../../views/states/states';
import { AdminFailure, adminErrorKey } from '../api';
import { formatDateTime } from '../i18n';
import { ReasonDialog } from '../ReasonDialog';
import { useAdminSession } from '../session';
import { useAdminGet } from '../useAdminGet';

export type ActivationRow = z.output<typeof AdminActivationRow>;

const TONE: Record<ActivationRow['status'], string> = {
  not_sent: 'warning',
  sent: 'info',
  opened: 'info',
  activated: 'success',
  expired: 'danger',
  sheet: 'neutral',
};

/** The latest link of each seat of these companies (one GET; nothing is asked for an empty list). */
export function useActivation(companyIds: string[]) {
  const key = companyIds.join(',');
  const q = useAdminGet<z.output<typeof AdminActivationAnswer>>('/activation', { companies: key || undefined });
  return { rows: key === '' ? [] : (q.data?.rows ?? []), reload: q.reload };
}

export function ActivationBadge({ row }: { row: ActivationRow }) {
  const { t } = useTranslation('admin');
  const until = formatDateTime(row.expiresAt);
  const detail =
    row.status === 'activated'
      ? t('activation.detailActivated', { at: formatDateTime(row.usedAt) })
      : row.status === 'not_sent'
        ? t('activation.detailNotSent', { email: row.emailMasked, until })
        : t('activation.detail', { email: row.emailMasked, until });
  return (
    <span className="mo-adm-inline">
      <span className="o-badge" data-tone={TONE[row.status]} title={detail}>
        {t(`activation.status_${row.status}`)}
      </span>
      <span className="mo-adm-muted">
        {detail}
        {row.status === 'activated' && !row.setupDone ? ` · ${t('activation.setupPending')}` : ''}
      </span>
    </span>
  );
}

/** « Renvoyer le lien »: a reason, and an optional corrected address. */
export function ResendDialog({ row, onClose, onDone }: { row: ActivationRow; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation('admin');
  const s = useAdminSession();
  const toast = useToast();
  const id = useId();
  const [email, setEmail] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const sending = useRef(false);
  const typed = email.trim();
  const emailOk = typed === '' || SetupEmail.safeParse(typed).success;

  async function send(reason: string) {
    if (sending.current) return; // one write per click
    sending.current = true;
    setFailure(null);
    try {
      const r = AdminResendActivationAnswer.parse(
        await s.api.write(`/companies/${encodeURIComponent(row.companyId)}/activation/resend`, { userId: row.userId, ...(typed !== '' ? { email: typed } : {}) }, { reason }),
      );
      const a = r.data.activation;
      if (a === null) toast.warning(t('activation.resentReplay'));
      else if (a.status === 'sent') toast.success(t('activation.resent', { email: a.emailMasked }));
      else toast.warning(t('activation.resentFailed'));
      onDone();
      onClose();
    } catch (e) {
      if (e instanceof AdminFailure && e.code === 'no_session') return;
      setFailure(t(adminErrorKey(e)));
    } finally {
      sending.current = false;
    }
  }

  return (
    <ReasonDialog
      title={t('activation.resendTitle', { name: row.personName })}
      ready={emailOk}
      initialReason={t('activation.defaultReason')}
      onClose={onClose}
      onConfirm={(reason) => void send(reason)}
    >
      <p className="mo-adm-reason__help">{t('activation.resendHelp')}</p>
      {failure && (
        <p className="mo-adm-alert" role="alert">
          {failure}
        </p>
      )}
      <div className="mo-auth__field">
        <label htmlFor={id}>{t('activation.fixEmail')}</label>
        <input
          id={id}
          className="mo-adm-input"
          type="email"
          dir="ltr"
          autoComplete="off"
          maxLength={254}
          value={email}
          aria-invalid={!emailOk}
          onChange={(e) => setEmail(e.target.value)}
        />
        <p className="mo-adm-reason__help">{emailOk ? t('activation.fixEmailHint', { email: row.emailMasked }) : t('activation.badEmail')}</p>
      </div>
    </ReasonDialog>
  );
}

/** The status of each seat of one company, with « Renvoyer le lien » for an admin when it is possible. */
export function ActivationCell({ rows, onChanged }: { rows: ActivationRow[]; onChanged: () => void }) {
  const { t } = useTranslation('admin');
  const s = useAdminSession();
  const [resending, setResending] = useState<ActivationRow | null>(null);
  if (rows.length === 0) return null;
  return (
    <>
      {rows.map((r) => (
        <div key={r.userId} className="mo-adm-inline" data-testid="activation-row">
          {rows.length > 1 && <strong>{r.personName}</strong>}
          <ActivationBadge row={r} />
          {s.canMail && r.canResend && (
            <button type="button" className="o-btn o-btn--secondary" aria-label={t('activation.resendFor', { name: r.personName })} onClick={() => setResending(r)}>
              {t('activation.resend')}
            </button>
          )}
        </div>
      ))}
      {resending && <ResendDialog row={resending} onClose={() => setResending(null)} onDone={onChanged} />}
    </>
  );
}
