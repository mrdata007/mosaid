// Projets › Analyse des tâches (PR-40) and Configuration › Étiquettes (PR-50). The analysis draws the server's
// counts (tasks.aggregate per state, tasks.list groups per project): nothing is counted here; a bar's length is the
// count over the largest one, for the eye only. Tags: every member reads, projects.manage writes (project_tags.save;
// the same name in any case -> 409 code_taken, said in plain words). Types / Plans d'activité and Paramètres are
// stubs of the replica build (catalogue PR-51 / PR-52 / PR-90).
import { projectTagsList, projectTagsSave, tasksAggregate, tasksList } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel, NewLabel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { grants } from '../permissions';
import '../../views/bureau/bureau.css';
import { stateKey, TASK_STATES } from './logic';
import { pk, Refusal, Row } from './ui';

function Bars({ rows }: { rows: { key: string; label: string; count: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <ul className="o-pj-bars">
      {rows.map((r) => (
        <li key={r.key} className="o-pj-bars__row">
          <span className="o-pj-bars__label">{r.label}</span>
          <span className="o-pj-bars__track">
            <span className="o-pj-bars__bar" style={{ inlineSize: `${(r.count / max) * 100}%` }} />
          </span>
          <span className="o-pj-bars__count">{r.count}</span>
        </li>
      ))}
    </ul>
  );
}

/** PR-40: tasks per project (bar, as the reference's default) and per state. */
export function AnalysePage() {
  const a = useAction();
  const label = useLabel();
  const agg = useOp(tasksAggregate, { projectId: null });
  const perProject = useOp(tasksList, { filters: [], groupBy: 'project', groupKey: null, search: null, sort: { field: 'position', dir: 'asc' }, offset: 0, limit: 1, projectId: null, parentTaskId: null });
  let body;
  if (agg.isPending || perProject.isPending) body = <Loading rows={4} />;
  else if (agg.isError || perProject.isError) body = <ErrorState error={agg.error ?? perProject.error} onRetry={() => (void agg.refetch(), void perProject.refetch())} />;
  else if (perProject.data.groups.length === 0) body = <Empty help={label(pk('analyse.empty'))} />;
  else
    body = (
      <div className="o-pj-analyse">
        <section aria-label={label(pk('analyse.byProject'))}>
          <h2 className="o-pj-sub">{label(pk('analyse.byProject'))}</h2>
          <Bars rows={perProject.data.groups.map((g) => ({ key: g.key ?? '', label: g.label ?? '', count: g.count }))} />
        </section>
        <section aria-label={label(pk('analyse.byState'))}>
          <h2 className="o-pj-sub">{label(pk('analyse.byState'))}</h2>
          <Bars rows={TASK_STATES.map((s) => ({ key: s, label: label(stateKey(s)), count: agg.data.byState.find((x) => x.state === s)?.count ?? 0 }))} />
        </section>
      </div>
    );
  return (
    <div className="o-view o-pj-page" data-bureau="list" data-std="">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content">{body}</div>
    </div>
  );
}

function TagDialog({ tag, onClose }: { tag: { id: string; name: string; color: number } | null; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [name, setName] = useState(tag?.name ?? '');
  const [color, setColor] = useState(tag?.color ?? 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await client.callOp(projectTagsSave, { id: tag?.id ?? null, name: name.trim(), color });
      await queryClient.invalidateQueries({ queryKey: [projectTagsList.name] });
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={label(tag ? pk('tags.edit') : pk('tags.new'))}
      onClose={onClose}
      buttons={[
        { label: label('views:form.save'), primary: true, onClick: () => void save(), disabled: busy || !name.trim() },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={pk('tags.name')}>{(id) => <input id={id} className="o-field__input" value={name} onChange={(e) => setName(e.target.value)} />}</Row>
      <Row labelKey={pk('tags.color')}>
        {(id) => (
          <select id={id} className="o-field__input" value={color} onChange={(e) => setColor(Number(e.target.value))}>
            {Array.from({ length: 12 }, (_, i) => (
              <option key={i} value={i}>
                {label(pk(`colors.${i}`))}
              </option>
            ))}
          </select>
        )}
      </Row>
      <Refusal error={error} />
    </Dialog>
  );
}

/** PR-50 Étiquettes: Nom · Couleur; the reference's empty-state words when there is none. */
export function TagsPage() {
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const canWrite = grants(granted, ['projects.manage']);
  const q = useOp(projectTagsList, {});
  const [editing, setEditing] = useState<{ id: string; name: string; color: number } | null | 'new'>(null);
  let body;
  if (q.isPending) body = <Loading rows={3} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty title={label(pk('tags.emptyTitle'))} help={label(pk('tags.emptyHelp'))} action={canWrite ? { label: label('views:new'), onClick: () => setEditing('new') } : undefined} />;
  else
    body = (
      <table className="o-list o-pj-tags">
        <thead>
          <tr>
            <th>{label(pk('tags.name'))}</th>
            <th>{label(pk('tags.color'))}</th>
          </tr>
        </thead>
        <tbody>
          {q.data.map((t) => (
            <tr key={t.id} className="o-list__row" onClick={canWrite ? () => setEditing(t) : undefined}>
              <td>
                {canWrite ? (
                  <button type="button" className="o-link" onClick={(e) => { e.stopPropagation(); setEditing(t); }}>
                    {t.name}
                  </button>
                ) : (
                  t.name
                )}
              </td>
              <td>
                <span className="o-pj-swatch" data-color={t.color} aria-hidden="true" /> {label(pk(`colors.${t.color}`))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  return (
    <div className="o-view o-pj-page" data-bureau="list" data-std="">
      <ControlPanel
        start={<Breadcrumbs crumbs={a.crumbs} />}
        create={canWrite && (
              <button type="button" className="o-btn o-btn--primary" onClick={() => setEditing('new')}>
                <NewLabel>{label('views:new')}</NewLabel>
              </button>
        )}
      />
      <div className="o-content">{body}</div>
      {editing && <TagDialog tag={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
