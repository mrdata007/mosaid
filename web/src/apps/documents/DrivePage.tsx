// Documents › Documents (catalogue DO-01 kanban / DO-02 list; Odoo 20 trial DO-T01…T12 for the behaviour):
// control panel (Charger, title, search, pager, Kanban | Liste), the workspace panel on the left (folders the
// server lets this person see, counters from drive_documents.aggregate, Corbeille = filter `trashed`, ATTACHÉ À,
// the storage meter M-DO-30 from drive.usage), the documents in the middle, the dark inspector on the right.
// Charger opens the system's file picker (no upload dialog in the reference); each file is sent as raw bytes
// (POST /v1/files?id=<uuid>&kind=drive, 25 MB) then drive_documents.create with an event id; a failed file keeps
// both ids and is offered again with "Réessayer". Cards never fetch a file (type icon only, gap V-DO-1).
import { folderLabel } from './folder-label';
import { IdentityTypePicker, IdentityUploadDialog, type IdentityType } from './IdentityTypePicker';
import { driveDocumentsAggregate, driveDocumentsCreate, driveDocumentsList, driveFoldersList, driveTagsList, driveUsage, VAULT_DOC_TYPES, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { i18n } from '../../i18n';
import { usePlan } from '../../plan/context';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Dropdown } from '../../views/Dropdown';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { CaretDownIcon, CheckIcon, ChevronIcon, GearIcon, LockIcon, TrashIcon } from '../../views/icons';
import { formatDateValue } from '../../views/list/widgets';
import { ListTable } from '../../views/list/ListTable';
import type { ColumnDef } from '../../views/list/types';
import { Pager } from '../../views/Pager';
import { showStubs } from '../../views/replica';
import { activeFilters, toggleFilter, type SearchDef } from '../../views/search/model';
import { SearchBar } from '../../views/search/SearchBar';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { serializeViewState, type ViewState } from '../../views/url-state';
import { ViewSwitcher } from '../../views/ViewSwitcher';
import type { LabelKey, ViewType } from '../registry';
import { uploadKey, uploadThen } from './events';
import { FileIcon, FolderIcon } from './icons';
import { InspectorSummary, Inspector, refusalKey, openFile } from './Inspector';
import { canPreview, docName, driveRefusalOf, fileKind, isCancelledLink, folderPath, folderTree, formatBytes, parseWorkspace, tagLabels, uploadBlock, usagePercent, usageTone, workspaceParam, type DriveRefusal, type Folder, type TagCategory, type Workspace } from './logic';

const k = (s: string) => `documents:${s}` as LabelKey;
export const PAGE_SIZE = 80;
const OP_FILTERS = ['mine', 'locked', 'expiring', 'expired'] as const;

/** Mosaid (M-DO-32): filter ids "doctype_<type>" (one vault paper type) and "doctype_vault" (any vault paper). */
const DOCTYPE_PREFIX = 'doctype_';
const VAULT_ANY = `${DOCTYPE_PREFIX}vault`;

