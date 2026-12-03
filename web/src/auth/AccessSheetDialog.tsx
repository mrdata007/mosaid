// 0193 "Générer des identifiants" (Paramètres › Utilisateurs, owner or users.manage): POST /v1/auth/credentials
// makes a one-time temporary password (7 days) for the person; the PIN of the admin is asked again (step-up,
// as for a new device). The answer is shown ONCE on the "Fiche d'accès": the app address, the identifier,
// the temporary password, its end, Imprimer / Copier. It lives in this component's state only: never in
// storage, the address bar, a log or the query cache; closing the dialog forgets it (plan §3.5).
import { IssueCredentialsAnswer, IssueCredentialsBody, peopleList, type z } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { request } from '../api/client';
import { ApiFailure } from '../api/errors';
import { LOCALE } from '../i18n';
import { Dialog } from '../views/dialog/Dialog';
import { ErrorState, useToast } from '../views/states/states';
import { authErrorKey } from './messages';
import { PIN_LENGTH, PinField } from './PinField';
import { useSession } from './session';
import './access-sheet.css';

type Sheet = z.output<typeof IssueCredentialsAnswer>;
type Step = { kind: 'ask' } | { kind: 'pin' } | { kind: 'done'; sheet: Sheet };

const untilFmt = new Intl.DateTimeFormat(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Casablanca' });

/** "27/11/2026 10:00" (Casablanca time) from the server's ISO end. */
export function sheetUntil(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : untilFmt.format(d);
}

/** The person this dialog is for (Paramètres' Person, only what the dialog reads). */
export interface SheetPerson {
  userId: string;
  displayName: string;
}

export function AccessSheetDialog({ rec, onClose }: { rec: SheetPerson; onClose: () => void }) {
  const { t } = useTranslation('parametres');
  const tAuth = useTranslation('auth').t;
  const session = useSession();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [step, setStep] = useState<Step>({ kind: 'ask' });
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [pinError, setPinError] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const sending = useRef(false);
  const pinRef = useRef<HTMLInputElement>(null);
  const address = window.location.origin;

  async function issue() {
    const body = IssueCredentialsBody.safeParse({ userId: rec.userId });
    if (!body.success) {
      setFailure(new ApiFailure(0, 'invalid_input'));
      return;
    }
    try {
      const sheet = await request(() => session.transport.post('/v1/auth/credentials', body.data), IssueCredentialsAnswer, false);
      setStep({ kind: 'done', sheet });
      // the badge "Invité · expire le …" (the list never carries the password)
      void queryClient.invalidateQueries({ queryKey: [peopleList.name] });
    } catch (e) {
      // the server asks the admin's PIN again (step-up): ask it here, then make the sheet
      if (e instanceof ApiFailure && e.status === 401 && e.code === 'pin_required') setStep({ kind: 'pin' });
      else {
        // refused or no network (even after a good PIN): back to the first step, the reason said there; "Réessayer"
        // sends again without the PIN while it is still fresh (the server asks it again otherwise)
        setFailure(e);
        setStep({ kind: 'ask' });
      }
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
        // the emptied PIN field takes the focus again (never left on the body)
        pinRef.current?.focus();
        return;
      }
      setPin('');
      await issue();
    });

  /** The refusal in plain French (the generic sentence of ErrorState otherwise, e.g. no network). */
  const failureText = (e: unknown): string | undefined => {
    if (!(e instanceof ApiFailure)) return undefined;
    if (e.code === 'other_company') return t('accessSheet.otherCompany');
    if (e.code === 'owner_transfer_pending') return t('users.errors.ownerTransferPending');
    if (e.status === 403 || e.code === 'not_found' || e.code === 'invalid_event') return t('accessSheet.forbidden');
    return undefined;
  };

  // closing forgets the sheet (the state goes with the component)
  const close = () => {
    setStep({ kind: 'ask' });
    onClose();
  };

  async function copy(sheet: Sheet) {
    const text = [
      t('accessSheet.title'),
      `${t('accessSheet.address')} : ${address}`,
      `${t('accessSheet.login')} : ${sheet.login}`,
      `${t('accessSheet.password')} : ${sheet.temporaryPassword}`,
      t('accessSheet.until', { date: sheetUntil(sheet.expiresAt) }),
      t('accessSheet.once'),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopyFailed(false);
      toast.success(t('accessSheet.copied'));
    } catch {
      // not a success: the admin must copy it by hand before closing (the note stays in the dialog)
      setCopyFailed(true);
      toast.warning(t('accessSheet.copyByHand'));
    }
  }

  if (step.kind === 'done') {
    const { sheet } = step;
    return (
      <Dialog
        key="done"
        title={t('accessSheet.title')}
        onClose={close}
        buttons={[
          { label: t('accessSheet.print'), primary: true, onClick: () => window.print() },
          { label: t('accessSheet.copy'), onClick: () => void copy(sheet) },
          { label: t('accessSheet.close'), onClick: close },
        ]}
      >
        <div className="mo-sheet" data-testid="access-sheet">
          <p className="mo-sheet__head">{t('accessSheet.for', { name: rec.displayName })}</p>
          <dl className="mo-sheet__lines">
            <dt>{t('accessSheet.address')}</dt>
            <dd dir="ltr">{address}</dd>
            <dt>{t('accessSheet.login')}</dt>
            <dd dir="ltr">{sheet.login}</dd>
            <dt>{t('accessSheet.password')}</dt>
            <dd dir="ltr" className="mo-sheet__password">
              {sheet.temporaryPassword}
            </dd>
          </dl>
          <p>{t('accessSheet.until', { date: sheetUntil(sheet.expiresAt) })}</p>
          <p>{t('accessSheet.once')}</p>
        </div>
        <p className="o-settings__desc mo-sheet__warn" role="note">
          {t('accessSheet.shownOnce')}
        </p>
        {copyFailed && (
          <p className="o-field__error" role="alert">
            {t('accessSheet.copyByHandNote')}
          </p>
        )}
        <p className="o-settings__desc">{t('accessSheet.handOver')}</p>
      </Dialog>
    );
  }

  if (step.kind === 'pin') {
    return (
      <Dialog
        key="pin"
        title={t('accessSheet.generate')}
        onClose={close}
        buttons={[
          { label: t('accessSheet.confirmPin'), primary: true, disabled: busy || pin.length !== PIN_LENGTH, onClick: () => void confirmPin() },
          { label: t('accessSheet.cancel'), onClick: close },
        ]}
      >
        <p>{t('accessSheet.pinHelp')}</p>
        <PinField label={tAuth('pin.label')} value={pin} onChange={setPin} invalid={pinError !== null} inputRef={pinRef} autoFocus />
        {pinError && (
          <p className="o-field__error" role="alert">
            {pinError}
          </p>
        )}
      </Dialog>
    );
  }

  return (
    // a key per step: each step is a new dialog, which puts the focus inside it again (Dialog focuses on mount)
    <Dialog
      key="ask"
      title={t('accessSheet.generate')}
      onClose={close}
      buttons={[
        { label: t(failure !== null ? 'accessSheet.retry' : 'accessSheet.create'), primary: true, disabled: busy, onClick: () => void run(issue) },
        { label: t('accessSheet.cancel'), onClick: close },
      ]}
    >
      <p>{t('accessSheet.help', { name: rec.displayName })}</p>
      <p className="o-settings__desc">{t('accessSheet.replaces')}</p>
      {failure !== null && <ErrorState error={failure} message={failureText(failure)} />}
    </Dialog>
  );
}
