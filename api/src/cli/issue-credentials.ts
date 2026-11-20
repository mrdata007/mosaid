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
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { assertPasswordHashingWorks, makePasswordHasher } from '../auth/password.js';
import { argOf, type CliDeps } from './create-company.js';
import { issueStaffSheet, sheetLines } from './onboarding.js';
import { openAdminDb, requireEnv } from './pg-db.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USAGE = [
  'usage: issue-credentials --company <uuid> --user <uuid> [--confirm] [--confirm-phone-tail NNNN (owner seat)]',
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
