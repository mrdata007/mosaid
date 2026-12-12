// Pointage (site roll call), slice C2a of docs/superpowers/plans/2026-11-18-plan-construction.md;
// database 0080. Ali's decisions (2026-11-18): the site chief calls the roll on a site phone (face +
// PIN login), may add a day labourer on the spot (face photo + ID card photo), the office validates.
// Mosaid COUNTS DAYS: no contribution, no IR, nothing filed, no cost figure (C8 bridges later).
//
// Rights:
//   attendance.draft    fill the roll call, sign it (fresh PIN; never a shared shop phone), propose a
//                       worker. Shop-safe: a site phone (draft-only role, member of the site) reads
//                       and drafts sheets; it never signs and never proposes (personal login only).
//   attendance.approve  validate / reject sheets, correct a validated day, accept / refuse workers,
//                       month list, "sans n° CNSS", CSV export (needs employees.view, sites.view_all).
//   employees.view / employees.edit  workers.list / workers.save; wages.view / wages.edit the day rate.
//   text.check          the Checker's read of a 'worker_identity' check (name, CIN, CNSS vs ID photo).
// THE ROW RULE (0079): sheets and proposals of a site are visible to owners, sites.view_all and the
// site's members only; anything else answers like an unknown id (null / absent / 404 not_found).
// What the site phone sees: names, faces, trade, a noCnss flag. Never a CIN, a CNSS number, a day
// rate or a gross amount.
//
// ID card photo: upload it first as an ENCRYPTED drive file (POST /v1/files?kind=drive, allowed with
// attendance.draft), then workers.propose with its id: it is filed as a locked document of
// RH / Pièces d'identité that the proposer cannot read back. A refused proposal sends it to the bin.
//
// Sheet: brouillon -> signe (sheet_sign, PIN) -> valide (sheet_validate) | rejete (sheet_reject, back
// to brouillon on the next save). A validated sheet never changes: day_correct adds a reversal row
// (and the corrected row). A worker counts at most one full day per date across all sites (two
// half-days on two sites pass) -> 409 worker_busy.
// Errors: not visible -> 404 not_found; right missing -> 403 forbidden_role; wrong state -> 409
// invalid_transition; day out of [today - 7, today] -> 400 invalid_date; a worker still proposed on
// the sheet -> 409 proposal_pending; same CIN twice -> 409 duplicate_id_number; already decided ->
// 409 already_decided; already corrected -> 409 already_reversed; site closed / archived -> 409
// project_closed.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { normalizeDigits } from '../imports/values.js';
import { Id, IdAnswer, Ok, PhotoPath } from './common.js';
import { IsoDate } from './sales.js';

/** Trades offered on the forms (free text is accepted too, 60 characters). */
export const WORKER_TRADES = [
  'Maçon',
  'Coffreur',
  'Ferrailleur',
  'Manœuvre',
  "Conducteur d'engin",
  'Électricien',
  'Plombier',
  'Carreleur',
  'Peintre',
  'Menuisier',
  'Étancheur',
  "Chef d'équipe",
] as const;

export const WorkerKind = z.enum(['permanent', 'journalier', 'tacheron']);
export const PayBasis = z.enum(['mois', 'jour', 'heure', 'tache']);
export const DayState = z.enum(['present', 'demi', 'absent']);
export const SHEET_STATUSES = ['brouillon', 'signe', 'valide', 'rejete'] as const;
export const SheetStatus = z.enum(SHEET_STATUSES);
export const PROPOSAL_STATUSES = ['propose', 'accepte', 'refuse'] as const;
export const ProposalStatus = z.enum(PROPOSAL_STATUSES);
export const IdentityStatus = z.enum(['none', 'waiting', 'approved', 'rejected', 'superseded']);
const Trade = z.string().trim().max(60);
const Minutes = z.number().int().min(0).max(1440);
/** CIN / CNSS number: letters and digits (spaces, dashes, dots and slashes are dropped by the server). */
const IdRef = z.string().transform(normalizeDigits).pipe(z.string().trim().min(4).max(30));
/**
 * The CIN typed on the site (0105): loosely a Moroccan CIN, 1 or 2 letters then digits ('BK123456',
 * 'a 12345'); spaces, dashes, dots and slashes are dropped, letters upper-cased by the server.
 */
