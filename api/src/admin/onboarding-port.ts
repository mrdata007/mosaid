// The only shape the admin code knows of credential onboarding (plan §7, slice A8). The adapter
// (onboarding-credential.ts) makes the temporary password and its hash; the database (0209) receives the
// hash only. A replay (same clientEventId) cannot show the password again: it is stored nowhere, so the
// answer is `sheet: null` and the screen offers a new sheet (a new, journalled action).
// The port is null when the program has no PIN_PEPPER: the routes answer 404 and the buttons are hidden.
import type { DbConn } from '../db.js';

/** One transaction as app_staff with the caller's session (staffCall). */
export type StaffTx = DbConn;

export interface AccessSheetOut {
  /** The identifier: the person's phone number. */
  login: string;
  temporaryPassword: string;
  /** ISO time. */
  expiresAt: string;
}

export interface CreateCompanyIn {
  tokenHash: string;
  clientEventId: string;
  reason: string;
  company: { name: string };
  owner: { name: string; phone: string };
  /** 1360: null = one person, the owner sets Mosaid up himself (one seat, his sheet). */
  admin: { name: string; phone: string } | null;
  /** 0759: outside VAT (cost basis 'ttc'); false = recovers VAT ('ht'). */
  outsideVat?: boolean;
  demoRequestId?: string;
  /** 1380: the link mode (no sheet): the hash of the link's token and the seat that gets it. A demo request only. */
  activation?: { tokenHash: string; to: 'owner' | 'admin' };
}

/** 1380: whom the activation link goes to (read from the request in the database, once; never stored in the journal). */
export interface ActivationRecipient {
  linkId: string;
  userId: string;
  email: string;
  name: string;
  /** The company's name (the mail says "le compte de <company> est prêt"). */
  company: string;
  lang: 'fr' | 'ar';
  expiresAt: string;
}

export interface CreateCompanyOut {
  companyId: string;
  ownerUserId: string;
  /** = ownerUserId for a one-person company. */
  adminUserId: string;
  trialEndsOn: string | null;
  demoRequestId: string | null;
  /** The set-up person's sheet; null on a replay and in the link mode. */
  sheet: AccessSheetOut | null;
  /** 1380: the link's recipient in the link mode; null otherwise and on a replay. */
  activation: ActivationRecipient | null;
  /** The same click made the company already (nothing new was made). */
  replay: boolean;
}

export interface IssueSheetIn {
  tokenHash: string;
  clientEventId: string;
  reason: string;
  companyId: string;
  userId: string;
}

export interface OnboardingPort {
  createCompany(tx: StaffTx, a: CreateCompanyIn): Promise<CreateCompanyOut>;
  /** null on a replay. */
  issueSheet(tx: StaffTx, a: IssueSheetIn): Promise<{ companyId: string; userId: string; sheet: AccessSheetOut | null }>;
}
