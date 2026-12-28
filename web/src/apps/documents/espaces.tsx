// Documents › Configuration › Espaces de travail (catalogue DO-10 list, DO-11 form with the tabs Étiquettes ·
// Droits d'accès · Description, DO-12 new). drive_folders.list / get / save / move / archive / set_access;
// the folder's tag categories are drive_tags.list rows with its folderId (save_category). Every write needs
// drive.manage (the server checks it again). System folders (Société, Ventes, Achats, RH, …) keep their place:
// the parent field is read only for them, archive is not offered.
// Not in the database: the Actif toggle of the
// list (archive is a gear action), the rules per folder in the list (drive_folders.list has no access: the two
// group columns are replica-only stubs; gap A-DO-2), deleting a tag category (no op: refused in plain words).
import { folderLabel } from './folder-label';
import '../../i18n/ns/parametres';
import { roleLabel } from '../parametres/logic';
import { driveFoldersArchive, driveFoldersGet, driveFoldersList, driveFoldersMove, driveFoldersRoles, driveFoldersSave, driveFoldersSetAccess, driveTagsList, driveTagsSaveCategory, type OpOutput } from '@erp/contract';
import { useMemo } from 'react';
import { Link } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel, NewLabel } from '../../views/ControlPanel';
import type { FieldDef, FormDef, Option } from '../../views/form/types';
import { ListTable } from '../../views/list/ListTable';
import type { ColumnDef } from '../../views/list/types';
import { Pager } from '../../views/Pager';
import { showStubs } from '../../views/replica';
import { SearchBar } from '../../views/search/SearchBar';
import { activeFilters, type SearchDef } from '../../views/search/model';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { withEvent } from './events';
import { accessRules, folderPath, type Folder, type TagCategory } from './logic';

const k = (s: string) => `documents:${s}` as LabelKey;
const PAGE = 80;

export const ESPACES_SEARCH: SearchDef = {
  filters: [{ id: 'archived', labelKey: k('espaces.filters.archived'), group: 1 }],
  groupBys: [],
  searchFields: [{ id: 'name', labelKey: k('espaces.columns.name') }],
  defaultFilters: [],
  maxGroupBys: 1,
};

interface EspaceRow {
  folder: Folder;
  path: string;
  categories: string;
}

/** DO-10 rows: full path, the folder's own tag categories; search on the path (case-insensitive). */
export function espaceRows(folders: readonly Folder[], cats: readonly TagCategory[], search: string, archivedOnly: boolean): EspaceRow[] {
  const text = search.trim().toLocaleLowerCase('fr');
  return folders
    .filter((f) => f.archived === archivedOnly)
    .map((f) => ({ folder: f, path: folderPath(folders, f.id, folderLabel), categories: cats.filter((c) => c.folderId === f.id).map((c) => c.name).join(', ') }))
    .filter((r) => !text || r.path.replace(/[\u2068\u2069]/g, '').toLocaleLowerCase('fr').includes(text))
    .sort((a, b) => a.path.localeCompare(b.path));
}

