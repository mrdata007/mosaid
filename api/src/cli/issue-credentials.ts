// `npm run issue-credentials -- --company <uuid> --user <uuid> [--confirm]`
// `npm run issue-credentials -- --company <uuid> --user <owner uuid> --confirm --confirm-phone-tail NNNN`
// `npm run issue-credentials -- --sleeping [--days 30]`
// Mosaid staff only, on the server as the admin (migration) login, DATABASE_ADMIN_URL, like reset-owner.
// Makes a new access sheet (identifier + single-use temporary password, 7 days) for any person of the
// company, THE OWNER SEAT INCLUDED (app.admin_issue_credentials, 0193). The person's previous sheet
// stops working.
// OWNER SHEETS ONLY AFTER A CALL-BACK ON THE OWNER'S KNOWN NUMBER (the one from the signed order),
// never on the word of an employee, never to another number. Hand the sheet to the owner himself.
// Without --confirm it prints the person and his number back and does nothing. For an OWNER seat,
// --confirm also needs --confirm-phone-tail NNNN: the last 4 digits of the number you called back,
// which must match his known number (a typed-in id of the wrong person is caught).
// --sleeping lists the owners who have not activated their seat N days (default 30) after joining
// (app.admin_owners_not_activated, 0194): "le propriétaire n'a pas encore activé son compte".
// Needs PIN_PEPPER (the server's: the sheet is hashed with it) and WEB_APP_URL.
import { randomInt } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { assertPasswordHashingWorks, makePasswordHasher } from '../auth/password.js';
import { argOf, type CliDeps } from './create-company.js';
import { issueStaffSheet, sheetLines } from './onboarding.js';
import { openAdminDb, requireEnv } from './pg-db.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USAGE = [
  'usage: issue-credentials --company <uuid> --user <uuid> [--confirm] [--confirm-phone-tail NNNN (owner seat)]',
  '   or: issue-credentials --company <test company uuid> --new-test-owner "<name>" [--confirm]',
  '   or: issue-credentials --sleeping [--days 30]',
];

interface Who {
  name: string;
  phone: string | null;
  role: string;
  is_owner: boolean;
  company: string;
  shop: boolean;
}

