// Documents › Configuration › Étiquettes (catalogue DO-20: Espace de travail · Catégorie · Étiquettes, one row per
// category). drive_tags.list; a row opens a dialog (category name + workspace, its tags renamed / added) written
// with drive_tags.save_category and drive_tags.save (drive.manage; the server checks it again). Not in the
// database: deleting or archiving a tag or a category (later list of Verdict D1), the tag colour picker.
import { folderLabel } from './folder-label';
import { driveFoldersList, driveTagsList, driveTagsSave, driveTagsSaveCategory } from '@erp/contract';
import { useId, useMemo, useState } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel, NewLabel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { ListTable } from '../../views/list/ListTable';
import type { ColumnDef } from '../../views/list/types';
import { showStubs } from '../../views/replica';
import { Pager } from '../../views/Pager';
import { SearchBar } from '../../views/search/SearchBar';
import type { SearchDef } from '../../views/search/model';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { Refusal, useDriveWrite } from './Inspector';
import { folderPath, type Folder, type TagCategory } from './logic';

const k = (s: string) => `documents:${s}` as LabelKey;
const PAGE = 80;

export const ETIQUETTES_SEARCH: SearchDef = { filters: [], groupBys: [], searchFields: [{ id: 'name', labelKey: k('etiquettes.columns.category') }], defaultFilters: [], maxGroupBys: 1 };

interface TagRow {
  cat: TagCategory;
  workspace: string;
  tags: string;
}

export function tagRows(cats: readonly TagCategory[], folders: readonly Folder[], everywhere: string, search: string): TagRow[] {
  const text = search.trim().toLocaleLowerCase('fr');
  return cats
    .map((c) => ({ cat: c, workspace: c.folderId ? folderPath(folders, c.folderId, folderLabel) : everywhere, tags: c.tags.map((t) => t.name).join(', ') }))
    .filter((r) => !text || `${r.cat.name} ${r.tags}`.toLocaleLowerCase('fr').includes(text));
}

export function EtiquettesPage() {
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const manage = granted.has('drive.manage');
  const cats = useOp(driveTagsList, {});
  const folders = useOp(driveFoldersList, { includeArchived: false });
  const [editing, setEditing] = useState<TagCategory | 'new' | null>(null);
  const search = a.state.search.find((s) => s.field === 'name')?.text ?? '';
  const rows = useMemo(() => tagRows(cats.data ?? [], folders.data ?? [], label(k('etiquettes.everywhere')), search), [cats.data, folders.data, search, label]);
  const page = rows.slice((a.state.page - 1) * PAGE, a.state.page * PAGE);
  const columns: ColumnDef<TagRow>[] = [
    { id: 'workspace', labelKey: k('etiquettes.columns.workspace'), widget: 'text', value: (r) => r.workspace, width: 300 },
    { id: 'category', labelKey: k('etiquettes.columns.category'), widget: 'text', value: (r) => r.cat.name, width: 300 },
    { id: 'tags', labelKey: k('etiquettes.columns.tags'), widget: 'text', value: (r) => r.tags || null, grow: true },
  ];
  const error = cats.error ?? folders.error;
  return (
    <div className="o-list-view" data-bureau={showStubs() ? undefined : 'list'} data-std="" data-list="documents.etiquettes">
      <ControlPanel
        start={<Breadcrumbs crumbs={a.crumbs} />}
        create={manage && (
              <button type="button" className="o-btn o-btn--primary" onClick={() => setEditing('new')}>
                <NewLabel>{label('views:new' as LabelKey)}</NewLabel>
              </button>
            )}
        middle={<SearchBar def={ETIQUETTES_SEARCH} prefsKey="documents.etiquettes" state={a.state} onChange={(s) => a.setState({ ...a.state, ...s, page: 1 })} title={label(a.action.titleKey)} />}
        end={<Pager page={a.state.page} pageSize={PAGE} total={rows.length} onPage={(p) => a.setState({ ...a.state, page: p })} />}
      />
      <div className="o-content">
        {cats.isPending || folders.isPending ? (
          <Loading rows={4} />
        ) : error ? (
          <ErrorState error={error} onRetry={() => (void cats.refetch(), void folders.refetch())} />
        ) : rows.length === 0 ? (
          <Empty title={label(k('etiquettes.empty'))} help={label(k('etiquettes.emptyHelp'))} action={manage ? { label: label('views:new' as LabelKey), onClick: () => setEditing('new') } : undefined} />
        ) : (
          <ListTable
            columns={columns}
            optional={[]}
            shownOptional={new Set()}
            onToggleOptional={() => undefined}
            rows={page}
            rowId={(r) => r.cat.id}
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
            onOpen={(id) => manage && setEditing((cats.data ?? []).find((c) => c.id === id) ?? null)}
            minRows={4}
          />
        )}
      </div>
      {editing && <CategoryDialog cat={editing === 'new' ? null : editing} folders={folders.data ?? []} onClose={() => setEditing(null)} />}
    </div>
  );
}

