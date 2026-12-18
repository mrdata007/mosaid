// Credential onboarding for Mosaid staff (plan 2026-11-20 §3.2, §6; S3). No command line here: the
// create-company and issue-credentials CLIs use it, and a back-office session can import it too.
// The temporary password is made here and hashed with the PasswordHasher (argon2id, PIN_PEPPER: the
// SAME pepper as the server, or the sheet will not log in); only its hash goes to the database. The
// clear password exists only in the answer, to be shown once.
import { TEMP_PASSWORD_DAYS } from '@erp/contract';
import type { Db } from '../../../db/src/db.js';
import { newTemporaryPassword, normaliseTemporary, type PasswordHasher } from '../auth/password.js';

/** An access sheet: identifier (the phone number), single-use temporary password, its end (ISO). */
export interface AccessSheet {
  login: string;
  temporaryPassword: string;
  expiresAt: string;
}

export interface CreatedCompany {
  companyId: string;
  ownerUserId: string;
  adminUserId: string;
  /** End of the trial (7 days for a new company since 1560; Casablanca date, YYYY-MM-DD), or null. */
  trialEndsOn: string | null;
  /** 0727: how the new company values its stock ('ht' unless created --outside-vat). */
  costBasis: 'ht' | 'ttc';
  /** The ADMIN's sheet. The owner's seat has none: it sleeps until a call-back (issueStaffSheet). */
  sheet: AccessSheet;
}

/** A new temporary password and the hash of its canonical form (what the login compares). */
async function makeSheetPassword(hasher: PasswordHasher): Promise<{ shown: string; hash: string }> {
  const shown = newTemporaryPassword();
  const canonical = normaliseTemporary(shown);
  if (!canonical) throw new Error('temporary_password_format');
  return { shown, hash: await hasher.hash(canonical) };
}

const iso = (v: unknown): string => (v instanceof Date ? v : new Date(String(v))).toISOString();

/** Postgres error text -> the bare code ('same_phone', 'phone_taken', ...) where it is one of ours. */
function dbCode(e: unknown): Error {
  const m = e instanceof Error ? e.message : String(e);
  return /^[a-z_]+$/.test(m) ? new Error(m) : e instanceof Error ? e : new Error(m);
}

/**
 * The company with its template roles and two people, in one transaction
 * (app.admin_create_company_with_seats, 0194): the real owner (owner role, his phone, no device, no
 * password) and the set-up person as admin (template 'admin', users.manage) with his access sheet.
 * Throws the database's code: invalid_event, invalid_phone, same_phone, phone_taken.
 */
export async function createCompanyWithSeats(
  db: Db,
  hasher: PasswordHasher,
  o: { company: string; owner: { name: string; phone: string }; admin: { name: string; phone: string }; outsideVat?: boolean },
): Promise<CreatedCompany> {
  const pw = await makeSheetPassword(hasher);
  let rows: { company_id: string; owner_user_id: string; admin_user_id: string; admin_login: string; expires_at: unknown; trial_ends_on: string | null }[];
  let costBasis: CostBasis;
  // One transaction: the company and, for an outside-VAT company, its basis (no company left half made).
  await db.exec('BEGIN');
  try {
    rows = await db.query(
      `SELECT company_id::text AS company_id, owner_user_id::text AS owner_user_id, admin_user_id::text AS admin_user_id,
              admin_login, expires_at, trial_ends_on::text AS trial_ends_on
         FROM app.admin_create_company_with_seats($1, $2, $3, $4, $5, $6, $7)`,
      [o.company, o.owner.name, o.owner.phone, o.admin.name, o.admin.phone, pw.hash, TEMP_PASSWORD_DAYS],
    );
    if (!rows[0]) throw new Error('invalid_event');
    costBasis = await setCostBasisAtCreation(db, rows[0].company_id, o.outsideVat === true);
    await db.exec('COMMIT');
  } catch (e) {
    await db.exec('ROLLBACK');
    throw dbCode(e);
  }
  const r = rows[0];
  if (!r) throw new Error('invalid_event');
  return {
    companyId: r.company_id,
    ownerUserId: r.owner_user_id,
    adminUserId: r.admin_user_id,
    trialEndsOn: r.trial_ends_on,
    costBasis,
    sheet: { login: r.admin_login, temporaryPassword: pw.shown, expiresAt: iso(r.expires_at) },
  };
}

/** How the company values its stock (0016 / 0727): 'ht' = it recovers VAT (the default), 'ttc' = outside VAT. */
export type CostBasis = 'ht' | 'ttc';

/**
 * 0727: a new company values its stock without the recoverable VAT ('ht', the column default). An outside-VAT
 * company (auto-entrepreneur, exempt activity without a right to deduct: staff's --outside-vat) is put on 'ttc'
 * right after its creation, before any movement exists. Returns the basis the company ends on (read back).
 */
export async function setCostBasisAtCreation(db: Db, companyId: string, outsideVat: boolean): Promise<CostBasis> {
  if (outsideVat) await db.query(`UPDATE public.companies SET cost_basis = 'ttc' WHERE id = $1`, [companyId]);
  const [row] = await db.query<{ b: string }>('SELECT cost_basis::text AS b FROM public.companies WHERE id = $1', [companyId]);
  if (row?.b !== 'ht' && row?.b !== 'ttc') throw new Error('invalid_event');
  return row.b;
}

/** The printed line for staff: what the basis means, in plain words. */
export function costBasisLine(b: CostBasis): string {
  return b === 'ht'
    ? 'stock   : valued without VAT (hors taxe): the company recovers VAT on its purchases'
    : 'stock   : valued with VAT (TTC): the company is outside VAT (--outside-vat)';
}

/**
 * A new access sheet for any person of the company, the owner seat included
 * (app.admin_issue_credentials, 0193). The call-back on the owner's known number is the CALLER's job.
 * The previous sheet of that person stops working. Throws the database's code (not_found, ...).
 */
export async function issueStaffSheet(db: Db, hasher: PasswordHasher, o: { companyId: string; userId: string }): Promise<AccessSheet> {
  const pw = await makeSheetPassword(hasher);
  let rows: { phone_e164: string; expires_at: unknown }[];
  try {
    rows = await db.query('SELECT phone_e164, expires_at FROM app.admin_issue_credentials($1, $2, $3, $4)', [
      o.companyId,
      o.userId,
      pw.hash,
      TEMP_PASSWORD_DAYS,
    ]);
  } catch (e) {
    throw dbCode(e);
  }
  const r = rows[0];
  if (!r) throw new Error('not_found');
  return { login: r.phone_e164, temporaryPassword: pw.shown, expiresAt: iso(r.expires_at) };
}

/** The sheet as printed / read on a call (plan §3.5). `appUrl`: WEB_APP_URL. */
export function sheetLines(s: AccessSheet, appUrl: string): string[] {
  const until = new Date(s.expiresAt);
  const day = until.toLocaleString('fr-FR', { timeZone: 'Africa/Casablanca', dateStyle: 'long', timeStyle: 'short' });
  return [
    'Fiche d\'accès Mosaid',
    `  Adresse de l'application : ${appUrl.replace(/\/+$/, '')}`,
    `  Identifiant               : ${s.login}`,
    `  Mot de passe provisoire   : ${s.temporaryPassword}`,
    `  Valable jusqu'au          : ${day} (heure de Casablanca)`,
    '  À usage unique : à la première connexion vous choisirez votre e-mail, votre mot de passe et votre code.',
  ];
}