/** Returns the exit code: 0 done, 1 refused / wrong arguments, 2 nothing done (no --confirm). */
export async function runIssueCredentials(argv: readonly string[], deps: CliDeps): Promise<number> {
  const { out } = deps;
  const fail = (why: string) => {
    out(`refused: ${why}`);
    for (const l of USAGE) out(l);
    return 1;
  };

  if (argv.includes('--sleeping')) {
    const d = argOf(argv, 'days');
    const days = d === undefined ? 30 : Number(d);
    if (!Number.isInteger(days) || days < 0 || days > 3650) return fail('--days: a whole number of days');
    const db = await deps.openDb();
    try {
      const rows = await db.query<{ company_id: string; company_name: string; owner_user_id: string; owner_name: string; owner_phone: string | null; since: string }>(
        `SELECT company_id::text AS company_id, company_name, owner_user_id::text AS owner_user_id, owner_name, owner_phone,
                to_char(member_since AT TIME ZONE 'Africa/Casablanca', 'YYYY-MM-DD') AS since
           FROM app.admin_owners_not_activated($1)`,
        [days],
      );
      if (rows.length === 0) {
        out(`No sleeping owner (${days} days or more).`);
        return 0;
      }
      out(`Le propriétaire n'a pas encore activé son compte (${days} jours ou plus) :`);
      for (const r of rows) {
        out(`  ${r.since}  ${r.company_name}  |  ${r.owner_name} ${r.owner_phone ?? '(no phone)'}  |  --company ${r.company_id} --user ${r.owner_user_id}`);
      }
      return 0;
    } finally {
      await db.close();
    }
  }

  const companyId = argOf(argv, 'company');
  const userId = argOf(argv, 'user');
  if (argv.includes('--new-test-owner')) {
    const name = argOf(argv, 'new-test-owner')?.trim();
    if (!companyId || !UUID_RE.test(companyId) || !name || name.length > 80 || argv.includes('--user')) {
      return fail('the test owner needs a test company UUID and a name');
    }
    const db = await deps.openDb();
    try {
      await db.exec('BEGIN');
      const [company] = await db.query<{ name: string }>(`
        SELECT c.name FROM public.companies c JOIN app.test_companies t ON t.company_id=c.id WHERE c.id=$1 FOR UPDATE OF c`, [companyId]);
      if (!company) throw new Error('first test owner requires a registered test company');
      // A seeded trade company (deploy/mosaid.sh seed-trade) has synthetic members WITHOUT sign-in
      // credentials: it may still get one test owner. Once any member holds credentials, or on a real
      // company (not registered above), this is refused.
      const members = await db.query<{ n: string; with_credentials: string }>(
        `SELECT count(*)::text AS n, count(c.user_id)::text AS with_credentials
           FROM public.memberships m LEFT JOIN auth.credentials c ON c.user_id = m.user_id
          WHERE m.company_id=$1`, [companyId]);
      if (Number(members[0]?.with_credentials ?? 0) > 0) {
        throw new Error('first test owner requires a registered test company where no member has credentials yet');
      }
      if (!argv.includes('--confirm')) {
        await db.exec('ROLLBACK');
        out('First test owner for ' + company.name + ': ' + name + '. Run with --confirm to issue a sheet.');
        return 2;
      }
      // An unassigned +999 sign-in identifier, never a number a real person could own (review #58),
      // checked free. Never reuse an existing login.
      let phone = '';
      for (let i = 0; ; i++) {
        phone = '+999' + String(randomInt(1_000_000_000_000)).padStart(12, '0');
        if (!(await db.query('SELECT FROM auth.credentials WHERE phone_e164=$1', [phone])).length) break;
        if (i >= 50) throw new Error('no free test phone number');
      }
      const [user] = await db.query<{ id: string }>('INSERT INTO public.users(display_name) VALUES ($1) RETURNING id', [name]);
      // Insert on an active non-owner role first, then swap the existing synthetic owner to that
      // non-owner role and the new user to owner in ONE SQL statement (satisfying 0013 + 1085).
      const [roles] = await db.query<{ owner_role: string | null; demote_role: string | null }>(
        `SELECT
           (SELECT id FROM public.company_roles WHERE company_id = $1 AND is_owner LIMIT 1) AS owner_role,
           (SELECT id FROM public.company_roles
             WHERE company_id = $1 AND NOT is_owner AND active
             ORDER BY draft_only ASC, (template_key = 'office') DESC NULLS LAST, name
             LIMIT 1) AS demote_role`,
        [companyId],
      );
      if (!roles?.owner_role || !roles?.demote_role) {
        throw new Error('test owner requires both an owner role and an active non-owner role');
      }
      await db.query('INSERT INTO public.memberships(company_id, user_id, role_id) VALUES ($1, $2, $3)', [
        companyId,
        user!.id,
        roles.demote_role,
      ]);
      await db.query(
        `UPDATE public.memberships
            SET role_id = CASE WHEN user_id = $2 THEN $3::uuid ELSE $4::uuid END
          WHERE company_id = $1 AND (user_id = $2 OR role_id = $3::uuid)`,
        [companyId, user!.id, roles.owner_role, roles.demote_role],
      );
      await db.query('INSERT INTO auth.credentials(user_id, phone_e164) VALUES ($1,$2)', [user!.id, phone]);
      const sheet = await issueStaffSheet(db, await deps.hasher(), { companyId, userId: user!.id });
      await db.exec('COMMIT');
      out('Test owner ' + user!.id);
      for (const line of sheetLines(sheet, deps.appUrl)) out(line);
      return 0;
    } catch (err) {
      await db.exec('ROLLBACK');
      return fail((err as Error).message);
    } finally {
      await db.close();
    }
  }
  if (!companyId || !userId || !UUID_RE.test(companyId) || !UUID_RE.test(userId)) return fail('--company and --user: ids (uuid)');

  const db: Db = await deps.openDb();
  try {
    const who = (
      await db.query<Who>(
        `SELECT u.display_name AS name, c.phone_e164 AS phone, r.name AS role, r.is_owner, co.name AS company,
                u.is_shop_account AS shop
           FROM memberships m
           JOIN users u ON u.id = m.user_id
           JOIN companies co ON co.id = m.company_id
           JOIN company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
           LEFT JOIN auth.credentials c ON c.user_id = m.user_id
          WHERE m.company_id = $1 AND m.user_id = $2 AND m.active AND u.active`,
        [companyId, userId],
      )
    )[0];
    if (!who) return fail('not_found (no active person with this id in this company)');
    if (who.shop) return fail('a shop account never gets a password');
    if (!who.phone) return fail('phone_missing (the identifier is the phone number)');
    out(`company : ${who.company}`);
    out(`person  : ${who.name}  ${who.phone}  (${who.is_owner ? 'OWNER' : who.role})`);
    if (who.is_owner) {
      out('OWNER SEAT: only after calling the owner back on this number (from the signed order) and only for him.');
      out('           --confirm also needs --confirm-phone-tail with the last 4 digits of the number you called.');
    }
    if (!argv.includes('--confirm')) {
      out('Nothing issued. Check the person and the number, then run again with --confirm.');
      return 2;
    }
    if (who.is_owner) {
      const tail = argOf(argv, 'confirm-phone-tail');
      if (!tail || !/^\d{4}$/.test(tail)) return fail('owner seat: add --confirm-phone-tail NNNN (last 4 digits of the number you called back)');
      if (!who.phone.endsWith(tail)) return fail("owner seat: --confirm-phone-tail does not match the owner's known number; nothing issued");
    }
    const hasher = await deps.hasher();
    const sheet = await issueStaffSheet(db, hasher, { companyId, userId });
    out('');
    for (const l of sheetLines(sheet, deps.appUrl)) out(l);
    out('');
    out('Shown once. Any earlier sheet of this person no longer works.');
    if (who.is_owner) out('Give it to the owner himself (in person or on the call-back), never through an employee.');
    return 0;
  } catch (e) {
    return fail((e as Error).message);
  } finally {
    await db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = await runIssueCredentials(process.argv.slice(2), {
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
