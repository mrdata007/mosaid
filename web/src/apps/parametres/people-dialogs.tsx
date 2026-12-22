// The dialogs of a person's form (Paramètres › Utilisateurs):
// - "Ajouter un appareil": a one-time enrolment code (POST /v1/auth/enrolments, owner or users.manage, PIN again)
//   shown as a link and a QR in the page. Mosaid never sends it (no e-mail, no SMS, Ali): the admin shows the QR
//   to the person in front of him or passes the link himself. The code lives in this dialog only (never stored,
//   never logged) and dies after 10 minutes or one use.
// - "Réinitialiser le PIN" / "Débloquer": people.reset_pin / people.unlock name the phone that may choose the new
//   PIN (an active phone or browser of that person, 0041); the PIN of the admin is asked again by the client.
// - The person's devices (tab "Appareils"): revoke one (devices.revoke, PIN again).
import { CreateEnrolmentAnswer, CreateEnrolmentBody, devicesList, devicesRevoke, peopleResetPin, peopleUnlock } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { Shape } from '../../mosaid/Shape';
import { useTranslation } from 'react-i18next';
import { request } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { authErrorKey } from '../../auth/messages';
import { PIN_LENGTH, PinField } from '../../auth/PinField';
import { useSession } from '../../auth/session';
import { Dropdown } from '../../views/Dropdown';
import { MoreIcon } from '../../views/icons';
import { Dialog } from '../../views/dialog/Dialog';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { defaultDeviceLabel, deviceKind, ENROL_MINUTES, enrolLink, pinDevicesOf, type Person } from './logic';
import { qrMatrix, qrPath } from './qr';

