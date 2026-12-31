// A thin usage bar for the month's AI allowance (1521): fill + tone + icon carry the meaning without the text
// (ok = brand, near = orange with a warning sign, exhausted = red with a lock); the line under it is the backup.
// Drawn from the inline start, so it fills from the right in Arabic.
import type { AiUsageLevel } from '@erp/contract';
import type { ReactNode } from 'react';
import { CheckIcon, LockIcon } from '../views/icons';
import { base, stroke } from '../views/icons-shell';
import './usage-meter.css';

const PCT = ' %';

export function WarnIcon({ className }: { className?: string }) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M8 2.5l6 11H2z" />
      <path {...stroke} d="M8 6.5v3.2" />
      <circle cx="8" cy="11.6" r="0.9" fill="currentColor" />
    </svg>
  );
}

const ICONS: Record<AiUsageLevel, (p: { className?: string }) => ReactNode> = { ok: CheckIcon, near: WarnIcon, exhausted: LockIcon };

export interface UsageMeterProps {
  /** Whole percent 0-100. */
  percent: number;
  level: AiUsageLevel;
  /** Spoken name of the bar ("Mosaid IA ce mois-ci"). */
  label: string;
  /** The short line(s) under the bar. */
  children?: ReactNode;
  className?: string;
}

export function UsageMeter({ percent, level, label, children, className }: UsageMeterProps) {
  const pct = Math.min(100, Math.max(0, Math.round(percent)));
  const Icon = ICONS[level];
  return (
    <div className={className ? `mo-usage ${className}` : 'mo-usage'} data-level={level}>
      <div className="mo-usage__row">
        <Icon className="mo-usage__icon" />
        <span
          className="mo-usage__track"
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          aria-valuetext={`${pct} %`}
        >
          <span className="mo-usage__fill" style={{ inlineSize: `${pct}%` }} />
        </span>
        <bdi className="mo-usage__pct" dir="ltr" aria-hidden="true">
          {pct}{PCT}
        </bdi>
      </div>
      {children && <div className="mo-usage__text">{children}</div>}
    </div>
  );
}