/** Catalogue DO-01 Filtres: Mes documents · Mes favoris · Mes activités | types | Bloqué · Demandé | activities. */
export const DOCS_SEARCH: SearchDef = {
  filters: [
    { id: 'mine', labelKey: k('filters.mine'), group: 1 },
    { id: 'favorites', labelKey: k('filters.favorites'), group: 1, stub: true },
    { id: 'my_activities', labelKey: k('filters.myActivities'), group: 1, stub: true },
    { id: 'type_pdf', labelKey: k('filters.pdf'), group: 2, stub: true },
    { id: 'type_sheet', labelKey: k('filters.sheet'), group: 2, stub: true },
    { id: 'type_image', labelKey: k('filters.image'), group: 2, stub: true },
    { id: 'type_url', labelKey: k('filters.url'), group: 2, stub: true },
    { id: 'locked', labelKey: k('filters.locked'), group: 3 },
    { id: 'requested', labelKey: k('filters.requested'), group: 3, stub: true },
    // Mosaid (M-DO-31): papers whose date runs out
    { id: 'expiring', labelKey: k('filters.expiring'), group: 4 },
    { id: 'expired', labelKey: k('filterSets.expired'), group: 4 },
    // Mosaid (M-DO-32): the company papers by type (one choice at a time: the group is exclusive)
    ...VAULT_DOC_TYPES.map((t) => ({ id: `${DOCTYPE_PREFIX}${t}`, labelKey: k(`filterSets.docTypes.${t}`), group: 6, exclusive: true as const })),
    { id: VAULT_ANY, labelKey: k('filters.docTypes.vault'), group: 6, exclusive: true },
    { id: 'late_activities', labelKey: k('filters.lateActivities'), group: 5, stub: true },
    { id: 'today_activities', labelKey: k('filters.todayActivities'), group: 5, stub: true },
    { id: 'future_activities', labelKey: k('filters.futureActivities'), group: 5, stub: true },
  ],
  groupBys: [],
  searchFields: [{ id: 'name', labelKey: k('search.name') }],
  defaultFilters: [],
  maxGroupBys: 1,
};

type Attached = 'linked' | 'unlinked';
const parseAttached = (v: string | null): Attached[] => (v ? v.split(',').filter((x): x is Attached => x === 'linked' || x === 'unlinked') : []);

/** The list input of the screen's state (only the op's enum values leave the page). */
export function listInput(state: ViewState, ws: Workspace, attached: Attached[]) {
  const chosen = activeFilters(DOCS_SEARCH, state).filter((f): f is (typeof OP_FILTERS)[number] => (OP_FILTERS as readonly string[]).includes(f));
  const search = state.search.find((s) => s.field === 'name');
  const sort = state.sort && ['name', 'created', 'updated', 'expires'].includes(state.sort.field) ? (state.sort as { field: 'name' | 'created' | 'updated' | 'expires'; dir: 'asc' | 'desc' }) : { field: 'updated' as const, dir: 'desc' as const };
  const types = activeFilters(DOCS_SEARCH, state).filter((f) => f.startsWith(DOCTYPE_PREFIX));
  const exact = types.find((f) => f !== VAULT_ANY);
  return {
    filters: [...chosen, ...attached, ...(ws.kind === 'trash' ? (['trashed'] as const) : [])],
    groupBy: null,
    search: search ? { field: 'name' as const, text: search.text.slice(0, 100) } : null,
    sort,
    offset: (state.page - 1) * PAGE_SIZE,
    limit: PAGE_SIZE,
    folderId: ws.kind === 'folder' ? ws.id : null,
    tagIds: [],
    linked: null,
    docType: exact ? exact.slice(DOCTYPE_PREFIX.length) : null,
    anyVaultType: types.length > 0 && !exact,
    groupKey: null,
  };
}

type Row = OpOutput<typeof driveDocumentsList>['rows'][number];

interface UploadLine {
  key: string;
  file: File;
  folderId: string;
  identityType: IdentityType | null;
  state: 'sending' | 'failed';
  refusal: DriveRefusal | null;
}

