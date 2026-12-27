// "Scanner" (Ali 2026-12-03): a big camera button next to a search or a document's lines, and the full-screen sheet
// it opens. The rear camera reads product barcodes (EAN, UPC, Code 128 / 39, ITF, QR); each new code is looked up
// (items.find_by_code) and handed to the screen, which says what it did ("Article · nouveau total : 5"). A good
// scan beeps once and buzzes; an unknown code or a refusal sounds low and buzzes twice. People who may edit the
// catalogue (catalog.edit) can attach an unknown code to an item. No picture is uploaded or kept: frames are read
// on the phone and dropped. Without a camera (refused, none, plain http) the sheet says so; typing still works.
import { itemsPick } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { usePermissions } from '../../shell/context';
import { tabStops } from '../dialog/Dialog';
import { parseQty } from '../form/parse';
import { CloseIcon } from '../icons';
import { BidiText, iso } from './bidi';
import { primeScanSound, scanSignal } from './feedback';
import { linkCode, lookupCode, type ScanHit } from './resolve';
import { useBarcodeScan, useCameraOffered, type CameraStatus } from './useBarcodeScan';
import { PhoneAlsoHint, PhoneHint } from '../../pwa/PhoneHint';
import './scan.css';
import { unitLabel } from '../../i18n/seed-label';

/** What a screen answers to a scan: a good one (beep) or a plain refusal / warning (low tone). */
export type ScanApplied = { tone: 'ok' | 'warn'; text: string };

export interface ScannerOptions {
  /** The sheet's title (e.g. "Scanner pour compter"). */
  title: string;
  /** The scan applied by the screen; `qty` = scans (1), or what was typed with "Saisir la quantité". Throwing = "réessayez". */
  apply: (hit: ScanHit, qty: number) => Promise<ScanApplied> | ScanApplied;
  /** Offer "Saisir la quantité" (type a quantity after each scan instead of +1). */
  qtyToggle?: boolean;
  /** Close after the first good scan (a search: the item opens). */
  closeOnHit?: boolean;
}

type Shown = { tone: 'ok' | 'warn' | 'bad'; text: string; unknownCode?: string };

