// Statusbar (catalogue V-03 §2): action buttons on the left (primary first), the record's steps as
// chevrons on the right; the current step is highlighted. While an action runs, all buttons are disabled.
import { useLabel } from '../../shell/context';
import type { FormAction, Step } from './types';

export function Statusbar<R>({
  actions,
  primaryId,
  steps,
  current,
  busy,
  onAction,
  onStep,
}: {
  actions: FormAction<R>[];
  primaryId?: string | null | undefined;
  steps: Step[];
  current: string;
  busy: boolean;
  onAction: (a: FormAction<R>) => void;
  /** Steps are buttons (e.g. CRM stages): a click moves the record there. */
  onStep?: ((stepId: string) => void) | undefined;
}) {
  const label = useLabel();
  return (
    <div className="o-statusbar">
      <div className="o-statusbar__buttons">
        {actions.map((a) => (
          <button
            key={a.id}
            type="button"
            className={(primaryId === undefined ? a.primary : primaryId === a.id) ? 'o-btn o-btn--primary' : 'o-btn o-btn--secondary'}
            // a stub is inert, except one that opens a preview screen (V9 e-mail composer, replica build only)
            aria-disabled={(a.stub && !a.opens) || undefined}
            disabled={busy}
            onClick={() => (!a.stub || a.opens) && onAction(a)}
          >
            {label(a.labelKey)}
          </button>
        ))}
      </div>
      <ol className="o-statusbar__steps" aria-label={steps.map((s) => s.text ?? label(s.labelKey)).join(' / ')}>
        {steps.map((s) => (
          <li key={s.id} className="o-statusbar__step" aria-current={s.id === current ? 'step' : undefined}>
            {onStep && s.id !== current ? (
              <button type="button" className="o-statusbar__step-btn" disabled={busy} onClick={() => onStep(s.id)}>
                {s.text ?? label(s.labelKey)}
              </button>
            ) : (
              (s.text ?? label(s.labelKey))
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
