// The live camera of the scanner sheet: rear camera, frames read a few times a second, the same code ignored while
// it stays in view (no double count), the torch when the phone has one. The camera stops when the sheet closes,
// when the screen unmounts and while the tab is hidden (it starts again when the person comes back).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createDecoder, type FrameDecoder } from './decoder';

/** A code read again within this time of its last sighting is the same scan (held in front of the camera). */
export const SAME_CODE_MS = 1500;
/** Time between two frames read (ms): fast enough to feel instant, light on an old phone's battery. */
const FRAME_MS = 120;

export type CameraStatus = 'starting' | 'live' | 'denied' | 'nocamera' | 'insecure' | 'error' | 'readerFailed';

/**
 * Same code in view = one scan: a code is taken when it was not seen during the last SAME_CODE_MS. Every sighting
 * pushes the window on, so a code held still is counted once; taken away and shown again, it counts again.
 */
export class CodeDebounce {
  private last: { code: string; at: number } | null = null;
  constructor(private readonly ms = SAME_CODE_MS) {}
  accept(code: string, now: number): boolean {
    const same = this.last !== null && this.last.code === code && now - this.last.at < this.ms;
    this.last = { code, at: now };
    return !same;
  }
  reset(): void {
    this.last = null;
  }
}

/** Whether the scan button is offered at all: a camera API, or a plain http page (the button then says why not). */
export function cameraOffered(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.isSecureContext === false) return true;
  return typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function';
}

/** What each device list answered last: a later screen lays out at once, then asks again (a webcam plugged in). */
const listed = new WeakMap<MediaDevices, boolean>();

/**
 * The button is shown only where a camera is there: a camera API and, when the browser lists its devices, at least
 * one video input (a desktop without a webcam shows nothing; the list is readable before any permission). undefined
 * while the list is read for the first time (no button flashing in and out; its place is kept, see BarcodeScanButton).
 */
export function useCameraOffered(): boolean | undefined {
  const [offered, setOffered] = useState<boolean | undefined>(() => {
    if (!cameraOffered()) return false;
    return typeof navigator.mediaDevices?.enumerateDevices === 'function' ? listed.get(navigator.mediaDevices) : true;
  });
  useEffect(() => {
    const devices = cameraOffered() ? navigator.mediaDevices : undefined;
    if (typeof devices?.enumerateDevices !== 'function') return;
    let gone = false;
    devices
      .enumerateDevices()
      .then((all) => {
        const found = all.some((d) => d.kind === 'videoinput');
        listed.set(devices, found);
        if (!gone) setOffered(found);
      })
      .catch(() => !gone && setOffered(true));
    return () => {
      gone = true;
    };
  }, []);
  return offered;
}

/** Why getUserMedia failed, in the sheet's words. */
export function cameraErrorStatus(e: unknown): CameraStatus {
  const name = (e as { name?: unknown } | null)?.name;
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') return 'nocamera';
  return 'error';
}

export function stopStream(stream: MediaStream | null): void {
  for (const t of stream?.getTracks() ?? []) t.stop();
}

/** The camera picture into the <video> (null: emptied). Outside the hook: the element is the page's, not React state. */
async function attach(el: HTMLVideoElement, s: MediaStream | null): Promise<void> {
  el.srcObject = s;
  if (s) await el.play?.()?.catch(() => undefined);
}

type TorchTrack = Omit<MediaStreamTrack, 'getCapabilities'> & { getCapabilities?: () => { torch?: boolean } };

/** The camera + the reading loop. `onCode` is called once per new code; while `paused` codes are only noted as seen. */
export function useBarcodeScan(video: RefObject<HTMLVideoElement | null>, onCode: (code: string) => void, paused: boolean) {
  const [status, setStatus] = useState<CameraStatus>('starting');
  const [torch, setTorch] = useState<{ supported: boolean; on: boolean }>({ supported: false, on: false });
  const stream = useRef<MediaStream | null>(null);
  const decoder = useRef<FrameDecoder | null>(null);
  const debounce = useRef(new CodeDebounce());
  const latest = useRef({ onCode, paused });
  useLayoutEffect(() => {
    latest.current = { onCode, paused };
  });
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden');

  useEffect(() => {
    const on = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);

  // the camera: opened while the sheet is shown and the tab visible, always stopped on the way out
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let live: MediaStream | null = null;
    const el = video.current;
    async function open() {
      if (typeof window !== 'undefined' && window.isSecureContext === false) return setStatus('insecure');
      const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
      if (!md?.getUserMedia) return setStatus('nocamera');
      setStatus('starting');
      let s: MediaStream;
      try {
        s = await md.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      } catch (e) {
        if (!cancelled) setStatus(cameraErrorStatus(e));
        return;
      }
      if (cancelled) return stopStream(s);
      live = s;
      stream.current = s;
      const track = s.getVideoTracks()[0] as TorchTrack | undefined;
      const caps = track?.getCapabilities?.();
      setTorch({ supported: caps?.torch === true, on: false });
      if (el) await attach(el, s);
      if (!decoder.current) {
        try {
          decoder.current = await createDecoder();
        } catch {
          // review S2-1: nothing will read the picture, so the camera goes off at once (no light left on)
          stopStream(s);
          if (stream.current === s) stream.current = null;
          live = null;
          if (el) void attach(el, null);
          if (!cancelled) setStatus('readerFailed');
          return;
        }
      }
      if (!cancelled) setStatus('live');
    }
    void open();
    return () => {
      cancelled = true;
      stopStream(live);
      if (stream.current === live) stream.current = null;
      if (el) void attach(el, null);
      setTorch({ supported: false, on: false });
    };
  }, [visible, video]);

  // the reading loop: one frame at a time (the next waits for the last one), only while live and not paused
  useEffect(() => {
    if (status !== 'live') return;
    let stop = false;
    let timer: number | undefined;
    const tick = async () => {
      const v = video.current;
      const d = decoder.current;
      // review S1-1: frames are still read while the sheet asks something (quantity, item to link): a code held in view
      // through the question keeps its sighting window alive and is not taken again when the question closes
      if (!stop && v && d && v.readyState >= 2) {
        let code: string | null = null;
        try {
          code = await d.decode(v);
        } catch {
          code = null;
        }
        const text = code?.trim() ?? '';
        if (!stop && text !== '') {
          const fresh = debounce.current.accept(text, Date.now());
          if (fresh && !latest.current.paused) latest.current.onCode(text);
        }
      }
      if (!stop) timer = window.setTimeout(() => void tick(), FRAME_MS);
    };
    timer = window.setTimeout(() => void tick(), FRAME_MS);
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [status, video]);

  const toggleTorch = useCallback(async () => {
    const track = stream.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torch.on;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorch((t) => ({ ...t, on: next }));
    } catch {
      setTorch({ supported: false, on: false });
    }
  }, [torch.on]);

  /** A code handled outside the camera (after "Associer"): counts as just seen, so the same code in view is not taken again. */
  const markSeen = useCallback((code: string) => void debounce.current.accept(code, Date.now()), []);
  return { status, torch, toggleTorch, markSeen };
}
