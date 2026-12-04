// Invented Drive for tests and Playwright (no company data): system folders, a folder with its own rule, tag
// categories, a few documents with versions, the log and the quota, over one in-memory state. The rules copy the
// server's (0064 + Verdict D1 F2) so the screens can be tested against them; the screens never apply them.
//   - owner: write everywhere; drive.manage holders see every folder (level 'none' included);
//   - nearest folder with rules decides per role; no rule: drive.upload -> write, drive.view -> read;
//   - the RH system root without a rule needs employees.view (else 'none': folder and documents hidden).
import {
  driveDocumentsAggregate,
  driveDocumentsCreate,
  driveDocumentsDeletePermanently,
  driveDocumentsGet,
  driveDocumentsLink,
  driveDocumentsList,
  driveDocumentsLock,
  driveDocumentsMove,
  driveDocumentsNewVersion,
  driveDocumentsRename,
  driveDocumentsRestore,
  driveDocumentsSetDetails,
  driveDocumentsSetTags,
  driveDocumentsTrash,
  driveDocumentsUnlink,
  driveEventsList,
  driveFoldersArchive,
  driveFoldersGet,
  driveFoldersList,
  driveFoldersMove,
  driveFoldersRoles,
  driveFoldersSave,
  driveFoldersSetAccess,
  driveRecordDocuments,
  DRIVE_IDENTITY_TYPES,
  VAULT_DOC_TYPES,
  driveTagsList,
  driveTagsSave,
  driveTagsSaveCategory,
  driveUsage,
  driveVersionsList,
  driveVersionsRestore,
  rolesAssignable,
  type OpDef,
  type OpOutput,
} from '@erp/contract';
import type { Answer, FixtureEntry } from '../../api/transport';
import { DEMO_USER_ID } from '../fixtures';

type Folder = OpOutput<typeof driveFoldersList>[number];
type Doc = OpOutput<typeof driveDocumentsList>['rows'][number];
type Version = OpOutput<typeof driveVersionsList>[number];
type Category = OpOutput<typeof driveTagsList>[number];
type Event = OpOutput<typeof driveEventsList>['rows'][number];

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const ROLES = { owner: id(9001), admin: id(9002), ventes: id(9003), rh: id(9004), checker: id(9005) } as const;
export const FOLDERS = { societe: id(7001), ventes: id(7002), achats: id(7003), rh: id(7004), projets: id(7005), chantierA: id(7006), direction: id(7007) } as const;
export const IDENTITY_FOLDER_ID = id(7008);
export const TAGS = { inbox: id(7101), toValidate: id(7102), validated: id(7103), fiscal: id(7104), cnss: id(7105) } as const;
export const CATEGORIES = { statut: id(7201), pieces: id(7202) } as const;
export const DOCS = { attestation: id(7301), devisPdf: id(7302), contrat: id(7303), planChantier: id(7304), budget: id(7305), ancien: id(7306), note: id(7307) } as const;
/** 0107 (opt-in, DriveOptions.withCancelled): a document of a cancelled sales order, one of an open order. */
export const CANCELLED_DOCS = { cancelledOrder: id(7308), openOrder: id(7309), cancelledDraft: id(7310) } as const;
export const DEMO_QUOTA = 1024 ** 3;

const T0 = '2026-11-10T09:00:00Z';

const fail = (status: number, code: string): Answer => ({ status, body: { code } });
const data = (d: unknown): Answer => ({ status: 200, body: { data: d } });

export interface DriveOptions {
  /** The caller's codes (default: owner-like: every drive code + employees.view + audit.view). */
  permissions?: string[];
  /** The caller's role (folder rules are per role). */
  roleId?: string;
  isOwner?: boolean;
  /** Bytes already used (default 120 Mo); quota 1 Go. */
  bytesUsed?: number;
  quotaBytes?: number;
  /** Today in Casablanca for the expiry states. */
  today?: string;
  /** 0107: add CANCELLED_DOCS (a cancelled order's document: kept; an open order's; a draft invoice cancelled: deletable). */
  withCancelled?: boolean;
  withIdentityFolder?: boolean;
}

interface StoredDoc {
  doc: Omit<Doc, 'folderName' | 'expiryState' | 'ownerName'>;
  versions: Version[];
}