function CameraIcon() {
  return (
    <svg viewBox="0 0 24 24" width="1.4em" height="1.4em" aria-hidden="true" focusable="false">
      <path d="M3 8.5A1.5 1.5 0 0 1 4.5 7h2.6l1.6-2.2h6.6L16.9 7h2.6A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <circle cx="12" cy="13" r="3.6" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}

function TorchIcon() {
  return (
    <svg viewBox="0 0 24 24" width="1.3em" height="1.3em" aria-hidden="true" focusable="false">
      <path d="M8 3h8l-1.5 5h-5zM9.5 8h5v4l-1.5 9h-2l-1.5-9z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  );
}

/** The camera button + its sheet. Not drawn where the device has no camera (a desktop without a webcam). */
export function BarcodeScanButton(props: ScannerOptions & { className?: string; /** no camera: only a small line (a screen that works without scanning) */ quietWithoutCamera?: boolean }) {
  const { t } = useTranslation('views');
  const [open, setOpen] = useState(false);
  const offered = useCameraOffered();
  // the button's place while the devices are read, so nothing under it moves on a phone when it appears
  if (offered === undefined) return <span className={`o-btn o-scan__open o-scan__open--wait${props.className ? ` ${props.className}` : ''}`} aria-busy="true" />;
  if (!offered) return props.quietWithoutCamera ? <PhoneAlsoHint /> : <PhoneHint />;
  return (
    <>
      <button
        type="button"
        className={`o-btn o-btn--primary o-scan__open${props.className ? ` ${props.className}` : ''}`}
        aria-label={t('scan.openLabel')}
        aria-haspopup="dialog"
        onClick={() => {
          primeScanSound();
          setOpen(true);
        }}
      >
        <CameraIcon />
        <span>{t('scan.open')}</span>
      </button>
      {open && <ScannerSheet {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

/** The camera's state in words (never 'live': the picture shows then). */
const STATUS_KEY = {
  starting: 'scan.camera.starting',
  live: 'scan.camera.starting',
  denied: 'scan.camera.denied',
  nocamera: 'scan.camera.nocamera',
  insecure: 'scan.camera.insecure',
  error: 'scan.camera.error',
  readerFailed: 'scan.camera.readerFailed',
} as const satisfies Record<CameraStatus, string>;

export function ScannerSheet({ title, apply, qtyToggle = false, closeOnHit = false, onClose }: ScannerOptions & { onClose: () => void }) {
  const { t } = useTranslation('views');
  const client = useApiClient();
  const granted = usePermissions();
  const canLink = granted.has('catalog.edit');
  const video = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [shown, setShown] = useState<Shown | null>(null);
  const [typeQty, setTypeQty] = useState(false);
  const [asking, setAsking] = useState<ScanHit | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const closed = useRef(false);
  const latest = useRef({ apply, typeQty, closeOnHit, onClose, asking, linking });
  useLayoutEffect(() => {
    latest.current = { apply, typeQty, closeOnHit, onClose, asking, linking };
  });

  const say = useCallback((s: Shown) => {
    if (!closed.current) setShown(s);
    scanSignal(s.tone === 'ok' ? 'ok' : 'bad');
  }, []);

  const applyHit = useCallback(
    async (hit: ScanHit, qty: number) => {
      try {
        const out = await latest.current.apply(hit, qty);
        say(out);
        if (out.tone === 'ok' && latest.current.closeOnHit) latest.current.onClose();
      } catch {
        say({ tone: 'bad', text: t('scan.failed') });
      }
    },
    [say, t],
  );

  const handle = useCallback(
    async (code: string) => {
      setBusy(true);
      try {
        const found = await lookupCode(client, code);
        if (closed.current) return;
        if (found.kind === 'notACode') return say({ tone: 'warn', text: t('scan.notACode', { code: iso(found.code) }) });
        if (found.kind === 'unknown') return say({ tone: 'bad', text: t('scan.unknown', { code: iso(found.code) }), unknownCode: found.code });
        if (found.kind === 'failed') return say({ tone: 'bad', text: t('scan.failed') });
        if (latest.current.typeQty) {
          setShown(null);
          setAsking(found.hit);
          return;
        }
        await applyHit(found.hit, 1);
      } finally {
        if (!closed.current) setBusy(false);
      }
    },
    [client, say, t, applyHit],
  );

  // codes are handled one after the other (two quick scans never read the same line twice)
  const onCode = useCallback(
    (code: string) => {
      queue.current = queue.current.then(() => handle(code)).catch(() => undefined);
    },
    [handle],
  );

  const camera = useBarcodeScan(video, onCode, asking !== null || linking !== null);

  useEffect(() => {
    closed.current = false;
    const before = document.activeElement;
    box.current?.querySelector<HTMLElement>('.o-scan__close')?.focus();
    const html = document.documentElement;
    html.classList.add('o-scan-open');
    // Trap Tab inside the full-screen modal and keep Escape working even if focus lands on the sheet container.
    const onWindowKey = (e: globalThis.KeyboardEvent) => {
      const root = box.current;
      if (!root) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (latest.current.asking) return setAsking(null);
        if (latest.current.linking) return setLinking(null);
        latest.current.onClose();
        return;
      }
      if (e.defaultPrevented || e.key !== 'Tab') return;
      const items = tabStops(root);
      const index = items.findIndex((el) => el === document.activeElement);
      if (index < 0 || index === (e.shiftKey ? 0 : items.length - 1)) {
        e.preventDefault();
        e.stopPropagation();
        ((e.shiftKey ? items.at(-1) : items[0]) ?? root).focus();
      }
    };
    window.addEventListener('keydown', onWindowKey, true);
    return () => {
      window.removeEventListener('keydown', onWindowKey, true);
      closed.current = true;
      html.classList.remove('o-scan-open');
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);

  // the sheet is a portal: its keys and taps must not reach the screen under it (React bubbles them up the tree)
  function onKey(e: KeyboardEvent) {
    e.stopPropagation();
  }

  const live = camera.status === 'live';
  const problem = camera.status !== 'live' && camera.status !== 'starting';

  return createPortal(
    <div ref={box} tabIndex={-1} className="o-scan" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onKey} onClick={(e) => e.stopPropagation()}>
      <header className="o-scan__bar">
        <h2 id={titleId} className="o-scan__title">{title}</h2>
        {camera.torch.supported && (
          <button type="button" className="o-scan__icon-btn" aria-pressed={camera.torch.on} aria-label={t(camera.torch.on ? 'scan.torchOff' : 'scan.torchOn')} onClick={() => void camera.toggleTorch()}>
            <TorchIcon />
          </button>
        )}
        <button type="button" className="o-scan__icon-btn o-scan__close" aria-label={t('scan.close')} onClick={onClose}>
          <CloseIcon />
        </button>
      </header>
      <div className="o-scan__view">
        <video ref={video} className="o-scan__video" muted playsInline autoPlay aria-hidden="true" data-live={live ? '' : undefined} />
        {live && <div className="o-scan__frame" aria-hidden="true" />}
        {!live && (
          <p className="o-scan__state" role={problem ? 'alert' : 'status'} data-problem={problem ? '' : undefined}>
            {t(STATUS_KEY[camera.status])}
          </p>
        )}
      </div>
      <div className="o-scan__panel">
        {asking ? (
          <QtyPrompt hit={asking} onCancel={() => setAsking(null)} onDone={(q) => {
            const hit = asking;
            setAsking(null);
            queue.current = queue.current.then(() => applyHit(hit, q)).catch(() => undefined);
          }} />
        ) : linking ? (
          <LinkPicker
            code={linking}
            onCancel={() => setLinking(null)}
            onLinked={(name) => {
              const code = linking;
              setLinking(null);
              setShown({ tone: 'ok', text: t('scan.linked', { code: iso(code), item: iso(name) }) });
              camera.markSeen(code);
              onCode(code);
            }}
          />
        ) : (
          <>
            <p className="o-scan__result" role="status" aria-live="polite" data-tone={shown?.tone}>
              {shown ? <BidiText text={shown.text} /> : live ? t('scan.aim') : ''}
              {busy && !shown && <span className="o-scan__busy">{t('scan.looking')}</span>}
            </p>
            {shown?.unknownCode && canLink && (
              <button type="button" className="o-btn o-btn--outline o-scan__wide" onClick={() => setLinking(shown.unknownCode!)}>
                {t('scan.link')}
              </button>
            )}
            {qtyToggle && (
              <label className="o-scan__toggle">
                <input type="checkbox" className="o-check" checked={typeQty} onChange={(e) => setTypeQty(e.target.checked)} />
                <span>{t('scan.typeQty')}</span>
              </label>
            )}
            <button type="button" className="o-btn o-btn--outline o-scan__wide" onClick={onClose}>
              {t('scan.done')}
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** "Saisir la quantité": how many of what was just scanned (in the code's unit: cartons for a carton code). */
function QtyPrompt({ hit, onDone, onCancel }: { hit: ScanHit; onDone: (qty: number) => void; onCancel: () => void }) {
  const { t } = useTranslation('views');
  const [text, setText] = useState('1');
  const [bad, setBad] = useState(false);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.select();
  }, []);
  function ok() {
    const q = parseQty(text);
    if (q === null || q <= 0 || q > 1_000_000 || Math.round(q * 1000) / 1000 !== q) return setBad(true);
    onDone(q);
  }
  return (
    <form
      className="o-scan__ask"
      onSubmit={(e) => {
        e.preventDefault();
        ok();
      }}
    >
      <label htmlFor={id} className="o-scan__ask-label">
        <strong><bdi>{hit.itemName}</bdi></strong>
        <span><BidiText text={t('scan.howMany', { unit: iso(unitLabel(hit.unitCode)) })} /></span>
      </label>
      <input
        id={id}
        ref={input}
        className="o-field__input o-scan__qty"
        inputMode="decimal"
        dir="ltr"
        autoFocus
        aria-invalid={bad || undefined}
        value={text}
        onChange={(e) => {
          setBad(false);
          setText(e.target.value);
        }}
      />
      {bad && <small className="o-field__error" role="alert">{t('scan.qtyInvalid')}</small>}
      <div className="o-scan__row">
        <button type="submit" className="o-btn o-btn--primary o-scan__wide">{t('scan.add')}</button>
        <button type="button" className="o-btn o-btn--outline o-scan__wide" onClick={onCancel}>{t('scan.cancel')}</button>
      </div>
    </form>
  );
}

/** "Associer à un article" (catalog.edit): find the item, tap it; the code is saved on it (items.save). */
function LinkPicker({ code, onLinked, onCancel }: { code: string; onLinked: (itemName: string) => void; onCancel: () => void }) {
  const { t } = useTranslation('views');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const id = useId();
  const q = text.trim();
  const hits = useOp(itemsPick, { text: q, limit: 8 }, { enabled: q.length > 0, keepPrevious: true });
  async function pick(itemId: string, name: string) {
    setSaving(true);
    setError(null);
    try {
      await linkCode(client, itemId, code);
      await queryClient.invalidateQueries({ queryKey: ['items.packaging'] });
      onLinked(name);
    } catch (e) {
      const c = e instanceof ApiFailure ? e.code : '';
      setError(c === 'code_taken' ? t('scan.linkTaken') : c === 'forbidden_role' ? t('scan.linkForbidden') : t('scan.linkFailed'));
      scanSignal('bad');
    } finally {
      setSaving(false);
    }
  }
  const rows = q.length > 0 ? (hits.data ?? []) : [];
  return (
    <div className="o-scan__link">
      <label htmlFor={id} className="o-scan__ask-label">
        <strong><BidiText text={t('scan.linkTitle', { code: iso(code) })} /></strong>
        <span>{t('scan.linkFind')}</span>
      </label>
      <input id={id} className="o-field__input" type="search" autoFocus value={text} onChange={(e) => setText(e.target.value)} />
      {error && <p className="o-field__error" role="alert">{error}</p>}
      {q.length > 0 && hits.isPending && <p className="o-scan__muted">{t('scan.looking')}</p>}
      {q.length > 0 && !hits.isPending && rows.length === 0 && <p className="o-scan__muted">{t('scan.linkNone')}</p>}
      <ul className="o-scan__hits">
        {rows.map((r) => (
          <li key={r.id}>
            <button type="button" className="o-scan__hit" disabled={saving} onClick={() => void pick(r.id, r.name)}>
              <strong>{r.name}</strong> <span className="o-scan__muted">{r.code}</span>
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="o-btn o-btn--outline o-scan__wide" onClick={onCancel}>{t('scan.cancel')}</button>
    </div>
  );
}
