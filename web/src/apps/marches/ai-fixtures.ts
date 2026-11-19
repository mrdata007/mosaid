// Invented Marchés AI "server" for tests (no company data, never a model call): one reading proposal and one advice on
// tender 2 (étude), the budget, the cost summary, the tender's Drive folders ("1 Dossier d'appel d'offres" with a
// sub-folder, and "2 Soumission" that the AI must never be offered) and their documents. Every answer goes through
// the op's output schema (fixture()), so it cannot drift from the contract. Rights: tenders.manage for the writes.
import {
  aiBudget,
  aiProposalsAcceptReading,
  aiProposalsGet,
  aiProposalsList,
  aiProposalsReject,
  aiUsageSummary,
  driveDocumentsList,
  driveFoldersList,
  type AiTenderReading,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { fixture, type Answer, type FixtureEntry } from '../../api/transport';
import { tenderId } from './fixtures';

const id = (block: string, n: number) => `00000000-0000-4000-${block}-${String(n).padStart(12, '0')}`;
export const proposalId = (n: number) => id('86a0', n);
export const aiFolderId = (n: number) => id('86a1', n);
export const aiDocId = (n: number) => id('86a2', n);
/** The tender's own Drive folder (fixtures.ts folderId). */
const tenderFolder = (k: number) => id('8686', k);

export const READING: AiTenderReading = {
  header: { reference: 'AO 18/2026', estimate_centimes: 48_000_000, submission_deadline: '2026-11-25T11:00', place: 'Rabat', offer_validity_days: 90 },
  printed: { reference: 'AO N° 18/2026', estimate_centimes: '480 000,00 DH TTC', submission_deadline: '25/11/2026 à 11h00', place: 'Rabat' },
  lots: [
    { lot_no: 1, object: 'Gros œuvre', estimate_centimes: 30_000_000 },
    { lot_no: 2, object: 'Plomberie' },
  ],
  papers: [
    { envelope: 'administratif', label: 'Attestation fiscale', asked_from: 'tous' },
    { envelope: 'technique', label: 'Références techniques', asked_from: 'tous' },
  ],
  lines: [
    { lot_no: 1, kind: 'section', designation: 'Terrassements' },
    { lot_no: 1, kind: 'prix', price_no: '101', designation: 'Fouilles en rigole', unit: 'm3', quantity: 120 },
    { lot_no: 2, kind: 'prix', price_no: '201', designation: 'Lavabo', unit: 'U', quantity: 6 },
  ],
  terms: { execution_days: '6 mois', retenue_pct: '7 %' },
  risks: [{ text: 'Pénalités sans plafond <b>écrites</b>' }],
  checks: [{ id: 'ttc', result: 'fail' }],
  dropped: ['caution_centimes'],
};

export interface AiOptions {
  codes?: readonly string[];
  budget?: Partial<OpOutput<typeof aiBudget>>;
  flags?: string[];
  /** Proposal 1's status (default propose). */
  status?: OpOutput<typeof aiProposalsGet>['status'];
  /** accept_reading answers this failure. */
  acceptFails?: { status: number; code: string };
}

export function aiServer(opts: AiOptions = {}) {
  const codes = new Set(opts.codes ?? ['tenders.view', 'tenders.manage']);
  const fail = (status: number, code: string): Answer => ({ status, body: { code } });
  const ok = (data: unknown): Answer => ({ status: 200, body: { data } });
  const head = (n: number, task: 'tender_read' | 'tender_go', status: OpOutput<typeof aiProposalsGet>['status']) => ({
    id: proposalId(n),
    tenderId: tenderId(2),
    task,
    status,
    model: 'claude-sonnet-5-5',
    flags: task === 'tender_read' ? (opts.flags ?? ['consigne_suspecte', 'champs_ecartes']) : [],
    errorCode: status === 'echec' ? 'model_timeout' : null,
    createdAtLocal: '2026-11-18T10:05',
    createdByName: 'Samir',
    decidedAtLocal: null,
    decidedByName: null,
    applied: null,
  });
  const proposals = [
    { ...head(1, 'tender_read', opts.status ?? 'propose'), packVersion: 'btp@1', rejectReason: null, documents: [{ id: aiDocId(1), name: 'RC.pdf' }], reading: READING, advice: null },
    {
      ...head(2, 'tender_go', 'propose'),
      packVersion: null,
      rejectReason: null,
      documents: [],
      reading: null,
      advice: { recommendation: 'a_voir' as const, summary: 'Délai court, qualification à confirmer.', reasons: [{ side: 'pour' as const, text: 'Estimation dans nos moyens' }, { side: 'contre' as const, text: 'Délai de 7 jours' }, { side: 'a_verifier' as const, text: 'Classe 3 demandée' }] },
    },
  ];
  const folder = (fid: string, parentId: string, name: string) => ({ id: fid, parentId, name, position: 0, systemKey: null, description: '', archived: false, level: 'write' as const, documentCount: 0 });
  const folders = [folder(aiFolderId(1), tenderFolder(2), "1 Dossier d'appel d'offres"), folder(aiFolderId(2), tenderFolder(2), '2 Soumission'), folder(aiFolderId(3), aiFolderId(1), 'Annexes')];
  const doc = (n: number, folderId: string, name: string, mime: 'application/pdf' | 'image/png' = 'application/pdf') => ({
    id: aiDocId(n),
    folderId,
    folderName: null,
    name,
    currentVersion: 1,
    fileId: id('86a3', n),
    mime,
    bytes: 1000,
    ownerId: id('86a4', 1),
    ownerName: null,
    linkedType: null,
    linkedId: null,
    linkedRecordState: null,
    deletable: false,
    source: 'upload' as const,
    docType: null,
    issuedOn: null,
    expiresOn: null,
    expiryState: null,
    locked: false,
    trashedAt: null,
    createdAt: '2026-11-01T09:00:00.000Z',
    updatedAt: '2026-11-01T09:00:00.000Z',
    tagIds: [],
  });
  const docs = [doc(1, aiFolderId(1), 'RC.pdf'), doc(2, aiFolderId(1), 'CPS.pdf'), doc(3, aiFolderId(1), 'Plan.png', 'image/png'), doc(4, aiFolderId(3), 'BPU.pdf'), doc(5, aiFolderId(2), 'Offre de prix.pdf')];
  const listRow = (p: (typeof proposals)[number]) => {
    const { packVersion: _pv, rejectReason: _rr, documents: _d, reading: _r, advice: _a, ...row } = p;
    return row;
  };
  const entries: FixtureEntry[] = [
    fixture(aiBudget, { warn: false, blocked: false, canRead: true, canAdvise: true, limitMicroUsd: null, spentMicroUsd: null, ...opts.budget }),
    fixture(aiProposalsList, (q: OpInput<typeof aiProposalsList>) => ({ rows: proposals.filter((p) => p.tenderId === q.tenderId).map(listRow) })),
    { op: aiProposalsGet, answer: (q) => {
      const p = proposals.find((x) => x.id === (q as { id: string }).id);
      return p ? ok(p) : fail(404, 'not_found');
    } },
    { op: aiProposalsAcceptReading, answer: (q) => {
      if (!codes.has('tenders.manage')) return fail(403, 'forbidden');
      if (opts.acceptFails) return fail(opts.acceptFails.status, opts.acceptFails.code);
      const p = proposals.find((x) => x.id === (q as { proposalId: string }).proposalId)!;
      p.status = 'accepte';
      return ok({ id: p.id });
    } },
    { op: aiProposalsReject, answer: (q) => {
      if (!codes.has('tenders.manage')) return fail(403, 'forbidden');
      proposals.find((x) => x.id === (q as { proposalId: string }).proposalId)!.status = 'rejete';
      return ok({ ok: true });
    } },
    fixture(aiUsageSummary, {
      limitMicroUsd: 20_000_000,
      spentMicroUsd: 3_456_789,
      months: [{ month: '2026-11', task: 'tender_read', model: 'claude-sonnet-5-5', calls: 3, inputTokens: 120_000, outputTokens: 9_000, costMicroUsd: 3_456_789 }],
      recent: [{ id: id('86a5', 1), task: 'tender_read', model: 'claude-sonnet-5-5', proposalId: proposalId(1), inputTokens: 40_000, outputTokens: 3_000, costMicroUsd: 1_152_263, outcome: 'ok', userName: 'Samir', atLocal: '2026-11-18T10:05' }],
    }),
    fixture(driveFoldersList, folders),
    fixture(driveDocumentsList, (q: OpInput<typeof driveDocumentsList>) => {
      const rows = docs.filter((d) => d.folderId === q.folderId);
      return { rows, total: rows.length, groups: [], totals: null };
    }),
  ];
  return { entries, proposals };
}
