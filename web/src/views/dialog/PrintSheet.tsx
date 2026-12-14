import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Dialog } from './Dialog';
import './print-sheet.css';

/** Only the explicit preview content goes to paper. Never print the app, its navigation or underlying form. */
export function PrintSheet({ title, print, close, onClose, children }: {
  title: string; print: string; close: string; onClose: () => void; children: ReactNode;
}) {
  const page = <article className="o-print-sheet"><h2>{title}</h2>{children}</article>;
  return (
    <Dialog title={title} onClose={onClose} buttons={[
      { label: print, primary: true, onClick: () => window.print() },
      { label: close, onClick: onClose },
    ]}>
      <div className="o-print-preview">{children}</div>
      {createPortal(<div className="o-print-page" aria-hidden="true">{page}</div>, document.body)}
    </Dialog>
  );
}
