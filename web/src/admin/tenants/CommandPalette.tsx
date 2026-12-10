// Command palette (Ctrl K / Cmd K, anywhere in the admin shell). Type: companies by name, ICE, owner e-mail or city (server search,
// 200 ms pause, top 8) plus quick actions and page jumps, filtered as you type. Keyboard only works: arrows, Home / End, Enter, Esc;
// Tab stays in the field (the list is driven by aria-activedescendant). Mounted once in the shell: <CommandPalette />.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useAdminSession } from '../session';
import type { SearchAnswer } from './model';
import { useTn } from './parts';
import './tenants.css';

export const PALETTE_EVENT = 'mosaid:palette';
const MIN_CHARS = 2;
const PAUSE_MS = 200;

const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

interface Item {
  id: string;
  group: 'companies' | 'actions' | 'pages';
  label: string;
  meta?: string;
  run: () => void;
}

export function CommandPalette() {
  const { t } = useTn();
  const { t: ta } = useTranslation('admin');
  const nav = useNavigate();
  const s = useAdminSession();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'all' | 'activate'>('all');
  const [text, setText] = useState('');
  const [res, setRes] = useState<{ q: string; rows: SearchAnswer['rows']; failed: boolean } | null>(null);
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const before = useRef<Element | null>(null);
  const uid = useId();
  const signedIn = s.view === 'signed_in';

  const close = useCallback(() => setOpen(false), []);
  const show = useCallback(() => {
    before.current = document.activeElement;
    setText('');
    setRes(null);
    setMode('all');
    setCursor(0);
    setOpen(true);
  }, []);

  // the global keys: Ctrl K / Cmd K toggles, and a custom event opens it (a button can dispatch it)
  useEffect(() => {
    if (!signedIn) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((o) => {
          if (!o) {
            before.current = document.activeElement;
            setText('');
            setRes(null);
            setMode('all');
            setCursor(0);
          }
          return !o;
        });
      }
    };
    const onEvent = () => show();
    window.addEventListener('keydown', onKey);
    window.addEventListener(PALETTE_EVENT, onEvent);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener(PALETTE_EVENT, onEvent);
    };
  }, [signedIn, show]);

  useEffect(() => {
    if (open) input.current?.focus();
    else if (before.current instanceof HTMLElement && before.current.isConnected) before.current.focus();
  }, [open]);

  // server search, debounced; an older answer never replaces a newer one. What is loading or failed is derived, not stored.
  const q = text.trim();
  const searchable = q.length >= MIN_CHARS;
  useEffect(() => {
    if (!open || !searchable) return;
    let live = true;
    const id = setTimeout(() => {
      s.api.get<SearchAnswer>('/tenants/search', { q }).then(
        (a) => live && setRes({ q, rows: a.rows, failed: false }),
        () => live && setRes({ q, rows: [], failed: true }),
      );
    }, PAUSE_MS);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [q, searchable, open, s.api]);
  const hits = useMemo(() => (searchable && res ? res.rows : []), [searchable, res]);
  const state: 'idle' | 'loading' | 'failed' = !searchable ? 'idle' : res?.q !== q ? 'loading' : res.failed ? 'failed' : 'idle';

  const go = useCallback(
    (to: string) => {
      setOpen(false);
      void nav(to);
    },
    [nav],
  );

  const items = useMemo<Item[]>(() => {
    const out: Item[] = hits.map((h) => ({
      id: `c-${h.id}`,
      group: 'companies',
      label: h.name,
      meta: [h.city, t(`palette.matched_${h.matched}`), h.matched === 'email' ? h.ownerEmailMasked : null].filter(Boolean).join(' · '),
      run: () => go(`/abonnements?open=${h.id}${mode === 'activate' ? '&act=1' : ''}`),
    }));
    if (mode === 'activate') return out;
    const q = plain(text.trim());
    const match = (label: string) => q === '' || plain(label).includes(q);
    const actions: Item[] = [
      ...(s.isAdmin ? [{ id: 'a-activate', group: 'actions' as const, label: t('palette.activate'), run: () => (setMode('activate'), setText(''), setRes(null), setCursor(0)) }] : []),
      { id: 'a-dormant', group: 'actions', label: t('palette.dormant'), run: () => go('/abonnements?status=dormant') },
      { id: 'a-renewals', group: 'actions', label: t('palette.renewals'), run: () => go('/renouvellements') },
    ];
    const pages: Item[] = [
      { id: 'p-overview', label: t('menu.overview'), to: '/apercu' },
      { id: 'p-tenants', label: t('menu.tenants'), to: '/abonnements' },
      { id: 'p-renewals', label: t('menu.renewals'), to: '/renouvellements' },
      { id: 'p-companies', label: ta('menu.companies'), to: '/entreprises' },
      { id: 'p-demo', label: ta('menu.demo'), to: '/demandes' },
      { id: 'p-ai', label: ta('menu.ai'), to: '/ia' },
      { id: 'p-health', label: ta('menu.health'), to: '/sante' },
      { id: 'p-audit', label: ta('menu.audit'), to: '/journal' },
      { id: 'p-staff', label: ta('menu.staff'), to: '/equipe' },
      ...(s.isAdmin ? [{ id: 'p-payment', label: ta('menu.payment'), to: '/paiement' }] : []),
    ].map((p) => ({ id: p.id, group: 'pages' as const, label: p.label, run: () => go(p.to) }));
    return [...out, ...actions.filter((a) => match(a.label)), ...pages.filter((p) => match(p.label))];
  }, [hits, mode, text, s.isAdmin, t, ta, go]);

  const safe = items.length === 0 ? -1 : Math.min(cursor, items.length - 1);

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (items.length) setCursor((safe + 1) % items.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length) setCursor((safe - 1 + items.length) % items.length);
    } else if (e.key === 'Home' && items.length) {
      e.preventDefault();
      setCursor(0);
    } else if (e.key === 'End' && items.length) {
      e.preventDefault();
      setCursor(items.length - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      items[safe]?.run();
    } else if (e.key === 'Tab') {
      e.preventDefault(); // focus stays in the field: the list is reached with the arrows
    }
  }

  if (!open || !signedIn) return null;

  const mac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
  const listId = `${uid}-list`;
  const groups: Item['group'][] = ['companies', 'actions', 'pages'];
  const shown = (g: Item['group']) => items.filter((i) => i.group === g);

  return createPortal(
    <div className="mo-pal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="mo-pal" role="dialog" aria-modal="true" aria-label={t('palette.label')} onKeyDown={onKey}>
        <input
          ref={input}
          className="mo-pal__input"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={safe >= 0 && items[safe] ? `${uid}-${items[safe].id}` : undefined}
          aria-label={t('palette.label')}
          placeholder={mode === 'activate' ? t('palette.placeholderActivate') : t('palette.placeholder')}
          autoComplete="off"
          spellCheck={false}
          maxLength={100}
          value={text}
          onChange={(e) => (setText(e.target.value), setCursor(0))}
        />
        {mode === 'activate' && text.trim().length < MIN_CHARS && <p className="mo-pal__note">{t('palette.pickCompany')}</p>}
        <ul id={listId} className="mo-pal__list" role="listbox" aria-label={t('palette.results')}>
          {groups.map((g) => {
            const list = shown(g);
            if (list.length === 0) return null;
            return (
              <li key={g} role="presentation">
                <div className="mo-pal__group" role="presentation">
                  {t(`palette.${g}`)}
                </div>
                <ul role="group" aria-label={t(`palette.${g}`)} style={{ margin: 0, padding: 0, listStyle: 'none' }}>
                  {list.map((i) => {
                    const idx = items.indexOf(i);
                    return (
                      <li
                        key={i.id}
                        id={`${uid}-${i.id}`}
                        role="option"
                        aria-selected={idx === safe}
                        className="mo-pal__item"
                        onMouseMove={() => idx !== cursor && setCursor(idx)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => i.run()}
                      >
                        <span>{i.label}</span>
                        {i.meta && <span className="mo-pal__meta">{i.meta}</span>}
                      </li>
                    );
                  })}
                </ul>
              </li>
            );
          })}
        </ul>
        {items.length === 0 && state !== 'loading' && <p className="mo-pal__note">{state === 'failed' ? t('palette.failed') : t('palette.empty')}</p>}
        <div className="mo-sr-only" role="status" aria-live="polite">
          {state === 'loading' ? t('palette.searching') : state === 'failed' ? t('palette.failed') : `${items.length} ${t('palette.results')}`}
        </div>
        <div className="mo-pal__foot">
          <span className="mo-pal__kbd">{mac ? t('palette.hintMac') : t('palette.hint')}</span> {t('palette.keys')}
        </div>
      </div>
    </div>,
    document.body,
  );
}