export function DrivePage() {
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const plan = usePlan();
  const client = useApiClient();
  const session = useSession();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const ws = parseWorkspace(params.get('ws'));
  const attached = parseAttached(params.get('att'));
  const selected = params.get('doc');
  const [missingSelection, setMissingSelection] = useState(false);
  const narrow = useMediaQuery('(width < 48em)');
  const files = useRef<HTMLElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const viewport = useRef<HTMLDivElement>(null);

  // Scroll the files pane only. Moving its ancestors would push the app header off the phone.
  const reveal = useCallback((target: HTMLElement | null) => {
    const pane = viewport.current;
    if (!target || !pane) return;
    target.focus({ preventScroll: true });
    pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  }, []);
  const revealInspector = useCallback(() => reveal(back.current), [reveal]);

  function returnToFiles() {
    reveal(files.current?.querySelector<HTMLElement>('.o-docs__card[aria-pressed="true"]') ?? files.current);
  }

  const view: 'kanban' | 'list' = a.state.view === 'list' ? 'list' : 'kanban';
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [identityChoice, setIdentityChoice] = useState<{ folderId: string; type: IdentityType | '' } | null>(null);
  const [identityUploadFolder, setIdentityUploadFolder] = useState<string | null>(null);
  const [uploads, setUploads] = useState<UploadLine[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const inputId = useId();

  /** One URL for the whole screen: the view state (search, page, view) + workspace, ATTACHÉ À, selection. */
  function go(patch: { state?: ViewState; ws?: Workspace; att?: Attached[]; doc?: string | null }, replace = false) {
    setMissingSelection(false);
    const next = new URLSearchParams(serializeViewState(patch.state ?? a.state));
    const w = workspaceParam(patch.ws ?? ws);
    if (w) next.set('ws', w);
    const att = patch.att ?? attached;
    if (att.length) next.set('att', att.join(','));
    const doc = patch.doc === undefined ? selected : patch.doc;
    if (doc) next.set('doc', doc);
    setParams(next, { replace });
  }

  const folders = useOp(driveFoldersList, { includeArchived: false });
  const categories = useOp(driveTagsList, {});
  // GA-15: folder non-trashed counts already come from drive_folders.list (documentCount); only the bin needs aggregate.
  const binCounts = useOp(driveDocumentsAggregate, { trashed: true });
  const usage = useOp(driveUsage, {});
  const input = listInput(a.state, ws, attached);
  const docs = useOp(driveDocumentsList, input, { keepPrevious: true });

  const folderList = folders.data ?? [];
  const currentFolder = ws.kind === 'folder' ? folderList.find((f) => f.id === ws.id) : undefined;
  const needsIdentityType = currentFolder?.identityTypeRequired === true;
  const identityType = needsIdentityType && identityChoice?.folderId === currentFolder?.id ? identityChoice?.type || null : null;
  const cats = categories.data ?? [];
  const readOnlyCompany = plan?.access === 'read_only';
  const block = uploadBlock(ws, folderList, granted, readOnlyCompany);
  const rows = docs.data?.rows ?? [];
  const total = docs.data?.total ?? 0;

  async function sendOne(line: UploadLine): Promise<string | null> {
    setUploads((u) => u.map((x) => (x.key === line.key ? { ...x, state: 'sending', refusal: null } : x)));
    try {
      const out = await uploadThen(session.transport, line.key, line.file, (fileId, eventId) =>
        client.callOp(driveDocumentsCreate, { clientEventId: eventId, folderId: line.folderId, name: docName(line.file.name), fileId, linked: null, docType: line.identityType, issuedOn: null, expiresOn: null }),
      );
      setUploads((u) => u.filter((x) => x.key !== line.key));
      return out.id;
    } catch (e) {
      const r = driveRefusalOf(e);
      setUploads((u) => u.map((x) => (x.key === line.key ? { ...x, state: 'failed', refusal: r } : x)));
      return null;
    }
  }

  async function sendAll(lines: UploadLine[]) {
    let last: string | null = null;
    for (const line of lines) last = (await sendOne(line)) ?? last;
    await queryClient.invalidateQueries();
    if (last) {
      toast.success(label(k('uploaded')));
      // the reference selects what was just sent and shows it in the inspector
      go({ doc: last }, true);
    }
  }

  function pick(files: FileList | null, docType: IdentityType | null = identityType) {
    if (!files?.length || ws.kind !== 'folder' || (needsIdentityType && !docType)) return;
    const destination = docType ? `f:${ws.id}:identity:${docType}` : `f:${ws.id}`;
    const lines = [...files].map((file) => ({
      key: uploadKey(destination, file), file, folderId: ws.id, identityType: docType, state: 'sending' as const, refusal: null,
    }));
    setUploads((u) => [...u.filter((x) => !lines.some((l) => l.key === x.key)), ...lines]);
    void sendAll(lines);
  }

  const chooseWorkspace = (w: Workspace) => go({ ws: w, doc: null, state: { ...a.state, page: 1 } });
  const toggleAttached = (v: Attached) => go({ att: attached.includes(v) ? attached.filter((x) => x !== v) : [...attached, v], doc: null, state: { ...a.state, page: 1 } });

  const library = !showStubs();
  const quick = activeFilters(DOCS_SEARCH, a.state);
  const filtered = quick.length > 0 || a.state.search.length > 0 || attached.length > 0;
  const scopeName = currentFolder ? folderLabel(currentFolder) : label(k(ws.kind === 'trash' ? 'panel.trash' : 'library.all'));
  const uploadButton =
    block !== 'none' ? null : (
      <span className="o-docs__upload">
        {needsIdentityType && currentFolder && (
          <IdentityTypePicker label={(key) => label(k(key))} value={identityType ?? ''} onChange={(type) => setIdentityChoice({ folderId: currentFolder.id, type })} />
        )}
        <button
          type="button"
          className="o-btn o-btn--primary o-docs__upload-btn"
          disabled={needsIdentityType && !identityType}
          onClick={() => fileInput.current?.click()}
        >
          {label(k('upload.button'))}
        </button>
        {!needsIdentityType && currentFolder && (
          <Dropdown label={label(k('identityType.uploadOptions'))} button={<CaretDownIcon />}
            buttonClassName="o-btn o-btn--primary o-docs__upload-caret" menuClassName="o-menu">
            {(close) => (
              <button className="o-menu__item" type="button" role="menuitem" onClick={() => {
                close();
                setIdentityUploadFolder(currentFolder.id);
              }}>{label(k('identityType.upload'))}</button>
            )}
          </Dropdown>
        )}
        <input ref={fileInput} id={inputId} type="file" multiple disabled={needsIdentityType && !identityType} className="o-docs__sr" tabIndex={-1} aria-label={label(k('upload.button'))} onChange={(e) => (pick(e.target.files), (e.target.value = ''))} />
      </span>
    );

  return (
    <div className="o-docs" data-view={view} data-bureau={library ? 'library' : undefined} data-inspecting={!!selected || undefined}>
      {identityUploadFolder && identityUploadFolder === currentFolder?.id && block === 'none' && (
        <IdentityUploadDialog multiple label={(key) => label(k(key))} onClose={() => setIdentityUploadFolder(null)} onFiles={(files, type) => {
          pick(files, type);
          setIdentityUploadFolder(null);
        }} />
      )}
      <ControlPanel
        start={
          <>
            {uploadButton}
            <Breadcrumbs crumbs={a.crumbs} />
            {showStubs() && (
              <span className="o-cp__gear" aria-hidden="true">
                <GearIcon />
              </span>
            )}
          </>
        }
        middle={<SearchBar def={DOCS_SEARCH} prefsKey="documents.drive" state={a.state} onChange={(s) => go({ state: { ...a.state, ...s, page: 1 }, doc: null })} title={label(a.action.titleKey)} />}
        end={
          <>
            <Pager page={a.state.page} pageSize={PAGE_SIZE} total={total} onPage={(p) => go({ state: { ...a.state, page: p }, doc: null })} />
            <ViewSwitcher views={['kanban', 'list']} active={view as ViewType} order={['kanban', 'list', 'activity']} onChange={(v) => go({ state: { ...a.state, view: v } })} />
          </>
        }
      />
      <div ref={viewport} className="o-docs__body">
        <WorkspacePanel compact={library && narrow} folders={folderList} loading={folders.isPending} error={folders.error} retry={() => void folders.refetch()} ws={ws} onChoose={chooseWorkspace} open={open} onToggle={(id) => setOpen((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])))} binCount={(binCounts.data ?? []).reduce((n, c) => n + c.count, 0)} attached={attached} onAttached={toggleAttached} usage={usage.data ?? null} />
        <section ref={files} tabIndex={-1} className="o-docs__main" aria-label={label(k('title'))}>
          {library && (
            <header className="o-docs__heading">
              <h2 dir="auto">{scopeName}</h2>
              {!docs.isPending && !docs.error && !selected && (
                <InspectorSummary compact total={total} bytes={rows.reduce((n, r) => n + r.bytes, 0)} />
              )}
            </header>
          )}
          {library && !selected && missingSelection && (
            <aside aria-label={label(k('inspector.title'))}>
              <p role="status" className="o-docs__upload-help">{label(k('inspector.none'))}</p>
            </aside>
          )}
          {library && ws.kind !== 'trash' && (
            <nav className="o-docs__shortcuts" aria-label={label(k('library.filter'))}>
              {['mine', 'expiring', 'expired'].map(id => (
                <button key={id} type="button" data-filter={id} aria-pressed={quick.includes(id)}
                  onClick={() => go({ state: { ...a.state, ...toggleFilter(DOCS_SEARCH, a.state, id), page: 1 }, doc: null })}>
                  {label(id === 'expired' ? 'documents:filterSets.expired' : k(`filters.${id}`))}
                </button>
              ))}
            </nav>
          )}
          {ws.kind === 'all' && folderList.length > 0 && <label className="o-summary-controls">
            {!library && label(k('chooseArea'))}
            <select className="o-field__input" aria-label={label(k('chooseArea'))} value="" onChange={e => chooseWorkspace({ kind: 'folder', id: e.target.value })}>
              <option disabled value="">{label(k('chooseArea'))}</option>
              {folderList.map(f => <option key={f.id} value={f.id}>{folderPath(folderList, f.id, folderLabel)}</option>)}
            </select>
          </label>}
          {(block === 'folder_read' || block === 'not_here') && (
            <p id={inputId + '-help'} className="o-docs__upload-help">{label(k(block === 'folder_read' ? 'upload.folderRead' : ws.kind === 'all' ? 'library.choose' : 'upload.notHere'))}</p>
          )}
          {uploads.length > 0 && (
            <ul className="o-docs__uploads" aria-label={label(k('upload.list'))}>
              {uploads.map((u) => (
                <li key={u.key} className="o-docs__upload-line" data-state={u.state}>
                  <FileIcon mime={u.file.type || 'application/pdf'} className="o-docs__upload-icon" />
                  <span className="o-docs__upload-name">{u.file.name}</span>
                  {u.state === 'sending' ? (
                    <span role="status">{label(k('upload.sending'))}</span>
                  ) : (
                    <>
                      <span className="o-docs__refusal" role="alert">
                        {label(refusalKey(u.refusal ?? 'other'))}
                      </span>
                      {u.refusal !== 'too_large' && u.refusal !== 'invalid_file' && (
                        <button type="button" className="o-btn o-btn--secondary" onClick={() => void sendAll([u])}>
                          {label(k('upload.retry'))}
                        </button>
                      )}
                      <button type="button" className="o-btn o-btn--link" onClick={() => setUploads((x) => x.filter((y) => y.key !== u.key))}>
                        {label(k('upload.dismiss'))}
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          {docs.isPending ? (
            <Loading rows={6} />
          ) : docs.error ? (
            <ErrorState error={docs.error} onRetry={() => void docs.refetch()} />
          ) : library && rows.length === 0 && filtered ? (
            <Empty title={label(k('empty.title'))} help={label('views:list.emptyFiltered')}
              action={{ label: label('views:list.clearSearch'), onClick: () => go({
                att: [], doc: null, state: { ...a.state, page: 1, filters: [], search: [] },
              }) }} />
          ) : rows.length === 0 ? (
            <Empty title={label(k(ws.kind === 'trash' ? 'empty.trashTitle' : 'empty.title'))}
              help={label(k(ws.kind === 'trash' ? 'empty.trashHelp' : block === 'none' ? 'empty.help'
                : block === 'no_right' || block === 'read_only' ? 'library.emptyRead' : 'empty.helpPick'))} />
          ) : view === 'kanban' ? (
            <Cards rows={rows} categories={cats} selected={selected} onSelect={(id) => go({ doc: id === selected ? null : id }, true)} />
          ) : (
            <DocsTable rows={rows} categories={cats} selected={selected} state={a.state} onSort={(field) => go({ state: { ...a.state, sort: { field, dir: a.state.sort?.field === field && a.state.sort.dir === 'asc' ? 'desc' : 'asc' } } })} onSelect={(id) => go({ doc: id === selected ? null : id }, true)} />
          )}
        </section>
        {narrow && selected && (
          <button ref={back} className="o-btn o-btn--secondary o-docs__back" type="button" onClick={returnToFiles}>
            {label(k('backToFiles'))}
          </button>
        )}
        {selected ? <Inspector
          onReady={revealInspector}
          docId={selected}
          folders={folderList}
          categories={cats}
          onGone={() => go({ doc: null }, true)}
          onMissing={() => {
            go({ doc: null }, true);
            setMissingSelection(true);
          }}
        /> : !library && <InspectorSummary total={total} bytes={rows.reduce((n, r) => n + r.bytes, 0)} />}
      </div>
    </div>
  );
}

function WorkspacePanel(p: {
  compact: boolean;
  folders: readonly Folder[];
  loading: boolean;
  error: unknown;
  retry: () => void;
  ws: Workspace;
  onChoose: (w: Workspace) => void;
  open: ReadonlySet<string>;
  onToggle: (id: string) => void;
  binCount: number;
  attached: Attached[];
  onAttached: (v: Attached) => void;
  usage: { bytesUsed: number; quotaBytes: number } | null;
}) {
  const label = useLabel();
  const tree = folderTree(p.folders, p.open);
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const active = (w: Workspace) => (w.kind === 'folder' ? p.ws.kind === 'folder' && p.ws.id === w.id : p.ws.kind === w.kind);
  return (
    <nav className="o-docs__panel" aria-label={label(k('panel.title'))}>
      {p.compact && (
        <button type="button" className="o-docs__expand" aria-expanded={expanded} aria-controls={panelId}
          aria-label={label(k(expanded ? 'panel.collapse' : 'panel.expand'))}
          onClick={() => setExpanded(!expanded)}>
          <CaretDownIcon />
          {label(k(expanded ? 'panel.less' : 'panel.more'))}
        </button>
      )}
      <div className="o-docs__panel-body" id={panelId}>
        <h2 className="o-docs__panel-header">
          <FolderIcon className="o-docs__panel-icon" />
          {label(k('panel.title'))}
        </h2>
        {p.loading && <Loading rows={4} />}
        {p.error ? <ErrorState error={p.error} onRetry={p.retry} /> : null}
        <ul className="o-docs__tree">
          <li>
            <button type="button" className="o-docs__ws" aria-current={active({ kind: 'all' }) || undefined} onClick={() => p.onChoose({ kind: 'all' })}>
              <CheckIcon className="o-docs__chosen" />
              <span className="o-docs__ws-name">{label(k('panel.all'))}</span>
            </button>
          </li>
          {tree.map(({ folder: f, depth, hasChildren }) => (
            <li key={f.id} style={{ paddingInlineStart: `min(25%, calc(${depth} * var(--mo-s-4)))` }} data-depth={depth}>
              <span className="o-docs__ws-line">
                {hasChildren && (
                  <button type="button" className="o-docs__caret" aria-expanded={p.open.has(f.id)} aria-label={i18n.t('panel.toggle', { ns: 'documents', name: folderLabel(f) })} onClick={() => p.onToggle(f.id)}>
                    <ChevronIcon className={p.open.has(f.id) ? 'o-docs__caret-open' : undefined} />
                  </button>
                )}
                <button type="button" className="o-docs__ws" data-level={f.level} aria-current={active({ kind: 'folder', id: f.id }) || undefined} onClick={() => p.onChoose({ kind: 'folder', id: f.id })}>
                  <CheckIcon className="o-docs__chosen" />
                  {!showStubs() && <FolderIcon className="o-docs__folder" />}
                  <span className="o-docs__ws-name">{folderLabel(f)}</span>
                  {f.level === 'read' && <LockIcon className="o-docs__ws-ro" />}
                  {f.documentCount > 0 && <span className="o-docs__count">{f.documentCount}</span>}
                </button>
              </span>
            </li>
          ))}
          <li>
            <button type="button" className="o-docs__ws o-docs__ws--trash" aria-current={active({ kind: 'trash' }) || undefined} onClick={() => p.onChoose({ kind: 'trash' })}>
              <TrashIcon className="o-docs__ws-icon" />
              <CheckIcon className="o-docs__chosen" />
              <span className="o-docs__ws-name">{label(k('panel.trash'))}</span>
              {p.binCount > 0 && <span className="o-docs__count">{p.binCount}</span>}
            </button>
          </li>
        </ul>
        <h2 className="o-docs__panel-header">{label(k('panel.attached'))}</h2>
        <ul className="o-docs__checks">
          {(['unlinked', 'linked'] as const).map((v) => (
            <li key={v}>
              <label className="o-docs__check">
                <input type="checkbox" className="o-check" checked={p.attached.includes(v)} onChange={() => p.onAttached(v)} />
                {label(k(`panel.${v}`))}
              </label>
            </li>
          ))}
        </ul>
        {p.usage && <StorageMeter usage={p.usage} />}
      </div>
    </nav>
  );
}

/** M-DO-30: used / quota from drive.usage (the server's figures). */
export function StorageMeter({ usage }: { usage: { bytesUsed: number; quotaBytes: number } }) {
  const label = useLabel();
  const pct = usagePercent(usage);
  return (
    <div className="o-docs__meter" data-tone={usageTone(usage)}>
      <span className="o-docs__meter-label">{label(k('meter.title'))}</span>
      <span className="o-docs__meter-bar" role="meter" aria-label={label(k('meter.title'))} aria-valuemin={0} aria-valuemax={usage.quotaBytes} aria-valuenow={usage.bytesUsed} aria-valuetext={i18n.t('meter.value', { ns: 'documents', used: formatBytes(usage.bytesUsed), quota: formatBytes(usage.quotaBytes) })}>
        <span className="o-docs__meter-fill" style={{ inlineSize: `${pct}%` }} />
      </span>
      <span className="o-docs__meter-value" data-testid="drive-usage">
        {i18n.t('meter.value', { ns: 'documents', used: formatBytes(usage.bytesUsed), quota: formatBytes(usage.quotaBytes) })}
      </span>
    </div>
  );
}

function Cards({ rows, categories, selected, onSelect }: { rows: Row[]; categories: readonly TagCategory[]; selected: string | null; onSelect: (id: string) => void }) {
  const label = useLabel();
  return (
    <ul className="o-docs__cards">
      {rows.map((r) => (
        <li key={r.id} className="o-docs__card-cell">
          <button type="button" className="o-docs__card" aria-pressed={r.id === selected} data-doc={r.id} onClick={() => onSelect(r.id)} onDoubleClick={() => canPreview(r.mime) && openFile(r.fileId)}>
            <span className="o-docs__thumb" data-kind={fileKind(r.mime)}>
              <FileIcon mime={r.mime} className="o-docs__thumb-icon" />
            </span>
            {!showStubs() && <span className="o-docs__file-meta">
              <bdi>{label(KIND_KEYS[fileKind(r.mime)])}</bdi>
              <bdi>{formatBytes(r.bytes)}</bdi>
            </span>}
            <span className="o-docs__card-name"><bdi>{r.name}</bdi></span>
            <span className="o-docs__card-tags">
              {tagLabels(categories, r.tagIds).map((t) => (
                <span key={t.id} className="o-docs__card-tag" title={t.text}>
                  <bdi>{t.name}</bdi>
                </span>
              ))}
            </span>
            <span className="o-docs__card-foot">
              {!showStubs() && !r.expiryState && !isCancelledLink(r) && (
                <span className="o-docs__created">
                  <span className="o-docs__sr">{label(k('columns.created'))}</span>
                  <time dir="ltr" dateTime={r.createdAt}>{formatDateValue(r.createdAt).split(' ')[0]}</time>
                </span>
              )}
              {r.locked && <LockIcon className="o-docs__card-lock" />}
              {isCancelledLink(r) && (
                <span className="o-docs__badge o-docs__badge--cancelled" data-state="cancelled">
                  {label(k('inspector.cancelled'))}
                </span>
              )}
              {r.expiryState && (
                <span className="o-docs__expiry-dot" data-state={r.expiryState} title={label(k(`expiry.${r.expiryState}`))}>
                  {label(k(`expiry.${r.expiryState}`))}
                </span>
              )}
              <span className="o-avatar o-docs__card-avatar" title={r.ownerName ?? undefined} aria-hidden="true">
                {(r.ownerName ?? '?').trim().charAt(0).toUpperCase()}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

const KIND_KEYS = { pdf: k('kind.pdf'), image: k('kind.image'), word: k('kind.word'), excel: k('kind.excel'), text: k('kind.text') };

function DocsTable({ rows, categories, selected, state, onSort, onSelect }: { rows: Row[]; categories: readonly TagCategory[]; selected: string | null; state: ViewState; onSort: (f: string) => void; onSelect: (id: string) => void }) {
  const label = useLabel();
  const all: ColumnDef<Row>[] = [
    { id: 'name', labelKey: k('columns.document'), widget: 'text', value: (r) => r.name, sort: 'name', grow: true },
    { id: 'tags', labelKey: k('columns.tags'), widget: 'text', value: (r) => tagLabels(categories, r.tagIds).map((t) => t.name).join(', ') || null, width: 150 },
    { id: 'contact', labelKey: k('columns.contact'), widget: 'text', value: () => null, stub: true, width: 72 },
    { id: 'owner', labelKey: k('columns.owner'), widget: 'avatar', value: (r) => r.ownerName, width: 94 },
    { id: 'type', labelKey: k('columns.type'), widget: 'text', value: (r) => label(KIND_KEYS[fileKind(r.mime)]), width: 52 },
    { id: 'created', labelKey: k('columns.created'), widget: 'date', value: (r) => r.createdAt, sort: 'created', width: 150, phoneLabel: true },
  ];
  const columns = all.filter((c) => !c.stub || showStubs());
  return (
    <ListTable
      phoneCards
      phoneSortMenu={{ ...(state.sort ?? { field: 'updated', dir: 'desc' as const }), columns }}
      columns={columns}
      optional={[]}
      shownOptional={new Set()}
      onToggleOptional={() => undefined}
      rows={rows}
      rowId={(r) => r.id}
      groups={null}
      GroupRows={null}
      totals={null}
      expanded={new Set()}
      onToggleGroup={() => undefined}
      sort={state.sort ?? { field: 'updated', dir: 'desc' }}
      onSort={onSort}
      selected={new Set(selected ? [selected] : [])}
      onSelect={onSelect}
      onSelectPage={() => undefined}
      onOpen={onSelect}
    />
  );
}
