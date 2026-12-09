// Pieces shared by the three diagnostics screens: the catalogue (added to the admin i18n instance on import, so no
// shared file changes), the URL-held filters, the skeleton loaders, the status pill and the slide-over drawer.
import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import diagnostics from '../../i18n/fr/admin-diagnostics.json';
import { adminI18n } from '../i18n';
import './diagnostics.css';

adminI18n.addResourceBundle('fr', 'adminDiagnostics', diagnostics, true, true);

export const NS = 'adminDiagnostics';
const ELLIPSIS = '…';
type Tr = (key: string, options?: Record<string, unknown>) => string;
/** The catalogue is added at run time (not in the typed resources), so its keys are plain strings here. */
export function useDx(): { t: Tr } {
  const { t } = useTranslation(NS as unknown as 'admin');
  return { t: t as unknown as Tr };
}

/** Filters live in the address (?q=&tab=...): a reload or a shared link shows the same list. A change goes back to page 1. */
export function useUrlFilters<K extends string>(defaults: Record<K, string>) {
  const [sp, setSp] = useSearchParams();
  const values = Object.fromEntries((Object.keys(defaults) as K[]).map((k) => [k, sp.get(k) ?? defaults[k]])) as Record<K, string>;
  const page = Math.max(1, Math.min(10_000, Number.parseInt(sp.get('page') ?? '1', 10) || 1));
  const defaultsRef = useRef(defaults);
  const set = useCallback(
    (patch: Partial<Record<K | 'page', string>>) => {
      setSp(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch) as [string, string][]) {
            if (v === '' || v === (defaultsRef.current as Record<string, string>)[k] || (k === 'page' && v === '1')) next.delete(k);
            else next.set(k, v);
          }
          if (!('page' in patch)) next.delete('page');
          return next;
        },
        { replace: true },
      );
    },
    [setSp],
  );
  const filtered = (Object.keys(defaults) as K[]).some((k) => values[k] !== defaults[k]);
  const reset = useCallback(() => setSp(new URLSearchParams(), { replace: true }), [setSp]);
  return { values, page, set, filtered, reset };
}

/** Skeleton shaped like a table: a header bar and `rows` rows of cells. */
export function TableSkeleton({ rows = 8, cols = 6 }: { rows?: number; cols?: number }) {
  return (
    <div className="mo-dx-skel" role="status" aria-busy="true" aria-live="polite">
      <span className="mo-dx-sr">{ELLIPSIS}</span>
      {Array.from({ length: rows + 1 }, (_, r) => (
        <div key={r} className="mo-dx-skel__row" data-head={r === 0 || undefined}>
          {Array.from({ length: cols }, (_, c) => (
            <span key={c} className="mo-dx-skel__cell" style={{ inlineSize: `${c === 0 ? 24 : 10 + ((r * 7 + c * 13) % 12)}%` }} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Skeleton shaped like a status card. */
export function CardSkeleton() {
  return (
    <div className="mo-dx-card" aria-busy="true">
      <span className="mo-dx-skel__cell" style={{ inlineSize: '45%' }} />
      <span className="mo-dx-skel__cell mo-dx-skel__big" />
      <span className="mo-dx-skel__cell" style={{ inlineSize: '70%' }} />
      <span className="mo-dx-skel__cell" style={{ inlineSize: '55%' }} />
    </div>
  );
}

export type Tone = 'success' | 'danger' | 'warning' | 'neutral' | 'info';

/** Colour AND text, never colour alone. */
export function Pill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className="o-badge mo-dx-pill" data-tone={tone}>
      {children}
    </span>
  );
}

/** Empty state with one clear next action. */
export function EmptyState({ title, help, action }: { title: string; help: string; action?: { label: string; onClick: () => void } }) {
  return (
    <div className="mo-dx-empty">
      <h2>{title}</h2>
      <p className="mo-dx-note">{help}</p>
      {action && (
        <button type="button" className="o-btn o-btn--primary" onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}

/** Slide-over from the inline-end edge: the list behind keeps its scroll and its filters (state is in the address). Esc closes. */
export function Drawer({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const { t } = useDx();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      prev?.focus?.();
    };
  }, [onClose]);
  return (
    <div className="mo-dx-drawer">
      <button type="button" className="mo-dx-drawer__scrim" aria-label={t('audit.close')} tabIndex={-1} onClick={onClose} />
      <aside ref={ref} className="mo-dx-drawer__panel" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <header className="mo-dx-drawer__head">
          <h2 className="mo-dx-drawer__title">{title}</h2>
          <button type="button" className="o-btn o-btn--secondary" onClick={onClose}>
            {t('audit.close')}
          </button>
        </header>
        <div className="mo-dx-drawer__body">{children}</div>
      </aside>
    </div>
  );
}

/** Seconds -> "3 h 12 min", "2 j 4 h", "5 min". */
export function formatAge(t: (k: string, o?: Record<string, unknown>) => string, seconds: number | null): string {
  if (seconds === null) return '';
  const m = Math.floor(seconds / 60);
  if (m < 60) return t('infra.ageMinutes', { n: m });
  const h = Math.floor(m / 60);
  if (h < 48) return t('infra.ageHours', { h, m: m % 60 });
  return t('infra.ageDays', { d: Math.floor(h / 24), h: h % 24 });
}
