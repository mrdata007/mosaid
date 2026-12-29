// The four states every screen has (plan W6): loading skeleton, empty, error + retry, success toast.
import { Component, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { getI18n, useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { Link } from 'react-router';
import { isMissingFile, reloadPage, useAutoRetry } from '../../lib/recovery';
import type views from '../../i18n/fr/views.json';
import { Shape } from '../../mosaid/Shape';
import { readOnlyKey, usePlan } from '../../plan/context';
import { CloseIcon } from '../icons-shell';
import './states.css';

export function Loading({ rows = 3 }: { rows?: number }) {
  const { t } = useTranslation();
  return (
    <div className="o-state o-state--loading" role="status" aria-busy="true" aria-label={t('states.loading')}>
      {Array.from({ length: rows }, (_, i) => (
        <span key={i} className="o-skeleton" />
      ))}
    </div>
  );
}

export interface EmptyAction {
  label: string;
  onClick: () => void;
}

/**
 * `action` = the one primary next step (e.g. "Nouveau"); `secondary` = the other way in (e.g. "Importer depuis Excel");
 * `icon` = a small drawing above the title. All optional: without them it is the plain title + help.
 */
export function Empty({ title, help, action, secondary, icon }: { title?: string; help?: string; action?: EmptyAction; secondary?: EmptyAction; icon?: ReactNode }) {
  const { t } = useTranslation();
  const heading = title ?? (help || t('states.empty'));
  const sub = title ? help : undefined;
  return (
    <div className="o-state o-state--empty">
      {icon && <span className="o-state__icon" aria-hidden="true">{icon}</span>}
      <p className="o-state__title">{heading}</p>
      {sub && <p className="o-state__help">{sub}</p>}
      {(action || secondary) && (
        <div className="o-state__actions">
          {action && <button type="button" className="o-btn o-btn--primary" onClick={action.onClick}>{action.label}</button>}
          {secondary && <button type="button" className="o-btn o-btn--secondary" onClick={secondary.onClick}>{secondary.label}</button>}
        </div>
      )}
    </div>
  );
}

/**
 * Refusals any screen can meet, said with their reason: the person has something to correct, and "Réessayez" alone never helped.
 * The sentences are views:refusals, one per refusal code: they load with the screens, not in the first load, which has nothing to
 * refuse. Each must stay true on every screen; one that can say it more precisely keeps its own words (a form: saveErrorKeys,
 * errorKeys), which win.
 */
type RefusalKey = `views:refusals.${keyof typeof views.refusals}`;

/** The reason of a refusal the person can correct; undefined for every other failure (no connection, no right, a server error). */
function refusalKey(e: unknown): RefusalKey | undefined {
  if (!(e instanceof ApiFailure)) return undefined;
  const key = `views:refusals.${e.code}`;
  return getI18n().exists(key) ? (key as RefusalKey) : undefined;
}

type ErrorKey = 'errors.timeout' | 'errors.cancelled' | 'errors.network' | 'errors.packOff' | 'errors.planLocked' | 'errors.planUpgrade' | 'errors.creditHold' | 'errors.forbidden' | 'errors.notFound' | 'errors.busy' | 'errors.server' | 'errors.recoveryNumberingHold' | 'errors.generic' | RefusalKey;

export function errorKey(e: unknown): ErrorKey {
  if (!(e instanceof ApiFailure)) return 'errors.generic';
  if (e.code === 'network' && e.detail === 'timeout') return 'errors.timeout';
  if (e.code === 'network' && e.detail === 'cancelled') return 'errors.cancelled';
  if (e.code === 'network') return 'errors.network';
  // 0175: an app of the construction pack while the company has it off (Paramètres généraux)
  if (e.code === 'pack_off') return 'errors.packOff';
  // 0420 / 0424: a write in a module the company's plan does not include (its reads still run)
  if (e.code === 'plan_module_locked') return 'errors.planLocked';
  // 0972: switching payroll on in a plan without it (Atelier)
  if (e.code === 'plan_upgrade_required') return 'errors.planUpgrade';
  if (e.code === 'recovery_numbering_hold') return 'errors.recoveryNumberingHold';
  // 0186: confirming an order / posting a delivery note for a customer on manual credit hold
  if (e.code === 'credit_hold') return 'errors.creditHold';
  if (e.status === 403) return 'errors.forbidden';
  if (e.status === 404) return 'errors.notFound';
  // busy: two writes met on the same rows, nothing was written
  // 429 without a code: a proxy in front of the server answers it too
  if (e.code === 'rate_limited' || e.code === 'busy' || e.status === 429) return 'errors.busy';
  return refusalKey(e) ?? (e.status >= 500 ? 'errors.server' : 'errors.generic');
}

/**
 * The shared sentence of a failure; null when nobody knows its reason (errors.generic, "Réessayez"). The plan's refusals
 * (0060) are said with the strip's words, never a code: read-only = the sentence for this person (owner / others),
 * blocked = the lock page's.
 */
export function useFailureReason(error: unknown): string | null {
  const { t } = useTranslation();
  const plan = usePlan();
  if (error instanceof ApiFailure && error.code === 'account_read_only') return t(readOnlyKey(plan), { ns: 'plan' });
  if (error instanceof ApiFailure && error.code === 'account_blocked') return t('blocked.title', { ns: 'plan' });
  const key = errorKey(error);
  // typed as one of the default catalogue's keys: a refusal's names its own catalogue
  return key === 'errors.generic' ? null : t(key as 'errors.notFound');
}

/**
 * `message` = a plain sentence the screen already has for this refusal (else the shared one, useFailureReason). `shape`: a
 * refusal to correct has the "watch" triangle, a failure the red square (EPI-014). `reveal` = the answer to a click, drawn
 * away from the button (the top of a long form): it is brought into view when it appears.
 *
 * `onRetry` reads again, it never writes: a failure that can pass by itself (no connection, a server that restarts) calls it
 * without a click until the page comes (lib/recovery.ts), and the turning loop says so.
 */
export function ErrorState({ error, onRetry, message, shape = refusalKey(error) ? 'warn' : 'danger', hideForbiddenRetry = false, reveal = false, back }: {
  error: unknown; onRetry?: () => void; message?: string; shape?: 'danger' | 'warn'; hideForbiddenRetry?: boolean; reveal?: boolean;
  /** The list the record was opened from: offered instead of "Réessayer" when the record does not exist. */
  back?: string;
}) {
  const { t } = useTranslation();
  const reason = useFailureReason(error);
  const file = isMissingFile(error);
  // a screen whose file did not come is not repaired by drawing it again: the page is opened again
  const again = file ? reloadPage : onRetry;
  const auto = useAutoRetry(error, onRetry);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (reveal) box.current?.scrollIntoView?.({ block: 'nearest' });
  }, [reveal, error]);
  const requestId = error instanceof ApiFailure ? error.requestId : undefined;
  const missing = back !== undefined && error instanceof ApiFailure && error.status === 404;
  return (
    <div className="o-state o-state--error" role="alert" ref={box}>
      <Shape s={auto ? 'info' : shape} className={auto ? 'o-state__shape o-loop' : 'o-state__shape'} />
      <p className="o-state__title">{message ?? reason ?? t(file ? 'states.fileMissing' : 'errors.generic')}</p>
      {auto && <p className="o-state__help">{t('states.autoRetry')}</p>}
      {requestId && <p className="o-state__help">{t('errors.requestId', { id: requestId })}</p>}
      {missing && <Link className="o-btn o-btn--secondary" to={back}>{t('creation.back', { ns: 'views' })}</Link>}
      {again && !missing && !(hideForbiddenRetry && error instanceof ApiFailure && error.status === 403) && (
        <button type="button" className="o-btn o-btn--secondary" onClick={again}>
          {t('states.retry')}
        </button>
      )}
    </div>
  );
}