/** The QR of a text, drawn as one SVG path (quiet zone included). */
export function QrCode({ text, label }: { text: string; label: string }) {
  const m = qrMatrix(text, 'M');
  const n = m.length + 8;
  return (
    <svg className="mo-admin__qr" viewBox={`0 0 ${n} ${n}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={n} height={n} fill="#ffffff" />
      <path d={qrPath(m)} fill="#000000" />
    </svg>
  );
}

type EnrolStep = { kind: 'form' } | { kind: 'pin' } | { kind: 'done'; link: string; shortCode: string | null; shortAsked: boolean };

/** 1086: a person proposed as the new owner cannot be reset, unlocked or given a device meanwhile. */
const pendingTransferText = (t: (key: 'users.errors.ownerTransferPending') => string, e: unknown): string | undefined =>
  e instanceof ApiFailure && e.code === 'owner_transfer_pending' ? t('users.errors.ownerTransferPending') : undefined;

/** 123456789012 -> "1234 5678 9012" (Western digits, read left to right). */
export const groupShortCode = (code: string): string => code.replace(/(\d{4})(?=\d)/g, '$1 ');

export function EnrolDialog({ rec, onClose }: { rec: Person; onClose: () => void }) {
  const { t } = useTranslation('parametres');
  const tAuth = useTranslation('auth').t;
  const session = useSession();
  const queryClient = useQueryClient();
  const toast = useToast();
  const labelId = useId();
  const [label, setLabel] = useState(() => defaultDeviceLabel(rec, { phoneOf: (name) => t('enrol.phoneOf', { name }), shop: t('enrol.shopPhone') }));
  const [step, setStep] = useState<EnrolStep>({ kind: 'form' });
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [pinError, setPinError] = useState<string | null>(null);
  // #372: with the installable app on for the company (the session says so), the admin may ask for a typed
  // 12-digit code too (optional, off by default); it is made by the same call and shown once, here only
  const canTypeCode = session.pwa === 'on';
  const [withShortCode, setWithShortCode] = useState(false);
  const shortCodeId = useId();
  const sending = useRef(false);

  async function create() {
    const wantsShort = canTypeCode && withShortCode;
    const body = CreateEnrolmentBody.safeParse({ forUserId: rec.userId, isShop: rec.isShopAccount, label, ...(wantsShort ? { withShortCode: true } : {}) });
    if (!body.success) {
      setFailure(new ApiFailure(0, 'invalid_input'));
      return;
    }
    try {
      const out = await request(() => session.transport.post('/v1/auth/enrolments', body.data), CreateEnrolmentAnswer, false);
      setStep({ kind: 'done', link: enrolLink(out.code, window.location.origin), shortCode: out.shortCode ?? null, shortAsked: wantsShort });
      void queryClient.invalidateQueries({ queryKey: [devicesList.name] });
    } catch (e) {
      // the server asks the admin's PIN again (step-up): ask it here, then make the code
      if (e instanceof ApiFailure && e.status === 401 && e.code === 'pin_required') setStep({ kind: 'pin' });
      else setFailure(e);
    }
  }

  async function run(fn: () => Promise<void>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await fn();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const confirmPin = () =>
    run(async () => {
      setPinError(null);
      try {
        await session.auth.stepUp(pin);
      } catch (e) {
        setPinError(tAuth(authErrorKey(e)));
        setPin('');
        return;
      }
      setPin('');
      await create();
    });

  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      toast.success(t('enrol.copied'));
    } catch {
      toast.success(t('enrol.copyByHand'));
    }
  }

  if (step.kind === 'done') {
    return (
      <Dialog title={t('enrol.doneTitle', { name: rec.displayName })} onClose={onClose} buttons={[{ label: t('enrol.copy'), primary: true, onClick: () => void copy(step.link) }, { label: t('enrol.close'), onClick: onClose }]}>
        <div className="mo-admin__enrol">
          <QrCode text={step.link} label={t('enrol.qrLabel')} />
          <div className="mo-admin__enrol-text">
            <p>{t('enrol.scan')}</p>
            <input className="o-field__input mo-admin__link" readOnly value={step.link} aria-label={t('enrol.link')} dir="ltr" onFocus={(e) => e.target.select()} />
            {step.shortCode !== null && (
              <>
                <p>{t('enrol.shortCodeIntro')}</p>
                <input className="o-field__input mo-admin__link mo-admin__short-code" readOnly value={groupShortCode(step.shortCode)} aria-label={t('enrol.shortCode')} dir="ltr" onFocus={(e) => e.target.select()} />
              </>
            )}
            {step.shortCode === null && step.shortAsked && <p className="o-field__error" role="alert">{t('enrol.shortCodeOff')}</p>}
            <p className="o-settings__desc">{t('enrol.once', { minutes: ENROL_MINUTES })}</p>
            <p className="o-settings__desc">{t('enrol.neverSent')}</p>
          </div>
        </div>
      </Dialog>
    );
  }

  if (step.kind === 'pin') {
    return (
      <Dialog
        title={t(rec.isShopAccount ? 'enrol.title' : 'users.actions.enrol')}
        onClose={onClose}
        buttons={[
          { label: t('enrol.confirmPin'), primary: true, disabled: busy || pin.length !== PIN_LENGTH, onClick: () => void confirmPin() },
          { label: t('enrol.cancel'), onClick: onClose },
        ]}
      >
        <p>{t('enrol.pinHelp')}</p>
        <PinField label={tAuth('pin.label')} value={pin} onChange={setPin} invalid={pinError !== null} autoFocus />
        {pinError && (
          <p className="o-field__error" role="alert">
            {pinError}
          </p>
        )}
        {failure !== null && <ErrorState error={failure} message={pendingTransferText(t, failure)} />}
      </Dialog>
    );
  }

  return (
    <Dialog
      title={t(rec.isShopAccount ? 'enrol.title' : 'users.actions.enrol')}
      onClose={onClose}
      buttons={[
        { label: t(failure instanceof ApiFailure && failure.code === 'network' ? 'enrol.retry' : 'enrol.create'), primary: true, disabled: busy || label.trim() === '', onClick: () => void run(create) },
        { label: t('enrol.cancel'), onClick: onClose },
      ]}
    >
      <p>{t(rec.isShopAccount ? 'enrol.helpShop' : 'enrol.help', { name: rec.displayName })}</p>
      <div className="o-field">
        <label className="o-field__label" htmlFor={labelId}>
          {t('enrol.label')}
        </label>
        <div className="o-field__value">
          <input id={labelId} className="o-field__input" value={label} maxLength={60} disabled={busy} onChange={(e) => setLabel(e.target.value)} />
        </div>
      </div>
      {canTypeCode && (
        <div className="o-field">
          <label className="o-field__label" htmlFor={shortCodeId}>
            <input id={shortCodeId} type="checkbox" checked={withShortCode} disabled={busy} onChange={(e) => setWithShortCode(e.target.checked)} /> {t('enrol.withShortCode')}
          </label>
          <p className="o-settings__desc">{t('enrol.withShortCodeHelp')}</p>
        </div>
      )}
      <p className="o-settings__desc">{t('enrol.neverSent')}</p>
      {failure !== null && <ErrorState error={failure} message={failure instanceof ApiFailure && failure.status === 403 ? t('enrol.forbidden') : pendingTransferText(t, failure)} />}
    </Dialog>
  );
}

/** "Réinitialiser le PIN" and "Débloquer": the admin picks the person's phone that will choose the new PIN. */
function PinDeviceDialog({ rec, onClose, mode }: { rec: Person; onClose: () => void; mode: 'reset' | 'unlock' }) {
  const { t } = useTranslation('parametres');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const devices = useOp(devicesList, {});
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const choices = pinDevicesOf(devices.data ?? [], rec.userId);
  const chosen = deviceId ?? (choices.length === 1 ? choices[0]!.id : null);

  async function send() {
    if (!chosen || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      if (mode === 'reset') await client.callOp(peopleResetPin, { userId: rec.userId, deviceId: chosen });
      else await client.callOp(peopleUnlock, { userId: rec.userId, deviceId: chosen });
      await queryClient.invalidateQueries();
      toast.success(t(`pinDialog.${mode}.done`, { name: rec.displayName }));
      onClose();
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(false);
    }
  }

  const body = () => {
    if (devices.isPending) return <Loading rows={2} />;
    if (devices.error) return <ErrorState error={devices.error} onRetry={() => void devices.refetch()} />;
    if (choices.length === 0) return <Empty help={t('pinDialog.noDevice')} />;
    return (
      <fieldset className="mo-admin__choices">
        <legend>{t('pinDialog.which')}</legend>
        {choices.map((d) => (
          <label key={d.id} className="mo-admin__choice">
            <input type="radio" name="pin-device" className="o-check" checked={chosen === d.id} onChange={() => setDeviceId(d.id)} />
            {d.label}
            <span className="o-settings__desc">{t(`deviceKind.${deviceKind(d)}`)}</span>
          </label>
        ))}
      </fieldset>
    );
  };

  return (
    <Dialog
      title={t(`pinDialog.${mode}.title`, { name: rec.displayName })}
      onClose={onClose}
      buttons={[
        { label: t(`pinDialog.${mode}.confirm`), primary: true, disabled: busy || !chosen, onClick: () => void send() },
        { label: t('pinDialog.cancel'), onClick: onClose },
      ]}
    >
      <p>{t(`pinDialog.${mode}.help`)}</p>
      {body()}
      {failure !== null && <ErrorState error={failure} message={pendingTransferText(t, failure)} />}
    </Dialog>
  );
}

export const ResetPinDialog = ({ rec, onClose }: { rec: Person; onClose: () => void }) => <PinDeviceDialog rec={rec} onClose={onClose} mode="reset" />;
export const UnlockDialog = ({ rec, onClose }: { rec: Person; onClose: () => void }) => <PinDeviceDialog rec={rec} onClose={onClose} mode="unlock" />;

/** Tab "Appareils" of a person: his phones / browsers / connectors, each revocable (devices.revoke, PIN). */
export function PersonDevices({ rec }: { rec: Person }) {
  const { t } = useTranslation('parametres');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const q = useOp(devicesList, {});
  const [asking, setAsking] = useState<string | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  if (q.isPending) return <Loading rows={2} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const mine = q.data.filter((d) => d.userId === rec.userId);
  if (mine.length === 0) return <Empty help={t('devices.noneForPerson')} />;
  const target = mine.find((d) => d.id === asking);

  async function revoke(id: string) {
    setAsking(null);
    setFailure(null);
    try {
      await client.callOp(devicesRevoke, { deviceId: id });
      await queryClient.invalidateQueries();
      toast.success(t('devices.revoked'));
    } catch (e) {
      setFailure(e);
    }
  }

  return (
    <>
      {failure !== null && <ErrorState error={failure} />}
      <table className="o-list-table mo-admin__devices">
        <thead>
          <tr>
            <th>{t('devices.columns.label')}</th>
            <th>{t('devices.columns.kind')}</th>
            <th>{t('devices.columns.enrolledAt')}</th>
            <th>{t('devices.columns.lastSessionAt')}</th>
            <th>{t('devices.columns.state')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {mine.map((d) => (
            <tr key={d.id}>
              <td><bdi>{d.label}</bdi></td>
              <td data-label={t('devices.columns.kind')}>{t(`deviceKind.${deviceKind(d)}`)}</td>
              <td data-label={t('devices.columns.enrolledAt')}><bdi dir="ltr">{formatDateValue(d.enrolledAt)}</bdi></td>
              <td data-label={t('devices.columns.lastSessionAt')}>{d.lastSessionAt && <bdi dir="ltr">{formatDateValue(d.lastSessionAt)}</bdi>}</td>
              <td data-label={t('devices.columns.state')}>
                <span className="o-badge" data-tone={d.revokedAt ? 'neutral' : 'success'}>
                  <Shape s={d.revokedAt ? 'draft' : 'ok'} />{t(d.revokedAt ? 'devices.state.revoked' : 'devices.state.active')}
                </span>
              </td>
              <td>
                {!d.revokedAt && (
                  <Dropdown label={t('devices.actionsFor', { label: d.label })} button={<MoreIcon />} buttonClassName="o-btn o-btn--secondary" menuClassName="o-menu" align="end">
                    {(close) => <button type="button" role="menuitem" className="o-menu__item" data-destructive onClick={() => { close(); setAsking(d.id); }}>{t('devices.revoke')}</button>}
                  </Dropdown>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {target && (
        <Dialog
          title={t('devices.revokeTitle')}
          onClose={() => setAsking(null)}
          buttons={[
            { label: t('devices.revoke'), destructive: true, onClick: () => void revoke(target.id) },
            { label: t('pinDialog.cancel'), onClick: () => setAsking(null) },
          ]}
        >
          <p>{t('devices.revokeBody', { label: target.label })}</p>
        </Dialog>
      )}
    </>
  );
}
