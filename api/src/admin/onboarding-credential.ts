// The credential-onboarding adapter of the admin program (plan §7, slice A8): the ONE admin file that
// imports the credential modules (makePasswordHasher, newTemporaryPassword). It makes the temporary
// password, hashes its canonical form with argon2id and PIN_PEPPER — the customer API's pepper, or the
// sheet would not log in — and hands only the HASH to staff.create_company_once / staff.issue_sheet_once
// (0209). The clear password exists in the answer only (shown once); it is never logged, stored or
// replayed. A replay (same clientEventId) answers sheet: null.
import { ADMIN_SHEET_DAYS } from '@erp/contract';
import { assertPasswordHashingWorks, makePasswordHasher, newTemporaryPassword, normaliseTemporary, type PasswordHasher } from '../auth/password.js';
import { ApiError } from '../errors.js';
import { AdminError } from './tx.js';
import type { AccessSheetOut, CreateCompanyIn, CreateCompanyOut, IssueSheetIn, OnboardingPort, StaffTx } from './onboarding-port.js';

const iso = (v: unknown): string => (v instanceof Date ? v : new Date(String(v))).toISOString();
const str = (v: unknown): string => String(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

/** A new temporary password (as shown on the sheet) and the hash of its canonical form (what the login compares). */
async function sheetPassword(hasher: PasswordHasher): Promise<{ shown: string; hash: string }> {
  const shown = newTemporaryPassword();
  const canonical = normaliseTemporary(shown);
  if (!canonical) throw new Error('temporary_password_format');
  try {
    return { shown, hash: await hasher.hash(canonical) };
  } catch (e) {
    // the hasher's bounded queue is full: a clean, retryable 503 busy (never a 500)
    if (e instanceof ApiError && e.code === 'busy') throw new AdminError(503, 'busy');
    throw e;
  }
}

function sheetOf(r: Record<string, unknown>, shown: string): AccessSheetOut | null {
  if (r.replay === true || typeof r.login !== 'string') return null;
  return { login: r.login, temporaryPassword: shown, expiresAt: iso(r.expiresAt) };
}

/** The port over a given hasher (tests pass one; the program uses makeCredentialOnboarding). */
export function credentialOnboarding(hasher: PasswordHasher): OnboardingPort {
  return {
    async createCompany(tx: StaffTx, a: CreateCompanyIn): Promise<CreateCompanyOut> {
      // 1380: the link mode makes no password at all (no sheet; the seat sleeps until its link is used)
      const pw = a.activation ? null : await sheetPassword(hasher);
      const rows = await tx.query<{ r: Record<string, unknown> }>(
        'SELECT staff.create_company_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) AS r',
        [
          a.tokenHash,
          a.clientEventId,
          a.company.name,
          JSON.stringify({ name: a.owner.name, phone: a.owner.phone }),
          // 1360: SQL NULL = one person (the owner is the set-up person)
          a.admin === null ? null : JSON.stringify({ name: a.admin.name, phone: a.admin.phone }),
          pw ? pw.hash : null,
          ADMIN_SHEET_DAYS,
          a.demoRequestId ?? null,
          a.reason,
          a.outsideVat === true,
          a.activation ? a.activation.tokenHash : null,
          a.activation ? a.activation.to : null,
        ],
      );
      const r = rows[0]?.r ?? {};
      const act = r.activation as Record<string, unknown> | undefined;
      return {
        companyId: str(r.companyId),
        ownerUserId: str(r.ownerUserId),
        adminUserId: str(r.adminUserId),
        trialEndsOn: strOrNull(r.trialEndsOn),
        demoRequestId: strOrNull(r.demoRequestId),
        sheet: pw ? sheetOf(r, pw.shown) : null,
        activation: act
          ? {
              linkId: str(act.linkId),
              userId: str(act.userId),
              email: str(act.email),
              name: str(act.name),
              company: str(act.company),
              lang: act.lang === 'ar' ? 'ar' : 'fr',
              expiresAt: iso(act.expiresAt),
            }
          : null,
        replay: r.replay === true,
      };
    },

    async issueSheet(tx: StaffTx, a: IssueSheetIn) {
      const pw = await sheetPassword(hasher);
      const rows = await tx.query<{ r: Record<string, unknown> }>('SELECT staff.issue_sheet_once($1, $2, $3, $4, $5, $6, $7) AS r', [
        a.tokenHash,
        a.clientEventId,
        a.companyId,
        a.userId,
        pw.hash,
        ADMIN_SHEET_DAYS,
        a.reason,
      ]);
      const r = rows[0]?.r ?? {};
      return { companyId: str(r.companyId), userId: str(r.userId), sheet: sheetOf(r, pw.shown) };
    },
  };
}

/** The port for a pepper, or null without one (no self-test: buildAdminServer's default). */
export function onboardingFromPepper(pinPepper: string | null): OnboardingPort | null {
  return pinPepper === null ? null : credentialOnboarding(makePasswordHasher(pinPepper));
}

/**
 * The program's port: null without PIN_PEPPER (the onboarding routes then answer 404 and the screens hide
 * their buttons). With it, the argon2 self-test runs first (fail closed, as the customer API does).
 */
export async function makeCredentialOnboarding(pinPepper: string | null): Promise<OnboardingPort | null> {
  if (pinPepper === null) return null;
  await assertPasswordHashingWorks();
  return onboardingFromPepper(pinPepper);
}
