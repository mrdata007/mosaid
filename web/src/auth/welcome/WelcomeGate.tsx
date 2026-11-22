import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { createAppRouter } from '../../router';
import { ACCUEIL_PATH, startOnAccueil } from '../../apps/accueil/start-pref';
import { useSession } from '../session';
import type { WelcomeProps } from './welcome';

type Router = ReturnType<typeof createAppRouter>;
const settled = new WeakSet<object>();

export function WelcomeGate({ router }: { router: Router }) {
  const { identity, sessionProof, welcomeRole, displayName, transport, stepUpOpen } = useSession();
  const [card, setCard] = useState<{ identity: object; node: ReactNode } | null>(null);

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
    const { location: start, ordinary, accueilRedirect } = startup;
    const automatic = (next: typeof start, action: string) =>
      accueilRedirect && action === 'REPLACE' && next.pathname === ACCUEIL_PATH && !next.search && !next.hash;
    let location = router.state.location;
    if (location.key !== start.key && !automatic(location, router.state.historyAction)) {
      settled.add(identity);
      return;
    }
    let cancelled = false;
    let showing = false;
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
    const cancel = () => {
      cancelled = true;
      settled.add(identity);
      if (showing) setCard(null);
    };
    const onInput = () => { if (!showing) cancel(); };
    const unsubscribe = router.subscribe((state) => {
      const next = state.navigation.location ?? state.location;
      if (next === location || next.key === location.key) return;
      if (automatic(next, state.historyAction)) {
        location = next;
      } else {
        cancel();
      }
    });
    const expires = performance.now() + 1000;
    const isCurrent = () => !cancelled && (showing || (!settled.has(identity) && performance.now() < expires));
    const deadline = window.setTimeout(cancel, 1000);
    for (const event of events) window.addEventListener(event, onInput, { capture: true, passive: true });

    void import('./welcome').then(async ({ prepareWelcome }) => {
      if (!isCurrent()) return;
      const prepared = await prepareWelcome(identity, transport, sessionProof, welcomeRole, ordinary, isCurrent);
      if (!prepared || !isCurrent()) return cancel();
      window.clearTimeout(deadline);
      showing = true;
      settled.add(identity);
      const close: WelcomeProps['onDismiss'] = () => {
        if (cancelled) return;
        cancel();
        if (prepared.openGuide()) void router.navigate('/premiers-pas' + start.search, { replace: true });
      };
      setCard({ identity, node: <prepared.Dialog displayName={displayName} role={welcomeRole} onDismiss={close} /> });
    }).catch(cancel);

    return () => {
      cancelled = true;
      if (showing) setCard(null);
      unsubscribe();
      window.clearTimeout(deadline);
      for (const event of events) window.removeEventListener(event, onInput, true);
    };
  }, [identity, sessionProof, welcomeRole, displayName, transport, router, startup, stepUpOpen]);

  return welcomeRole && !stepUpOpen && card?.identity === identity ? card?.node : null;
}
