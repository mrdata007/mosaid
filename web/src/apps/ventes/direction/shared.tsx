import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Money } from '../../../i18n/Money';
import './review.css';

export function useWords() {
  const { t } = useTranslation('ventes');
  return (key: string) => t(('direction.' + key) as 'direction.quote');
}

const glyphs = {
  back: 'M20 12H4m7-7-7 7 7 7',
  next: 'm9 6 6 6-6 6',
  down: 'm7 10 5 5 5-5',
  check: 'm5 12 4 4L19 6',
  plus: 'M5 12h14M12 5v14',
  search: 'M18 10a7 7 0 1 0-14 0 7 7 0 0 0 14 0Zm-2 5 5 6',
  clock: 'M21 12a9 9 0 1 0-18 0 9 9 0 1 0 18 0ZM12 7v5l3 2',
  date: 'M7 3v4m10-4v4m-14 3h18M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z',
  doc: 'M5 3h10l4 4v14H5zM14 3v5h5M8 12h8m-8 4h6',
  edit: 'm4 16 12-12a2 2 0 0 1 4 4L8 20l-5 1zM14 6l4 4',
  dots: 'M5 12h.2m6.7 0h.2m6.7 0h.2',
  grid: 'M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z',
  sort: 'M8 20V4L4 8m12-4v16l4-4',
};

export function Icon({ name }: { name: keyof typeof glyphs }) {
  return <svg className={'dq-ico dq-' + name + '-icon'} viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor" strokeWidth={name === 'dots' ? 3.5 : 1.8} strokeLinecap="round" strokeLinejoin="round" fill="none"><path d={glyphs[name]} /></svg>;
}

export function Workspace({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const app = document.getElementById('root');
    const old = app?.inert;
    if (app) app.inert = true;
    root.current?.focus({ preventScroll: true });
    return () => { if (app) app.inert = old ?? false; };
  }, []);
  return createPortal(<div className="dq" tabIndex={-1} ref={root}>{children}</div>, document.body);
}

const brand = 'Mosaid';
const missing = '—';

export function Wordmark() {
  return <span className="dq-logo"><img src="/favicon.svg" alt="" />{brand}</span>;
}

export function Amount({ value }: { value?: number | null }) {
  return value == null ? <span>{missing}</span> : <Money centimes={value} />;
}

export function DateValue({ date }: { date?: string | null }) {
  return <bdi dir="ltr">{date ? date.slice(0, 10).split('-').reverse().join('/') : '—'}</bdi>;
}

export function Status({ status }: { status: string }) {
  const word = useWords();
  return <span className="dq-pill" data-status={status}>{word(status)}</span>;
}

export type Action = { name: ReactNode; run: () => void; danger?: boolean };
export type Tools = { primary: Action | null; choices: Action[]; classic: () => void; busy?: boolean };

export function Commands({ primary, choices, classic, busy }: Tools) {
  const word = useWords();
  const [show, toggle] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!show) return;
    const close = (event: Event) => { if (!wrap.current?.contains(event.target as Node)) toggle(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [show]);
  return <div className="dq-commands">
    {primary && <button className="dq-cta" onClick={primary.run} disabled={busy}>{primary.name}</button>}
    <div className="dq-pop" ref={wrap} onKeyDown={e => {
      if (e.key === 'Escape') { toggle(false); opener.current?.focus(); }
    }} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) toggle(false); }}>
      <button className="dq-more" ref={opener} aria-expanded={show} aria-label={word('more')} onClick={() => toggle(!show)}><Icon name="dots" /></button>
      {show && <div className="dq-options">
        {[...choices, { name: word('classic'), run: classic }].map((x, i) =>
          <button key={i} disabled={busy} data-danger={x.danger} onClick={() => { toggle(false); x.run(); }}>{x.name}</button>)}
      </div>}
    </div>
  </div>;
}

export function Initials({ name }: { name: string }) {
  const letters = name.trim().split(/\s+/).slice(0, 2).map(s => s[0]).join('').toLocaleUpperCase();
  return <span className="dq-avatar" aria-hidden="true">{letters}</span>;
}

export function Flourish() {
  return <svg className="dq-flourish" viewBox="0 0 880 360" preserveAspectRatio="none" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.2">
    {Array.from({ length: 36 }, (_, i) => <path key={i} d={'M-10 ' + (402 + i * 3) + ' C270 ' + (430 - i * 11) + ' 400 ' + (-190 + i * 14) + ' 645 ' + (35 + i * 6) + ' S895 ' + (325 - i * 15) + ' 965 ' + (-120 + i * 4)} />)}
  </svg>;
}