const MIME_BY_EXT: Record<string, Doc['mime']> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain',
  csv: 'text/plain',
};
/** The mock decides the type from the name (the real server reads the first bytes). */
export const mimeOfName = (name: string): Doc['mime'] => MIME_BY_EXT[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/pdf';

function folder(fid: string, name: string, position: number, parentId: string | null = null, systemKey: Folder['systemKey'] = null, description = ''): Folder {
  return { id: fid, parentId, name, position, systemKey, description, archived: false, level: 'write', documentCount: 0 };
}

export function demoFolders(): Folder[] {
  return [
    folder(FOLDERS.societe, 'Société', 10, null, 'societe', 'Les papiers de la société (registre, attestations).'),
    folder(FOLDERS.ventes, 'Ventes', 20, null, 'ventes'),
    folder(FOLDERS.achats, 'Achats', 30, null, 'achats'),
    folder(FOLDERS.rh, 'RH', 40, null, 'rh'),
    folder(FOLDERS.projets, 'Projets', 50, null, 'projets'),
    folder(FOLDERS.chantierA, 'Chantier Démo', 10, FOLDERS.projets),
    folder(FOLDERS.direction, 'Direction', 60),
  ];
}

export function demoCategories(): Category[] {
  return [
    {
      id: CATEGORIES.statut,
      name: 'Statut',
      folderId: null,
      position: 10,
      tags: [
        { id: TAGS.inbox, name: 'Boîte de réception', color: 0, position: 10 },
        { id: TAGS.toValidate, name: 'À valider', color: 1, position: 20 },
        { id: TAGS.validated, name: 'Validé', color: 2, position: 30 },
      ],
    },
    {
      id: CATEGORIES.pieces,
      name: 'Pièces',
      folderId: FOLDERS.societe,
      position: 20,
      tags: [
        { id: TAGS.fiscal, name: 'Attestation fiscale', color: 3, position: 10 },
        { id: TAGS.cnss, name: 'CNSS', color: 4, position: 20 },
      ],
    },
  ];
}

function stored(did: string, folderId: string, name: string, bytes: number, o: Partial<StoredDoc['doc']> = {}, extraVersions = 0): StoredDoc {
  const mime = mimeOfName(name);
  const versions: Version[] = [];
  for (let v = 1; v <= 1 + extraVersions; v++) {
    versions.unshift({ versionNo: v, fileId: id(8000 + Number(did.slice(-4)) * 10 + v), mime, bytes: bytes + v - 1, sha256: 'a'.repeat(64), note: '', restoredFrom: null, createdBy: DEMO_USER_ID, createdByName: 'Samir Démo', createdAt: `2026-11-1${v}T09:00:00Z` });
  }
  const cur = versions[0]!;
  return {
    doc: { id: did, folderId, name, currentVersion: cur.versionNo, fileId: cur.fileId, mime, bytes: cur.bytes, ownerId: DEMO_USER_ID, linkedType: null, linkedId: null, linkedRecordState: null, deletable: false, source: 'upload', docType: null, issuedOn: null, expiresOn: null, locked: false, trashedAt: null, createdAt: T0, updatedAt: cur.createdAt, tagIds: [], ...o },
    versions,
  };
}

export function demoDocs(): StoredDoc[] {
  return [
    stored(DOCS.attestation, FOLDERS.societe, 'Attestation fiscale 2026.pdf', 182_000, { tagIds: [TAGS.fiscal, TAGS.validated], docType: 'attestation_fiscale', issuedOn: '2026-06-01', expiresOn: '2026-12-01' }),
    stored(DOCS.devisPdf, FOLDERS.ventes, 'Devis signé client Démo.pdf', 96_400, { tagIds: [TAGS.inbox], linkedType: 'quote', linkedId: id(950) }, 1),
    stored(DOCS.contrat, FOLDERS.rh, 'Contrat employé Démo.pdf', 240_000),
    stored(DOCS.planChantier, FOLDERS.chantierA, 'Plan rez-de-chaussée.png', 1_450_000),
    stored(DOCS.budget, FOLDERS.direction, 'Budget 2027.xlsx', 38_000),
    stored(DOCS.ancien, FOLDERS.societe, 'Attestation CNSS 2025.pdf', 120_000, { tagIds: [TAGS.cnss], docType: 'attestation_cnss', expiresOn: '2026-06-30' }),
    stored(DOCS.note, FOLDERS.achats, 'Notes fournisseur.txt', 53),
  ];
}

const DAY = 86_400_000;
function expiryState(expiresOn: string | null, today: string): Doc['expiryState'] {
  if (!expiresOn) return null;
  const d = Date.parse(`${expiresOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`);
  return d < 0 ? 'expired' : d <= 30 * DAY ? 'soon' : 'valid';
}

type ListQuery = { filters: string[]; search: { field: string; text: string } | null; sort: { field: string; dir: 'asc' | 'desc' }; offset: number; limit: number; folderId: string | null; tagIds: string[]; linked: { recordType: string; recordId: string } | null; docType?: string | null; anyVaultType?: boolean };

/** The whole Drive server over one in-memory state, plus the upload route (POST /v1/files, kind drive). */
export function driveServer(opts: DriveOptions = {}) {
  const perms = new Set(opts.permissions ?? ['drive.view', 'drive.upload', 'drive.manage', 'employees.view', 'audit.view']);
  const isOwner = opts.isOwner ?? opts.permissions === undefined;
  const roleId = opts.roleId ?? (isOwner ? ROLES.owner : ROLES.admin);
  const today = opts.today ?? '2026-11-18';
  const folders = new Map(demoFolders().map((f) => [f.id, f]));
  if (opts.withIdentityFolder) {
    folders.set(IDENTITY_FOLDER_ID, { ...folder(IDENTITY_FOLDER_ID, "Pièces d'identité", 10, FOLDERS.rh), identityTypeRequired: true });
  }
  // Direction: read and write for the admin role only (the ventes role sees neither the folder nor its file)
  const access = new Map<string, { roleId: string; level: 'read' | 'write' }[]>([[FOLDERS.direction, [{ roleId: ROLES.admin, level: 'write' }]]]);
  const categories = demoCategories();
  const docs = new Map(
    [
      ...demoDocs(),
      ...(opts.withCancelled
        ? [
            stored(CANCELLED_DOCS.cancelledOrder, FOLDERS.ventes, 'Bon de commande annulé.pdf', 88_000, { linkedType: 'sales_order', linkedId: id(960), linkedRecordState: 'cancelled' }),
            stored(CANCELLED_DOCS.openOrder, FOLDERS.ventes, 'Bon de commande en cours.pdf', 77_000, { linkedType: 'sales_order', linkedId: id(961), linkedRecordState: 'active' }),
            stored(CANCELLED_DOCS.cancelledDraft, FOLDERS.ventes, 'Facture brouillon annulée.pdf', 66_000, { linkedType: 'invoice', linkedId: id(962), linkedRecordState: 'cancelled', deletable: true }),
          ]
        : []),
    ].map((d) => [d.doc.id, d]),
  );
  const files = new Map<string, { bytes: number; used: boolean }>();
  const events: Event[] = [];
  const usage = { bytesUsed: opts.bytesUsed ?? 120 * 1024 ** 2, quotaBytes: opts.quotaBytes ?? DEMO_QUOTA };
  const seenEvents = new Map<string, string>();
  let seq = 1;
  let next = 20_000;

  const log = (action: Event['action'], documentId: string | null, folderId: string | null, versionNo: number | null = null) => {
    events.unshift({ seq: String(seq++), at: new Date(Date.UTC(2026, 10, 18, 9, 0, seq)).toISOString(), userId: DEMO_USER_ID, userName: 'Samir Démo', action, documentId, folderId, versionNo, detail: null });
  };

  function level(fid: string): 'none' | 'read' | 'write' {
    if (isOwner) return 'write';
    let cur = folders.get(fid);
    let root = cur;
    while (cur) {
      const rules = access.get(cur.id);
      if (rules?.length) {
        const mine = rules.find((r) => r.roleId === roleId);
        return !mine ? 'none' : mine.level === 'write' && perms.has('drive.upload') ? 'write' : 'read';
      }
      root = cur;
      cur = cur.parentId ? folders.get(cur.parentId) : undefined;
    }
    if (root?.systemKey === 'rh' && !perms.has('employees.view')) return 'none';
    return perms.has('drive.upload') ? 'write' : 'read';
  }
  const canSee = (s: StoredDoc) => level(s.doc.folderId) !== 'none';
  const view = (s: StoredDoc): Doc => ({ ...s.doc, folderName: folders.get(s.doc.folderId)?.name ?? null, ownerName: 'Samir Démo', expiryState: expiryState(s.doc.expiresOn, today) });
  const live = (s: StoredDoc) => s.doc.trashedAt === null;
  const visibleFolders = () => [...folders.values()].filter((f) => !f.archived && (perms.has('drive.manage') || level(f.id) !== 'none'));
  const folderOut = ({ identityTypeRequired, ...f }: Folder): Folder => {
    const folderLevel = level(f.id);
    return {
      ...f, level: folderLevel,
      ...(folderLevel === 'write' && identityTypeRequired ? { identityTypeRequired } : {}),
      documentCount: [...docs.values()].filter((d) => d.doc.folderId === f.id && live(d) && canSee(d)).length,
    };
  };
  const needs = (code: string) => perms.has(code) || isOwner;

  function docWrite(raw: unknown, run: (s: StoredDoc) => Answer | void, o: { manage?: boolean; trashed?: 'allow' | 'only' } = {}): Answer {
    const s = docs.get((raw as { id?: string; documentId?: string }).id ?? (raw as { documentId: string }).documentId);
    if (!s || !canSee(s)) return fail(404, 'not_found');
    if (o.manage ? !needs('drive.manage') : !needs('drive.upload') || level(s.doc.folderId) !== 'write') return fail(403, 'forbidden_role');
    if (o.trashed === 'only' ? s.doc.trashedAt === null : o.trashed !== 'allow' && s.doc.trashedAt !== null) return fail(409, 'invalid_transition');
    if (!o.manage && s.doc.locked) return fail(409, 'invalid_transition');
    const out = run(s);
    s.doc.updatedAt = new Date(Date.UTC(2026, 10, 18, 10, 0, seq)).toISOString();
    return out ?? data({ ok: true });
  }

  /** The same event id with the same content answers the first result (the server's client_events). */
  function once(eventId: string, content: unknown, run: () => Answer): Answer {
    const key = JSON.stringify(content);
    const prev = seenEvents.get(eventId);
    if (prev !== undefined) return prev.startsWith(`${key}|`) ? (JSON.parse(prev.slice(key.length + 1)) as Answer) : fail(409, 'invalid_event');
    const out = run();
    if (out.status === 200) seenEvents.set(eventId, `${key}|${JSON.stringify(out)}`);
    return out;
  }

  function addVersion(s: StoredDoc, fileId: string, note: string, restoredFrom: number | null, bytes: number, mime: Doc['mime']): number {
    const versionNo = s.doc.currentVersion + 1;
    s.versions.unshift({ versionNo, fileId, mime, bytes, sha256: 'b'.repeat(64), note, restoredFrom, createdBy: DEMO_USER_ID, createdByName: 'Samir Démo', createdAt: new Date(Date.UTC(2026, 10, 18, 11, 0, seq)).toISOString() });
    Object.assign(s.doc, { currentVersion: versionNo, fileId, bytes, mime });
    return versionNo;
  }

  const entry = (op: OpDef, answer: (raw: never) => Answer): FixtureEntry => ({ op, answer: answer as (input: unknown) => Answer });

  const entries: FixtureEntry[] = [
    entry(driveFoldersList, () => data(visibleFolders().map(folderOut))),
    entry(driveFoldersGet, (raw: { id: string }) => {
      const f = folders.get(raw.id);
      if (!f || !visibleFolders().includes(f)) return data(null);
      const manage = needs('drive.manage');
      let from: string | null = null;
      for (let cur: Folder | undefined = f; cur; cur = cur.parentId ? folders.get(cur.parentId) : undefined) if (access.get(cur.id)?.length) {
        from = cur.id;
        break;
      }
      const names: Record<string, string> = { [ROLES.admin]: 'Administrateur', [ROLES.ventes]: 'Ventes', [ROLES.rh]: 'RH', [ROLES.checker]: 'Vérificateur' };
      return data({ ...folderOut(f), access: manage ? (access.get(f.id) ?? []).map((r) => ({ ...r, roleName: names[r.roleId] ?? null })) : [], rulesFromFolderId: manage ? from : null });
    }),
    entry(driveFoldersSave, (raw: { clientEventId: string; id: string | null; parentId: string | null; name: string; description: string; position: number | null }) =>
      once(raw.clientEventId, raw, () => {
        if (!needs('drive.manage')) return fail(403, 'forbidden_role');
        const siblings = [...folders.values()].filter((f) => f.parentId === (raw.id ? folders.get(raw.id)?.parentId : raw.parentId) && f.id !== raw.id);
        if (siblings.some((f) => f.name.toLocaleLowerCase('fr') === raw.name.toLocaleLowerCase('fr'))) return fail(409, 'code_taken');
        if (raw.id) {
          const f = folders.get(raw.id);
          if (!f) return fail(404, 'not_found');
          Object.assign(f, { name: raw.name, description: raw.description, ...(raw.position === null ? {} : { position: raw.position }) });
          log('folder_update', null, f.id);
          return data({ id: f.id });
        }
        const fid = id(next++);
        folders.set(fid, folder(fid, raw.name, raw.position ?? 100, raw.parentId, null, raw.description));
        log('folder_create', null, fid);
        return data({ id: fid });
      }),
    ),
    entry(driveFoldersMove, (raw: { id: string; parentId: string | null }) => {
      const f = folders.get(raw.id);
      if (!f) return fail(404, 'not_found');
      if (!needs('drive.manage')) return fail(403, 'forbidden_role');
      if (f.systemKey) return fail(409, 'invalid_transition');
      for (let p = raw.parentId; p; p = folders.get(p)?.parentId ?? null) if (p === f.id) return fail(409, 'invalid_transition');
      f.parentId = raw.parentId;
      log('folder_move', null, f.id);
      return data({ ok: true });
    }),
    entry(driveFoldersArchive, (raw: { id: string; archived: boolean }) => {
      const f = folders.get(raw.id);
      if (!f) return fail(404, 'not_found');
      if (!needs('drive.manage')) return fail(403, 'forbidden_role');
      if (f.systemKey) return fail(409, 'invalid_transition');
      f.archived = raw.archived;
      log(raw.archived ? 'folder_archive' : 'folder_unarchive', null, f.id);
      return data({ ok: true });
    }),
    entry(driveFoldersSetAccess, (raw: { folderId: string; rules: { roleId: string; level: 'read' | 'write' }[] }) => {
      if (!folders.has(raw.folderId)) return fail(404, 'not_found');
      if (!needs('drive.manage')) return fail(403, 'forbidden_role');
      if (raw.rules.some((r) => r.roleId === ROLES.owner)) return fail(400, 'invalid_event');
      access.set(raw.folderId, raw.rules);
      log('rights', null, raw.folderId);
      return data({ ok: true });
    }),
    entry(driveDocumentsList, (q: ListQuery) => {
      const trashed = q.filters.includes('trashed');
      let rows = [...docs.values()].filter((s) => canSee(s) && (trashed ? !live(s) : live(s))).map(view);
      if (q.folderId) rows = rows.filter((d) => d.folderId === q.folderId);
      if (q.tagIds.length) rows = rows.filter((d) => q.tagIds.every((t) => d.tagIds.includes(t)));
      if (q.linked) rows = rows.filter((d) => d.linkedType === q.linked!.recordType && d.linkedId === q.linked!.recordId);
      if (q.docType) rows = rows.filter((d) => d.docType === q.docType);
      if (q.anyVaultType) rows = rows.filter((d) => d.docType !== null && (VAULT_DOC_TYPES as readonly string[]).includes(d.docType));
      if (q.filters.includes('mine')) rows = rows.filter((d) => d.ownerId === DEMO_USER_ID);
      if (q.filters.includes('locked')) rows = rows.filter((d) => d.locked);
      const lk = q.filters.includes('linked');
      const ul = q.filters.includes('unlinked');
      if (lk !== ul) rows = rows.filter((d) => (d.linkedId !== null) === lk);
      const ex = q.filters.includes('expiring');
      const ed = q.filters.includes('expired');
      if (ex || ed) rows = rows.filter((d) => (ex && d.expiryState === 'soon') || (ed && d.expiryState === 'expired'));
      if (q.search) rows = rows.filter((d) => d.name.toLocaleLowerCase('fr').includes(q.search!.text.toLocaleLowerCase('fr')));
      const key: Record<string, (d: Doc) => string> = { name: (d) => d.name, created: (d) => d.createdAt, updated: (d) => d.updatedAt, expires: (d) => d.expiresOn ?? '9999' };
      const k = key[q.sort.field] ?? key.updated!;
      rows.sort((a, b) => (q.sort.dir === 'asc' ? 1 : -1) * k(a).localeCompare(k(b), 'fr'));
      return data({ rows: rows.slice(q.offset, q.offset + q.limit), total: rows.length, groups: [], totals: null });
    }),
    entry(driveDocumentsAggregate, (raw: { trashed: boolean }) => {
      const counts = new Map<string, number>();
      for (const s of docs.values()) if (canSee(s) && (raw.trashed ? !live(s) : live(s))) counts.set(s.doc.folderId, (counts.get(s.doc.folderId) ?? 0) + 1);
      return data([...counts].map(([folderId, count]) => ({ folderId, count })));
    }),
    entry(driveDocumentsGet, (raw: { id: string }) => {
      const s = docs.get(raw.id);
      if (!s || !canSee(s)) return data(null);
      const canWrite = needs('drive.upload') && level(s.doc.folderId) === 'write' && live(s) && !s.doc.locked;
      return data({ ...view(s), canWrite, canManage: needs('drive.manage') });
    }),
    entry(driveDocumentsCreate, (raw: { clientEventId: string; folderId: string; name: string; fileId: string; docType: string | null; linked: { recordType: string; recordId: string } | null }) =>
      once(raw.clientEventId, raw, () => {
        const f = folders.get(raw.folderId);
        if (!f || level(f.id) === 'none') return fail(404, 'not_found');
        if (!needs('drive.upload') || level(f.id) !== 'write') return fail(403, 'forbidden_role');
        if (f.identityTypeRequired && !DRIVE_IDENTITY_TYPES.some((type) => type === raw.docType)) {
          return fail(400, 'identity_document_type_required');
        }
        const file = files.get(raw.fileId);
        if (!file || file.used) return fail(409, 'invalid_event');
        file.used = true;
        const did = id(next++);
        const s = stored(did, raw.folderId, raw.name, file.bytes, { docType: raw.docType });
        s.versions[0]!.fileId = raw.fileId;
        s.doc.fileId = raw.fileId;
        s.doc.createdAt = s.doc.updatedAt = new Date(Date.UTC(2026, 10, 18, 12, 0, seq)).toISOString();
        if (raw.linked) Object.assign(s.doc, { linkedType: raw.linked.recordType, linkedId: raw.linked.recordId });
        docs.set(did, s);
        log('upload', did, raw.folderId, 1);
        return data({ id: did });
      }),
    ),
    entry(driveDocumentsNewVersion, (raw: { clientEventId: string; documentId: string; fileId: string; note: string }) =>
      once(raw.clientEventId, raw, () =>
        docWrite(raw, (s) => {
          const file = files.get(raw.fileId);
          if (!file || file.used) return fail(409, 'invalid_event');
          file.used = true;
          const versionNo = addVersion(s, raw.fileId, raw.note, null, file.bytes, s.doc.mime);
          log('new_version', s.doc.id, s.doc.folderId, versionNo);
          return data({ versionNo });
        }),
      ),
    ),
    entry(driveDocumentsRename, (raw: { id: string; name: string }) => docWrite(raw, (s) => void ((s.doc.name = raw.name), log('rename', s.doc.id, s.doc.folderId)))),
    entry(driveDocumentsSetDetails, (raw: { id: string; docType: string | null; issuedOn: string | null; expiresOn: string | null }) =>
      docWrite(raw, (s) => void (Object.assign(s.doc, { docType: raw.docType, issuedOn: raw.issuedOn, expiresOn: raw.expiresOn }), log('details', s.doc.id, s.doc.folderId))),
    ),
    entry(driveDocumentsMove, (raw: { id: string; folderId: string }) =>
      docWrite(raw, (s) => {
        const to = folders.get(raw.folderId);
        if (!to || level(to.id) === 'none') return fail(404, 'not_found');
        if (level(to.id) !== 'write') return fail(403, 'forbidden_role');
        s.doc.folderId = to.id;
        log('move', s.doc.id, to.id);
      }),
    ),
    entry(driveDocumentsSetTags, (raw: { id: string; tagIds: string[] }) => docWrite(raw, (s) => void ((s.doc.tagIds = [...raw.tagIds]), log('tag', s.doc.id, s.doc.folderId)))),
    entry(driveDocumentsLink, (raw: { id: string; recordType: string; recordId: string }) => docWrite(raw, (s) => void (Object.assign(s.doc, { linkedType: raw.recordType, linkedId: raw.recordId }), log('link', s.doc.id, s.doc.folderId)))),
    entry(driveDocumentsUnlink, (raw: { id: string }) => docWrite(raw, (s) => void (Object.assign(s.doc, { linkedType: null, linkedId: null }), log('unlink', s.doc.id, s.doc.folderId)))),
    entry(driveDocumentsLock, (raw: { id: string; locked: boolean }) => docWrite(raw, (s) => void ((s.doc.locked = raw.locked), log(raw.locked ? 'lock' : 'unlock', s.doc.id, s.doc.folderId)), { manage: true })),
    entry(driveDocumentsTrash, (raw: { id: string }) =>
      docWrite(
        raw,
        (s) => {
          // a document linked to a payment / posted invoice / Marchés record cannot go to the bin (0064)
          if (s.doc.linkedType === 'payment' || s.doc.linkedType === 'invoice' || s.doc.linkedRecordState === 'cancelled') return fail(409, 'document_linked');
          s.doc.trashedAt = new Date(Date.UTC(2026, 10, 18, 13, 0, seq)).toISOString();
          log('trash', s.doc.id, s.doc.folderId);
        },
        { manage: true },
      ),
    ),
    // 0107: only a cancelled record's document of a deletable type; the PIN is the transport's (step-up).
    entry(driveDocumentsDeletePermanently, (raw: { id: string; confirmPermanent: boolean; clientEventId?: string }) =>
      docWrite(
        raw,
        (s) => {
          if (raw.confirmPermanent !== true) return fail(400, 'invalid_input');
          // the server's rule: only a record cancelled from its draft (deletable)
          if (!s.doc.deletable) return fail(409, 'document_linked');
          docs.delete(s.doc.id);
          log('purge', s.doc.id, s.doc.folderId);
        },
        { manage: true, trashed: 'allow' },
      ),
    ),
    entry(driveDocumentsRestore, (raw: { id: string }) => docWrite(raw, (s) => void ((s.doc.trashedAt = null), log('restore', s.doc.id, s.doc.folderId)), { manage: true, trashed: 'only' })),
    entry(driveVersionsList, (raw: { documentId: string }) => {
      const s = docs.get(raw.documentId);
      return data(s && canSee(s) ? s.versions : []);
    }),
    entry(driveVersionsRestore, (raw: { clientEventId: string; documentId: string; versionNo: number }) =>
      once(raw.clientEventId, raw, () =>
        docWrite(raw, (s) => {
          const old = s.versions.find((v) => v.versionNo === raw.versionNo);
          if (!old) return fail(404, 'not_found');
          if (old.versionNo === s.doc.currentVersion) return fail(409, 'invalid_transition');
          const versionNo = addVersion(s, old.fileId, '', old.versionNo, old.bytes, old.mime);
          log('version_restore', s.doc.id, s.doc.folderId, versionNo);
          return data({ versionNo });
        }),
      ),
    ),
    entry(driveTagsList, () => data(categories)),
    entry(driveTagsSave, (raw: { id: string | null; categoryId: string; name: string; color: number | null; position: number | null }) => {
      if (!needs('drive.manage')) return fail(403, 'forbidden_role');
      const cat = categories.find((c) => c.id === raw.categoryId);
      if (!cat) return fail(404, 'not_found');
      if (cat.tags.some((t) => t.id !== raw.id && t.name.toLocaleLowerCase('fr') === raw.name.toLocaleLowerCase('fr'))) return fail(409, 'code_taken');
      const old = raw.id ? cat.tags.find((t) => t.id === raw.id) : undefined;
      if (old) {
        old.name = raw.name;
        return data({ id: old.id });
      }
      const tid = id(next++);
      cat.tags.push({ id: tid, name: raw.name, color: raw.color ?? 0, position: raw.position ?? (cat.tags.length + 1) * 10 });
      return data({ id: tid });
    }),
    entry(driveTagsSaveCategory, (raw: { id: string | null; name: string; folderId: string | null; position: number | null }) => {
      if (!needs('drive.manage')) return fail(403, 'forbidden_role');
      if (categories.some((c) => c.id !== raw.id && c.name.toLocaleLowerCase('fr') === raw.name.toLocaleLowerCase('fr'))) return fail(409, 'code_taken');
      const old = raw.id ? categories.find((c) => c.id === raw.id) : undefined;
      if (old) {
        Object.assign(old, { name: raw.name, folderId: raw.folderId });
        return data({ id: old.id });
      }
      const cid = id(next++);
      categories.push({ id: cid, name: raw.name, folderId: raw.folderId, position: raw.position ?? (categories.length + 1) * 10, tags: [] });
      return data({ id: cid });
    }),
    entry(driveEventsList, (raw: { documentId: string | null; folderId: string | null; limit: number }) => {
      if (!needs('audit.view')) return fail(403, 'forbidden_role');
      const rows = events.filter((e) => (!raw.documentId || e.documentId === raw.documentId) && (!raw.folderId || e.folderId === raw.folderId));
      return data({ rows: rows.slice(0, raw.limit), hasMore: rows.length > raw.limit });
    }),
    entry(driveUsage, () => data({ ...usage })),
    entry(driveRecordDocuments, (raw: { recordType: string; recordId: string }) => {
      const rows = [...docs.values()].filter((s) => live(s) && canSee(s) && s.doc.linkedType === raw.recordType && s.doc.linkedId === raw.recordId).map(view);
      return data({ count: rows.length, rows });
    }),
    entry(driveFoldersRoles, () => {
      if (!needs('drive.manage')) return fail(403, 'forbidden_role');
      return data([
        { id: ROLES.admin, name: 'Administrateur' },
        { id: ROLES.ventes, name: 'Ventes' },
        { id: ROLES.rh, name: 'RH' },
        { id: ROLES.checker, name: 'Vérificateur' },
      ]);
    }),
    entry(rolesAssignable, () => {
      if (!isOwner && !needs('users.manage')) return fail(403, 'forbidden_role');
      return data(
        [
          { id: ROLES.owner, name: 'Propriétaire', templateKey: 'owner', isOwner: true },
          { id: ROLES.admin, name: 'Administrateur', templateKey: 'admin', isOwner: false },
          { id: ROLES.ventes, name: 'Ventes', templateKey: 'ventes', isOwner: false },
          { id: ROLES.rh, name: 'RH', templateKey: 'rh', isOwner: false },
          { id: ROLES.checker, name: 'Vérificateur', templateKey: 'checker', isOwner: false },
        ].map((r) => ({ ...r, draftOnly: false, permissions: [] })),
      );
    }),
  ];

  /** POST /v1/files?id=…&kind=drive (raw bytes; the mock gets the query and the size). Other kinds: `other`. */
  function uploadRoute(other: (body: unknown) => Answer) {
    return (body: unknown): Answer => {
      const b = body as { query?: string; bytes?: number };
      const q = new URLSearchParams(b.query ?? '');
      if (q.get('kind') !== 'drive') return other(body);
      const fid = q.get('id');
      if (!fid) return fail(400, 'invalid_input');
      if (!needs('drive.upload')) return fail(403, 'forbidden_role');
      const bytes = b.bytes ?? 0;
      if (bytes > 25 * 1024 * 1024) return fail(413, 'too_large');
      if (!files.has(fid)) {
        if (usage.bytesUsed + bytes > usage.quotaBytes) return fail(409, 'quota_exceeded');
        files.set(fid, { bytes, used: false });
        usage.bytesUsed += bytes;
      }
      return { status: 200, body: { id: fid, mime: 'application/pdf', bytes } };
    };
  }

  return { entries, uploadRoute, docs, folders, access, files, usage, events };
}
