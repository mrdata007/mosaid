// `npm run staff -- create --login <login> --name "<name>" --role lecture|exploitation|admin`
// `npm run staff -- reset --login <login>`       (lost phone / forgotten passphrase)
// `npm run staff -- disable --login <login> --reason "<10-500 characters>"`
// `npm run staff -- enable --login <login> --reason "<10-500 characters>"`  (reset never re-enables)
// Run by us on the server, as the migration login (DATABASE_ADMIN_URL), with the admin program's
// STAFF_PEPPER and STAFF_TOTP_KEY in the environment. Staff are created and reset ONLY here (plan
// D1): the dashboard can list and disable staff, never create one.
// create / reset print, ONCE, the temporary passphrase and the authenticator secret (base32, typed
// by hand into the authenticator app; the otpauth:// line for apps that take it). Nothing else keeps
// them: the database stores the scrypt hash and the AES-GCM-encrypted secret only. The first login
// forces a new passphrase. Each command writes its own journal row (staff.audit_log, actor 'cli').
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { STAFF_ROLES } from '@erp/contract';
import { encryptTotpSecret, makeStaffHasher, newTemporaryPassphrase, parseTotpKey, type StaffHasher } from '../admin/secrets.js';
import { base32Encode, newTotpSecret, otpauthUri } from '../admin/totp.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export type StaffRoleArg = (typeof STAFF_ROLES)[number];

export type StaffArgs =
  | { cmd: 'create'; login: string; name: string; role: StaffRoleArg }
  | { cmd: 'reset'; login: string }
  | { cmd: 'disable' | 'enable'; login: string; reason: string };

const LOGIN_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;

/** Parses the command line; throws 'invalid_input' on anything wrong. */
export function parseStaffArgs(argv: readonly string[]): StaffArgs {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const cmd = argv[0];
  const login = get('login')?.trim().toLowerCase();
  if (!login || !LOGIN_RE.test(login)) throw new Error('invalid_input');
  if (cmd === 'create') {
    const name = get('name')?.trim();
    const role = get('role');
    if (!name || name.length > 80) throw new Error('invalid_input');
    if (!role || !(STAFF_ROLES as readonly string[]).includes(role)) throw new Error('invalid_input');
    return { cmd, login, name, role: role as StaffRoleArg };
  }
  if (cmd === 'reset') return { cmd, login };
  if (cmd === 'disable' || cmd === 'enable') {
    const reason = get('reason')?.trim();
    if (!reason || reason.length < 10 || reason.length > 500) throw new Error('invalid_input');
    return { cmd, login, reason };
  }
  throw new Error('invalid_input');
}

export interface StaffSecrets {
  id: string;
  login: string;
  /** Shown once. */
  passphrase: string;
  /** Base32, shown once. */
  totpSecret: string;
  otpauth: string;
}

export interface StaffCliDeps {
  hasher: StaffHasher;
  totpKey: Buffer;
}

async function newSecrets(deps: StaffCliDeps, login: string) {
  const passphrase = newTemporaryPassphrase();
  const pw = await deps.hasher.hash(passphrase);
  const secret = newTotpSecret();
  const totpEnc = encryptTotpSecret(deps.totpKey, login, secret);
  const b32 = base32Encode(secret);
  return { passphrase, pw, totpEnc, b32 };
}

export async function createStaff(db: Db, deps: StaffCliDeps, a: { login: string; name: string; role: StaffRoleArg }): Promise<StaffSecrets> {
  const s = await newSecrets(deps, a.login);
  const r = await db.query<{ id: string }>('SELECT staff.create_staff($1, $2, $3, $4, $5, $6)::text AS id', [a.login, a.name, a.role, s.pw.hash, s.pw.salt, s.totpEnc]);
  return { id: r[0]!.id, login: a.login, passphrase: s.passphrase, totpSecret: s.b32, otpauth: otpauthUri('Mosaid admin', a.login, s.b32) };
}

export async function resetStaff(db: Db, deps: StaffCliDeps, login: string): Promise<StaffSecrets> {
  const s = await newSecrets(deps, login);
  const r = await db.query<{ id: string }>('SELECT staff.reset_staff($1, $2, $3, $4)::text AS id', [login, s.pw.hash, s.pw.salt, s.totpEnc]);
  return { id: r[0]!.id, login, passphrase: s.passphrase, totpSecret: s.b32, otpauth: otpauthUri('Mosaid admin', login, s.b32) };
}

export async function disableStaff(db: Db, login: string, reason: string): Promise<string> {
  const r = await db.query<{ id: string }>('SELECT staff.disable_staff($1, $2)::text AS id', [login, reason]);
  return r[0]!.id;
}

/** Re-enables a disabled account (a reset keeps it disabled); journal row through staff.audit_cli. */
export async function enableStaff(db: Db, login: string, reason: string): Promise<string> {
  const r = await db.query<{ id: string }>('SELECT staff.enable_staff($1, $2)::text AS id', [login, reason]);
  return r[0]!.id;
}

/** What the operator sees after create / reset. The only place the two secrets are ever written. */
export function secretsSheet(s: StaffSecrets): string {
  return [
    `staff ${s.login} (${s.id})`,
    `  temporary passphrase (changed at first login): ${s.passphrase}`,
    `  authenticator secret (type it into the app; keep a printed copy in a safe): ${s.totpSecret.replace(/(.{4})/g, '$1 ').trim()}`,
    `  or: ${s.otpauth}`,
    'Shown once: nothing keeps these two values.',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args: StaffArgs;
  try {
    args = parseStaffArgs(process.argv.slice(2));
  } catch {
    console.error(
      'usage: staff create --login <login> --name "<name>" --role lecture|exploitation|admin\n' +
        '       staff reset --login <login>\n' +
        '       staff disable --login <login> --reason "<10-500 characters>"\n' +
        '       staff enable --login <login> --reason "<10-500 characters>"',
    );
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    if (args.cmd === 'disable') {
      const id = await disableStaff(db, args.login, args.reason);
      console.log(`staff ${args.login} (${id}): disabled, sessions ended`);
    } else if (args.cmd === 'enable') {
      const id = await enableStaff(db, args.login, args.reason);
      console.log(`staff ${args.login} (${id}): enabled`);
    } else {
      let deps: StaffCliDeps;
      try {
        deps = { hasher: makeStaffHasher(requireEnv('STAFF_PEPPER')), totpKey: parseTotpKey(requireEnv('STAFF_TOTP_KEY')) };
      } catch (e) {
        console.error((e as Error).message);
        process.exit(1);
      }
      const s = args.cmd === 'create' ? await createStaff(db, deps, args) : await resetStaff(db, deps, args.login);
      console.log(secretsSheet(s));
    }
  } catch (e) {
    // A database code (not_found, a CHECK name, ...) — never a value.
    console.error(`staff ${args.cmd} failed: ${String((e as { code?: string }).code ?? 'error')} ${(e as Error).message.slice(0, 80)}`);
    process.exitCode = 1;
  } finally {
    await db.close();
  }
}
