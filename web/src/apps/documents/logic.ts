// Documents (Drive, catalogue documents.md DO-00 … DO-90; plan new-apps §3, Verdict D1 web brief W5): the pure
// parts of the screens. Nothing here decides a right: the server answers the folders and documents the person
// may see (folder rule AND record rule) and their level; these helpers only read what it sent.
import type { driveDocumentsGet, driveFoldersList, driveTagsList, driveUsage, OpOutput } from '@erp/contract';
import { DRIVE_FILE_MAX_BYTES, DRIVE_INLINE_MIMES } from '@erp/contract';
import { ApiFailure } from '../../api/errors';
import { i18n } from '../../i18n';
import { formatNumber } from '../../i18n/format';

export type Folder = OpOutput<typeof driveFoldersList>[number];
export type TagCategory = OpOutput<typeof driveTagsList>[number];
export type DocDetail = NonNullable<OpOutput<typeof driveDocumentsGet>>;

/** 0107: the linked record is cancelled ("Annulé" badge). */
export const isCancelledLink = (d: { linkedRecordState: string | null }): boolean => d.linkedRecordState === 'cancelled';
/**
 * 0107: the server's `deletable` (record cancelled from its draft, never posted / confirmed). A record posted
 * then cancelled shows "Annulé" but stays kept: no delete. The server checks again on the delete.
 */
export const canDeleteForever = (d: { deletable: boolean }): boolean => d.deletable;
export type Usage = OpOutput<typeof driveUsage>;

/** The workspace panel's choice: every folder, one folder, or the bin (filter `trashed`). */
export type Workspace = { kind: 'all' } | { kind: 'folder'; id: string } | { kind: 'trash' };

export function parseWorkspace(v: string | null): Workspace {
  if (v === 'trash') return { kind: 'trash' };
  if (v && /^[0-9a-f-]{36}$/i.test(v)) return { kind: 'folder', id: v.toLowerCase() };
  return { kind: 'all' };
}

export function workspaceParam(w: Workspace): string | null {
  return w.kind === 'all' ? null : w.kind === 'trash' ? 'trash' : w.id;
}

export interface TreeRow {
  folder: Folder;
  depth: number;
  hasChildren: boolean;
}

/**
 * The folders as the panel draws them: depth-first under each parent, in the server's order (parent, position,
 * name). A folder whose parent the person cannot see is drawn at the top level (the server hid the parent).
 * `open`: ids whose children are shown; null = all open.
 */
export function folderTree(folders: readonly Folder[], open: ReadonlySet<string> | null = null): TreeRow[] {
  const ids = new Set(folders.map((f) => f.id));
  const children = new Map<string | null, Folder[]>();
  for (const f of folders) {
    const parent = f.parentId && ids.has(f.parentId) ? f.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), f]);
  }
  const out: TreeRow[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const f of children.get(parent) ?? []) {
      const kids = children.get(f.id) ?? [];
      out.push({ folder: f, depth, hasChildren: kids.length > 0 });
      if (kids.length && (open === null || open.has(f.id))) walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/**
 * "Projets / Chantier A" (catalogue DO-10: the full path in the Espace de travail column). Right to left, each name is
 * isolated (U+2068 … U+2069), so a number or a French name keeps its own order.
 */
export function folderPath(folders: readonly Folder[], id: string, label: (f: Folder) => string = (f) => f.name): string {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const names: string[] = [];
  const seen = new Set<string>();
  let cur = byId.get(id);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    names.unshift(label(cur));
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return (i18n.dir() === 'rtl' && names.length > 1 ? names.map((n) => `\u2068${n}\u2069`) : names).join(' / ');
}

/** Ids of a folder and everything under it (a folder cannot move under itself). */
export function descendants(folders: readonly Folder[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of folders) if (f.parentId && out.has(f.parentId) && !out.has(f.id)) {
      out.add(f.id);
      grew = true;
    }
  }
  return out;
}

export type UploadBlock = 'none' | 'no_right' | 'read_only' | 'not_here' | 'folder_read';

/**
 * Whether "Charger" works here, and why not. hidden ('no_right', 'read_only') = the button is not drawn; the
 * others draw it disabled with the reference's tooltip ("Vous ne pouvez pas charger … dans cet espace").
 */
export function uploadBlock(w: Workspace, folders: readonly Folder[], granted: ReadonlySet<string>, readOnlyCompany: boolean): UploadBlock {
  if (!granted.has('drive.upload')) return 'no_right';
  if (readOnlyCompany) return 'read_only';
  if (w.kind !== 'folder') return 'not_here';
  const f = folders.find((x) => x.id === w.id);
  if (!f || f.archived) return 'not_here';
  return f.level === 'write' ? 'none' : 'folder_read';
}

/** Folders a document may move to: the ones the person may write in (the server checks again). */
export function writableFolders(folders: readonly Folder[]): Folder[] {
  return folders.filter((f) => f.level === 'write' && !f.archived);
}

export type FileKind = 'pdf' | 'image' | 'word' | 'excel' | 'text';

export function fileKind(mime: string): FileKind {
  if (mime === 'application/pdf') return 'pdf';
  if (mime.startsWith('image/')) return 'image';
  if (mime.includes('wordprocessingml')) return 'word';
  if (mime.includes('spreadsheetml')) return 'excel';
  return 'text';
}

/** Images and PDFs may open in a tab (the server sends them inline, sandboxed); every other type downloads only. */
export function canPreview(mime: string): boolean {
  return DRIVE_INLINE_MIMES.includes(mime) && mime !== 'text/plain';
}

