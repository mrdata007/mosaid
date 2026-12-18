// Run by Mosaid staff on the server, as the migration login (DATABASE_ADMIN_URL). Two ways:
//
// Default (credential onboarding, plan 2026-11-20 §6, 0194) -- two people:
//   npm run create-company -- --name "Atelier X" --owner "Nom du propriétaire" --owner-phone +2126XXXXXXXX //                              --admin "Nom de l'employé" --admin-phone +2126YYYYYYYY [--confirm]
//   The OWNER number comes from the signed order / demo request and is confirmed by a call, never the
//   employee's. Without --confirm it only prints both people back and creates nothing. With --confirm:
//   the company (7-day trial, template roles), the owner's seat (owner role, his phone, NO device, NO
//   password: it sleeps until he asks for his own sheet -> issue-credentials after a call-back) and the
//   set-up person as ADMIN; prints only the ADMIN's access sheet (shown once). Needs PIN_PEPPER (the
//   server's) and WEB_APP_URL.
//
// --outside-vat (either way, 0727): the company does NOT recover VAT (auto-entrepreneur, exempt activity without
//   a right to deduct): its stock is valued with VAT (TTC). Without it: valued without VAT (hors taxe), the normal
//   case. The basis is printed back; the owner can still change it in Comptabilité > Paramètres until the first
//   stock movement.
//
// --link (the old path): npm run create-company -- --link --name "Atelier X" --owner "Ali" --phone +2126XXXXXXXX
//   Creates the company and the owner, prints the owner's first enrolment code (10 minutes, single use)
//   as the QR text payload and as a link; the owner's phone / browser makes its secret and chooses a PIN.
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { assertPasswordHashingWorks, makePasswordHasher, type PasswordHasher } from '../auth/password.js';
import { sha256hex } from '../auth/session.js';
import { costBasisLine, createCompanyWithSeats, setCostBasisAtCreation, type CostBasis, sheetLines } from './onboarding.js';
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
  o: { name: string; ownerName: string; ownerPhone: string; outsideVat?: boolean },
): Promise<{ companyId: string; ownerId: string; code: string; trialEndsOn: string | null; costBasis: CostBasis }> {
  if (!o.name.trim() || !o.ownerName.trim()) throw new Error('invalid_event');
  if (!PHONE_RE.test(o.ownerPhone)) throw new Error('invalid_phone');
  const { companyId, ownerId, trialEndsOn, costBasis } = await tx(db, async () => {
    // 0060 / 1560: a new company starts its 7-day trial (column defaults: 'trial', Casablanca-today + 7).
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
    // 0727: 'ht' by default; an outside-VAT company (--outside-vat) on 'ttc', before any movement.
    const costBasis = await setCostBasisAtCreation(db, companyId, o.outsideVat === true);
    return { companyId, ownerId, trialEndsOn, costBasis };
  });
  const code = await adminEnrolment(db, { companyId, userId: ownerId, isShop: false, label: 'owner phone' });
  return { companyId, ownerId, code, trialEndsOn, costBasis };
}

// ---- the command line -------------------------------------------------------------------------------

export interface CliDeps {
  /** Opens the admin database (only once something is to be written). */
  openDb: () => Promise<Db>;
  /** The password hasher with the server's PIN_PEPPER (only for the two-people path). */
  hasher: () => Promise<PasswordHasher>;
  /** WEB_APP_URL. */
  appUrl: string;
  out: (line: string) => void;
}

/** `--x value` from argv, or undefined (a value starting with -- is not a value). */
export function argOf(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  const v = i >= 0 ? argv[i + 1] : undefined;
  return v === undefined || v.startsWith('--') ? undefined : v;
}

const USAGE = [
  'usage: create-company --name "Atelier X" --owner "Nom" --owner-phone +212... --admin "Nom" --admin-phone +212... [--outside-vat] [--confirm]',
  '   or: create-company --link --name "Atelier X" --owner "Nom" --phone +212... [--outside-vat]',
  '   --outside-vat: the company does NOT recover VAT (auto-entrepreneur, exempt activity): stock valued with VAT (TTC).',
  '                  Without it the stock is valued without VAT (hors taxe), the normal case.',
];