export const CinRef = IdRef.refine(
  (v) => {
    const n = v.toUpperCase().replace(/[\s\-./]/g, '');
    return n.length >= 4 && n.length <= 20 && /^[A-Z]{1,2}[0-9]+$/.test(n);
  },
  { message: 'CIN: 1 or 2 letters then digits, 4 to 20 characters' },
);
const Year = z.number().int().min(2000).max(2100);
const Month = z.number().int().min(1).max(12);

// ---- sheets ------------------------------------------------------------------------------------

export const AttendanceDayRow = z.strictObject({
  id: Id,
  employeeId: Id.nullable(),
  proposalId: Id.nullable(),
  displayName: z.string(),
  facePhotoPath: z.string(),
  /** Set when the row is a proposed worker (propose / accepte / refuse; a refused one never counts). */
  proposalStatus: ProposalStatus.nullable(),
  state: DayState,
  minutes: z.number().int().nullable(),
  overtimeMinutes: z.number().int(),
  lotId: Id.nullable(),
  note: z.string(),
  /** roll_call = the chief's row; reversal = counts minus the day it reverses; correction = the corrected day. */
  entry: z.enum(['roll_call', 'reversal', 'correction']),
  reversesDayId: Id.nullable(),
  reason: z.string().nullable(),
  reversed: z.boolean(),
  createdAt: z.string(),
});

export const SheetView = z.strictObject({
  projectId: Id,
  workDate: IsoDate,
  /** null = no sheet yet for that site and day. */
  sheet: z
    .strictObject({
      id: Id,
      status: SheetStatus,
      deviceAt: z.string().nullable(),
      revision: z.number().int().positive().optional(),
      proofPhotoPath: z.string().nullable(),
      /** Present + half-day rows when signed; null before. */
      headCount: z.number().int().nullable(),
      signedBy: Id.nullable(),
      signedByName: z.string().nullable(),
      signedAt: z.string().nullable(),
      /** Casablanca wall-clock text 'YYYY-MM-DDTHH:MM' (0105): print it as is. */
      signedAtLocal: z.string().nullable(),
      validatedBy: Id.nullable(),
      validatedByName: z.string().nullable(),
      validatedAt: z.string().nullable(),
      rejectedAt: z.string().nullable(),
      rejectNote: z.string().nullable(),
      createdAt: z.string(),
      updatedAt: z.string(),
    })
    .nullable(),
  days: z.array(AttendanceDayRow),
  /**
   * Faces to tap: active employees (without employees.view, i.e. the site: only journalier / tacheron
   * and workers already counted on this site). noCnss = shown in red (no number is ever sent).
   */
  roster: z.array(
    z.strictObject({
      employeeId: Id,
      displayName: z.string(),
      facePhotoPath: z.string(),
      trade: z.string(),
      workerKind: WorkerKind,
      noCnss: z.boolean(),
    }),
  ),
  /** Workers proposed on this site and not decided yet (they can be on the sheet already). */
  proposals: z.array(z.strictObject({ proposalId: Id, displayName: z.string(), facePhotoPath: z.string(), trade: z.string() })),
});

/** attendance.draft (the site phone too): one site and day; null when the site is not visible. */
export const attendanceSheetGet = defineOp({
  name: 'attendance.sheet_get',
  input: z.strictObject({ projectId: Id, workDate: IsoDate }),
  output: SheetView.nullable(),
  shop: true,
});