/** The same news as ErrorState's loop, as one line for the cards before the app opens (sign-in, terms). */
export function AutoRetryLine() {
  const { t } = useTranslation();
  return (
    <p className="o-loop-line">
      <Shape s="info" className="o-loop" />
      {t('states.autoRetry')}
    </p>
  );
}

/** Catches a render crash in one screen; the navbar stays usable. */
export class ErrorBoundary extends Component<{ children: ReactNode; fallback: (reset: () => void, error: unknown) => ReactNode }, { failed: boolean; error?: unknown }> {
  override state: { failed: boolean; error?: unknown } = { failed: false };

  static getDerivedStateFromError(error: unknown): { failed: boolean; error: unknown } {
    return { failed: true, error };
  }

  override componentDidCatch(_error: unknown, _info: ErrorInfo): void {
    // Nothing is sent anywhere (no third-party script); the screen shows the error state.
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback(() => this.setState({ failed: false }), this.state.error) : this.props.children;
  }
}

// ---- toast -------------------------------------------------------------------------------------

interface ToastApi {
  success(text: string): void;
  /** A refusal said in plain words (e.g. the account is read-only): same box, the danger shape. */
  warning(text: string): void;
}

const ToastContext = createContext<ToastApi>({ success: () => undefined, warning: () => undefined });

export function useToast(): ToastApi {
  return useContext(ToastContext);
}

export const TOAST_MS = 4000;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ id: number; text: string; tone: 'ok' | 'danger' } | null>(null);
  const success = useCallback((text: string) => setToast({ id: Date.now(), text, tone: 'ok' }), []);
  const warning = useCallback((text: string) => setToast({ id: Date.now(), text, tone: 'danger' }), []);
  const api = useMemo(() => ({ success, warning }), [success, warning]);
  const { t } = useTranslation('shell');

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="o-toasts" role="status" aria-live="polite">
        {toast && (
          <div key={toast.id} className="o-toast" data-tone={toast.tone}>
            <Shape s={toast.tone} />
            <span>{toast.text}</span>
            <button type="button" className="o-toast__close" aria-label={t('toastClose')} onClick={() => setToast(null)}>
              <CloseIcon />
            </button>
          </div>
        )}
      </div>
    </ToastContext.Provider>
  );
}