export function EspacesPage() {
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const archived = activeFilters(ESPACES_SEARCH, a.state).includes('archived');
  const folders = useOp(driveFoldersList, { includeArchived: archived });
  const cats = useOp(driveTagsList, {});
  const search = a.state.search.find((s) => s.field === 'name')?.text ?? '';
  const rows = useMemo(() => espaceRows(folders.data ?? [], cats.data ?? [], search, archived), [folders.data, cats.data, search, archived]);
  const page = rows.slice((a.state.page - 1) * PAGE, a.state.page * PAGE);
  const columns = (
    [
      { id: 'handle', labelKey: k('espaces.columns.handle'), widget: 'handle', value: () => null, stub: true, width: 34 },
      { id: 'name', labelKey: k('espaces.columns.name'), widget: 'text', value: (r: EspaceRow) => r.folder.parentId ? (i18n.dir() === 'rtl' ? '\u200f' : '') + '\u2003'.repeat(Math.min(r.path.split(' / ').length - 1, 5)) + '↳ ' + r.path : r.path, width: 330 },
      { id: 'active', labelKey: k('espaces.columns.active'), widget: 'text', value: () => null, stub: true, width: 72 },
      { id: 'categories', labelKey: k('espaces.columns.categories'), widget: 'text', value: (r: EspaceRow) => r.categories || label(k('noCategories')), width: 281 },
      { id: 'write', labelKey: k('espaces.columns.write'), widget: 'text', value: () => null, stub: true, width: 237 },
      { id: 'read', labelKey: k('espaces.columns.read'), widget: 'text', value: () => null, stub: true, grow: true },
    ] as ColumnDef<EspaceRow>[]
  ).filter((c) => !c.stub || showStubs());
  const error = folders.error ?? cats.error;
  return (
    <div className="o-list-view" data-bureau={showStubs() ? undefined : 'list'} data-std="" data-list="documents.espaces">
      <ControlPanel
        start={<Breadcrumbs crumbs={a.crumbs} />}
        create={granted.has('drive.manage') && (
              <Link className="o-btn o-btn--primary" to={`/a/${a.app.id}/${a.actionId}/new`}>
                <NewLabel>{label('views:new' as LabelKey)}</NewLabel>
              </Link>
            )}
        middle={<SearchBar def={ESPACES_SEARCH} prefsKey="documents.espaces" state={a.state} onChange={(s) => a.setState({ ...a.state, ...s, page: 1 })} title={label(a.action.titleKey)} />}
        end={<Pager page={a.state.page} pageSize={PAGE} total={rows.length} onPage={(p) => a.setState({ ...a.state, page: p })} />}
      />
      <div className="o-content">
        {folders.isPending || cats.isPending ? (
          <Loading rows={6} />
        ) : error ? (
          <ErrorState error={error} onRetry={() => (void folders.refetch(), void cats.refetch())} />
        ) : rows.length === 0 ? (
          <Empty title={label(k('espaces.empty'))} />
        ) : (
          <ListTable
            columns={columns}
            optional={[]}
            shownOptional={new Set()}
            onToggleOptional={() => undefined}
            rows={page}
            rowId={(r) => r.folder.id}
            groups={null}
            GroupRows={null}
            totals={null}
            expanded={new Set()}
            onToggleGroup={() => undefined}
            sort={{ field: 'name', dir: 'asc' }}
            onSort={() => undefined}
            selected={new Set()}
            onSelect={() => undefined}
            onSelectPage={() => undefined}
            onOpen={(id) => a.openRecord(id, page.map((r) => r.folder.id))}
          />
        )}
      </div>
    </div>
  );
}

// ---- DO-11 / DO-12 form -------------------------------------------------------------------------

type FolderGet = NonNullable<OpOutput<typeof driveFoldersGet>>;
export interface Espace extends FolderGet {
  categories: TagCategory[];
}
export interface CatLine {
  key: string;
  id: string | null;
  name: string;
  tags: string;
}
export interface EspaceDraft {
  name: string;
  parentId: string | null;
  description: string;
  write: string[];
  read: string[];
  cats: CatLine[];
}

export function useEspace(id: string | null) {
  const f = useOp(driveFoldersGet, { id: id ?? '' }, { enabled: id !== null });
  const c = useOp(driveTagsList, {}, { enabled: id !== null });
  const data = id === null || f.data === undefined || c.data === undefined ? undefined : f.data === null ? null : { ...f.data, categories: c.data.filter((x) => x.folderId === id) };
  return { data, isPending: f.isPending || c.isPending, error: f.error ?? c.error, refetch: () => (void f.refetch(), void c.refetch()) };
}

