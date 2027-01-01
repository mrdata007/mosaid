import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { createAppRouter } from '../../router';
import { ACCUEIL_PATH, startOnAccueil } from '../../apps/accueil/start-pref';
import { useSession } from '../session';
import type { WelcomeProps } from './welcome';
import { setWelcomeOpen } from './welcome-state';

type Router = ReturnType<typeof createAppRouter>;
const settled = new WeakSet<object>();
const WAIT_MS = 1000;

export function WelcomeGate({ router }: { router: Router }) {
  const { identity, sessionProof, welcomeRole, displayName, transport, stepUpOpen } = useSession();
  const [card, setCard] = useState<{ identity: object; node: ReactNode } | null>(null);

  const committed = useRef<object | null>(null);
  // Invalidate stale async work as the new session or PIN dialog commits, before passive cleanup.
  useLayoutEffect(() => {
    committed.current = identity && sessionProof && !stepUpOpen ? {} : null;
    return () => { committed.current = null; };
  }, [identity, sessionProof, stepUpOpen]);

  // Capture the URL before HomeStart's own effect can replace it with the saved Accueil preference.
  const startup = useMemo(() => {
    if (!identity || !welcomeRole) return null;
    const location = router.state.location;
    const ordinary = location.pathname === '/' && !location.hash &&
      [...new URLSearchParams(location.search).keys()].every((key) => key === 'lang' || key === 'rtl');
    return { location, ordinary, accueilRedirect: ordinary && startOnAccueil() };
  }, [identity, welcomeRole, router]);

  useEffect(() => {
    if (!identity || !sessionProof || !welcomeRole || !startup || settled.has(identity)) return;
    if (stepUpOpen) {
      settled.add(identity);
      return;
    }
    const epoch = committed.current;
    if (!epoch) return;
    const { location: start, ordinary, accueilRedirect } = startup;
    const automatic = (next: typeof start, action: string) =>
      accueilRedirect && action === 'REPLACE' && next.pathname === ACCUEIL_PATH && !next.search && !next.hash;
    let location = router.state.location;
    if (location.key !== start.key && !automatic(location, router.state.historyAction)) {
      settled.add(identity);
      return;
    }
    let phase: 'loading' | 'showing' | 'dismissed' | 'cancelled' = 'loading';
    let expires = performance.now() + WAIT_MS;
    let deadline: number;
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'click'] as const;
    const stopWatching = () => {
      unsubscribe();
      window.clearTimeout(deadline);
      for (const event of events) window.removeEventListener(event, onInput, true);
    };
    const cancel = () => {
      if (phase === 'cancelled') return;
      if (phase === 'showing') setCard(null);
      phase = 'cancelled';
      settled.add(identity);
      stopWatching();
    };
    const onInput = () => { if (phase !== 'showing') cancel(); };
    const unsubscribe = router.subscribe((state) => {
      const next = state.navigation.location ?? state.location;
      if (next.key === location.key) return;
      if (phase !== 'dismissed' && automatic(next, state.historyAction)) {
        location = next;
      } else {
        cancel();
      }
    });
    const isCurrent = () => committed.current === epoch && phase !== 'cancelled' &&
      (phase === 'showing' || performance.now() < expires);
    deadline = window.setTimeout(cancel, WAIT_MS);
    for (const event of events) window.addEventListener(event, onInput, { capture: true, passive: true });

    void import('./welcome').then(async ({ prepareWelcome }) => {
      if (!isCurrent()) return;
      const prepared = await prepareWelcome(identity, transport, sessionProof, welcomeRole, ordinary, isCurrent);
      if (!prepared || !isCurrent() || settled.has(identity)) return cancel();
      window.clearTimeout(deadline);
      phase = 'showing';
      settled.add(identity);
      const close: WelcomeProps['onDismiss'] = () => {
        if (phase !== 'showing') return;
        phase = 'dismissed';
        setCard(null);
        if (!prepared.guide) return cancel();

        // Closing the modal is immediate. Allow its read-only eligibility probe a short grace period
        // while the user remains on the original destination without starting another action.
        expires = performance.now() + WAIT_MS;
        deadline = window.setTimeout(cancel, WAIT_MS);
        void prepared.guide.then((eligible) => {
          const open = eligible && isCurrent();
          cancel();
          if (open) void router.navigate('/premiers-pas/activer' + start.search, { replace: true });
        });
      };
      setCard({ identity, node: <prepared.Dialog displayName={displayName} role={welcomeRole} onDismiss={close} /> });
    }).catch(cancel);

    return () => {
      if (phase === 'showing') setCard(null);
      phase = 'cancelled';
      stopWatching();
    };
  }, [identity, sessionProof, welcomeRole, displayName, transport, router, startup, stepUpOpen]);

  const isShowing = Boolean(welcomeRole && !stepUpOpen && card?.identity === identity);
  useEffect(() => {
    setWelcomeOpen(isShowing);
    return () => setWelcomeOpen(false);
  }, [isShowing]);

  return isShowing ? card?.node : null;
}