/** 53 o · 12,4 Ko · 3,2 Mo · 1 Go (1024 steps, French units). */
export function formatBytes(n: number): string {
  const arabic = i18n.language === 'ar';
  const unit = arabic ? ['بايت', 'كيلوبايت', 'ميغابايت', 'غيغابايت'] : ['o', 'Ko', 'Mo', 'Go'];
  const level = n < 1024 ? 0 : n < 1024 ** 2 ? 1 : n < 1024 ** 3 ? 2 : 3;
  const amount = formatNumber(n / 1024 ** level, { maximumFractionDigits: level === 3 ? 2 : 1 });
  return arabic ? '\u2066' + amount + '\u2069 ' + unit[level] : amount + ' ' + unit[level];
}

/** Share of the quota used, 0-100 (the bar of M-DO-30); the figures are the server's (drive.usage). */
export function usagePercent(u: Usage): number {
  if (u.quotaBytes <= 0) return 100;
  return Math.min(100, Math.round((u.bytesUsed / u.quotaBytes) * 1000) / 10);
}

export function usageTone(u: Usage): 'ok' | 'warning' | 'danger' {
  const p = usagePercent(u);
  return p >= 95 ? 'danger' : p >= 80 ? 'warning' : 'ok';
}

/** The tags of a document in the categories' order: pills show `name`; `text` ("Catégorie > Étiquette") tells same-named tags apart. */
export function tagLabels(categories: readonly TagCategory[], tagIds: readonly string[]): { id: string; name: string; text: string }[] {
  const out: { id: string; name: string; text: string }[] = [];
  for (const c of categories) for (const t of c.tags) if (tagIds.includes(t.id)) out.push({ id: t.id, name: t.name, text: `${c.name} > ${t.name}` });
  return out;
}

/** Categories offered in a folder: the ones of every folder (folderId null) and the folder's own. */
export function categoriesFor(categories: readonly TagCategory[], folderId: string | null): TagCategory[] {
  return categories.filter((c) => c.folderId === null || c.folderId === folderId);
}

/** The Droits d'accès tab: write roles and read roles -> the rules set_access takes (write wins over read). */
export function accessRules(write: readonly string[], read: readonly string[]): { roleId: string; level: 'read' | 'write' }[] {
  const w = [...new Set(write)];
  return [...w.map((roleId) => ({ roleId, level: 'write' as const })), ...[...new Set(read)].filter((r) => !w.includes(r)).map((roleId) => ({ roleId, level: 'read' as const }))];
}

/** The refusals a Drive screen says in plain words; anything else is "other". */
export const DRIVE_REFUSALS = [
  'too_large',
  'invalid_file',
  'quota_exceeded',
  'document_linked',
  'invalid_transition',
  'code_taken',
  'value_changed',
  'not_found',
  'forbidden',
  'read_only',
  'network',
  'invalid_event',
  'identity_document_type_required',
  'unsupported',
  'other',
] as const;
export type DriveRefusal = (typeof DRIVE_REFUSALS)[number];

/** Thrown when the transport cannot send raw bytes (no byte left the page). */
export const UNSUPPORTED = 'drive_upload_unsupported';

export function driveRefusalOf(e: unknown): DriveRefusal {
  if (!(e instanceof ApiFailure)) return e instanceof Error && e.message === UNSUPPORTED ? 'unsupported' : 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.code === 'account_read_only' || e.code === 'account_blocked') return 'read_only';
  if (e.status === 413) return 'too_large';
  if (e.status === 404) return 'not_found';
  if (e.status === 403) return 'forbidden';
  return (DRIVE_REFUSALS as readonly string[]).includes(e.code) ? (e.code as DriveRefusal) : 'other';
}

/** Checked in the page before a byte is sent (the server checks again: 413 too_large). */
export function tooLarge(size: number): boolean {
  return size > DRIVE_FILE_MAX_BYTES;
}

/** A document name the server accepts (1-200 characters after trimming). */
export function docName(fileName: string): string {
  const t = fileName.trim();
  return (t === '' ? 'document' : t).slice(0, 200);
}

/**
 * Where a linked record opens in the web (null: no screen for that type yet). The map lives in
 * apps/record-links.ts (shared with the forms and the activity systray); the inspector uses useRecordLink, which
 * also checks the person's rights and tells a supplier payment from a customer payment.
 */
export { recordPath } from '../record-links';

/**
 * The system folder a paper of this kind of record goes to unless the person picks another (the record's own area:
 * sales papers in Ventes, purchase papers in Achats, ...). Records with no area of their own go to Société.
 */
export function defaultFolderKey(recordType: string): 'ventes' | 'achats' | 'rh' | 'projets' | 'marches' | 'societe' {
  switch (recordType) {
    case 'quote':
    case 'sales_order':
    case 'delivery_note':
    case 'invoice':
    case 'customer':
    case 'payment':
      return 'ventes';
    case 'supplier':
    case 'purchase_order':
    case 'receipt':
    case 'supplier_invoice':
      return 'achats';
    case 'employee':
      return 'rh';
    case 'project':
    case 'project_task':
      return 'projets';
    case 'tender':
    case 'guarantee':
      return 'marches';
    default:
      return 'societe';
  }
}

/** The file route: images and PDFs open in a tab (sandboxed by the server), the rest is saved. */
export function fileUrl(base: string, fileId: string): string {
  return `${base}/v1/files/${encodeURIComponent(fileId)}`;
}