let lineSeq = 0;
export function espaceDraft(rec: Espace | null): EspaceDraft {
  return {
    name: rec ? folderLabel(rec) : '',
    parentId: rec?.parentId ?? null,
    description: rec?.description ?? '',
    write: (rec?.access ?? []).filter((r) => r.level === 'write').map((r) => r.roleId),
    read: (rec?.access ?? []).filter((r) => r.level === 'read').map((r) => r.roleId),
    cats: (rec?.categories ?? []).map((c) => ({ key: c.id, id: c.id, name: c.name, tags: c.tags.map((t) => t.name).join(', ') })),
  };
}

/** A seeded name shown translated and left as shown is not a rename: the stored name stays. */
export function savedName(d: Pick<EspaceDraft, 'name'>, rec: Espace | null): string {
  const typed = d.name.trim();
  return rec && typed === folderLabel(rec) ? rec.name : typed;
}

/** The writes of one save, in order (pure: tested). Removing an existing category has no op: refused first. */
export function espaceWrites(d: EspaceDraft, rec: Espace | null) {
  const removed = (rec?.categories ?? []).filter((c) => !d.cats.some((l) => l.id === c.id));
  const cats = d.cats.filter((l) => l.name.trim() !== '' && (l.id === null || rec?.categories.find((c) => c.id === l.id)?.name !== l.name.trim())).map((l) => ({ id: l.id, name: l.name.trim() }));
  const before = espaceDraft(rec);
  const rules = accessRules(d.write, d.read);
  const rulesChanged = JSON.stringify(rules) !== JSON.stringify(accessRules(before.write, before.read));
  return {
    removed: removed.length > 0,
    save: !rec || savedName(d, rec) !== rec.name || d.description.trim() !== rec.description,
    move: rec !== null && !rec.systemKey && d.parentId !== rec.parentId,
    rules: rulesChanged ? rules : null,
    cats,
  };
}

const MANAGE = ['drive.manage'] as const;
type F = FieldDef<EspaceDraft, Espace>;

function useFolderOptions(): Option[] {
  const q = useOp(driveFoldersList, { includeArchived: false });
  const all = q.data ?? [];
  return all.map((f) => ({ value: f.id, label: folderPath(all, f.id, folderLabel) }));
}
function useRoleOptions(): Option[] {
  // active non-owner company roles for folder ACLs (drive.manage; owner role excluded by server)
  const granted = usePermissions();
  const q = useOp(driveFoldersRoles, {}, { enabled: granted.has('drive.manage') });
  return (q.data ?? []).map((r) => ({ value: r.id, label: roleLabel(r.name) }));
}

const nameField: F = { id: 'name', labelKey: k('espaces.fields.name'), widget: 'char', required: true, placeholderKey: k('espaces.fields.namePlaceholder'), get: (d) => d.name, set: (d, v) => ({ ...d, name: String(v) }) };
const parentField: F = {
  id: 'parent',
  labelKey: k('espaces.fields.parent'),
  widget: 'selection',
  get: (d) => d.parentId,
  set: (d, v) => ({ ...d, parentId: typeof v === 'string' && v ? v : null }),
  useOptions: useFolderOptions,
  readOnly: (rec) => rec?.systemKey != null,
};
/** Under "Groupes en écriture" when the folder has no rule of its own: where its rights come from. */
function useAccessHint(d: EspaceDraft, rec: Espace | null): string | null {
  const label = useLabel();
  if (d.write.length || d.read.length) return null;
  const h = rec?.rulesFromFolderId && rec.rulesFromFolderId !== rec.id ? 'inherit' : rec?.systemKey === 'rh' ? 'rh' : 'open';
  return label(k(`espaces.access.${h}`));
}
const writeField: F = { id: 'write', labelKey: k('espaces.fields.write'), widget: 'tags', get: (d) => d.write, set: (d, v) => ({ ...d, write: v as string[] }), useOptions: useRoleOptions, hintAlways: true, useHint: useAccessHint };
const readField: F = { id: 'read', labelKey: k('espaces.fields.read'), widget: 'tags', get: (d) => d.read, set: (d, v) => ({ ...d, read: v as string[] }), useOptions: useRoleOptions };
const descField: F = { id: 'description', labelKey: k('espaces.fields.description'), widget: 'text', get: (d) => d.description, set: (d, v) => ({ ...d, description: String(v) }) };

