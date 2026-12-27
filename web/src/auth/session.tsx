// Which screen to show, from GET /v1/web/session (plan W-D3), and the API client of this session.
// 401 no_session from any op -> "session expired"; 401 pin_required -> the step-up dialog, then one retry.
// The PIN only ever lives in a component's state while it is typed; nothing here stores anything.
import type { QueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { planStatus, SHARED_IDLE_MS } from '@erp/contract';
import { createClient, type AccountCode, type ApiClient, type ClientHooks } from '../api/client';
import { ApiFailure } from '../api/errors';
import type { Transport } from '../api/transport';
import { activationTokenFromHash, authApi, enrolCodeFromHash, hasActivationHash, hasEnrolHash, type AuthApi, type WebSession } from './web-api';
import { forgetNameClips } from '../voice/name';
import { readPref, writePref } from '../lib/prefs';
import { offlineEngine } from '../offline/slot';

export type SessionView = 'loading' | 'enrol' | 'activate' | 'no_device' | 'setup' | 'choose_pin' | 'setup_pin' | 'login' | 'shared' | 'signed_in' | 'expired' | 'locked' | 'error' | 'recover' | 'reset';

/** Wrong PINs in a row before the database locks the person (0038: locks at 5). */
export const MAX_TRIES = 5;

export interface SessionValue {
  view: SessionView;
  displayName?: string;
  /** 0155: true when signed in on a shared shop/site device. */
  shared: boolean;
  /** 0772: whether the remembered personal browser belongs to an active owner (undefined when unknown). */
  isOwner?: boolean;
  /** An in-memory identity for the current sign-in; it carries no server identifier. */
  identity: object | null;
  sessionProof: string | null;
  welcomeRole: WebSession['welcomeRole'];
  /** Code read from `#c=` (already wiped from the address bar), only while view = enrol. */
  enrolCode: string | null;
  /** 1380: the activation token read from `/activer#t=` (already wiped from the address bar), only while view = activate. */
  activationToken: string | null;
  /** True when the initial enrolment URL carried `?app=1` (already cleaned from the address bar). */
  enrolApp: boolean;
  /** PWA mode reported by GET /v1/web/session?welcome=1&app=1 (default 'off'). */
  pwa: 'on' | 'off' | 'kill';
  /** Redeem a 12-digit typed enrolment code via POST /v1/web/enrol/short. */
  enrolShort(code: string): Promise<{ needsPin: boolean }>;
  failure: ApiFailure | null;
  auth: AuthApi;
  client: ApiClient;
  /** For the few non-op routes the screens call (document PDFs). */
  transport: Transport;
  refresh(): Promise<void>;
  /** #145: "another account" on a remembered browser: drop the previous person's name and owner flag from memory. */
  forgetIdentity(): void;
  go(view: SessionView): void;
  /** After a PIN was accepted: re-read who is signed in. */
  signedIn(): Promise<void>;
  logout(): Promise<void>;
  stepUpOpen: boolean;
  /** Open the step-up dialog (PIN again); true once the API accepted the PIN, false if cancelled. */
  requestStepUp(): Promise<boolean>;
  finishStepUp(ok: boolean): void;
  /** Session gone (401 no_session): clear cached queries, cancel any open step-up, and switch to expired / login. */
  onSignedOut(): void;
  /** Called on every 403 account_read_only / account_blocked (after plan.status was marked stale); returns the unsubscribe. */
  onAccountRefused(listener: (code: AccountCode) => void): () => void;
}

const SessionContext = createContext<SessionValue | null>(null);

export function useOptionalSession(): SessionValue | null {
  return useContext(SessionContext);
}

export function useSession(): SessionValue {
  const v = useOptionalSession();
  if (!v) throw new Error('useSession outside <SessionProvider>');
  return v;
}

// 0193: needs_setup = the browser of an access sheet: e-mail + own password first (SetupPage), then the PIN.
type ConfirmedSession = Pick<SessionValue, 'sessionProof' | 'welcomeRole'> & { identity: object };

const VIEW_OF_STATE = { no_device: 'no_device', needs_setup: 'setup', needs_pin: 'choose_pin', signed_out: 'login', signed_in: 'signed_in', shared: 'shared' } as const;

// 0691 GA-02: this tab is on step 3 of a first sign-in. A flag (no secret) in the history entry's state, which a
// reload of the tab keeps and nothing else reads (no browser storage: no-token-storage test). A reload while the
// server still says needs_pin keeps the "Étape 3 sur 3" screen; any other state forgets it.
const FIRST_PIN_KEY = 'moFirstSignInPin';
function firstPinFlag(set?: boolean): boolean {
  try {
    const state: unknown = window.history.state;
    const current = typeof state === 'object' && state !== null ? (state as Record<string, unknown>) : {};
    if (set !== undefined && (current[FIRST_PIN_KEY] === true) !== set) {
      const { [FIRST_PIN_KEY]: _old, ...rest } = current;
      window.history.replaceState(set ? { ...rest, [FIRST_PIN_KEY]: true } : rest, '');
      return set;
    }
    return current[FIRST_PIN_KEY] === true;
  } catch {
    return false; // history refused: the plain PIN screen
  }
}

// Work without internet (docs/offline.md): 'on' = this browser holds an offline copy; 'leaving' = the person signed out without
// a connection, the server is told first thing. The rest is a chunk of its own (offline/start.ts).
const isText = (v: unknown): v is string => typeof v === 'string';
const offlineMark = () => readPref(`offline.start`, '', isText);
/** The mark is written lazily by the browser: a phone that dies in the first minute loses it, not the copies (IndexedDB, on
 *  disk at once). A page run by the worker is one opened without a connection, or one that could be: the copies are looked at. */
const mayOpenOffline = (mark: string) => mark === 'on' || (mark === '' && typeof navigator !== 'undefined' && !!navigator.serviceWorker?.controller);
const offlineStart = () => import('../offline/start');
/** Alerts of Messages on this phone end with the person's session. */
const dropAlerts = () => void import('./alerts-drop').then((m) => m.dropAlerts()).catch(() => undefined);
/** With an offline copy at hand, how long the opening waits for the server. */
const OPEN_MS = 6_000;
const slow = (ms: number) => new Promise<never>((_, reject) => setTimeout(() => reject(new ApiFailure(0, 'network', undefined, 'timeout')), ms));

export function SessionProvider({ transport, queryClient, children }: { transport: Transport; queryClient: QueryClient; children: ReactNode }) {
  // The link's code (and ?app=1 flag) are read once, at the first render, then wiped from the address bar (effect below).
  const [enrolCode] = useState<string | null>(() => (hasEnrolHash(window.location.hash) ? (enrolCodeFromHash(window.location.hash) ?? '') : null));
  // 1380: the e-mailed activation link `/activer#t=<token>`, read once and wiped the same way (never a server log, never stored)
  const [activationToken] = useState<string | null>(() => (enrolCode === null && hasActivationHash(window.location) ? (activationTokenFromHash(window.location.hash) ?? '') : null));
  const [enrolApp] = useState<boolean>(() => new URLSearchParams(window.location.search).get('app') === '1');
  const [pwa, setPwa] = useState<'on' | 'off' | 'kill'>('off');
  const [view, setView] = useState<SessionView>(enrolCode !== null ? 'enrol' : activationToken !== null ? 'activate' : 'loading');
  const [displayName, setDisplayName] = useState<string | undefined>();
  const [isOwner, setIsOwner] = useState<boolean | undefined>();
  const [confirmed, setConfirmed] = useState<ConfirmedSession | null>(null);
  const refreshVersion = useRef(0);
  const bootstrapProof = useRef<string | null | undefined>(undefined);
  const loggingOut = useRef(false);
  /** The person key this app was opened as without a connection; null once the server confirmed. */
  const openedAs = useRef<string | null>(null);
  const [shared, setShared] = useState(false);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [stepUpOpen, setStepUpOpen] = useState(false);
  const pendingStepUp = useRef<Promise<boolean> | null>(null);
  const accountListeners = useRef(new Set<(code: AccountCode) => void>());
  const resolveStepUp = useRef<((ok: boolean) => void) | null>(null);

  const auth = useMemo(() => authApi(transport), [transport]);

  const requestStepUp = useCallback((): Promise<boolean> => {
    if (pendingStepUp.current) return pendingStepUp.current;
    pendingStepUp.current = new Promise<boolean>((resolve) => {
      resolveStepUp.current = resolve;
    });
    setStepUpOpen(true);
    return pendingStepUp.current;
  }, []);

  const finishStepUp = useCallback((ok: boolean) => {
    resolveStepUp.current?.(ok);
    resolveStepUp.current = null;
    pendingStepUp.current = null;
    setStepUpOpen(false);
  }, []);

  const onSignedOut = useCallback(() => {
    // A late 401 from the old app must not supersede the explicit logout bootstrap.
    if (loggingOut.current) return;
    refreshVersion.current++;
    bootstrapProof.current = undefined;
    openedAs.current = null;
    offlineEngine()?.pause();
    setConfirmed(null);
    queryClient.clear();
    finishStepUp(false);
    setView((v) => (v === 'signed_in' ? 'expired' : 'login'));
  }, [queryClient, finishStepUp]);

  const { client, background } = useMemo(() => {
      const hooks = {
        onSignedOut,
        // the plan changed under us (trial over, account locked): read plan.status again, then tell the shell
        onAccountRefused: (code) => {
          void queryClient.invalidateQueries({ queryKey: [planStatus.name] });
          for (const l of accountListeners.current) l(code);
        },
      } satisfies ClientHooks;
      // oxlint-disable-next-line react/refs -- the refs are read when an op asks for the PIN (an event), never while rendering
      return { client: createClient(transport, { ...hooks, requestStepUp, offline: offlineEngine }), background: createClient(transport, hooks) };
    },
    [transport, queryClient, onSignedOut, requestStepUp],
  );
  const latestRefresh = useRef<() => Promise<void>>(async () => undefined);
  const ties = useMemo(() => ({ background, queryClient, refresh: () => latestRefresh.current() }), [background, queryClient]);

  const onAccountRefused = useCallback((listener: (code: AccountCode) => void) => {
    accountListeners.current.add(listener);
    return () => {
      accountListeners.current.delete(listener);
    };
  }, []);

  const forgetIdentity = useCallback(() => {
    // a session read still in flight must not bring the previous name back
    refreshVersion.current++;
    setDisplayName(undefined);
    setIsOwner(undefined);
  }, []);

  const refresh = useCallback(async () => {
    const version = ++refreshVersion.current;
    const mark = offlineMark();
    try {
      if (mark === 'leaving') {
        await auth.logout().catch((e: unknown) => {
          if (e instanceof ApiFailure && e.status > 0 && e.status < 500) return; // the server ended that session itself
          throw e;
        });
        writePref(`offline.start`, 'on');
      }
      const s = await (mark === 'on' && openedAs.current === null ? Promise.race([auth.session(), slow(OPEN_MS)]) : auth.session());
      if (version !== refreshVersion.current) return;
      // opened without a connection: the server says now who it is; the same person goes on where they are
      const same = openedAs.current !== null && openedAs.current === s.personKey;
      if (openedAs.current !== null && !same) queryClient.clear();
      openedAs.current = null;
      if (mark !== '' || (s.pwa === 'on' && s.personKey !== null))
        void offlineStart()
          .then((o) => o.follow({ ...s, pwa: s.pwa ?? 'off', shared: s.shared === true }, ties))
          .then(() => queryClient.invalidateQueries({ predicate: (q) => q.state.status === 'error' }))
          .catch(() => undefined);
      if (s.state === 'signed_in') {
        if (bootstrapProof.current !== undefined && bootstrapProof.current !== s.sessionProof) {
          queryClient.clear();
          finishStepUp(false);
        }
        bootstrapProof.current = s.sessionProof;
        setConfirmed((current) => current?.sessionProof === s.sessionProof ? current : {
          identity: (same && current?.identity) || {},
          sessionProof: s.sessionProof,
          welcomeRole: s.welcomePending && s.sessionProof ? s.welcomeRole ?? 'other' : undefined,
        });
      } else {
        bootstrapProof.current = undefined;
        setConfirmed(null);
      }
      setFailure(null);
      setDisplayName(s.displayName);
      setIsOwner(s.isOwner);
      setShared(s.shared === true);
      setPwa(s.pwa ?? 'off');
      const next = VIEW_OF_STATE[s.state];
      setView(next === 'choose_pin' && firstPinFlag() ? 'setup_pin' : next);
      if (next !== 'choose_pin') firstPinFlag(false);
    } catch (e) {
      if (version !== refreshVersion.current) return;
      const failure = e instanceof ApiFailure ? e : new ApiFailure(0, 'network');
      if (mayOpenOffline(mark) && (failure.code === 'network' || failure.status >= 502)) {
        if (openedAs.current !== null) return; // still without an answer: the work goes on
        const pass = await offlineStart().then((o) => o.openPass(ties)).catch(() => null);
        if (version !== refreshVersion.current) return;
        if (pass) {
          openedAs.current = pass.key;
          setConfirmed({ identity: {}, sessionProof: null, welcomeRole: undefined });
          setDisplayName(pass.name);
          setShared(false);
          setPwa('on');
          setFailure(null);
          setView('signed_in');
          return;
        }
      }
      bootstrapProof.current = undefined;
      setConfirmed(null);
      setFailure(e instanceof ApiFailure ? e : new ApiFailure(0, 'network'));
      setView('error');
    }
  }, [auth, finishStepUp, queryClient, ties]);
  useEffect(() => {
    latestRefresh.current = refresh;
  }, [refresh]);

  useEffect(() => {
    if (enrolCode !== null) {
      // Wipe the code from the address bar and the history entry (plan W-D3), plus ?app=1 (PWA pairing).
      const path = window.location.pathname.replace(/\/enrol\/?$/, '/');
      const params = new URLSearchParams(window.location.search);
      params.delete('app');
      const qs = params.toString();
      window.history.replaceState(null, '', path + (qs ? `?${qs}` : ''));
      return;
    }
    if (activationToken !== null) {
      // Wipe the token from the address bar and the history entry; the page walks the person on (ActivatePage).
      window.history.replaceState(null, '', '/');
      return;
    }
    // oxlint-disable-next-line react/set-state-in-effect -- refresh() sets state only after the network answer (async)
    void refresh();
  }, [enrolCode, activationToken, refresh]);

  // setup_pin (step 3 of a first sign-in) is remembered for a reload of this tab; any other screen forgets it.
  const go = useCallback((next: SessionView) => {
    firstPinFlag(next === 'setup_pin');
    setView(next);
  }, []);

  const signedIn = useCallback(async () => {
    // the sign-out still owed to the server was the previous person's: it must not close this new session
    if (offlineMark() === 'leaving') writePref(`offline.start`, 'on');
    // alerts of Messages said yes to by whoever was here before; one's own come back by themselves
    dropAlerts();
    bootstrapProof.current = undefined;
    setConfirmed(null);
    queryClient.clear();
    await refresh();
  }, [queryClient, refresh]);

  // After logout: the login screen this browser needs (a shared device goes back to its faces).
  const logout = useCallback(async () => {
    loggingOut.current = true;
    dropAlerts();
    refreshVersion.current++;
    setConfirmed((current) => current?.welcomeRole ? { ...current, welcomeRole: undefined } : current);
    try {
      if (offlineMark() !== '' && !shared) {
        // the copies go first, then the server is told; without a connection it is told at the next opening
        await offlineStart().then((o) => o.leave(ties)).catch(() => undefined);
        try {
          await auth.logout();
        } catch (e) {
          if (!(e instanceof ApiFailure && e.code === 'network')) throw e;
          writePref(`offline.start`, 'leaving');
          openedAs.current = null;
          setConfirmed(null);
          queryClient.clear();
          setFailure(e);
          setView('error');
          return;
        }
      } else await auth.logout();
      openedAs.current = null;
      setView('loading');
      bootstrapProof.current = undefined;
      setConfirmed(null);
      queryClient.clear();
      // a shared PC: the next person must not hear this company's names (voice slice 6)
      await forgetNameClips();
      finishStepUp(false);
      await refresh();
    } finally {
      loggingOut.current = false;
    }
  }, [auth, queryClient, finishStepUp, refresh, shared, ties]);

  // 0155: signed in on the shared device -> back to the faces after SHARED_IDLE_MS without a tap or a key
  // (the next person never finds the previous one signed in). The server's 30 minutes stay the limit.
  useEffect(() => {
    if (!(shared && view === 'signed_in')) return;
    const out = () => void logout().catch(() => undefined);
    let timer = window.setTimeout(out, SHARED_IDLE_MS);
    const touch = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(out, SHARED_IDLE_MS);
    };
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
    for (const e of events) window.addEventListener(e, touch, { passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const e of events) window.removeEventListener(e, touch);
    };
  }, [shared, view, logout]);

  const value = useMemo<SessionValue>(
    () => ({
      view,
      displayName,
      shared,
      isOwner,
      identity: confirmed?.identity ?? null,
      sessionProof: confirmed?.sessionProof ?? null,
      welcomeRole: confirmed?.welcomeRole,
      enrolCode,
      activationToken,
      enrolApp,
      pwa,
      enrolShort: auth.enrolShort,
      failure,
      auth,
      client,
      transport,
      refresh,
      forgetIdentity,
      go,
      signedIn,
      logout,
      stepUpOpen,
      requestStepUp,
      finishStepUp,
      onSignedOut,
      onAccountRefused,
    }),
    [view, displayName, shared, isOwner, confirmed, enrolCode, activationToken, enrolApp, pwa, failure, auth, client, transport, refresh, forgetIdentity, go, signedIn, logout, stepUpOpen, requestStepUp, finishStepUp, onSignedOut, onAccountRefused],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