export const DayInput = z
  .strictObject({
    employeeId: Id.nullable().default(null),
    proposalId: Id.nullable().default(null),
    state: DayState,
    minutes: Minutes.nullable().default(null),
    overtimeMinutes: Minutes.default(0),
    lotId: Id.nullable().default(null),
    note: z.string().trim().max(300).default(''),
  })
  .refine((d) => (d.employeeId === null) !== (d.proposalId === null), { message: 'employeeId or proposalId' });

/**
 * attendance.draft (the site phone too). Creates the sheet of (site, day) or replaces the rows of its
 * draft (a rejected sheet becomes a draft again). Day: today or the 7 days before. Signed /
 * validated -> 409 invalid_transition. Returns the sheet id.
 */
export const attendanceSheetSave = defineOp({
  name: 'attendance.sheet_save',
  input: z.strictObject({
    clientEventId: Id,
    projectId: Id,
    workDate: IsoDate,
    /** The phone's clock when the roll call was made (the server time is kept apart). */
    deviceAt: z.iso.datetime({ offset: true }).nullable().default(null),
    expectedRevision: z.number().int().nonnegative().optional(),
    proofPhotoPath: PhotoPath.nullable().default(null),
    days: z.array(DayInput).max(300),
  }),
  output: IdAnswer,
  shop: true,
});

/** attendance.draft (no PIN since the 2026-12-04 PIN reduction: pay is gated at payroll); never from a shared shop phone (403). brouillon -> signe. */
export const attendanceSheetSign = defineOp({
  name: 'attendance.sheet_sign',
  input: z.strictObject({ clientEventId: Id, sheetId: Id, expectedRevision: z.number().int().positive().optional() }),
  output: IdAnswer,
});

/** attendance.approve. signe -> valide. The signer cannot validate his own sheet (owner may). */
export const attendanceSheetValidate = defineOp({
  name: 'attendance.sheet_validate',
  input: z.strictObject({ sheetId: Id }),
  output: Ok,
});

/** attendance.approve. signe -> rejete with a reason. */
export const attendanceSheetReject = defineOp({
  name: 'attendance.sheet_reject',
  input: z.strictObject({ sheetId: Id, note: z.string().trim().min(1).max(1000) }),
  output: Ok,
});

/**
 * attendance.approve + a fresh PIN. Corrects one day of a VALIDATED sheet: a reversal row, and when
 * state is given the corrected row. Returns the reversal row id.
 */
export const attendanceDayCorrect = defineOp({
  name: 'attendance.day_correct',
  input: z.strictObject({
    clientEventId: Id,
    dayId: Id,
    state: DayState.nullable().default(null),
    minutes: Minutes.nullable().default(null),
    overtimeMinutes: Minutes.nullable().default(null),
    reason: z.string().trim().min(1).max(500),
  }),
  output: IdAnswer,
});

export const SheetRow = z.strictObject({
  id: Id,
  projectId: Id,
  projectName: z.string(),
  workDate: IsoDate,
  status: SheetStatus,
  headCount: z.number().int().nullable(),
  present: z.number().int(),
  halfDay: z.number().int(),
  /** Rows of workers still proposed: validation waits for them. */
  pendingProposals: z.number().int(),
  signedByName: z.string().nullable(),
  signedAt: z.string().nullable(),
  /** Casablanca wall-clock text 'YYYY-MM-DDTHH:MM' (0105): print it as is. */
  signedAtLocal: z.string().nullable(),
  validatedAt: z.string().nullable(),
  rejectNote: z.string().nullable(),
  updatedAt: z.string(),
});

/**
 * attendance.draft (the site phone too; no sites.view needed): the sites the caller may take the roll
 * call for: visible (owner, sites.view_all or member) and open (not closed / cancelled / archived), by name.
 */
export const attendanceMySites = defineOp({
  name: 'attendance.my_sites',
  input: z.strictObject({}),
  output: z.array(z.strictObject({ projectId: Id, name: z.string() })),
  shop: true,
});

