// Small shared pieces of the Chantiers screens: the progress bar, the request status pill, a refusal sentence, the
// labelled row of a dialog, the big phone button (Ali 19: icon + short word, few choices per screen).
import { useId, type ReactNode } from 'react';
import { Shape } from '../../mosaid/Shape';
import { useLabel } from '../../shell/context';
import type { LabelKey } from '../registry';
import { siteCode, type SiteCode } from './events';
import { barPercent, ck, formatBp, REQUEST_SHAPE, REQUEST_TONE, statusKey, type SiteRequestStatus } from './logic';

/** Physical progress (chantiers.progress): a bar and the figure; nothing when the server has none. */
export function Progress({ bp }: { bp: number | null }) {
  const label = useLabel();
  if (bp === null) return <span className="o-cw-muted">{label(ck('progress.none'))}</span>;
  return (
    <span className="o-cw-progress">
      <span className="o-cw-progress__bar" role="progressbar" aria-label={label(ck('progress.label'))} aria-valuemin={0} aria-valuemax={100} aria-valuenow={barPercent(bp)}>
        <span className="o-cw-progress__fill" style={{ inlineSize: `${barPercent(bp)}%` }} />
      </span>
      <span className="o-cw-progress__text" dir="ltr">
        {formatBp(bp)}
      </span>
    </span>
  );
}

export function RequestBadge({ status }: { status: SiteRequestStatus }) {
  const label = useLabel();
  return (
    <span className="o-badge" data-tone={REQUEST_TONE[status]} data-s={REQUEST_SHAPE[status]}>
      <Shape s={REQUEST_SHAPE[status]} />
      {label(statusKey(status))}
    </span>
  );
}

/** A refusal said in plain words (chantiers:errors.*). own: the window's own key for a code. */
export function Refusal({ error, own }: { error: unknown; own?: Partial<Record<SiteCode, string>> }) {
  const label = useLabel();
  if (error === null || error === undefined) return null;
  return (
    <p className="o-cw-refusal" role="alert">
      {label(ck(`errors.${own?.[siteCode(error)] ?? siteCode(error)}`))}
    </p>
  );
}

/** One labelled row of a Chantiers dialog. */
export function Row({ labelKey, children }: { labelKey: LabelKey; children: (id: string) => ReactNode }) {
  const label = useLabel();
  const id = useId();
  return (
    <div className="o-field">
      <label className="o-field__label" htmlFor={id}>
        {label(labelKey)}
      </label>
      <div className="o-field__value">{children(id)}</div>
    </div>
  );
}

export type BigIcon = 'ask' | 'list' | 'box' | 'use' | 'count' | 'send';

/** The drawn glyph of a big phone button (stroke icons, currentColor). */
function Glyph({ icon }: { icon: BigIcon }) {
  const d: Record<BigIcon, ReactNode> = {
    ask: <path d="M12 5v14M5 12h14" />,
    list: <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />,
    box: <path d="M3 7l9-4 9 4-9 4-9-4zM3 7v10l9 4 9-4V7M12 11v10" />,
    use: <path d="M4 20l7-7M14 4l6 6-8 8-6-6zM14 4l-2 2" />,
    count: <path d="M5 4h14v16H5zM9 9h6M9 13h6M9 17h3" />,
    send: <path d="M5 12h14M13 6l6 6-6 6" />,
  };
  return (
    <svg className="o-cw-big__icon" data-icon={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {d[icon]}
    </svg>
  );
}

/** A big clear button: icon + one short word (the site chief's phone). */
export function BigButton({ icon, labelKey, onClick, primary, disabled }: { icon: BigIcon; labelKey: LabelKey; onClick: () => void; primary?: boolean; disabled?: boolean }) {
  const label = useLabel();
  return (
    <button type="button" className="o-cw-big" data-primary={primary || undefined} onClick={onClick} disabled={disabled}>
      <Glyph icon={icon} />
      <span className="o-cw-big__word">{label(labelKey)}</span>
    </button>
  );
}
