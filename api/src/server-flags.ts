// The customer API tells the admin dashboard, once at start, which outside services it is set up for
// (plan §4 0206, T24): yes / no only — never a key, a URL or any other value of the env file.
// auth.report_server_flags runs as app_auth (the only role allowed). A failure is logged by its
// kind only and never stops the customer API.
import type { DbPool } from './db.js';
import { inTransaction } from './executor.js';

export interface ServerFlags {
  sms: boolean;
  email: boolean;
  aiClient: boolean;
  /** INBOX_READER mode (a fixed name, not a secret); stored as yes (not 'off') / no. */
  inboxReader: 'off' | 'fake' | 'claude' | 'gemini';
}

/** The flags from what the process actually holds: a provider / a client set up, or not. */
export function serverFlagsOf(o: { recovery?: { sms: unknown; email: unknown } | null; aiClient: unknown; inboxReader?: 'off' | 'fake' | 'claude' | 'gemini' }): ServerFlags {
  return {
    sms: Boolean(o.recovery?.sms),
    email: Boolean(o.recovery?.email),
    aiClient: Boolean(o.aiClient),
    inboxReader: o.inboxReader ?? 'off',
  };
}

export async function reportServerFlags(pool: DbPool, f: ServerFlags): Promise<void> {
  await inTransaction(pool, async (c) => {
    await c.query('SET LOCAL ROLE app_auth');
    await c.query('SELECT auth.report_server_flags($1, $2, $3, $4)', [f.sms, f.email, f.aiClient, f.inboxReader]);
  });
}

/** reportServerFlags that never throws: true = reported. */
export async function reportServerFlagsSafely(pool: DbPool, f: ServerFlags, warn: (msg: string) => void): Promise<boolean> {
  try {
    await reportServerFlags(pool, f);
    return true;
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    warn(`server_flags_not_reported: ${typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : 'error'}`);
    return false;
  }
}
