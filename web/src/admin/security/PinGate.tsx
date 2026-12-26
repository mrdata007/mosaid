// The staff PIN step-up on the page. The server decides (it answers 403 pin_required, or pin_not_set, when a
// sensitive action needs the PIN); the page only reacts:
//
//   const { withPin } = usePinGate();
//   await withPin(() => api.write('/companies/…/plan', { state: 'locked' }, { reason }));
//
// withPin runs the action; if the server asks for the PIN it opens the dialog (verify, or create the PIN first
// when there is none), then sends the SAME action again. The dialog is never opened before the server asks:
// within the 60 minutes after a PIN, nothing is asked. Cancel (button, Esc, close) rejects with PinCancelled.
// Errors with a `code` from this client (StaffFailure) or from api.ts (AdminFailure, once it knows the PIN codes)
// are both understood.
import { moroccoFormat } from '@erp/contract';
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { Dialog } from '../../views/dialog/Dialog';
import { useAdminSession } from '../session';
import { PinBoxes, PIN_LENGTH, type PinBoxesHandle } from './PinBoxes';
import { codeOf, PIN_ASK_CODES, setPin, StaffFailure, verifyPin } from './staffClient';
import { useT, type FlagsT } from './t';
import './security.css';

export class PinCancelled extends Error {
  constructor() {
    super('pin_cancelled');
    this.name = 'PinCancelled';
  }
}

export interface PinGateApi {
  withPin<T>(action: () => Promise<T>): Promise<T>;
  /** Opens the "create / change my PIN" dialog (the settings card); resolves when saved, rejects with PinCancelled. */
  openSetup(changing?: boolean): Promise<void>;
}

const Ctx = createContext<PinGateApi | null>(null);

export function usePinGate(): PinGateApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('usePinGate outside PinGateProvider');
  return v;
}

type Mode = { kind: 'verify' } | { kind: 'setup'; changing: boolean };

export function PinGateProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<Mode | null>(null);
  const waiter = useRef<{ resolve: () => void; reject: (e: unknown) => void } | null>(null);

  const ask = useCallback(
    (m: Mode) =>
      new Promise<void>((resolve, reject) => {
        waiter.current?.reject(new PinCancelled());
        waiter.current = { resolve, reject };
        setMode(m);
      }),
    [],
  );
  const finish = (ok: boolean) => {
    const w = waiter.current;
    waiter.current = null;
    setMode(null);
    if (!w) return;
    if (ok) w.resolve();
    else w.reject(new PinCancelled());
  };

  const api = useMemo<PinGateApi>(
    () => ({
      async withPin<T>(action: () => Promise<T>): Promise<T> {
        try {
          return await action();
        } catch (e) {
          const code = codeOf(e);
          if (!PIN_ASK_CODES.has(code)) throw e;
          await ask(code === 'pin_not_set' ? { kind: 'setup', changing: false } : { kind: 'verify' });
          return action();
        }
      },
      openSetup: (changing = false) => ask({ kind: 'setup', changing }),
    }),
    [ask],
  );

  return (
    <Ctx.Provider value={api}>
      {children}
      {mode?.kind === 'verify' && <PinDialog onVerified={() => finish(true)} onCancel={() => finish(false)} onNeedSetup={() => setMode({ kind: 'setup', changing: false })} />}
      {mode?.kind === 'setup' && <SetPinDialog changing={mode.changing} onSaved={() => finish(true)} onCancel={() => finish(false)} />}
    </Ctx.Provider>
  );
}

/** "14:35" in Morocco's time. */
export function clock(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : moroccoFormat('fr-MA', { hour: '2-digit', minute: '2-digit' })(d);
}

/** The French sentence for a refused PIN / password try: remaining attempts, or the lock and when it ends. */
export function pinFailureText(t: FlagsT, e: unknown, kind: 'pin' | 'password' = 'pin'): string {
  if (!(e instanceof StaffFailure)) return t('pin.generic');
  if (e.code === 'pin_locked') {
    if (!e.lockedUntil) return t('pin.lockedNoTime');
    const minutes = Math.max(1, Math.ceil((new Date(e.lockedUntil).getTime() - Date.now()) / 60_000));
    return t('pin.locked', { time: clock(e.lockedUntil), count: minutes });
  }
  if (e.code === 'bad_pin') return t('pin.wrong', { count: e.attemptsLeft ?? 0 });
  if (e.code === 'bad_credentials') return t(kind === 'password' ? 'setup.badPassword' : 'pin.wrong', { count: e.attemptsLeft ?? 0 });
  if (e.code === 'weak_pin') return t('setup.weak');
  if (e.code === 'network') return t('pin.network');
  if (e.code === 'no_session') return t('pin.sessionEnded');
  return t('pin.generic');
}

