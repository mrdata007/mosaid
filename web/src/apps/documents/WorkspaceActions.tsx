import { driveActionsList, driveActionsSave, driveFoldersList, driveTagsList, type OpOutput } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { usePlan } from '../../plan/context';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { ControlPanel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { ErrorState, Loading } from '../../views/states/states';
import { withEvent } from './events';
import { folderLabel } from './folder-label';
import { Refusal, useDriveWrite } from './Inspector';
import { categoriesFor, folderPath, tagLabels, writableFolders, type Folder, type TagCategory } from './logic';

type Action = OpOutput<typeof driveActionsList>[number];
type Draft = Omit<Action, 'id'> & { id: string | null };

export function WorkspaceActionsPage() {
  const { t } = useTranslation('documents');
  const { crumbs } = useAction();
  const [params, setParams] = useSearchParams();
  const list = useOp(driveFoldersList, { includeArchived: false });
  const categories = useOp(driveTagsList, {});
  const folders = writableFolders(list.data ?? []);
  const folder = folders.find(f => f.id === params.get('ws'));
  return (
    <div className="o-list-view" data-bureau="list" data-std="" data-list="documents.actions">
      <ControlPanel start={<Breadcrumbs crumbs={crumbs} />} middle={null} end={null} />
      <div className="o-content">
        {list.error || categories.error ? (
          <ErrorState error={list.error ?? categories.error} onRetry={() => { void list.refetch(); void categories.refetch(); }} hideForbiddenRetry />
        ) : list.isPending || categories.isPending ? <Loading /> : (
          <section className="o-docs-workflow">
            <h2>{t('workflow.title')}</h2>
            <label className="o-dialog__field">
              {t('workflow.select')}
              <select className="o-field__input" value={folder?.id ?? ''} onChange={e => setParams({ ws: e.target.value })}>
                <option value="" disabled>{t('workflow.select')}</option>
                {folders.map(f => <option key={f.id} value={f.id}>{folderPath(list.data, f.id, folderLabel)}</option>)}
              </select>
            </label>
            {folder ? <>
              <Link to={`/a/documents/espaces/${folder.id}`}>{t('workflow.back')}</Link>
              <Actions key={folder.id} folderId={folder.id} folders={folders} categories={categories.data} />
            </> : <Link to="/a/documents/espaces">{t('menu.espaces')}</Link>}
          </section>
        )}
      </div>
    </div>
  );
}

function Actions({ folderId, folders, categories }: {
  folderId: string; folders: Folder[]; categories: TagCategory[];
}) {
  const { t } = useTranslation('documents');
  const locked = usePlan()?.access === 'read_only';
  const client = useApiClient();
  const rules = useOp(driveActionsList, { folderId, config: true }, { retry: false });
  const write = useDriveWrite();
  const [draft, edit] = useState<Draft | null>(null);
  const start = (a: Draft | null) => {
    write.clear();
    edit(a);
  };
  const close = () => start(null);
  const save = async (a: Draft) => {
    const content = { ...a, label: a.label.trim() };
    const key = `drive.action.save.${JSON.stringify(content)}`;
    const ok = await write.run(() => withEvent(key, clientEventId =>
      client.callOp(driveActionsSave, { ...content, clientEventId })));
    if (ok) close();
  };
  if (rules.isPending) return <Loading />;
  if (rules.error) return <ErrorState error={rules.error} onRetry={() => void rules.refetch()} hideForbiddenRetry />;
  const targets = folders.filter(f => f.id !== folderId);
  const tags = categoriesFor(categories, draft?.destinationId ?? folderId)
    .flatMap(c => c.tags.map(tag => ({ id: tag.id, name: `${c.name} › ${tag.name}` })));
  const valid = draft && draft.label.trim() && (draft.destinationId || draft.tagId)
    && (!draft.destinationId || targets.some(f => f.id === draft.destinationId))
    && (!draft.tagId || tags.some(tag => tag.id === draft.tagId));
  return (
    <>
      <p>{t('workflow.help')}</p>
      {!locked && <button type="button" className="o-btn o-btn--primary" disabled={write.busy}
        onClick={() => start({ folderId, label: '', destinationId: null, tagId: null, enabled: true, revision: 0, id: null })}>
        {t('workflow.add')}
      </button>}
      {!draft && <Refusal refusal={write.refusal} />}
      {rules.data.length === 0 && <p>{t('workflow.empty')}</p>}
      {rules.data.map(a => (
        <section key={a.id} aria-label={a.label} className="o-docs-workflow-row">
          <div>
            <strong><bdi>{a.label}</bdi></strong>
            <span className="o-badge" data-tone={a.enabled ? 'success' : 'neutral'}>{t(a.enabled ? 'workflow.active' : 'workflow.disabled')}</span>
            {a.destinationId && <p>{t('workflow.destination')} <bdi>{folderPath(folders, a.destinationId, folderLabel) || t('workflow.unavailable')}</bdi></p>}
            {a.tagId && <p>{t('workflow.tag')} <bdi>{tagLabels(categories, [a.tagId])[0]?.text ?? t('workflow.unavailable')}</bdi></p>}
          </div>
          {!locked && <>
            <button type="button" className="o-btn o-btn--secondary" disabled={write.busy} onClick={() => start(a)}>{t('workflow.edit')}</button>
            <button type="button" className="o-btn o-btn--secondary" disabled={write.busy} onClick={() => void save({ ...a, enabled: !a.enabled })}>
              {t(a.enabled ? 'workflow.disable' : 'workflow.enable')}
            </button>
          </>}
        </section>
      ))}
      {draft && <Dialog title={t(draft.id ? 'workflow.edit' : 'workflow.add')} onClose={close} busy={write.busy}
        buttons={[
          { label: t('workflow.save'), primary: true, disabled: !valid, onClick: () => void save(draft) },
          { label: t('workflow.cancel'), onClick: close },
        ]}>
        <label className="o-dialog__field">
          {t('workflow.name')}
          <input className="o-field__input" value={draft.label} maxLength={80} disabled={write.busy}
            onChange={e => edit({ ...draft, label: e.target.value })} />
        </label>
        <label className="o-dialog__field">
          {t('workflow.destination')}
          <select className="o-field__input" value={draft.destinationId ?? ''} disabled={write.busy}
            onChange={e => edit({ ...draft, destinationId: e.target.value || null, tagId: null })}>
            <option value="">{t('workflow.stay')}</option>
            {targets.map(f => <option key={f.id} value={f.id}>{folderPath(folders, f.id, folderLabel)}</option>)}
          </select>
        </label>
        <label className="o-dialog__field">
          {t('workflow.tag')}
          <select className="o-field__input" value={draft.tagId ?? ''} disabled={write.busy}
            onChange={e => edit({ ...draft, tagId: e.target.value || null })}>
            <option value="">{t('workflow.noTag')}</option>
            {tags.map(tag => <option key={tag.id} value={tag.id}>{tag.name}</option>)}
          </select>
        </label>
        {!valid && <p>{t('workflow.required')}</p>}
        <Refusal refusal={write.refusal} />
      </Dialog>}
    </>
  );
}
