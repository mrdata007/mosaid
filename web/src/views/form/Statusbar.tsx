// Statusbar (catalogue V-03 §2): action buttons on the left (primary first), the record's steps as
// chevrons on the right; the current step is highlighted. While an action runs, all buttons are disabled.
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useLabel } from '../../shell/context';
import { showStubs } from '../replica';
import type { FormAction, Step } from './types';

export function Statusbar<R>({
  actions,
  primaryId,
  links,
  steps,
  current,
  busy,
  locked,
  blocked,
  onAction,
  onStep,
}: {
  actions: FormAction<R>[];
  links?: ReactNode;
  primaryId?: string | null | undefined;
  steps: Step[];
  current: string;
  busy: boolean;
  /** Greyed for another reason than a running action (read-only company). */
  locked?: ((a: FormAction<R>) => boolean) | undefined;
  /** The action that cannot be pressed now (FormAction.blocked) and the words that say why. */
  blocked?: { id: string; whyId: string; why: ReactNode } | null | undefined;
  onAction: (a: FormAction<R>) => void;
  /** Steps are buttons (e.g. CRM stages): a click moves the record there. */
  onStep?: ((stepId: string) => void) | undefined;
}) {
  const label = useLabel();
  const stepsRef = useRef<HTMLOListElement>(null);
  // On a narrow screen the steps scroll sideways: keep the current one in view, and mark when more steps sit past the end.
  useLayoutEffect(() => {
    const ol = stepsRef.current;
    if (!ol) return;
    const cur = ol.querySelector<HTMLElement>('[aria-current="step"]');
    if (cur && ol.scrollWidth > ol.clientWidth) {
      const olBox = ol.getBoundingClientRect();
      const curBox = cur.getBoundingClientRect();
      if (curBox.left < olBox.left || curBox.right > olBox.right) ol.scrollLeft += curBox.left - olBox.left - (olBox.width - curBox.width) / 2;
    }
    const update = () => {
      const more = Math.abs(ol.scrollLeft) + ol.clientWidth < ol.scrollWidth - 1;
      if (more) ol.dataset.overflow = 'end';
      else delete ol.dataset.overflow;
    };
    update();
    ol.addEventListener('scroll', update, { passive: true });
    return () => ol.removeEventListener('scroll', update);
  }, [current, steps.length]);
  const currentIndex = steps.findIndex(s => s.id === current);
  // one solid button: of several actions marked primary, the first; the others are secondary (the replica build keeps all)
  const solid = primaryId !== undefined || showStubs() ? primaryId : actions.find((a) => a.primary)?.id ?? null;
  return (
    <div className="o-statusbar">
      <div className="o-statusbar__buttons">
        {links}
        {actions.map((a) => (
          <button
            key={a.id}
            type="button"
            className={(solid === undefined ? a.primary : solid === a.id) ? 'o-btn o-btn--primary' : 'o-btn o-btn--secondary'}
            // a stub is inert, except one that opens a preview screen (V9 e-mail composer, replica build only)
            aria-disabled={(a.stub && !a.opens) || undefined}
            disabled={busy || locked?.(a) || blocked?.id === a.id}
            aria-describedby={blocked?.id === a.id ? blocked.whyId : undefined}
            onClick={() => (!a.stub || a.opens) && onAction(a)}
          >
            {label(a.labelKey)}
          </button>
        ))}
        {blocked?.why}
      </div>
      <ol ref={stepsRef} className="o-statusbar__steps" aria-label={steps.map((s) => s.text ?? label(s.labelKey)).join(' / ')}>
        {steps.map((s, index) => (
          <li key={s.id} className="o-statusbar__step" data-complete={index < currentIndex || undefined} aria-current={s.id === current ? 'step' : undefined}>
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
