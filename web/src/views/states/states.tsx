// The four states every screen has (plan W6): loading skeleton, empty, error + retry, success toast.
import { Component, createContext, useCallback, useContext, useEffect, useMemo, useState, type ErrorInfo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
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

type ErrorKey = 'errors.timeout' | 'errors.cancelled' | 'errors.network' | 'errors.packOff' | 'errors.planLocked' | 'errors.planUpgrade' | 'errors.creditHold' | 'errors.forbidden' | 'errors.notFound' | 'errors.busy' | 'errors.recoveryNumberingHold' | 'errors.generic';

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
  if (e.code === 'rate_limited') return 'errors.busy';
  return 'errors.generic';
}

/**
 * `message` = a plain sentence the screen already has for this refusal (else the code's generic text). The
 * plan's refusals (0060) are said with the strip's words, never a code: read-only = the sentence for this
 * person (owner / others), blocked = the lock page's.
 */
export function ErrorState({ error, onRetry, message, shape = 'danger', hideForbiddenRetry = false }: {
  error: unknown; onRetry?: () => void; message?: string; shape?: 'danger' | 'warn'; hideForbiddenRetry?: boolean;
}) {
  const { t } = useTranslation();
  const plan = usePlan();
  const requestId = error instanceof ApiFailure ? error.requestId : undefined;
  if (message === undefined && error instanceof ApiFailure && error.code === 'account_read_only') message = t(readOnlyKey(plan), { ns: 'plan' });
  if (message === undefined && error instanceof ApiFailure && error.code === 'account_blocked') message = t('blocked.title', { ns: 'plan' });
  return (
    <div className="o-state o-state--error" role="alert">
      <Shape s={shape} className="o-state__shape" />
      <p className="o-state__title">{message ?? t(errorKey(error))}</p>
      {requestId && <p className="o-state__help">{t('errors.requestId', { id: requestId })}</p>}
      {onRetry && !(hideForbiddenRetry && error instanceof ApiFailure && error.status === 403) && (
        <button type="button" className="o-btn o-btn--secondary" onClick={onRetry}>
          {t('states.retry')}
        </button>
      )}
    </div>
  );
}

/** Catches a render crash in one screen; the navbar stays usable. */
export class ErrorBoundary extends Component<{ children: ReactNode; fallback: (reset: () => void) => ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(_error: unknown, _info: ErrorInfo): void {
    // Nothing is sent anywhere (no third-party script); the screen shows the error state.
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback(() => this.setState({ failed: false })) : this.props.children;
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
