// `npm run staff -- create --email <e-mail> --name "<name>" --role lecture|exploitation|admin`
// `npm run staff -- reset --email <e-mail>`                                 (forgotten password)
// `npm run staff -- disable --email <e-mail> --reason "<10-500 characters>"`
// `npm run staff -- enable --email <e-mail> --reason "<10-500 characters>"`  (reset never re-enables)
// Run by us on the server, as the migration login (DATABASE_ADMIN_URL), with the admin program's
// STAFF_PEPPER in the environment. Staff are created and reset ONLY here (plan D1 / D1-bis): the
// dashboard can list and disable staff, never create one.
// create / reset print, ONCE, a temporary password. Nothing else keeps it: the database stores the
// scrypt hash only. The first login forces a new password (12-128 characters). Each command writes
// its own journal row (staff.audit_log, actor 'cli').
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { STAFF_ROLES } from '@erp/contract';
import { makeStaffHasher, newTemporaryPassword, normalizeEmail, normalizePassword, type StaffHasher } from '../admin/secrets.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export type StaffRoleArg = (typeof STAFF_ROLES)[number];

export type StaffArgs =
  | { cmd: 'create'; email: string; name: string; role: StaffRoleArg }
  | { cmd: 'reset'; email: string }
  | { cmd: 'disable' | 'enable'; email: string; reason: string };

const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** Parses the command line; throws 'invalid_input' on anything wrong. */
export function parseStaffArgs(argv: readonly string[]): StaffArgs {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const cmd = argv[0];
  const raw = get('email');
  const email = raw === undefined ? '' : normalizeEmail(raw);
  if (!EMAIL_RE.test(email) || email.length > 254) throw new Error('invalid_input');
  if (cmd === 'create') {
    const name = get('name')?.trim();
    const role = get('role');
    if (!name || name.length > 80) throw new Error('invalid_input');
    if (!role || !(STAFF_ROLES as readonly string[]).includes(role)) throw new Error('invalid_input');
    return { cmd, email, name, role: role as StaffRoleArg };
  }
  if (cmd === 'reset') return { cmd, email };
  if (cmd === 'disable' || cmd === 'enable') {
    const reason = get('reason')?.trim();
    if (!reason || reason.length < 10 || reason.length > 500) throw new Error('invalid_input');
    return { cmd, email, reason };
  }
  throw new Error('invalid_input');
}

export interface StaffSecret {
  id: string;
  email: string;
  /** Shown once. */
  temporaryPassword: string;
}

async function newHash(hasher: StaffHasher) {
  const temporaryPassword = newTemporaryPassword();
  const pw = await hasher.hash(normalizePassword(temporaryPassword));
  return { temporaryPassword, pw };
}

export async function createStaff(db: Db, hasher: StaffHasher, a: { email: string; name: string; role: StaffRoleArg }): Promise<StaffSecret> {
  const s = await newHash(hasher);
  const r = await db.query<{ id: string }>('SELECT staff.create_staff($1, $2, $3, $4, $5)::text AS id', [a.email, a.name, a.role, s.pw.hash, s.pw.salt]);
  return { id: r[0]!.id, email: normalizeEmail(a.email), temporaryPassword: s.temporaryPassword };
}

export async function resetStaff(db: Db, hasher: StaffHasher, email: string): Promise<StaffSecret> {
  const s = await newHash(hasher);
  const r = await db.query<{ id: string }>('SELECT staff.reset_staff($1, $2, $3)::text AS id', [email, s.pw.hash, s.pw.salt]);
  return { id: r[0]!.id, email: normalizeEmail(email), temporaryPassword: s.temporaryPassword };
}

export async function disableStaff(db: Db, email: string, reason: string): Promise<string> {
  const r = await db.query<{ id: string }>('SELECT staff.disable_staff($1, $2)::text AS id', [email, reason]);
  return r[0]!.id;
}

/** Re-enables a disabled account (a reset keeps it disabled); journal row through staff.audit_cli. */
export async function enableStaff(db: Db, email: string, reason: string): Promise<string> {
  const r = await db.query<{ id: string }>('SELECT staff.enable_staff($1, $2)::text AS id', [email, reason]);
  return r[0]!.id;
}

/** What the operator sees after create / reset. The only place the temporary password is ever written. */
export function secretSheet(s: StaffSecret): string {
  return [
    `staff ${s.email} (${s.id})`,
    `  temporary password (changed at the first login): ${s.temporaryPassword}`,
    'Shown once: nothing keeps it.',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args: StaffArgs;
  try {
    args = parseStaffArgs(process.argv.slice(2));
  } catch {
    console.error(
      'usage: staff create --email <e-mail> --name "<name>" --role lecture|exploitation|admin\n' +
        '       staff reset --email <e-mail>\n' +
        '       staff disable --email <e-mail> --reason "<10-500 characters>"\n' +
        '       staff enable --email <e-mail> --reason "<10-500 characters>"',
    );
    process.exit(1);
  }
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    if (args.cmd === 'disable') {
      const id = await disableStaff(db, args.email, args.reason);
      console.log(`staff ${args.email} (${id}): disabled, sessions ended`);
    } else if (args.cmd === 'enable') {
      const id = await enableStaff(db, args.email, args.reason);
      console.log(`staff ${args.email} (${id}): enabled`);
    } else {
      let hasher: StaffHasher;
      try {
        hasher = makeStaffHasher(requireEnv('STAFF_PEPPER'));
      } catch (e) {
        console.error((e as Error).message);
        process.exit(1);
      }
      const s = args.cmd === 'create' ? await createStaff(db, hasher, args) : await resetStaff(db, hasher, args.email);
      console.log(secretSheet(s));
    }
  } catch (e) {
    // A database code (not_found, a CHECK name, ...) — never a value.
    console.error(`staff ${args.cmd} failed: ${String((e as { code?: string }).code ?? 'error')} ${(e as Error).message.slice(0, 80)}`);
    process.exitCode = 1;
  } finally {
    await db.close();
  }
}
