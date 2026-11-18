// `npm run create-company -- --name "Atelier X" --owner "Ali" --phone +2126XXXXXXXX`
// Run by us on the server, as the migration login (DATABASE_ADMIN_URL). Creates the company with its
// template roles (app.create_template_roles), the first owner (with his phone number), and prints
// the owner's first enrolment code (10 minutes, single use) as the QR text payload and nothing else.
// The owner's phone scans it, makes its secret and chooses a PIN (POST /v1/auth/enrol, /pin).
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { sha256hex } from '../auth/session.js';
import { openAdminDb, requireEnv } from './pg-db.js';

const PHONE_RE = /^\+[1-9][0-9]{7,14}$/;

/**
 * The same one-time code as a link for a computer's browser (Plan 4b W-D3). The code sits in the
 * fragment (#c=), so it never reaches a server log or a Referer. Base: WEB_APP_URL, else the pilot's.
 */
export function enrolLink(code: string, base = process.env.WEB_APP_URL ?? 'https://app.mosaid.ma'): string {
  return `${base.replace(/\/+$/, '')}/enrol#c=${code}`;
}

async function tx<T>(db: Db, fn: () => Promise<T>): Promise<T> {
  await db.exec('BEGIN');
  try {
    const out = await fn();
    await db.exec('COMMIT');
    return out;
  } catch (e) {
    await db.exec('ROLLBACK');
    throw e;
  }
}

/**
 * A one-time enrolment code made on the admin side (no owner session yet: first owner, or an owner
 * who is locked out). The user must be an active member of the company. Returns the code; the
 * database keeps only its hash. created_by = the user himself (recorded as enrolled_by).
 */
export async function adminEnrolment(
  db: Db,
  o: { companyId: string; userId: string; isShop: boolean; label: string; minutes?: number },
): Promise<string> {
  const code = randomBytes(32).toString('base64url');
  const minutes = Math.min(Math.max(o.minutes ?? 10, 1), 60);
  return tx(db, async () => {
    const m = await db.query<{ is_shop: boolean }>(
      `SELECT u.is_shop_account AS is_shop FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.company_id = $1 AND m.user_id = $2 AND m.active AND u.active`,
      [o.companyId, o.userId],
    );
    if (!m[0]) throw new Error('not_found');
    if (m[0].is_shop !== o.isShop) throw new Error('invalid_event');
    await db.query(
      `INSERT INTO auth.enrolments (company_id, code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $3, now() + make_interval(mins => $6))`,
      [o.companyId, sha256hex(code), o.userId, o.isShop, o.label, minutes],
    );
    await db.query(
      `INSERT INTO auth.events (company_id, user_id, kind, by_user_id) VALUES ($1, $2, 'enrolment_created', NULL)`,
      [o.companyId, o.userId],
    );
    return code;
  });
}

export async function createCompany(
  db: Db,
  o: { name: string; ownerName: string; ownerPhone: string },
): Promise<{ companyId: string; ownerId: string; code: string; trialEndsOn: string | null }> {
  if (!o.name.trim() || !o.ownerName.trim()) throw new Error('invalid_event');
  if (!PHONE_RE.test(o.ownerPhone)) throw new Error('invalid_phone');
  const { companyId, ownerId, trialEndsOn } = await tx(db, async () => {
    // 0060: a new company starts its 30-day trial (column defaults: 'trial', Casablanca-today + 30).
    const c = await db.query<{ id: string; e: string | null }>(
      'INSERT INTO companies (name) VALUES ($1) RETURNING id::text AS id, trial_ends_on::text AS e',
      [o.name.trim()],
    );
    const companyId = c[0]!.id;
    const trialEndsOn = c[0]!.e;
    await db.query('SELECT app.create_template_roles($1)', [companyId]);
    const role = await db.query<{ id: string }>('SELECT id::text AS id FROM company_roles WHERE company_id = $1 AND is_owner', [companyId]);
    const u = await db.query<{ id: string }>('INSERT INTO users (display_name) VALUES ($1) RETURNING id::text AS id', [o.ownerName.trim()]);
    const ownerId = u[0]!.id;
    await db.query('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [companyId, ownerId, role[0]!.id]);
    await db.query('INSERT INTO auth.credentials (user_id, phone_e164) VALUES ($1, $2)', [ownerId, o.ownerPhone]);
    return { companyId, ownerId, trialEndsOn };
  });
  const code = await adminEnrolment(db, { companyId, userId: ownerId, isShop: false, label: 'owner phone' });
  return { companyId, ownerId, code, trialEndsOn };
}

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  if (!v) {
    console.error(`missing --${name}`);
    process.exit(1);
  }
  return v;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
  try {
    const r = await createCompany(db, { name: arg('name'), ownerName: arg('owner'), ownerPhone: arg('phone') });
    console.log(`company ${r.companyId}`);
    console.log(`owner   ${r.ownerId}`);
    console.log(`free trial: last day ${r.trialEndsOn ?? '-'} (Casablanca), then 30 days read-only`);
    console.log('enrolment code (10 minutes, single use; show as QR):');
    console.log(`erp-enrol:${r.code}`);
    console.log('or, on a computer, open once (same code, same 10 minutes):');
    console.log(enrolLink(r.code));
  } finally {
    await db.close();
  }
}
