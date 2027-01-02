// Modal dialog (catalogue G-13): header with title and close, body, footer buttons left-aligned
// (primary first). Blue is never the dangerous answer: see `answers` below. Focus goes in on open and back to where it was on close; Esc closes; Tab stays inside.
import { useLayoutEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { badDateIn } from '../../lib/bad-date';
import { CloseIcon } from '../icons';
import { showStubs } from '../replica';
import './dialog.css';

const stack: HTMLElement[] = [];

function available(el: HTMLElement): boolean {
  if (el.matches(':disabled, input[type=hidden]') || el.closest('[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"]')) return false;
  for (let parent: HTMLElement | null = el; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
  }
  return true;
}

export function tabStops(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex], [contenteditable]'))
    .filter(el => el.tabIndex >= 0 && available(el));
}

export interface DialogButton {
  label: string;
  onClick: () => void;
  /** The main button. A mistyped date in the window holds it back (lib/bad-date.ts). */
  primary?: boolean;
  /** A second button that also saves what the window holds ("Enregistrer & créer"): held back the same way. */
  saves?: boolean;
  /** Deletes, cancels or ends something: drawn in red after the safe answers, never blue (see `answers`). */
  destructive?: boolean;
  disabled?: boolean;
  /** Set by `answers`: the way out drawn as the main button. A mistyped date never holds it back. */
  leaves?: boolean;
  /** Drawn inert in the replica build only (e.g. the e-mail composer's Envoyer: no e-mail is ever sent). */
  stub?: boolean;
  icon?: ReactNode;
}

/**
 * The window rule of the whole app (owner, 2026-12-22): the safe answer comes first, blue and focused, so Enter never
 * destroys; the dangerous one comes after it, in red. A lone way out called "Annuler" or "Fermer" becomes "Retour":
 * beside "Annuler le devis", "Annuler" would mean two things. The replica build keeps its own reference.
 */
export function answers(buttons: DialogButton[], words: { back: string; plain: string[] }): DialogButton[] {
  if (!buttons.some((b) => b.destructive)) return buttons;
  const safe = buttons.filter((b) => !b.destructive);
  const main = safe.find((b) => b.primary) ?? safe[0];
  return [
    ...safe
      .filter((b) => b === main)
      .concat(safe.filter((b) => b !== main))
      .map((b) => ({ ...b, primary: b === main, label: safe.length === 1 && words.plain.includes(b.label) ? words.back : b.label, leaves: !b.primary })),
    ...buttons.filter((b) => b.destructive).map((b) => ({ ...b, primary: false, saves: true })),
  ];
}

/** centered: the box sits in the middle of the frame (V-03-dialog-planifier-activite.jpg: (575 - 405) / 2 = 85). */
export function Dialog({ title, children, buttons, onClose, centered, compact, busy }: {
  title: string;
  children: ReactNode;
  buttons: DialogButton[];
  onClose: () => void;
  centered?: boolean;
  /** A short, single-column form, including forms portalled outside the current view. */
  compact?: boolean;
  busy?: boolean;
}) {
  const { t } = useTranslation('views');
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const shown = showStubs() ? buttons : answers(buttons.filter((b) => !b.stub), { back: t('dialog.back'), plain: [t('dialog.cancel'), t('dialog.close')] });

  useLayoutEffect(() => {
    const root = box.current!;
    const before = document.activeElement;
    stack.push(root);
    const focusInside = () => {
      if (stack.at(-1) !== root || !root.isConnected) return;
      const active = document.activeElement;
      // A PIN step-up owns its own focus trap outside the business dialog.
      const overlay = active?.closest<HTMLElement>('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]');
      if (overlay && overlay !== root && !stack.includes(overlay)) return;
      if (active instanceof HTMLElement && active !== root && root.contains(active) && available(active)) return;
      // never a folded note's mark (src/notes): the window opens on its field, or on the safe answer
      const controls = tabStops(root).filter(el => !el.classList.contains('o-dialog__close') && !el.dataset.fold);
      const first = controls.find(el => el.matches('input, select, textarea')) ?? controls[0] ?? root;
      if (active !== first) first.focus();
    };
    const observer = new MutationObserver(focusInside);
    observer.observe(root, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ['disabled', 'hidden', 'inert', 'aria-disabled', 'aria-hidden', 'class', 'style', 'type', 'tabindex'],
    });
    document.addEventListener('focusin', focusInside);
    focusInside();
    return () => {
      observer.disconnect();
      document.removeEventListener('focusin', focusInside);
      const top = stack.at(-1) === root;
      stack.splice(stack.indexOf(root), 1);
      if (top && before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  function onKey(e: KeyboardEvent) {
    if (!box.current || stack.at(-1) !== box.current) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (!busy) onClose();
      return;
    }
    if (e.defaultPrevented || e.key !== 'Tab') return;
    const items = tabStops(box.current);
    const index = items.findIndex(el => el === document.activeElement);
    if (index < 0 || index === (e.shiftKey ? 0 : items.length - 1)) {
      e.preventDefault();
      ((e.shiftKey ? items.at(-1) : items[0]) ?? box.current).focus();
    }
  }

  return (
    <div className="o-dialog-backdrop" data-centered={centered || undefined}>
      <div
        ref={box}
        tabIndex={-1}
        className="o-dialog"
        data-bureau={compact && !showStubs() ? 'dialog' : undefined}
        role="dialog"
        aria-modal="true"
        aria-busy={busy || undefined}
        aria-labelledby={id}
        onKeyDown={onKey}
      >
        <header className="o-dialog__header">
          <h2 id={id} className="o-dialog__title">
            {title}
          </h2>
          <button type="button" className="o-dialog__close" aria-label={t('dialog.close')} disabled={busy} onClick={onClose}>
            <CloseIcon />
          </button>
        </header>
        <div className="o-dialog__body">{children}</div>
        <footer className="o-dialog__footer">
          {shown
            .filter((b) => !b.stub || showStubs())
            .map((b) => (
              <button
                key={b.label}
                type="button"
                className={b.primary ? 'o-btn o-btn--primary' : 'o-btn o-btn--secondary'}
                data-destructive={b.destructive || undefined}
                disabled={busy || b.disabled}
                aria-disabled={b.stub || undefined}
                onClick={b.stub ? undefined : (b.primary && !b.leaves) || b.saves ? () => { if (!badDateIn(box.current)) b.onClick(); } : b.onClick}
              >
                {b.icon}
                {b.label}
              </button>
            ))}
        </footer>
      </div>
    </div>
  );
}