/** attendance.draft (the site phone too): sheets of the visible sites, newest day first. */
export const attendanceList = defineOp({
  name: 'attendance.list',
  input: z.strictObject({
    projectId: Id.nullable().default(null),
    statuses: z.array(SheetStatus).max(4).default([]),
    from: IsoDate.nullable().default(null),
    to: IsoDate.nullable().default(null),
    limit: z.number().int().min(1).max(200).default(100),
  }),
  output: z.array(SheetRow),
  shop: true,
});

export const MonthRow = z.strictObject({
  employeeId: Id,
  displayName: z.string(),
  workerKind: WorkerKind,
  trade: z.string(),
  idNumber: z.string().nullable(),
  cnssNumber: z.string().nullable(),
  /** The Checker's verdict on name / CIN / CNSS against the ID photo. */
  identityStatus: IdentityStatus,
  fullDays: z.number().int(),
  halfDays: z.number().int(),
  overtimeMinutes: z.number().int(),
  workedMinutes: z.number().int(),
  sites: z.array(z.strictObject({ projectId: Id, name: z.string(), fullDays: z.number().int(), halfDays: z.number().int() })),
  /** wages.view only, else null. */
  payBasis: PayBasis.nullable(),
  /** wages.view and pay basis 'jour' only: day rate x (days + half-days / 2). Never a contribution. */
  grossCentimes: z.number().int().nullable(),
});

/** attendance.approve. Per worker over VALIDATED sheets of the month (optionally one site). */
export const attendanceMonth = defineOp({
  name: 'attendance.month',
  input: z.strictObject({ year: Year, month: Month, projectId: Id.nullable().default(null) }),
  output: z.array(MonthRow),
});

/** attendance.approve. Workers with validated days in the month and no CNSS number (red list). */
export const attendanceWithoutCnss = defineOp({
  name: 'attendance.without_cnss',
  input: z.strictObject({ year: Year, month: Month }),
  output: z.array(
    z.strictObject({
      employeeId: Id,
      displayName: z.string(),
      workerKind: WorkerKind,
      idNumber: z.string().nullable(),
      fullDays: z.number().int(),
      halfDays: z.number().int(),
      sites: MonthRow.shape.sites,
    }),
  ),
});

/** attendance.approve. The month list as CSV for the accountant (';', UTF-8); gross column with wages.view only. */
export const attendanceExport = defineOp({
  name: 'attendance.export',
  input: z.strictObject({ year: Year, month: Month }),
  output: z.strictObject({ filename: z.string(), csv: z.string() }),
});

// ---- workers -----------------------------------------------------------------------------------

/**
 * attendance.draft, a PERSONAL login only (the chief's face + PIN session on the site phone; a
 * shared shop session cannot store the encrypted ID photo, so an ID card is always taken by a named
 * person). A new worker seen on the site: name (typed or spoken), trade, face photo (POST /v1/files,
 * a photo) and ID card photo (POST /v1/files?kind=drive, jpeg / png / webp, by the same person).
 * idNumber (0105): the CIN typed on the site, stored apart from the note (never put it in the note);
 * read back only by whoever may see the RH folder (ProposalRow.idNumber). Returns the proposal id.
 */
export const workersPropose = defineOp({
  name: 'workers.propose',
  input: z.strictObject({
    clientEventId: Id,
    projectId: Id,
    displayName: z.string().trim().min(1).max(80),
    trade: Trade.default(''),
    facePhotoPath: PhotoPath,
    idFileId: Id,
    note: z.string().trim().max(500).default(''),
    idNumber: CinRef.nullable().default(null),
  }),
  output: IdAnswer,
});