function CategoryDialog({ cat, folders, onClose }: { cat: TagCategory | null; folders: readonly Folder[]; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useDriveWrite();
  const [name, setName] = useState(cat?.name ?? '');
  const [folderId, setFolderId] = useState<string | null>(cat?.folderId ?? null);
  const [tags, setTags] = useState(cat?.tags.map((t) => ({ id: t.id as string | null, name: t.name })) ?? []);
  const [added, setAdded] = useState('');
  const nameId = useId();
  const folderSel = useId();
  const addId = useId();

  async function save() {
    const ok = await w.run(async () => {
      let catId = cat?.id ?? null;
      if (!cat || name.trim() !== cat.name || folderId !== cat.folderId) {
        catId = (await client.callOp(driveTagsSaveCategory, { id: catId, name: name.trim(), folderId, position: null })).id;
      }
      for (const t of tags) {
        const old = cat?.tags.find((x) => x.id === t.id);
        if (t.name.trim() && (!old || old.name !== t.name.trim())) await client.callOp(driveTagsSave, { id: t.id, categoryId: catId!, name: t.name.trim(), color: null, position: null });
      }
      if (added.trim()) await client.callOp(driveTagsSave, { id: null, categoryId: catId!, name: added.trim(), color: null, position: null });
    });
    if (ok) onClose();
  }

  return (
    <Dialog
      title={label(k(cat ? 'etiquettes.editTitle' : 'etiquettes.newTitle'))}
      onClose={onClose}
      buttons={[
        { label: label(k('etiquettes.save')), primary: true, disabled: w.busy || !name.trim(), onClick: () => void save() },
        { label: label(k('bin.cancel')), onClick: onClose },
      ]}
    >
      <div className="o-docs__dialog">
        <div className="o-field">
          <label className="o-field__label" htmlFor={nameId}>
            {label(k('etiquettes.columns.category'))}
          </label>
          <div className="o-field__value">
            <input id={nameId} className="o-field__input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </div>
        </div>
        <div className="o-field">
          <label className="o-field__label" htmlFor={folderSel}>
            {label(k('etiquettes.columns.workspace'))}
          </label>
          <div className="o-field__value">
            <select id={folderSel} className="o-field__input" value={folderId ?? ''} onChange={(e) => setFolderId(e.target.value || null)}>
              <option value="">{label(k('etiquettes.everywhere'))}</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {folderPath(folders, f.id, folderLabel)}
                </option>
              ))}
            </select>
          </div>
        </div>
        <fieldset className="o-docs__fieldset">
          <legend className="o-field__label">{label(k('etiquettes.columns.tags'))}</legend>
          {tags.map((t, i) => (
            <input key={t.id ?? i} className="o-field__input" aria-label={label(k('etiquettes.tagName'))} value={t.name} maxLength={60} onChange={(e) => setTags(tags.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
          ))}
          <label className="o-docs__sr" htmlFor={addId}>
            {label(k('etiquettes.addTag'))}
          </label>
          <input id={addId} className="o-field__input" placeholder={label(k('etiquettes.addTag'))} value={added} maxLength={60} onChange={(e) => setAdded(e.target.value)} />
        </fieldset>
        <Refusal refusal={w.refusal} />
      </div>
    </Dialog>
  );
}