export function PinDialog({ onVerified, onCancel, onNeedSetup }: { onVerified: () => void; onCancel: () => void; onNeedSetup: () => void }) {
  const t = useT();
  const s = useAdminSession();
  const [pin, setPinValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const boxes = useRef<PinBoxesHandle>(null);
  const inflight = useRef(false);

  async function submit(value: string) {
    if (value.length !== PIN_LENGTH || inflight.current) return;
    inflight.current = true;
    setBusy(true);
    setError('');
    try {
      await verifyPin(value);
      onVerified();
    } catch (e) {
      if (e instanceof StaffFailure && e.code === 'pin_not_set') {
        onNeedSetup();
        return;
      }
      if (e instanceof StaffFailure && e.code === 'no_session') {
        onCancel();
        void s.refresh();
        return;
      }
      setError(pinFailureText(t, e));
      setPinValue('');
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  }

  const change = (next: string) => {
    setPinValue(next);
    if (error) setError('');
    if (next.length === PIN_LENGTH) void submit(next);
  };

  return (
    <Dialog
      title={t('pin.title')}
      centered
      onClose={onCancel}
      buttons={[
        { label: busy ? t('pin.checking') : t('pin.confirm'), primary: true, disabled: busy || pin.length !== PIN_LENGTH, onClick: () => void submit(pin) },
        { label: t('pin.cancel'), onClick: onCancel },
      ]}
    >
      <p className="mo-pin-dialog__intro">{t('pin.intro')}</p>
      <PinBoxes value={pin} onChange={change} disabled={busy} invalid={error !== ''} describedBy="mo-pin-error" handleRef={boxes} />
      <p id="mo-pin-error" className="mo-pin-dialog__error" role="alert">
        {error}
      </p>
    </Dialog>
  );
}

export function SetPinDialog({ changing, onSaved, onCancel }: { changing: boolean; onSaved: () => void; onCancel: () => void }) {
  const t = useT();
  const s = useAdminSession();
  const [password, setPassword] = useState('');
  const [pin, setPinValue] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ready = password !== '' && pin.length === PIN_LENGTH && again.length === PIN_LENGTH && !busy;

  async function save() {
    if (!ready) return;
    if (pin !== again) {
      setError(t('setup.mismatch'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      await setPin(pin, password);
      onSaved();
    } catch (e) {
      if (e instanceof StaffFailure && e.code === 'no_session') {
        onCancel();
        void s.refresh();
        return;
      }
      setError(pinFailureText(t, e, 'password'));
      if (e instanceof StaffFailure && e.code === 'bad_credentials') setPassword('');
      setPinValue('');
      setAgain('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={changing ? t('setup.titleChange') : t('setup.title')}
      centered
      onClose={onCancel}
      buttons={[
        { label: busy ? t('setup.saving') : t('setup.save'), primary: true, disabled: !ready, onClick: () => void save() },
        { label: t('pin.cancel'), onClick: onCancel },
      ]}
    >
      <p className="mo-pin-dialog__intro">{t('setup.intro')}</p>
      <div className="mo-pin-dialog__field">
        <label htmlFor="mo-pin-password">{t('setup.password')}</label>
        <input
          id="mo-pin-password"
          className="mo-pin-dialog__input"
          type="password"
          autoComplete="current-password"
          value={password}
          disabled={busy}
          onChange={(e) => {
            setPassword(e.target.value);
            setError('');
          }}
        />
        <p className="mo-pin-dialog__help">{t('setup.passwordHelp')}</p>
      </div>
      <div className="mo-pin-dialog__field">
        <span id="mo-pin-new-label" className="mo-pin-dialog__label">
          {t('setup.pin')}
        </span>
        <PinBoxes value={pin} onChange={(v) => { setPinValue(v); setError(''); }} disabled={busy} invalid={error !== ''} label={t('setup.pin')} />
      </div>
      <div className="mo-pin-dialog__field">
        <span className="mo-pin-dialog__label">{t('setup.pinAgain')}</span>
        <PinBoxes value={again} onChange={(v) => { setAgain(v); setError(''); }} disabled={busy} invalid={error !== ''} label={t('setup.pinAgain')} describedBy="mo-pin-setup-error" />
      </div>
      <p id="mo-pin-setup-error" className="mo-pin-dialog__error" role="alert">
        {error}
      </p>
    </Dialog>
  );
}