export const ProposalRow = z.strictObject({
  id: Id,
  projectId: Id,
  projectName: z.string(),
  displayName: z.string(),
  trade: z.string(),
  facePhotoPath: z.string(),
  /** employees.view only (the ID card photo in the Drive); null for the site. */
  idDocumentId: Id.nullable(),
  /** The CIN typed on the site (0105): employees.view AND the worker's RH folder readable; else null (never the site). */
  idNumber: z.string().nullable(),
  /** employees.view only (the office); '' for the site (older builds wrote the CIN in it). */
  note: z.string(),
  status: ProposalStatus,
  proposedBy: Id,
  proposedByName: z.string().nullable(),
  proposedAt: z.string(),
  /** Casablanca wall-clock text 'YYYY-MM-DDTHH:MM' (0105): print it as is. */
  proposedAtLocal: z.string(),
  decidedAt: z.string().nullable(),
  decisionNote: z.string().nullable(),
  employeeId: Id.nullable(),
  /** Decided by the person who proposed it (only the owner can; shown as a flag). */
  selfDecided: z.boolean(),
});

/** attendance.draft (the site phone too): proposals of the visible sites, newest first. */
export const workersProposals = defineOp({
  name: 'workers.proposals',
  input: z.strictObject({ projectId: Id.nullable().default(null), statuses: z.array(ProposalStatus).max(3).default([]) }),
  output: z.array(ProposalRow),
  shop: true,
});

/**
 * attendance.approve + employees.edit, never by the proposer (owner: flagged selfDecided). Makes the
 * employee from what the ID card says (CIN required; omitted = the CIN typed on the site, when the
 * caller may see it, else 400 invalid_event),
 * opens the Checker's identity check, counts the worker's rows on sheets. dayRateCentimes needs
 * wages.edit (else 403, nothing saved). Returns the employee id.
 */
export const workersAccept = defineOp({
  name: 'workers.accept',
  input: z.strictObject({
    proposalId: Id,
    displayName: z.string().trim().min(1).max(80).optional(),
    idNumber: CinRef.optional(),
    cnssNumber: IdRef.nullable().optional(),
    trade: Trade.optional(),
    workerKind: WorkerKind.optional(),
    payBasis: PayBasis.optional(),
    hiredOn: IsoDate.optional(),
    dayRateCentimes: z.number().int().min(0).max(10_000_000).nullable().optional(),
  }),
  output: IdAnswer,
});

/**
 * attendance.approve. Refused with a reason; the ID photo goes to the Drive bin at once. Never by its
 * proposer (owner: flagged). deleteIdNumber (Ali 2026-11-18, the office's choice; default false =
 * keep): the CIN typed on the site is deleted FOREVER in the same step (needs employees.view and the
 * RH folder, else 403 and nothing is refused). Tell the user it cannot be undone. clientEventId:
 * replay-safe (same body -> ok again; other body -> invalid_event).
 */
export const workersReject = defineOp({
  name: 'workers.reject',
  input: z.strictObject({
    proposalId: Id,
    note: z.string().trim().min(1).max(1000),
    deleteIdNumber: z.boolean().default(false),
    clientEventId: Id.nullable().default(null),
  }),
  output: Ok,
});

/**
 * attendance.approve + employees.view + the RH folder; never the proposer (owner may). Deletes FOREVER
 * the CIN kept on a REFUSED proposal (not refused -> 409 invalid_transition). Nothing left -> ok.
 */
export const workersDeleteIdNumber = defineOp({
  name: 'workers.delete_id_number',
  input: z.strictObject({ proposalId: Id }),
  output: Ok,
});

export const WorkerRow = z.strictObject({
  id: Id,
  displayName: z.string(),
  facePhotoPath: z.string(),
  active: z.boolean(),
  workerKind: WorkerKind,
  trade: z.string(),
  idNumber: z.string().nullable(),
  cnssNumber: z.string().nullable(),
  cnssState: z.enum(['a_immatriculer', 'immatricule']),
  hiredOn: IsoDate.nullable(),
  leftOn: IsoDate.nullable(),
  idDocumentId: Id.nullable(),
  identityStatus: IdentityStatus,
  /** wages.view only, else null. */
  payBasis: PayBasis.nullable(),
  dayRateCentimes: z.number().int().nullable(),
  /**
   * 0106: the chantier of the worker's latest roll-call row (present or half day, not reversed), null
   * when none or when the caller may not see that site. Optional: servers before 0106 do not send it.
   */
  siteId: Id.nullable().optional(),
  siteName: z.string().nullable().optional(),
  siteLastDay: IsoDate.nullable().optional(),
  /**
   * 0198: the face is the company's neutral silhouette ("photo à prendre"): made without a photo (Excel
   * import). Cleared by saving a real face. Optional: servers before 0198 do not send it.
   */
  photoMissing: z.boolean().optional(),
});

