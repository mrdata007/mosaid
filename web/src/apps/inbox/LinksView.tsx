// W5-5c: Company-side upload links & QR management UI (inbox.manage; owner switch for companies.inbox_public).
import {
  companySetInboxPublic,
  inboxLinksCreate,
  inboxLinksList,
  inboxLinksRevoke,
  inboxLinksRotate,
  inboxPublicStatus,
  type InboxUploadLinkRow,
  type z,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../../api/query';
import { Shape } from '../../mosaid/Shape';
import { Dialog } from '../../views/dialog/Dialog';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { inboxCode, localText } from './logic';
import { qrSvgPath } from './qr';

type LinkRow = z.infer<typeof InboxUploadLinkRow>;

function publicLinkUrl(token: string): string {
  const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  return `${origin}/d/${encodeURIComponent(token)}`;
}

function QrDialog({ link, onClose }: { link: LinkRow; onClose: () => void }) {
  const { t } = useTranslation('inbox');
  const url = link.token ? publicLinkUrl(link.token) : '';
  const qr = url ? qrSvgPath(url) : null;
  return (
    <Dialog title={t('links.qrTitle')} onClose={onClose} buttons={[{ label: t('links.close'), onClick: onClose }]}>
      <div className="o-inbox-links__qr">
        <p className="o-dialog__text">{link.label}</p>
        {qr && (
          <svg
            className="o-inbox-links__qr-svg"
            viewBox={`0 0 ${qr.viewBox} ${qr.viewBox}`}
            role="img"
            aria-label={t('links.qrAlt', { label: link.label })}
          >
            <rect width={qr.viewBox} height={qr.viewBox} fill="#ffffff" />
            <path d={qr.d} fill="#000000" />
          </svg>
        )}
        {url && (
          <p className="o-inbox-links__url">
            <bdi dir="ltr">{url}</bdi>
          </p>
        )}
      </div>
    </Dialog>
  );
}

/** A whole number of days / files from the typed text, clamped to 1..max (30 when empty or not a number). Read on blur and on submit only: the field keeps the text as typed. */
export function limitOf(text: string, max: number): number {
  const n = Math.trunc(Number(text.trim()));
  return text.trim() === '' || !Number.isFinite(n) ? 30 : Math.max(1, Math.min(max, n));
}

export function LinksView() {
  const { t } = useTranslation('inbox');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const labelId = useId();
  const daysId = useId();
  const maxFilesId = useId();

  const statusQ = useOp(inboxPublicStatus, {});
  const linksQ = useOp(inboxLinksList, {});
  const available = statusQ.data?.available === true && !statusQ.isError;
  const enabled = available && statusQ.data?.on === true;

  const [label, setLabel] = useState('');
  const [expiresDays, setExpiresDays] = useState('30');
  const [maxFilesPerDay, setMaxFilesPerDay] = useState('30');
  const [busy, setBusy] = useState(false);
  const [qrLink, setQrLink] = useState<LinkRow | null>(null);

  async function toggleSwitch() {
    if (!statusQ.data || busy || (!available && !statusQ.data.on)) return;
    setBusy(true);
    try {
      await client.callOp(companySetInboxPublic, { on: !statusQ.data.on });
      await queryClient.invalidateQueries();
    } catch (e) {
      toast.warning(t(`errors.${inboxCode(e)}`));
    } finally {
      setBusy(false);
    }
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    const clean = label.trim();
    if (!clean || busy || !enabled) return;
    setBusy(true);
    try {
      const link = await client.callOp(inboxLinksCreate, {
        label: clean,
        partnerType: null,
        partnerId: null,
        expiresDays: limitOf(expiresDays, 365),
        maxFilesPerDay: limitOf(maxFilesPerDay, 500),
        maxBytesPerDay: 52_428_800,
      });
      setLabel('');
      setExpiresDays(String(limitOf(expiresDays, 365)));
      setMaxFilesPerDay(String(limitOf(maxFilesPerDay, 500)));
      if (link.token && link.active) toast.success(t('links.created'));
      else toast.warning(t('links.waiting'));
      await queryClient.invalidateQueries();
    } catch (e2) {
      toast.warning(t(`errors.${inboxCode(e2)}`));
    } finally {
      setBusy(false);
    }
  }

  async function copyLink(token: string) {
    const url = publicLinkUrl(token);
    try {
      await navigator.clipboard.writeText(url);
      toast.success(t('links.copied'));
    } catch {
      toast.success(url);
    }
  }

  async function rotate(id: string) {
    if (busy || !enabled) return;
    setBusy(true);
    try {
      const link = await client.callOp(inboxLinksRotate, { id });
      if (link.token && link.active) toast.success(t('links.rotated'));
      else toast.warning(t('links.waiting'));
      await queryClient.invalidateQueries();
    } catch (e) {
      toast.warning(t(`errors.${inboxCode(e)}`));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    if (busy) return;
    setBusy(true);
    try {
      await client.callOp(inboxLinksRevoke, { id });
      toast.success(t('links.revokedToast'));
      await queryClient.invalidateQueries();
    } catch (e) {
      toast.warning(t(`errors.${inboxCode(e)}`));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="o-inbox-links" aria-label={t('links.title')}>
      <p className="o-inbox__muted">{t('links.help')}</p>

      {statusQ.isError ? (
        <ErrorState error={statusQ.error} onRetry={() => void statusQ.refetch()} />
      ) : statusQ.data && !enabled && (
        <p className="o-form-banner o-inbox-item__banner" role="status" data-tone="warning">
          {available ? t('links.companyOff') : t('links.serverOff')}
        </p>
      )}

      {statusQ.data?.isOwner && (
        <div className="o-inbox-links__switch">
          <span>{t('links.switchLabel')}</span>
          <button type="button" className="o-btn o-btn--secondary" disabled={busy || (!available && !statusQ.data.on)} onClick={() => void toggleSwitch()}>
            {statusQ.data.on ? t('links.switchOn') : t('links.switchOff')}
          </button>
        </div>
      )}

      <form className="o-inbox-links__form" onSubmit={(e) => void onCreate(e)}>
        <div className="o-inbox-links__field">
          <label htmlFor={labelId}>{t('links.labelField')}</label>
          <input
            id={labelId}
            type="text"
            className="o-field__input"
            maxLength={120}
            value={label}
            placeholder={t('links.labelPlaceholder')}
            onChange={(e) => setLabel(e.target.value)}
            required
          />
        </div>
        <div className="o-inbox-links__field o-inbox-links__field--sm">
          <label htmlFor={daysId}>{t('links.expiresField')}</label>
          <input
            id={daysId}
            type="number"
            className="o-field__input"
            dir="ltr"
            value={expiresDays}
            min={1}
            max={365}
            onChange={(e) => setExpiresDays(e.target.value)}
            onBlur={() => setExpiresDays(String(limitOf(expiresDays, 365)))}
          />
        </div>
        <div className="o-inbox-links__field o-inbox-links__field--sm">
          <label htmlFor={maxFilesId}>{t('links.maxFilesField')}</label>
          <input
            id={maxFilesId}
            type="number"
            className="o-field__input"
            dir="ltr"
            value={maxFilesPerDay}
            min={1}
            max={500}
            onChange={(e) => setMaxFilesPerDay(e.target.value)}
            onBlur={() => setMaxFilesPerDay(String(limitOf(maxFilesPerDay, 500)))}
          />
        </div>
        <button type="submit" className="o-btn o-btn--primary" disabled={!enabled || busy || !label.trim()}>
          {t('links.create')}
        </button>
      </form>

      {linksQ.isPending ? (
        <Loading rows={3} />
      ) : linksQ.isError ? (
        <ErrorState error={linksQ.error} onRetry={() => void linksQ.refetch()} />
      ) : linksQ.data.length === 0 ? (
        <Empty title={t('links.empty')} />
      ) : (
        <div className="o-list__scroll">
          <table className="o-list o-inbox__list o-inbox-links__table" data-inbox-cards="">
            <thead>
              <tr>
                <th className="o-list__head">{t('links.colLabel')}</th>
                <th className="o-list__head">{t('links.colStatus')}</th>
                <th className="o-list__head" data-num="">
                  {t('links.colUses')}
                </th>
                <th className="o-list__head">{t('links.colExpires')}</th>
                <th className="o-list__head">{t('links.colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {linksQ.data.map((l) => {
                const statusTone = l.revokedAt ? 'danger' : !l.active ? 'primary' : enabled && l.token ? 'success' : 'warning';
                const statusShape = l.revokedAt ? 'danger' : !l.active ? 'draft' : enabled && l.token ? 'ok' : 'warn';
                const statusText = l.revokedAt ? t('links.revoked') : !l.active ? t('links.expired')
                  : enabled && l.token ? t('links.active') : available && !enabled ? t('links.paused') : t('links.waiting');
                return (
                  <tr key={l.id} className="o-list__row" data-link={l.id}>
                    <td className="o-list__cell" data-col="label" data-phone-label={t('links.colLabel')}>
                      {l.label}
                    </td>
                    <td className="o-list__cell" data-col="status" data-phone-label={t('links.colStatus')}>
                      <span className="o-badge" data-tone={statusTone} data-s={statusShape}>
                        <Shape s={statusShape} />
                        {statusText}
                      </span>
                    </td>
                    <td className="o-list__cell" data-col="uses" data-num="" data-phone-label={t('links.colUses')}>
                      <bdi dir="ltr">{l.useCount}</bdi>
                    </td>
                    <td className="o-list__cell" data-col="expires" data-phone-label={t('links.colExpires')}>
                      <bdi dir="ltr">{localText(l.expiresAtLocal)}</bdi>
                    </td>
                    <td className="o-list__cell" data-col="actions" data-phone-label={t('links.colActions')}>
                      <div className="o-inbox-links__actions">
                        {enabled && l.active && l.token && (
                          <>
                            <button type="button" className="o-btn o-btn--secondary" onClick={() => void copyLink(l.token!)}>
                              {t('links.copy')}
                            </button>
                            <button type="button" className="o-btn o-btn--secondary" onClick={() => setQrLink(l)}>
                              {t('links.qr')}
                            </button>
                          </>
                        )}
                        {!l.revokedAt && (
                          <>
                            <button type="button" className="o-btn o-btn--secondary" disabled={!enabled || busy} onClick={() => void rotate(l.id)}>
                              {t('links.rotate')}
                            </button>
                            <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => void revoke(l.id)}>
                              {t('links.revoke')}
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {enabled && qrLink && <QrDialog link={qrLink} onClose={() => setQrLink(null)} />}
    </section>
  );
}
