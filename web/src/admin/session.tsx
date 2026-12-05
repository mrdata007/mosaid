// The staff session (plan D1-bis): GET /session decides the screen. login (e-mail + password) -> (forced
// password change after a temporary password) -> shell. The session itself is the __Host-mo_adm cookie
// (HttpOnly: no script reads it). The database ends a session after 12 hours idle or 7 days; the page
// follows: any no_session answer, 12 hours without a call, or the session's end time -> back to the login
// page with "session expirée".
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AdminSessionAnswer, z } from '@erp/contract';
import { AdminFailure, createAdminApi, type AdminApi, type AdminApiOptions } from './api';

export type AdminSession = z.output<typeof AdminSessionAnswer>;
export type AdminView = 'loading' | 'login' | 'change_password' | 'signed_in' | 'error';

/** The database's idle limit (12 hours). */
export const ADMIN_IDLE_MS = 12 * 60 * 60 * 1000;

export interface AdminSessionValue {
  view: AdminView;
  session: AdminSession | null;
  /** The last session ended on its own (idle, 7 days, another login): the login page says so. */
  expired: boolean;
  api: AdminApi;
  /** Role lecture sees no write button (the server refuses anyway). */
  canWrite: boolean;
  isAdmin: boolean;
  /** Admin, and the program holds PIN_PEPPER (slice A8): create a company, access sheets, convert a request. */
  canOnboard: boolean;
  /** 1380: admin, and the program sends the activation link by e-mail (Brevo settings set): "Renvoyer le lien", "Envoyer le lien". */
  canMail: boolean;
  login(email: string, password: string): Promise<void>;
  changePassword(current: string, next: string): Promise<void>;
  logout(): Promise<void>;
  refresh(): Promise<void>;
}

const Ctx = createContext<AdminSessionValue | null>(null);

export function useAdminSession(): AdminSessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAdminSession outside AdminSessionProvider');
  return v;
}

const ROLES = new Set(['lecture', 'exploitation', 'admin']);

function asSession(v: unknown): AdminSession | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.staffId !== 'string' || typeof r.email !== 'string' || typeof r.role !== 'string' || !ROLES.has(r.role)) return null;
  return {
    staffId: r.staffId,
    email: r.email,
    displayName: typeof r.displayName === 'string' ? r.displayName : r.email,
    role: r.role as AdminSession['role'],
    mustChangePassword: r.mustChangePassword === true,
    expiresAt: typeof r.expiresAt === 'string' ? r.expiresAt : '',
    onboarding: r.onboarding === true,
    activationMail: r.activationMail === true,
  };
}

export function AdminSessionProvider({ children, apiOptions, idleMs = ADMIN_IDLE_MS }: { children: ReactNode; apiOptions?: AdminApiOptions; idleMs?: number }) {
  const [view, setView] = useState<AdminView>('loading');
  const [session, setSession] = useState<AdminSession | null>(null);
  const [expired, setExpired] = useState(false);
  const signedIn = useRef(false);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const endTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimers = useCallback(() => {
    if (idleTimer.current) clearTimeout(idleTimer.current);
    if (endTimer.current) clearTimeout(endTimer.current);
    idleTimer.current = null;
    endTimer.current = null;
  }, []);

  /** Back to the login page; `lapsed` = the session ended on its own. */
  const signedOut = useCallback(
    (lapsed: boolean) => {
      clearTimers();
      setExpired(lapsed && signedIn.current);
      signedIn.current = false;
      setSession(null);
      setView('login');
    },
    [clearTimers],
  );

  // the api lives as long as the provider; its hooks read the latest callbacks through refs
  const hooks = useRef({ signedOut, toChange: () => setView('change_password'), activity: () => undefined as void });
  hooks.current.signedOut = signedOut;

  const api = useMemo(
    () =>
      createAdminApi(
        {
          onNoSession: () => hooks.current.signedOut(true),
          onPasswordChangeRequired: () => hooks.current.toChange(),
          onActivity: () => hooks.current.activity(),
        },
        apiOptions,
      ),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- one client for the provider's life
    [],
  );

  const armIdle = useCallback(() => {
    if (!signedIn.current) return;
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => {
      void api.post('/logout').catch(() => undefined);
      hooks.current.signedOut(true);
    }, idleMs);
  }, [api, idleMs]);
  hooks.current.activity = armIdle;

  const apply = useCallback(
    (s: AdminSession) => {
      signedIn.current = true;
      setExpired(false);
      setSession(s);
      setView(s.mustChangePassword ? 'change_password' : 'signed_in');
      armIdle();
      if (endTimer.current) clearTimeout(endTimer.current);
      const left = s.expiresAt ? new Date(s.expiresAt).getTime() - Date.now() : NaN;
      // setTimeout holds at most ~24.8 days; a session lasts 7 days at most
      if (Number.isFinite(left) && left > 0 && left < 2 ** 31 - 1) endTimer.current = setTimeout(() => hooks.current.signedOut(true), left);
    },
    [armIdle],
  );

  const refresh = useCallback(async () => {
    try {
      const s = asSession(await api.get('/session'));
      if (!s) {
        setView('error');
        return;
      }
      apply(s);
    } catch (e) {
      if (e instanceof AdminFailure && (e.code === 'no_session' || e.status === 401)) signedOut(true);
      else setView('error');
    }
  }, [api, apply, signedOut]);

  useEffect(() => {
    void refresh();
    return clearTimers;
  }, [refresh, clearTimers]);

  const login = useCallback(
    async (email: string, password: string) => {
      await api.post('/login', { email: email.trim(), password });
      await refresh();
    },
    [api, refresh],
  );

  const changePassword = useCallback(
    async (current: string, next: string) => {
      await api.post('/password', { current, next });
      await refresh();
    },
    [api, refresh],
  );

  const logout = useCallback(async () => {
    try {
      await api.post('/logout');
    } catch {
      // the cookie may already be gone; the page leaves anyway
    }
    signedIn.current = false;
    signedOut(false);
  }, [api, signedOut]);

  const value = useMemo<AdminSessionValue>(
    () => ({
      view,
      session,
      expired,
      api,
      canWrite: session !== null && session.role !== 'lecture',
      isAdmin: session?.role === 'admin',
      canOnboard: session?.role === 'admin' && session.onboarding,
      // 1380: the program can send the activation link (a mail provider is configured)
      canMail: session?.role === 'admin' && session.activationMail === true,
      login,
      changePassword,
      logout,
      refresh,
    }),
    [view, session, expired, api, login, changePassword, logout, refresh],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