/** employees.view. Every employee with the "Chantier" group (E-10). */
export const workersList = defineOp({
  name: 'workers.list',
  input: z.strictObject({}),
  output: z.array(WorkerRow),
});

/**
 * 0198 "photo à prendre": on CREATE only, facePhotoPath = PHOTO_PLACEHOLDER_FACE gives the employee the
 * company's neutral grey silhouette (a real face file made by the server on first use; no upload). It is
 * never a login face and is listed by employees.missing_photo until a real face is saved. On an update it
 * is refused (400 invalid_event): a real photo is never put back to the silhouette.
 */
export const PHOTO_PLACEHOLDER_FACE = 'placeholder:face';

/**
 * employees.edit. The "Chantier" group of an employee (id null = a new one: displayName and
 * facePhotoPath required; PHOTO_PLACEHOLDER_FACE = the silhouette, see above). dayRateCentimes sent (even null) needs wages.edit. idDocumentId: a Drive
 * document of the RH folder. A CIN / CNSS change opens the Checker's identity check.
 */
export const workersSave = defineOp({
  name: 'workers.save',
  input: z.strictObject({
    id: Id.nullable().default(null),
    displayName: z.string().trim().min(1).max(80).optional(),
    facePhotoPath: z.union([PhotoPath, z.literal(PHOTO_PLACEHOLDER_FACE)]).optional(),
    active: z.boolean().optional(),
    workerKind: WorkerKind.optional(),
    trade: Trade.optional(),
    payBasis: PayBasis.nullable().optional(),
    dayRateCentimes: z.number().int().min(0).max(10_000_000).nullable().optional(),
    idNumber: IdRef.nullable().optional(),
    cnssNumber: IdRef.nullable().optional(),
    hiredOn: IsoDate.nullable().optional(),
    leftOn: IsoDate.nullable().optional(),
    idDocumentId: Id.nullable().optional(),
  }),
  output: IdAnswer,
});

const IdentityView = z.strictObject({
  displayName: z.string().nullable(),
  idNumber: z.string().nullable(),
  cnssNumber: z.string().nullable(),
  idDocumentId: z.string().nullable(),
});

/** text.check. One 'worker_identity' check (decide it with text_checks.decide); null when not one. */
export const workersIdentityCheck = defineOp({
  name: 'workers.identity_check',
  input: z.strictObject({ checkId: Id }),
  output: z
    .strictObject({
      id: Id,
      employeeId: Id,
      subjectRev: z.number().int(),
      status: IdentityStatus.exclude(['none']),
      asked: IdentityView,
      current: IdentityView.extend({ facePhotoPath: z.string().nullable() }),
      contentChanged: z.boolean(),
      requestedBy: Id,
      requestedByName: z.string().nullable(),
      requestedAt: z.string(),
      decidedBy: Id.nullable(),
      decidedByName: z.string().nullable(),
      decidedAt: z.string().nullable(),
      selfApproved: z.boolean(),
    })
    .nullable(),
});

export const ATTENDANCE_OPS = [
  attendanceSheetGet,
  attendanceSheetSave,
  attendanceSheetSign,
  attendanceSheetValidate,
  attendanceSheetReject,
  attendanceDayCorrect,
  attendanceList,
  attendanceMySites,
  attendanceMonth,
  attendanceWithoutCnss,
  attendanceExport,
  workersPropose,
  workersProposals,
  workersAccept,
  workersReject,
  workersDeleteIdNumber,
  workersList,
  workersSave,
  workersIdentityCheck,
] as const;