/**
 * The create-company command. Returns the exit code: 0 done, 1 refused / wrong arguments,
 * 2 nothing done because --confirm is missing.
 */
export async function runCreateCompany(argv: readonly string[], deps: CliDeps): Promise<number> {
  const { out } = deps;
  const fail = (why: string) => {
    out(`refused: ${why}`);
    for (const l of USAGE) out(l);
    return 1;
  };
  const name = argOf(argv, 'name');
  const owner = argOf(argv, 'owner');
  if (!name?.trim() || !owner?.trim()) return fail('missing --name or --owner');
  const outsideVat = argv.includes('--outside-vat');

  if (argv.includes('--link')) {
    const phone = argOf(argv, 'phone');
    if (!phone) return fail('missing --phone');
    const db = await deps.openDb();
    try {
      const r = await createCompany(db, { name, ownerName: owner, ownerPhone: phone, outsideVat });
      out(`company ${r.companyId}`);
      out(`owner   ${r.ownerId}`);
      out(costBasisLine(r.costBasis));
      out(`free trial: read-only from ${r.trialEndsOn ?? '-'} (Casablanca), blocked 30 days later`);
      out('enrolment code (10 minutes, single use; show as QR):');
      out(`erp-enrol:${r.code}`);
      out('or, on a computer, open once (same code, same 10 minutes):');
      out(enrolLink(r.code, deps.appUrl));
      return 0;
    } catch (e) {
      return fail((e as Error).message);
    } finally {
      await db.close();
    }
  }

  const ownerPhone = argOf(argv, 'owner-phone');
  const admin = argOf(argv, 'admin');
  const adminPhone = argOf(argv, 'admin-phone');
  if (argv.includes('--phone')) return fail('--phone is for --link; use --owner-phone and --admin-phone');
  if (!ownerPhone || !admin?.trim() || !adminPhone) return fail('missing --owner-phone, --admin or --admin-phone');
  if (!PHONE_RE.test(ownerPhone) || !PHONE_RE.test(adminPhone)) return fail('invalid_phone (+ then 8 to 15 digits, e.g. +2126XXXXXXXX)');
  if (ownerPhone === adminPhone) return fail('same_phone (the owner number comes from the signed order, never the employee\'s)');

  out(`company : ${name.trim()}`);
  out(`OWNER   : ${owner.trim()}  ${ownerPhone}   <- from the signed order, confirmed by a call; no access sheet now`);
  out(`ADMIN   : ${admin.trim()}  ${adminPhone}   <- the set-up person; gets the access sheet below`);
  out(costBasisLine(outsideVat ? 'ttc' : 'ht'));
  if (!argv.includes('--confirm')) {
    out('Nothing created. Check both numbers, then run again with --confirm.');
    return 2;
  }

  const hasher = await deps.hasher();
  const db = await deps.openDb();
  try {
    const r = await createCompanyWithSeats(db, hasher, {
      company: name,
      owner: { name: owner, phone: ownerPhone },
      admin: { name: admin, phone: adminPhone },
      outsideVat,
    });
    out(`company ${r.companyId}`);
    out(`owner   ${r.ownerUserId} (seat asleep: no device, no password)`);
    out(`admin   ${r.adminUserId}`);
    out(costBasisLine(r.costBasis));
    out(`free trial: read-only from ${r.trialEndsOn ?? '-'} (Casablanca), blocked 30 days later`);
    out('');
    for (const l of sheetLines(r.sheet, deps.appUrl)) out(l);
    out('');
    out('Shown once. Hand it over in person or read it on a call; never in a group message.');
    out('The owner gets his own sheet later only: call him back on his number, then npm run issue-credentials.');
    return 0;
  } catch (e) {
    return fail((e as Error).message);
  } finally {
    await db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = await runCreateCompany(process.argv.slice(2), {
    openDb: () => openAdminDb(requireEnv('DATABASE_ADMIN_URL')),
    hasher: async () => {
      await assertPasswordHashingWorks();
      return makePasswordHasher(requireEnv('PIN_PEPPER'));
    },
    appUrl: process.env.WEB_APP_URL ?? 'https://app.mosaid.ma',
    out: (l) => console.log(l),
  });
  process.exit(code);
}
