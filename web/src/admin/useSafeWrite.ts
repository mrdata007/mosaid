// One staff write that can never run twice by accident (same rules as SubscriptionSection / ActivationForm):
// - one clientEventId per opened dialog, kept in a ref; a new id only for a fresh dialog (another key), after the write
//   went through, or after a clear refusal (a 4xx: the next try is a new action);
// - a `sending` ref + `busy` state: a second click while the first is in flight does nothing;
// - on network / internal / busy / invalid_event the write may have gone through: the id is kept, the data is reloaded
//   and the next try waits for the new data (`checking`), with the "check first" line.
// The caller keeps its dialog open while `busy` and shows `error` inside it; it closes the dialog only when run() is true.
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminFailure, adminErrorKey } from './api';
import { PinCancelled } from './security/PinGate';

/** A write may have gone through even though no answer came back. */
export const AMBIGUOUS_CODES = new Set(['invalid_event', 'network', 'internal', 'busy', 'unknown_code', 'bad_answer']);

/**
 * snapshot: the object the page reads (a reload gives a new one); reload: reads it again; checkFirst: the text shown
 * after an unclear failure. snapshot null = nothing to reload, never blocks.
 */
export function useSafeWrite(snapshot: object | null, reload: () => void, checkFirst: string) {
  const { t } = useTranslation('admin');
  const sending = useRef(false);
  const eventId = useRef<{ key: string; id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blockedOn, setBlockedOn] = useState<object | null>(null);
  const checking = snapshot !== null && blockedOn === snapshot;

  /** A dialog opens: the same key as an unsettled attempt keeps its id; anything else starts clean. */
  const begin = useCallback((key: string) => {
    if (eventId.current?.key !== key) eventId.current = null;
    setError(null);
  }, []);
  const clearError = useCallback(() => setError(null), []);

  /** True when the write went through (the caller then closes its dialog). */
  const run = useCallback(
    async (key: string, write: (clientEventId: string) => Promise<unknown>): Promise<boolean> => {
      if (sending.current || checking) return false; // one write per click
      sending.current = true;
      setBusy(true);
      setError(null);
      const current = eventId.current?.key === key ? eventId.current : (eventId.current = { key, id: crypto.randomUUID() });
      try {
        await write(current.id);
        eventId.current = null;
        return true;
      } catch (e) {
        if (e instanceof PinCancelled || (e instanceof AdminFailure && e.code === 'no_session')) return false;
        if (e instanceof AdminFailure && AMBIGUOUS_CODES.has(e.code)) {
          setBlockedOn(snapshot);
          reload();
          setError(checkFirst);
        } else {
          eventId.current = null; // refused for sure: the next try is a new action
          setError(t(adminErrorKey(e)));
        }
        return false;
      } finally {
        sending.current = false;
        setBusy(false);
      }
    },
    [checking, snapshot, reload, checkFirst, t],
  );

  return { busy, checking, error, begin, run, clearError };
}
