// The board of one project by stage (catalogue projet.md PR-T04 … PR-T08, Odoo 20 trial = behaviour only; Verdict
// PJ1 W8a). Columns = task_stages.list, each column its own tasks.list (groupKey = the stage). A drag sends
// tasks.set_stage { taskId, stageId, afterTaskId } and then reads again the column(s) it touched: positions are the
// server's, never computed here; a refusal puts the card back and says why (rule 1). Quick create (PR-T06) at the
// top of a column (tasks.create, one event per box), "+ Étape" after the last column (task_stages.save), the stage
// dialog with "Étape de clôture" (it acts on cards moved from now on: ruling 2, rule 4). Read-only without
// tasks.manage or when the project is closed / cancelled. G12: the column IS the task's status (one status).
import { projectsGet, taskStagesList, taskStagesSave, tasksCreate, tasksList, tasksSetStage, type OpInput, type OpOutput } from '@erp/contract';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useApiClient, useOp, opKey } from '../../api/query';
import { i18n } from '../../i18n';
import { Breadcrumbs } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { PageTitle } from '../page-title';
import { ControlPanel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { GearIcon, PlusIcon } from '../../views/icons';
import { QuickTitle } from '../../views/kanban/QuickTitle';
import { DragBoard, type BoardColumn, type Move } from '../../views/kanban/DragBoard';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { withProjectEvent } from './events';
import '../../views/bureau/bureau.css';
import { formatMinutes, isFrozen } from './logic';
import { Faces, pk, Refusal, Row, StateDot } from './ui';
import { taskStageLabel } from '../../i18n/seed-label';

type Stage = OpOutput<typeof taskStagesList>[number];
type Card = OpOutput<typeof tasksList>['rows'][number];

/** The tasks.list input of one column (the same key is read again after a drag). */
export function columnInput(projectId: string, stageId: string): OpInput<typeof tasksList> {
  return { filters: [], groupBy: 'stage', groupKey: { value: stageId }, search: null, sort: { field: 'position', dir: 'asc' }, offset: 0, limit: 80, projectId, parentTaskId: null };
}

function TaskCard({ t }: { t: Card }) {
  const label = useLabel();
  return (
    <article className="o-pj-card" aria-label={t.title}>
      <div className="o-pj-card__top">
        <Link className="o-pj-card__title" to={`/a/projet/taches/${t.id}`}>
          <bdi>{t.title}</bdi>
        </Link>
        {t.priority === 1 && <span className="o-pj-card__high">{label(pk('priority.1'))}</span>}
      </div>
      {t.deadline && (
        <span className="o-pj-card__muted" dir="ltr">
          {t.deadline.split('-').reverse().join('/')}
        </span>
      )}
      <div className="o-pj-card__bottom">
        {t.plannedMinutes !== null && (
          <span className="o-pj-chip" dir="ltr">
            {formatMinutes(t.plannedMinutes)}
          </span>
        )}
        {t.subtaskCount > 0 && <span className="o-pj-card__muted">{i18n.t('board.subtasks', { ns: 'projet', count: t.subtaskCount })}</span>}
        <span className="o-pj-card__end">
          <Faces people={t.assignees.map((a) => ({ name: a.name, facePhotoPath: a.facePhotoPath }))} />
          {/* G12: the column says the status; the dot only adds what the column cannot (Annulé) */}
          {t.state === 'cancelled' && <StateDot state={t.state} />}
        </span>
      </div>
    </article>
  );
}

function QuickCreate({ projectId, stageId, onClose }: { projectId: string; stageId: string; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [eventKey, setEventKey] = useState(() => `task.quick:${crypto.randomUUID()}`);
  const add = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await withProjectEvent(eventKey, (clientEventId) => client.callOp(tasksCreate, { clientEventId, projectId, stageId, title: title.trim() }));
      setEventKey(`task.quick:${crypto.randomUUID()}`);
      setTitle('');
      await queryClient.invalidateQueries({ queryKey: opKey(tasksList, columnInput(projectId, stageId)) });
      await queryClient.invalidateQueries({ queryKey: [taskStagesList.name] });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="o-pj-quick"
      aria-label={label(pk('board.quickCreate'))}
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <QuickTitle label={label(pk('fields.title'))} placeholder={label(pk('board.quickPlaceholder'))} value={title} onChange={setTitle} />
      <div className="o-pj-quick__buttons">
        <button type="submit" className="o-btn o-btn--primary" disabled={busy}>
          {label(pk('board.add'))}
        </button>
        <button type="button" className="o-btn o-btn--secondary" onClick={onClose}>
          {label('views:dialog.cancel')}
        </button>
      </div>
      <Refusal error={error} />
    </form>
  );
}

function StageDialog({ projectId, stage, onClose }: { projectId: string; stage: Stage | null; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [name, setName] = useState(stage?.name ?? '');
  const [folded, setFolded] = useState(stage?.folded ?? false);
  const [closed, setClosed] = useState(stage?.isClosed ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await client.callOp(taskStagesSave, { projectId, id: stage?.id ?? null, name: name.trim(), folded, isClosed: closed });
      await queryClient.invalidateQueries({ queryKey: [taskStagesList.name] });
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={label(stage ? pk('stage.edit') : pk('stage.new'))}
      onClose={onClose}
      buttons={[
        { label: label('views:form.save'), primary: true, onClick: () => void save(), disabled: busy || !name.trim() },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={pk('stage.name')}>{(id) => <input id={id} className="o-field__input" value={name} onChange={(e) => setName(e.target.value)} />}</Row>
      <Row labelKey={pk('stage.folded')}>{(id) => <input id={id} type="checkbox" className="o-check" checked={folded} onChange={(e) => setFolded(e.target.checked)} />}</Row>
      <Row labelKey={pk('stage.closed')}>{(id) => <input id={id} type="checkbox" className="o-check" checked={closed} onChange={(e) => setClosed(e.target.checked)} />}</Row>
      <p className="o-pj-dialog__text o-pj-muted">{label(pk('stage.closedNote'))}</p>
      <Refusal error={error} />
    </Dialog>
  );
}

function NewStage({ projectId }: { projectId: string }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<unknown>(null);
  if (!open)
    return (
      <button type="button" className="o-btn o-btn--secondary o-pj-newstage" onClick={() => setOpen(true)}>
        {label(pk('board.newStage'))}
      </button>
    );
  const save = async () => {
    if (!name.trim()) return;
    setError(null);
    try {
      await client.callOp(taskStagesSave, { projectId, id: null, name: name.trim(), folded: false, isClosed: false });
      await queryClient.invalidateQueries({ queryKey: [taskStagesList.name] });
      setName('');
      setOpen(false);
    } catch (e) {
      setError(e);
    }
  };
  return (
    <form
      className="o-pj-newstage-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <input className="o-field__input" autoFocus aria-label={label(pk('stage.name'))} placeholder={label(pk('board.stagePlaceholder'))} value={name} onChange={(e) => setName(e.target.value)} />
      <button type="submit" className="o-btn o-btn--primary" disabled={!name.trim()}>
        {label(pk('board.add'))}
      </button>
      <button type="button" className="o-btn o-btn--secondary" onClick={() => setOpen(false)}>
        {label('views:dialog.cancel')}
      </button>
      <Refusal error={error} />
    </form>
  );
}

export function ProjectBoard() {
  const label = useLabel();
  const [params] = useSearchParams();
  const projectId = params.get('p') ?? '';
  const project = useOp(projectsGet, { projectId: projectId || '00000000-0000-4000-8000-000000000000' }, { enabled: projectId !== '' });
  const stages = useOp(taskStagesList, { projectId }, { enabled: projectId !== '' });
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [quick, setQuick] = useState<string | null>(null);
  const [editing, setEditing] = useState<Stage | null>(null);
  const [refusal, setRefusal] = useState<unknown>(null);
  const columns = useQueries({
    queries: (stages.data ?? []).map((s) => ({ queryKey: opKey(tasksList, columnInput(projectId, s.id)), queryFn: () => client.callOp(tasksList, columnInput(projectId, s.id)) })),
  });

  const crumbs = [{ label: label(pk('menu.projets')), to: '/a/projet/projets' }, { label: project.data?.name ?? '' }];
  const head = (
    <ControlPanel
      start={
        <>
          <Breadcrumbs crumbs={crumbs} />
          {project.data && (
            <Link className="o-btn o-btn--secondary" to={`/a/projet/projets/${project.data.id}`}>
              {label(pk('directory.sheet'))}
            </Link>
          )}
        </>
      }
    />
  );
  let body;
  // no project in the address (or a link to one that is gone): the screen keeps its title and leads to the projects
  const pickOne = (help: string) => (
    <div className="o-content" data-title-only="">
      <PageTitle>{label(pk('board.title'))}</PageTitle>
      <Empty help={help} />
      <p className="o-state">
        <Link to="/a/projet/projets">{label(pk('board.seeProjects'))}</Link>
      </p>
    </div>
  );
  if (!projectId) return pickOne(label(pk('board.pick')));
  if (project.data === null) return pickOne(label(pk('board.noProject')));
  if (project.isPending || stages.isPending) body = <Loading rows={4} />;
  else if (project.isError || stages.isError) body = <ErrorState hideForbiddenRetry error={project.error ?? stages.error} onRetry={() => (void project.refetch(), void stages.refetch())} />;
  else {
    const p = project.data;
    const canWrite = p.canManageTasks && !isFrozen(p.status);
    const failed = columns.find((c) => c.isError);
    const move = async (m: Move): Promise<boolean> => {
      setRefusal(null);
      const reread = async () => {
        await Promise.all(
          [...new Set([m.fromColumn, m.toColumn])].map((sid) => queryClient.invalidateQueries({ queryKey: opKey(tasksList, columnInput(projectId, sid)) })),
        );
        await queryClient.invalidateQueries({ queryKey: [taskStagesList.name] });
      };
      try {
        await client.callOp(tasksSetStage, { taskId: m.itemId, stageId: m.toColumn, afterTaskId: m.afterItemId });
        await reread();
        return true;
      } catch (e) {
        setRefusal(e);
        toast.warning(label(pk('board.moveRefused')));
        await reread();
        return false;
      }
    };
    const cols: BoardColumn<Card>[] = (stages.data ?? []).map((s, i) => ({
      id: s.id,
      folded: s.folded,
      items: (columns[i]?.data?.rows ?? []) as Card[],
      emptyState: columns[i]?.isPending ? <Loading rows={2} /> : columns[i]?.isError ? null : undefined,
      head: (
        <header className="o-pj-col__head">
          <span className="o-pj-col__title">{taskStageLabel(s.name)}</span>
          <span className="o-pj-col__count" data-zero={s.taskCount === 0 || undefined}>
            {s.taskCount}
          </span>
          {canWrite && (
            <>
              <button type="button" className="o-pj-col__btn" aria-label={i18n.t('board.stageSettings', { ns: 'projet', stage: taskStageLabel(s.name) })} title={label(pk('stage.edit'))} onClick={() => setEditing(s)}>
                <GearIcon />
              </button>
              <button type="button" className="o-pj-col__btn" aria-label={i18n.t('board.quickIn', { ns: 'projet', stage: taskStageLabel(s.name) })} title={label(pk('board.quickCreate'))} onClick={() => setQuick(s.id)}>
                <PlusIcon />
              </button>
            </>
          )}
        </header>
      ),
      top: quick === s.id ? <QuickCreate projectId={projectId} stageId={s.id} onClose={() => setQuick(null)} /> : undefined,
    }));
    body = (
      <>
        {isFrozen(p.status) && (
          <p className="o-form-banner" role="status" data-tone="info">
            {label(pk('board.readOnly'))}
          </p>
        )}
        {failed && <ErrorState hideForbiddenRetry error={failed.error} onRetry={() => columns.forEach((c) => void c.refetch())} />}
        <Refusal error={refusal} />
        {cols.length === 0 ? (
          <Empty help={label(pk('board.noStage'))} />
        ) : (
          <>
            <select aria-label={label(pk('jumpStage'))} className="o-field__input o-stage-jump" value=""
              onChange={e => document.getElementById('stage-' + e.target.value)?.scrollIntoView({ inline: 'start', block: 'nearest' })}>
              <option disabled value="">{label(pk('jumpStage'))}</option>
              {stages.data?.map(stage => <option key={stage.id} value={stage.id}>{i18n.t('numberedOption', { ns: 'views', label: taskStageLabel(stage.name), n: stage.taskCount })}</option>)}
            </select>
            <DragBoard columns={cols} idOf={(t) => t.id} card={(t) => <TaskCard t={t} />} columnLabel={(id) => stages.data?.find((s) => s.id === id)?.name ?? ''} canDrag={canWrite} onMove={move} after={canWrite ? <NewStage projectId={projectId} /> : undefined} />
          </>
        )}
        {editing && <StageDialog projectId={projectId} stage={editing} onClose={() => setEditing(null)} />}
      </>
    );
  }
  return (
    <div className="o-pj-board-view" data-bureau="list" data-std="">
      {head}
      <div className="o-content o-pj-board-content">
        {body}
      </div>
    </div>
  );
}
