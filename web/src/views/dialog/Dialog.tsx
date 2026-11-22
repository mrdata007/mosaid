// Modal dialog (catalogue G-13): header with title and close, body, footer buttons left-aligned
// (primary first). Focus goes in on open and back to where it was on close; Esc closes; Tab stays inside.
import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CloseIcon } from '../icons';
import { showStubs } from '../replica';
import './dialog.css';

export interface DialogButton {
  label: string;
  onClick: () => void;
  primary?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  /** Drawn inert in the replica build only (e.g. the e-mail composer's Envoyer: no e-mail is ever sent). */
  stub?: boolean;
  icon?: ReactNode;
}

/** centered: the box sits in the middle of the frame (V-03-dialog-planifier-activite.jpg: (575 - 405) / 2 = 85). */
export function Dialog({ title, children, buttons, onClose, centered }: { title: string; children: ReactNode; buttons: DialogButton[]; onClose: () => void; centered?: boolean }) {
  const { t } = useTranslation('views');
  const box = useRef<HTMLDivElement>(null);
  const before = useRef<Element | null>(null);
  const id = useId();

  useEffect(() => {
    before.current = document.activeElement;
    const first = box.current?.querySelector<HTMLElement>('input, select, textarea, .o-dialog__footer button');
    first?.focus();
    return () => {
      if (before.current instanceof HTMLElement) before.current.focus();
    };
  }, []);

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !box.current) return;
    const items = Array.from(box.current.querySelectorAll<HTMLElement>('button:not(:disabled), input, select, textarea, a[href]'));
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first?.focus();
    }
  }

  return (
    <div className="o-dialog-backdrop" data-centered={centered || undefined}>
      <div ref={box} className="o-dialog" role="dialog" aria-modal="true" aria-labelledby={id} onKeyDown={onKey}>
        <header className="o-dialog__header">
          <h2 id={id} className="o-dialog__title">
            {title}
          </h2>
          <button type="button" className="o-dialog__close" aria-label={t('dialog.close')} onClick={onClose}>
            <CloseIcon />
          </button>
        </header>
        <div className="o-dialog__body">{children}</div>
        <footer className="o-dialog__footer">
          {buttons
            .filter((b) => !b.stub || showStubs())
            .map((b) => (
              <button
                key={b.label}
                type="button"
                className={b.primary ? 'o-btn o-btn--primary' : 'o-btn o-btn--secondary'}
                data-destructive={b.destructive || undefined}
                disabled={b.disabled}
                aria-disabled={b.stub || undefined}
                onClick={b.stub ? undefined : b.onClick}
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
