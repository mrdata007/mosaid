// Invented sample data for the Pointage screens (no company data in git): one in-memory server for the roll call,
// the office's validation, the new day labourers and the month list. The answers follow the database (0080):
// one sheet per site and day, a draft is replaced by each save, signed / validated sheets never change
// (invalid_transition), the day window is today and the 7 days before (invalid_date), a full day on two sites
// the same date -> worker_busy, the signer cannot validate his own sheet (forbidden_role, the owner may), a sheet
// with a worker still proposed waits (proposal_pending), the proposer cannot decide his own proposal, a CIN twice
// -> duplicate_id_number, decided twice -> already_decided. Same clientEventId + same content = the first answer.
// Times are fixed around POINTAGE_NOW so the screens and the baselines do not move.
import {
  attendanceExport,
  attendanceList,
  attendanceMySites,
  attendanceSheetGet,
  attendanceMonth,
  attendanceSheetReject,
  attendanceSheetSave,
  attendanceSheetSign,
  attendanceSheetValidate,
  attendanceWithoutCnss,
  chantiersList,
  driveDocumentsGet,
  workersAccept,
  workersPropose,
  workersDeleteIdNumber,
  workersProposals,
  workersReject,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import type { Answer, FixtureEntry } from '../../api/transport';
import { DEMO_USER_ID } from '../fixtures';
import { addDays, type DayState } from './logic';

/** "Now" of every fixture and e2e clock: 18/11/2026 10:00 (Casablanca = UTC+1). */
export const POINTAGE_NOW = '2026-11-18T09:00:00Z';
export const TODAY = '2026-11-18';

const id = (n: number) => `00000000-0000-4000-8000-0000000a${String(n).padStart(4, '0')}`;

export const SITES = { anfa: { id: id(1), name: 'Villa Anfa', city: 'Casablanca' }, riad: { id: id(2), name: 'Immeuble Hay Riad', city: 'Rabat' } } as const;

export const PEOPLE = {
  me: { id: DEMO_USER_ID, name: 'Samir Démo' },
  karim: { id: id(11), name: 'Karim Chef' },
  hassan: { id: id(12), name: 'Hassan Bureau' },
} as const;

/** One face picture for everybody (the e2e answers it with a small PNG). */
export const FACE_FILE = id(21);
export const FACE_PATH = `file:${FACE_FILE}`;

export const W = {
  ahmed: id(101),
  brahim: id(102),
  hamid: id(103),
  youssef: id(104),
  mustapha: id(105),
  rachid: id(106),
} as const;

interface Worker {
  id: string;
  name: string;
  trade: string;
  kind: 'permanent' | 'journalier' | 'tacheron';
  cin: string | null;
  cnss: string | null;
  /** Day rate (wages.view only). */
  rate: number | null;
}

const WORKERS: Worker[] = [
  { id: W.ahmed, name: 'Ahmed Benali', trade: 'Maçon', kind: 'permanent', cin: 'BE123456', cnss: '1234567', rate: 25_000 },
  { id: W.brahim, name: 'Brahim Ouali', trade: 'Manœuvre', kind: 'journalier', cin: 'BK778899', cnss: null, rate: 15_000 },
  { id: W.hamid, name: 'Hamid Tazi', trade: 'Coffreur', kind: 'journalier', cin: 'BJ445566', cnss: '7654321', rate: 20_000 },
  { id: W.youssef, name: 'Youssef Amrani', trade: 'Ferrailleur', kind: 'tacheron', cin: 'BH112233', cnss: '2468135', rate: 22_000 },
  { id: W.mustapha, name: 'Mustapha Idrissi', trade: 'Maçon', kind: 'journalier', cin: 'BL998877', cnss: '1357924', rate: 24_000 },
  { id: W.rachid, name: 'Rachid Fassi', trade: 'Manœuvre', kind: 'journalier', cin: null, cnss: null, rate: 14_000 },
];

type Status = 'brouillon' | 'signe' | 'valide' | 'rejete';

interface Day {
  id: string;
  employeeId: string | null;
  proposalId: string | null;
  state: DayState;
  overtimeMinutes: number;
}

interface Sheet {
  revision?: number;
  proofPhotoPath?: string | null;
  id: string;
  projectId: string;
  workDate: string;
  status: Status;
  days: Day[];
  signedBy: string | null;
  signedAt: string | null;
  signedAtLocal: string | null;
  validatedAt: string | null;
  rejectNote: string | null;
  updatedAt: string;
}

interface Proposal {
  id: string;
  projectId: string;
  name: string;
  trade: string;
  note: string;
  status: 'propose' | 'accepte' | 'refuse';
  proposedBy: string;
  proposedAt: string;
  proposedAtLocal: string;
  cin: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  employeeId: string | null;
  idDocumentId: string;
  selfDecided: boolean;
}

export const SHEETS = { anfaYesterday: id(201), riadToday: id(202), riadMine: id(203), anfaWaiting: id(204), riadRejected: id(205) } as const;
export const PROPOSALS = { omar: id(301), mine: id(302) } as const;
export const ID_DOCS = { omar: id(401), mine: id(402) } as const;
export const ID_FILE = id(411);

/** The server's Casablanca wall-clock text of the same moment, 'YYYY-MM-DDTHH:MM' (0105; invented here). */
const local = (iso: string, hour: number) => `${iso}T${String(hour).padStart(2, '0')}:00`;
const at = (iso: string, hour: number) => `${iso}T${String(hour - 1).padStart(2, '0')}:00:00Z`;
const day = (n: number, employeeId: string | null, state: DayState, overtimeMinutes = 0, proposalId: string | null = null): Day => ({ id: id(1000 + n), employeeId, proposalId, state, overtimeMinutes });

export interface PointageOptions {
  /** The caller is the owner (may validate his own sheet and decide his own proposal, flagged). */
  isOwner?: boolean;
  /** The caller holds wages.view (gross and pay basis in the month list). */
  wagesView?: boolean;
  /** The caller holds employees.view (CIN / CNSS / ID document ids). */
  employeesView?: boolean;
  /** The session is a shared site phone: it never proposes a worker (403 forbidden_role). */
  shopPhone?: boolean;
  /** No sheet, no proposal at all (empty states). */
  empty?: boolean;
}

export function pointageServer(opts: PointageOptions = {}) {
  const employeesView = opts.employeesView ?? true;
  const yesterday = addDays(TODAY, -1);
  const sheets: Sheet[] = opts.empty
    ? []
    : [
        {
          id: SHEETS.anfaYesterday,
          projectId: SITES.anfa.id,
          workDate: yesterday,
          status: 'valide',
          days: [day(1, W.ahmed, 'present', 60), day(2, W.brahim, 'present'), day(3, W.hamid, 'demi'), day(4, W.youssef, 'absent')],
          signedBy: PEOPLE.karim.id,
          signedAt: at(yesterday, 18),
          signedAtLocal: local(yesterday, 18),
          validatedAt: at(TODAY, 9),
          rejectNote: null,
          updatedAt: at(TODAY, 9),
        },
        {
          id: SHEETS.riadToday,
          projectId: SITES.riad.id,
          workDate: TODAY,
          status: 'signe',
          days: [day(11, W.mustapha, 'present', 90), day(12, W.rachid, 'demi')],
          signedBy: PEOPLE.karim.id,
          signedAt: at(TODAY, 9),
          signedAtLocal: local(TODAY, 9),
          validatedAt: null,
          rejectNote: null,
          updatedAt: at(TODAY, 9),
        },
        {
          id: SHEETS.riadMine,
          projectId: SITES.riad.id,
          workDate: addDays(TODAY, -2),
          status: 'signe',
          days: [day(21, W.mustapha, 'present')],
          signedBy: PEOPLE.me.id,
          signedAt: at(addDays(TODAY, -2), 18),
          signedAtLocal: local(addDays(TODAY, -2), 18),
          validatedAt: null,
          rejectNote: null,
          updatedAt: at(addDays(TODAY, -2), 18),
        },
        {
          id: SHEETS.anfaWaiting,
          projectId: SITES.anfa.id,
          workDate: addDays(TODAY, -3),
          status: 'signe',
          days: [day(31, W.ahmed, 'present'), day(32, null, 'present', 0, PROPOSALS.omar)],
          signedBy: PEOPLE.karim.id,
          signedAt: at(addDays(TODAY, -3), 18),
          signedAtLocal: local(addDays(TODAY, -3), 18),
          validatedAt: null,
          rejectNote: null,
          updatedAt: at(addDays(TODAY, -3), 18),
        },
        {
          id: SHEETS.riadRejected,
          projectId: SITES.riad.id,
          workDate: addDays(TODAY, -4),
          status: 'rejete',
          days: [day(41, W.mustapha, 'present', 240)],
          signedBy: PEOPLE.karim.id,
          signedAt: at(addDays(TODAY, -4), 18),
          signedAtLocal: local(addDays(TODAY, -4), 18),
          validatedAt: null,
          rejectNote: 'Quatre heures sup. : à confirmer avec le conducteur.',
          updatedAt: at(addDays(TODAY, -4), 19),
        },
      ];
  // as app._drive_fresh_file (0064): an ID card file already in a Drive document -> invalid_event (BTP-013)
  const usedIdFiles = new Set<string>();
  const proposals: Proposal[] = opts.empty
    ? []
    : [
        {
          id: PROPOSALS.omar,
          projectId: SITES.anfa.id,
          name: 'Omar Nouri',
          trade: 'Manœuvre',
          note: 'Venu avec Brahim.',
          cin: 'BB334455',
          status: 'propose',
          proposedBy: PEOPLE.karim.id,
          proposedAt: at(addDays(TODAY, -3), 8),
          proposedAtLocal: local(addDays(TODAY, -3), 8),
          decidedAt: null,
          decisionNote: null,
          employeeId: null,
          idDocumentId: ID_DOCS.omar,
          selfDecided: false,
        },
        {
          id: PROPOSALS.mine,
          projectId: SITES.riad.id,
          name: 'Said Alaoui',
          trade: 'Peintre',
          note: '',
          cin: 'BC556677',
          status: 'propose',
          proposedBy: PEOPLE.me.id,
          proposedAt: at(addDays(TODAY, -1), 8),
          proposedAtLocal: local(addDays(TODAY, -1), 8),
          decidedAt: null,
          decisionNote: null,
          employeeId: null,
          idDocumentId: ID_DOCS.mine,
          selfDecided: false,
        },
      ];
  const workers = [...WORKERS];
  const events = new Map<string, { hash: string; answer: Answer }>();
  let seq = 5000;
  const nextId = () => id(seq++);

  const ok = (data: unknown): Answer => ({ status: 200, body: { data } });
  const fail = (status: number, code: string): Answer => ({ status, body: { code } });
  /** Same event id: same content -> the first answer; other content -> invalid_event. */
  const once = (eventId: string, content: unknown, run: () => Answer): Answer => {
    const hash = JSON.stringify(content);
    const seen = events.get(eventId);
    if (seen) return seen.hash === hash ? seen.answer : fail(400, 'invalid_event');
    const answer = run();
    if (answer.status === 200) events.set(eventId, { hash, answer });
    return answer;
  };

  const site = (projectId: string) => Object.values(SITES).find((s) => s.id === projectId);
  const worker = (employeeId: string) => workers.find((w) => w.id === employeeId);
  const proposal = (pid: string) => proposals.find((p) => p.id === pid);
  const personName = (uid: string | null) => (uid ? (Object.values(PEOPLE).find((p) => p.id === uid)?.name ?? null) : null);
  const sheetOf = (projectId: string, workDate: string) => sheets.find((s) => s.projectId === projectId && s.workDate === workDate);
  const counts = (s: Sheet) => s.days.filter((d) => d.state !== 'absent' && !(d.proposalId && proposal(d.proposalId)?.status === 'refuse')).length;
  const pendingOf = (s: Sheet) => s.days.filter((d) => d.proposalId && proposal(d.proposalId)?.status === 'propose').length;

  const dayRow = (s: Sheet, d: Day) => {
    const p = d.proposalId ? proposal(d.proposalId) : undefined;
    const e = d.employeeId ? worker(d.employeeId) : p?.employeeId ? worker(p.employeeId) : undefined;
    return {
      id: d.id,
      employeeId: e?.id ?? null,
      proposalId: d.proposalId,
      displayName: e?.name ?? p?.name ?? '?',
      facePhotoPath: FACE_PATH,
      proposalStatus: p?.status ?? null,
      state: d.state,
      minutes: null,
      overtimeMinutes: d.overtimeMinutes,
      lotId: null,
      note: '',
      entry: 'roll_call' as const,
      reversesDayId: null,
      reason: null,
      reversed: false,
      createdAt: s.updatedAt,
    };
  };

  const view = (projectId: string, workDate: string): OpOutput<typeof attendanceSheetGet> => {
    if (!site(projectId)) return null;
    const s = sheetOf(projectId, workDate);
    return {
      projectId,
      workDate,
      sheet: s
        ? {
            id: s.id,
            status: s.status,
            deviceAt: null,
            revision: s.revision ?? 1,
            proofPhotoPath: s.proofPhotoPath ?? null,
            headCount: s.status === 'brouillon' ? null : counts(s),
            signedBy: s.signedBy,
            signedByName: personName(s.signedBy),
            signedAt: s.signedAt,
            // the server's Casablanca wall-clock text (0105): laid out by the web, never computed
            signedAtLocal: s.signedAtLocal,
            validatedBy: s.validatedAt ? PEOPLE.hassan.id : null,
            validatedByName: s.validatedAt ? PEOPLE.hassan.name : null,
            validatedAt: s.validatedAt,
            rejectedAt: s.rejectNote ? s.updatedAt : null,
            rejectNote: s.rejectNote,
            createdAt: s.updatedAt,
            updatedAt: s.updatedAt,
          }
        : null,
      days: s ? s.days.map((d) => dayRow(s, d)) : [],
      roster: workers.map((w, i) => ({ employeeId: w.id, displayName: w.name, facePhotoPath: i === 0 ? FACE_PATH : '', trade: w.trade, workerKind: w.kind, noCnss: w.cnss === null })),
      proposals: proposals.filter((p) => p.projectId === projectId && p.status === 'propose').map((p, i) => ({ proposalId: p.id, displayName: p.name, facePhotoPath: i === 0 ? FACE_PATH : '', trade: p.trade })),
    };
  };

  const sheetRow = (s: Sheet) => ({
    id: s.id,
    projectId: s.projectId,
    projectName: site(s.projectId)?.name ?? '',
    workDate: s.workDate,
    status: s.status,
    headCount: s.status === 'brouillon' ? null : counts(s),
    present: s.days.filter((d) => d.state === 'present').length,
    halfDay: s.days.filter((d) => d.state === 'demi').length,
    pendingProposals: pendingOf(s),
    signedByName: personName(s.signedBy),
    signedAt: s.signedAt,
    signedAtLocal: s.signedAtLocal,
    validatedAt: s.validatedAt,
    rejectNote: s.rejectNote,
    updatedAt: s.updatedAt,
  });

  const proposalRow = (p: Proposal) => ({
    id: p.id,
    projectId: p.projectId,
    projectName: site(p.projectId)?.name ?? '',
    displayName: p.name,
    trade: p.trade,
    facePhotoPath: FACE_PATH,
    idDocumentId: employeesView ? p.idDocumentId : null,
    // the office only (0105): the site gets ''
    note: employeesView ? p.note : '',
    status: p.status,
    proposedBy: p.proposedBy,
    proposedByName: personName(p.proposedBy),
    proposedAt: p.proposedAt,
    proposedAtLocal: p.proposedAtLocal,
    idNumber: employeesView ? p.cin : null,
    decidedAt: p.decidedAt,
    decisionNote: p.decisionNote,
    employeeId: p.employeeId,
    selfDecided: p.selfDecided,
  });

  const monthRows = (year: number, month: number, projectId: string | null) => {
    const prefix = `${year}-${String(month).padStart(2, '0')}`;
    const valid = sheets.filter((s) => s.status === 'valide' && s.workDate.startsWith(prefix) && (!projectId || s.projectId === projectId));
    // a few validated days earlier in the month, so the list is not one line (invented)
    const extra: { w: string; site: string; full: number; half: number; ot: number }[] =
      prefix === TODAY.slice(0, 7) && !opts.empty
        ? [
            { w: W.ahmed, site: SITES.anfa.id, full: 12, half: 1, ot: 180 },
            { w: W.brahim, site: SITES.anfa.id, full: 10, half: 2, ot: 0 },
            { w: W.mustapha, site: SITES.riad.id, full: 11, half: 0, ot: 300 },
            { w: W.mustapha, site: SITES.anfa.id, full: 2, half: 1, ot: 0 },
            { w: W.rachid, site: SITES.riad.id, full: 6, half: 3, ot: 0 },
          ].filter((x) => !projectId || x.site === projectId)
        : [];
    const per = new Map<string, Map<string, { full: number; half: number; ot: number }>>();
    const add = (w: string, s: string, full: number, half: number, ot: number) => {
      const bySite = per.get(w) ?? new Map<string, { full: number; half: number; ot: number }>();
      const cur = bySite.get(s) ?? { full: 0, half: 0, ot: 0 };
      bySite.set(s, { full: cur.full + full, half: cur.half + half, ot: cur.ot + ot });
      per.set(w, bySite);
    };
    for (const x of extra) add(x.w, x.site, x.full, x.half, x.ot);
    for (const s of valid)
      for (const d of s.days) {
        const empId = d.employeeId ?? (d.proposalId ? proposal(d.proposalId)?.employeeId : null);
        if (!empId || d.state === 'absent') continue;
        add(empId, s.projectId, d.state === 'present' ? 1 : 0, d.state === 'demi' ? 1 : 0, d.overtimeMinutes);
      }
    return [...per.entries()]
      .map(([wid, bySite]) => {
        const w = worker(wid)!;
        const list = [...bySite.entries()].map(([pid, c]) => ({ projectId: pid, name: site(pid)?.name ?? '', ...c }));
        const fullDays = list.reduce((a, c) => a + c.full, 0);
        const halfDays = list.reduce((a, c) => a + c.half, 0);
        const overtimeMinutes = list.reduce((a, c) => a + c.ot, 0);
        return {
          employeeId: w.id,
          displayName: w.name,
          workerKind: w.kind,
          trade: w.trade,
          idNumber: employeesView ? w.cin : null,
          cnssNumber: employeesView ? w.cnss : null,
          identityStatus: w.cin ? ('approved' as const) : ('waiting' as const),
          fullDays,
          halfDays,
          overtimeMinutes,
          workedMinutes: 0,
          sites: list.map((c) => ({ projectId: c.projectId, name: c.name, fullDays: c.full, halfDays: c.half })),
          payBasis: opts.wagesView ? ('jour' as const) : null,
          // the server's figure: day rate x (days + half-days / 2); here invented the same way
          grossCentimes: opts.wagesView && w.rate !== null ? Math.round(w.rate * (fullDays + halfDays / 2)) : null,
        };
      })
      .sort((a, b) => a.displayName.localeCompare(b.displayName, 'fr'));
  };

  const inWindow = (d: string) => d <= TODAY && d >= addDays(TODAY, -7);

  const entries: FixtureEntry[] = [
    {
      op: chantiersList,
      answer: () => {
        const rows = Object.values(SITES).map((s, i) => ({
          projectId: s.id,
          number: 12 + i,
          year: 2026,
          name: s.name,
          projectStatus: 'accepted' as const,
          city: s.city,
          address: '',
          archived: false,
          siteMode: 'direct' as const,
          siteLocationId: null,
          siteChiefEmployeeId: null,
          siteChiefName: null,
          myRole: null,
          memberCount: 3,
          plannedStart: null,
          plannedEnd: null,
          progressBp: null,
          openRequests: 0,
        }));
        return ok({ rows, total: rows.length, groups: [], totals: null });
      },
    },
    { op: attendanceSheetGet, answer: (raw) => ok(view((raw as OpInput<typeof attendanceSheetGet>).projectId, (raw as OpInput<typeof attendanceSheetGet>).workDate)) },
    {
      op: attendanceSheetSave,
      answer: (raw) => {
        const i = raw as OpInput<typeof attendanceSheetSave>;
        // deviceAt is part of the content, as in the database (0080 sheet_save hash)
        const { clientEventId, ...content } = i;
        return once(clientEventId, content, () => {
          if (!site(i.projectId)) return fail(404, 'not_found');
          if (!inWindow(i.workDate)) return fail(400, 'invalid_date');
          let s = sheetOf(i.projectId, i.workDate);
          if (s && (s.status === 'signe' || s.status === 'valide')) return fail(409, 'invalid_transition');
          const revision = s ? s.revision ?? 1 : 0;
          if ((i.expectedRevision ?? 0) !== revision) return fail(409, 'stale');
          // a full day on another site the same date
          for (const d of i.days) {
            if (!d.employeeId || d.state !== 'present') continue;
            const elsewhere = sheets.some((o) => o.workDate === i.workDate && o.projectId !== i.projectId && o.days.some((x) => x.employeeId === d.employeeId && x.state === 'present'));
            if (elsewhere) return fail(409, 'worker_busy');
          }
          if (!s) {
            s = { id: nextId(), projectId: i.projectId, workDate: i.workDate, status: 'brouillon', days: [], signedBy: null, signedAt: null, signedAtLocal: null, validatedAt: null, rejectNote: null, updatedAt: POINTAGE_NOW };
            sheets.push(s);
          }
          s.status = 'brouillon';
          s.revision = revision + 1;
          s.proofPhotoPath = i.proofPhotoPath;
          s.days = i.days.map((d) => ({ id: nextId(), employeeId: d.employeeId ?? null, proposalId: d.proposalId ?? null, state: d.state, overtimeMinutes: d.overtimeMinutes ?? 0 }));
          s.updatedAt = POINTAGE_NOW;
          return ok({ id: s.id });
        });
      },
    },
    {
      op: attendanceSheetSign,
      answer: (raw) => {
        const i = raw as OpInput<typeof attendanceSheetSign>;
        return once(i.clientEventId, { sheetId: i.sheetId }, () => {
          if (opts.shopPhone) return fail(403, 'forbidden_role');
          const s = sheets.find((x) => x.id === i.sheetId);
          if (!s) return fail(404, 'not_found');
          if (s.status !== 'brouillon') return fail(409, 'invalid_transition');
          s.status = 'signe';
          s.signedBy = PEOPLE.me.id;
          s.signedAt = POINTAGE_NOW;
          s.signedAtLocal = local(TODAY, 10);
          return ok({ id: s.id });
        });
      },
    },
    {
      op: attendanceSheetValidate,
      answer: (raw) => {
        const s = sheets.find((x) => x.id === (raw as OpInput<typeof attendanceSheetValidate>).sheetId);
        if (!s) return fail(404, 'not_found');
        if (s.status !== 'signe') return fail(409, 'invalid_transition');
        if (s.signedBy === PEOPLE.me.id && !opts.isOwner) return fail(403, 'forbidden_role');
        if (pendingOf(s) > 0) return fail(409, 'proposal_pending');
        s.status = 'valide';
        s.validatedAt = POINTAGE_NOW;
        return ok({ ok: true });
      },
    },
    {
      op: attendanceSheetReject,
      answer: (raw) => {
        const i = raw as OpInput<typeof attendanceSheetReject>;
        const s = sheets.find((x) => x.id === i.sheetId);
        if (!s) return fail(404, 'not_found');
        if (s.status !== 'signe') return fail(409, 'invalid_transition');
        s.status = 'rejete';
        s.rejectNote = i.note;
        return ok({ ok: true });
      },
    },
    {
      op: attendanceList,
      answer: (raw) => {
        const i = attendanceList.input.parse(raw);
        const rows = sheets
          .filter((s) => (!i.projectId || s.projectId === i.projectId) && (i.statuses.length === 0 || i.statuses.includes(s.status)) && (!i.from || s.workDate >= i.from) && (!i.to || s.workDate <= i.to))
          .sort((a, b) => (a.workDate === b.workDate ? a.projectId.localeCompare(b.projectId) : b.workDate.localeCompare(a.workDate)))
          .slice(0, i.limit)
          .map(sheetRow);
        return ok(rows);
      },
    },
    {
      op: workersPropose,
      answer: (raw) => {
        const i = raw as OpInput<typeof workersPropose>;
        const { clientEventId, ...content } = i;
        return once(clientEventId, content, () => {
          if (opts.shopPhone) return fail(403, 'forbidden_role');
          if (!site(i.projectId)) return fail(404, 'not_found');
          if (usedIdFiles.has(i.idFileId)) return fail(400, 'invalid_event');
          usedIdFiles.add(i.idFileId);
          const p: Proposal = {
            id: nextId(),
            projectId: i.projectId,
            name: i.displayName,
            trade: i.trade ?? '',
            note: i.note ?? '',
            status: 'propose',
            proposedBy: PEOPLE.me.id,
            proposedAt: POINTAGE_NOW,
            proposedAtLocal: local(TODAY, 10),
            cin: i.idNumber ?? null,
            decidedAt: null,
            decisionNote: null,
            employeeId: null,
            idDocumentId: nextId(),
            selfDecided: false,
          };
          proposals.unshift(p);
          return ok({ id: p.id });
        });
      },
    },
    {
      op: workersProposals,
      answer: (raw) => {
        const i = workersProposals.input.parse(raw);
        return ok(proposals.filter((p) => (!i.projectId || p.projectId === i.projectId) && (i.statuses.length === 0 || i.statuses.includes(p.status))).map(proposalRow));
      },
    },
    {
      op: workersAccept,
      answer: (raw) => {
        const i = raw as OpInput<typeof workersAccept>;
        const p = proposal(i.proposalId);
        if (!p) return fail(404, 'not_found');
        if (p.status !== 'propose') return fail(409, 'already_decided');
        if (p.proposedBy === PEOPLE.me.id && !opts.isOwner) return fail(403, 'forbidden_role');
        // omitted = the CIN typed on the site (0105), when the caller may see it, else invalid_event
        const typed = i.idNumber ?? (employeesView ? p.cin : null);
        if (!typed) return fail(400, 'invalid_event');
        const cin = typed.replace(/[\s./-]/g, '').toUpperCase();
        if (workers.some((w) => w.cin === cin)) return fail(409, 'duplicate_id_number');
        const wid = nextId();
        workers.push({ id: wid, name: i.displayName ?? p.name, trade: i.trade ?? p.trade, kind: i.workerKind ?? 'journalier', cin, cnss: i.cnssNumber ?? null, rate: i.dayRateCentimes ?? null });
        p.status = 'accepte';
        p.employeeId = wid;
        p.decidedAt = POINTAGE_NOW;
        p.selfDecided = p.proposedBy === PEOPLE.me.id;
        return ok({ id: wid });
      },
    },
    {
      // deleteIdNumber (Ali 2026-11-18): the CIN deleted for good in the same step; clientEventId: replay-safe
      op: workersReject,
      answer: (raw) => {
        const i = workersReject.input.parse(raw);
        const { clientEventId, ...content } = i;
        const run = (): Answer => {
          const p = proposal(i.proposalId);
          if (!p) return fail(404, 'not_found');
          if (p.status !== 'propose') return fail(409, 'already_decided');
          if (p.proposedBy === PEOPLE.me.id && !opts.isOwner) return fail(403, 'forbidden_role');
          p.status = 'refuse';
          p.decidedAt = POINTAGE_NOW;
          p.decisionNote = i.note;
          p.selfDecided = p.proposedBy === PEOPLE.me.id;
          if (i.deleteIdNumber) p.cin = null;
          return ok({ ok: true });
        };
        return clientEventId ? once(clientEventId, content, run) : run();
      },
    },
    {
      op: workersDeleteIdNumber,
      answer: (raw) => {
        const p = proposal((raw as OpInput<typeof workersDeleteIdNumber>).proposalId);
        if (!p) return fail(404, 'not_found');
        if (p.status !== 'refuse') return fail(409, 'invalid_transition');
        p.cin = null;
        return ok({ ok: true });
      },
    },
    {
      op: attendanceMySites,
      answer: () => ok(opts.empty ? [] : Object.values(SITES).map((x) => ({ projectId: x.id, name: x.name })).sort((a, b) => a.name.localeCompare(b.name, 'fr'))),
    },
    {
      op: driveDocumentsGet,
      answer: (raw) => {
        const docId = (raw as OpInput<typeof driveDocumentsGet>).id;
        if (!employeesView || !Object.values(ID_DOCS).includes(docId as never)) return ok(null);
        return ok({
          id: docId,
          folderId: id(31),
          folderName: "Pièces d'identité",
          name: "Carte d'identité.jpg",
          currentVersion: 1,
          fileId: ID_FILE,
          mime: 'image/jpeg',
          bytes: 120_000,
          ownerId: PEOPLE.karim.id,
          ownerName: PEOPLE.karim.name,
          linkedType: null,
          linkedId: null,
          linkedRecordState: null,
          deletable: false,
          source: 'upload',
          docType: null,
          issuedOn: null,
          expiresOn: null,
          expiryState: null,
          locked: true,
          trashedAt: null,
          createdAt: POINTAGE_NOW,
          updatedAt: POINTAGE_NOW,
          tagIds: [],
          canWrite: false,
          canManage: false,
        });
      },
    },
    {
      op: attendanceMonth,
      answer: (raw) => {
        const i = attendanceMonth.input.parse(raw);
        return ok(monthRows(i.year, i.month, i.projectId));
      },
    },
    {
      op: attendanceWithoutCnss,
      answer: (raw) => {
        const i = attendanceWithoutCnss.input.parse(raw);
        return ok(
          monthRows(i.year, i.month, null)
            .filter((r) => worker(r.employeeId)?.cnss === null)
            .map((r) => ({ employeeId: r.employeeId, displayName: r.displayName, workerKind: r.workerKind, idNumber: r.idNumber, fullDays: r.fullDays, halfDays: r.halfDays, sites: r.sites })),
        );
      },
    },
    {
      op: attendanceExport,
      answer: (raw) => {
        const i = attendanceExport.input.parse(raw);
        const head = ['Ouvrier', 'CIN', 'CNSS', 'Jours', 'Demi-journées', 'Heures sup. (min)', ...(opts.wagesView ? ['Brut (centimes)'] : [])].join(';');
        const lines = monthRows(i.year, i.month, null).map((r) => [r.displayName, r.idNumber ?? '', r.cnssNumber ?? '', r.fullDays, r.halfDays, r.overtimeMinutes, ...(opts.wagesView ? [r.grossCentimes ?? ''] : [])].join(';'));
        return ok({ filename: `pointage-${i.year}-${String(i.month).padStart(2, '0')}.csv`, csv: [head, ...lines].join('\n') });
      },
    },
  ];

  return { entries, sheets, proposals, workers };
}

/** POST /v1/files as the API answers it for a picture: the id the page made, a JPEG. */
export function photoUploadRoute(body: unknown): Answer {
  const query = new URLSearchParams((body as { query?: string } | undefined)?.query ?? '');
  const fid = query.get('id');
  const kind = query.get('kind');
  if (!fid || (kind !== 'catalog' && kind !== 'drive' && kind !== 'face')) return { status: 400, body: { code: 'invalid_file' } };
  return { status: 200, body: { id: fid, mime: 'image/jpeg', bytes: (body as { bytes?: number }).bytes ?? 1 } };
}