export const ESPACE_FORM: FormDef<Espace, EspaceDraft, CatLine> = {
  key: 'documents.espaces.form',
  editNeeds: MANAGE,
  useRecord: useEspace,
  recordId: (r) => r.id,
  title: (r) => (r ? folderLabel(r) : null),
  titleLabelKey: k('espaces.fields.name'),
  titleField: nameField,
  toDraft: espaceDraft,
  validate(d) {
    const e: Record<string, 'required'> = {};
    if (!d.name.trim()) e.name = 'required';
    return e;
  },
  async save(client, d, rec) {
    const w = espaceWrites(d, rec);
    if (w.removed) throw new ApiFailure(409, 'invalid_transition');
    let folderId = rec?.id ?? null;
    if (w.save || !folderId) {
      const input = { id: rec?.id ?? null, parentId: rec ? rec.parentId : d.parentId, name: savedName(d, rec), description: d.description.trim(), position: null };
      const out = await withEvent(`folder:${JSON.stringify(input)}`, (eventId) => client.callOp(driveFoldersSave, { clientEventId: eventId, ...input }));
      folderId = out.id;
    }
    if (w.move) await client.callOp(driveFoldersMove, { id: folderId, parentId: d.parentId });
    if (w.rules) await client.callOp(driveFoldersSetAccess, { folderId, rules: w.rules });
    for (const c of w.cats) await client.callOp(driveTagsSaveCategory, { id: c.id, name: c.name, folderId, position: null });
    return folderId;
  },
  saveErrorKeys: { invalid_transition: k('espaces.errors.transition'), code_taken: k('espaces.errors.codeTaken'), invalid_event: k('espaces.errors.invalidEvent') },
  canEdit: () => true,
  status: () => '',
  steps: [],
  extraSteps: [],
  actions: () => [],
  smartButtons: (r) => [
    ...(r.level === 'write' && !r.archived ? [{
      id: 'actions', labelKey: k('espaces.smart.actions'), count: null, icon: 'swap' as const,
      to: `/a/documents/actions?ws=${r.id}`, needs: MANAGE,
    }] : []),
    { id: 'documents', labelKey: k('espaces.smart.documents'), count: r.documentCount, icon: 'document', to: `/a/documents/documents?ws=${r.id}` },
  ],
  gear: (r) =>
    r && !r.systemKey
      ? [
          {
            id: 'archive',
            labelKey: k(r.archived ? 'espaces.unarchive' : 'espaces.archive'),
            needs: MANAGE,
            confirm: r.archived ? undefined : { titleKey: k('espaces.archiveTitle'), bodyKey: k('espaces.archiveBody') },
            run: (client, rec) => client.callOp(driveFoldersArchive, { id: rec.id, archived: !rec.archived }),
          },
        ]
      : [],
  left: [parentField],
  right: [],
  tabs: [
    { id: 'etiquettes', labelKey: k('espaces.tabs.tags') },
    { id: 'droits', labelKey: k('espaces.tabs.access'), left: [writeField], right: [readField] },
    { id: 'description', labelKey: k('espaces.tabs.description'), left: [descField] },
  ],
  lines: {
    get: (d) => d.cats,
    set: (d, cats) => ({ ...d, cats }),
    newLine: () => ({ key: `new-${++lineSeq}`, id: null, name: '', tags: '' }),
    key: (l) => l.key,
    columns: [
      { id: 'category', labelKey: k('espaces.lines.category'), widget: 'char', get: (l) => l.name, set: (l, v) => ({ ...l, name: String(v) }), width: 262 },
      { id: 'tags', labelKey: k('espaces.lines.tags'), widget: 'char', get: (l) => l.tags },
    ],
    stubLinks: [],
    addKey: k('espaces.lines.add'),
  },
};
