// CRM › Configuration: Étapes (rename, fold, "Étape gagnée", order by up / down = crm_stages.reorder with every stage
// once), Étiquettes (CR-31: name, colour) and Motifs de la perte (CR-32: name, active, how many cards use it). Every
// member with crm.view reads; stages and reasons need crm.configure, tags crm.manage (the actions need them). Same name in any case -> 409 code_taken, said
// in plain words. Mes devis / Clients open the Ventes screens.
import { crmLostReasonsList, crmLostReasonsSave, crmStagesList, crmStagesReorder, crmStagesSave, crmTagsList, crmTagsSave } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Navigate } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { grants } from '../permissions';
import { stageLabel, ck } from './logic';
import { Refusal, Row } from './ui';

/** Mes devis: the Ventes quotes, mine first (the Ventes filter "Mes devis"). */
export function MesDevisRedirect() {
  return <Navigate to="/a/ventes/devis?f=mine" state={{ viaCrm: true }} replace />;
}
/** Clients: the Ventes customers. */
export function ClientsRedirect() {
  return <Navigate to="/a/ventes/clients" state={{ viaCrm: true }} replace />;
}

/** A save in a dialog: busy guard, refusal kept, the list read again, closed after a success. */
function useSave(listName: string, onClose: () => void) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = async (write: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await write();
      await queryClient.invalidateQueries({ queryKey: [listName] });
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function ConfigPage({ onNew, children }: { onNew: (() => void) | null; children: ReactNode }) {
  const a = useAction();
  const label = useLabel();
  return (
    <div className="o-view o-crm-page">
      <ControlPanel
        start={
          <>
            {onNew && (
              <button type="button" className="o-btn o-btn--primary" onClick={onNew}>
                {label('views:new')}
              </button>
            )}
            <Breadcrumbs crumbs={a.crumbs} />
          </>
        }
      />
      <div className="o-content">{children}</div>
    </div>
  );
}

// ---- Étapes ----------------------------------------------------------------------------------------------

type Stage = { id: string; name: string; folded: boolean; isWon: boolean };

export function StageDialog({ stage, onClose }: { stage: Stage | null; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useSave(crmStagesList.name, onClose);
  const [name, setName] = useState(stage?.name ?? '');
  const [folded, setFolded] = useState(stage?.folded ?? false);
  const [isWon, setIsWon] = useState(stage?.isWon ?? false);
  const save = () => name.trim() && void w.run(() => client.callOp(crmStagesSave, { id: stage?.id ?? null, name: name.trim(), folded, isWon }));
  return (
    <Dialog
      title={label(ck(stage ? 'stages.edit' : 'stages.new'))}
      onClose={onClose}
      buttons={[
        { label: label('views:form.save'), primary: true, onClick: save, disabled: w.busy || !name.trim() },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={ck('stages.name')}>{(id) => <input id={id} className="o-field__input" value={name} onChange={(e) => setName(e.target.value)} />}</Row>
      <Row labelKey={ck('stages.folded')}>{(id) => <input id={id} type="checkbox" className="o-check" checked={folded} onChange={(e) => setFolded(e.target.checked)} />}</Row>
      <Row labelKey={ck('stages.isWon')}>{(id) => <input id={id} type="checkbox" className="o-check" checked={isWon} onChange={(e) => setIsWon(e.target.checked)} />}</Row>
      <p className="o-crm-muted">{label(ck('stages.isWonHelp'))}</p>
      <Refusal error={w.error} />
    </Dialog>
  );
}

export function StagesPage() {
  const label = useLabel();
  const granted = usePermissions();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const canWrite = grants(granted, ['crm.configure']);
  const q = useOp(crmStagesList, {});
  const [editing, setEditing] = useState<Stage | 'new' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const shift = async (i: number, by: -1 | 1) => {
    const ids = (q.data ?? []).map((s) => s.id);
    const j = i + by;
    if (busy || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    setBusy(true);
    setError(null);
    try {
      await client.callOp(crmStagesReorder, { stageIds: ids });
    } catch (e) {
      setError(e);
    } finally {
      await queryClient.invalidateQueries({ queryKey: [crmStagesList.name] });
      setBusy(false);
    }
  };
  let body;
  if (q.isPending) body = <Loading rows={3} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty title={label(ck('stages.emptyTitle'))} help={label(ck('stages.emptyHelp'))} />;
  else
    body = (
      <table data-mobile-rows="stages" className="o-list o-crm-table">
        <thead>
          <tr>
            {canWrite && <th aria-hidden="true" />}
            <th>{label(ck('stages.name'))}</th>
            <th>{label(ck('stages.folded'))}</th>
            <th>{label(ck('stages.isWon'))}</th>
          </tr>
        </thead>
        <tbody>
          {q.data.map((s, i) => (
            <tr key={s.id} className="o-list__row">
              {canWrite && (
                <td data-rank="2" className="o-crm-table__move">
                  <button type="button" className="o-crm-iconbtn" aria-label={i18n.t('stages.up', { ns: 'crm', name: stageLabel(s.name) })} disabled={busy || i === 0} onClick={() => void shift(i, -1)}>
                    {label(ck('stages.upGlyph'))}
                  </button>
                  <button type="button" className="o-crm-iconbtn" aria-label={i18n.t('stages.down', { ns: 'crm', name: stageLabel(s.name) })} disabled={busy || i === q.data.length - 1} onClick={() => void shift(i, 1)}>
                    {label(ck('stages.downGlyph'))}
                  </button>
                </td>
              )}
              <td data-rank="1" data-caption={label(ck('stages.name'))} onClick={canWrite ? () => setEditing(s) : undefined}>
                {canWrite ? (
                  <button type="button" className="o-link" onClick={(e) => { e.stopPropagation(); setEditing(s); }}>
                    {stageLabel(s.name)}
                  </button>
                ) : (
                  stageLabel(s.name)
                )}
              </td>
              <td data-rank="3" data-caption={label(ck('stages.folded'))}>{s.folded ? label(ck('stages.yes')) : null}</td>
              <td data-rank="4" data-caption={label(ck('stages.isWon'))}>{s.isWon ? label(ck('stages.yes')) : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  return (
    <ConfigPage onNew={canWrite ? () => setEditing('new') : null}>
      <Refusal error={error} />
      {body}
      {editing && <StageDialog stage={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </ConfigPage>
  );
}

// ---- Étiquettes (CR-31) ------------------------------------------------------------------------------------

type Tag = { id: string; name: string; color: number };

function TagDialog({ tag, onClose }: { tag: Tag | null; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useSave(crmTagsList.name, onClose);
  const [name, setName] = useState(tag?.name ?? '');
  const [color, setColor] = useState(tag?.color ?? 0);
  const save = () => name.trim() && void w.run(() => client.callOp(crmTagsSave, { id: tag?.id ?? null, name: name.trim(), color }));
  return (
    <Dialog
      title={label(ck(tag ? 'tags.edit' : 'tags.new'))}
      onClose={onClose}
      buttons={[
        { label: label('views:form.save'), primary: true, onClick: save, disabled: w.busy || !name.trim() },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={ck('tags.name')}>{(id) => <input id={id} className="o-field__input" value={name} onChange={(e) => setName(e.target.value)} />}</Row>
      <Row labelKey={ck('tags.color')}>
        {(id) => (
          <select id={id} className="o-field__input" value={color} onChange={(e) => setColor(Number(e.target.value))}>
            {Array.from({ length: 12 }, (_, i) => (
              <option key={i} value={i}>
                {label(ck(`colors.${i}`))}
              </option>
            ))}
          </select>
        )}
      </Row>
      <Refusal error={w.error} />
    </Dialog>
  );
}

export function TagsPage() {
  const label = useLabel();
  const granted = usePermissions();
  const canWrite = grants(granted, ['crm.manage']);
  const q = useOp(crmTagsList, {});
  const [editing, setEditing] = useState<Tag | 'new' | null>(null);
  let body;
  if (q.isPending) body = <Loading rows={3} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty title={label(ck('tags.emptyTitle'))} help={label(ck('tags.emptyHelp'))} />;
  else
    body = (
      <table className="o-list o-crm-table">
        <thead>
          <tr>
            <th>{label(ck('tags.name'))}</th>
            <th>{label(ck('tags.color'))}</th>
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
                <span className="o-crm-tag" data-color={t.color}>
                  {label(ck(`colors.${t.color}`))}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  return (
    <ConfigPage onNew={canWrite ? () => setEditing('new') : null}>
      {body}
      {editing && <TagDialog tag={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </ConfigPage>
  );
}

// ---- Motifs de la perte (CR-32) ----------------------------------------------------------------------------

type Reason = { id: string; name: string; active: boolean };

function ReasonDialog({ reason, onClose }: { reason: Reason | null; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useSave(crmLostReasonsList.name, onClose);
  const [name, setName] = useState(reason?.name ?? '');
  const [active, setActive] = useState(reason?.active ?? true);
  const save = () => name.trim() && void w.run(() => client.callOp(crmLostReasonsSave, { id: reason?.id ?? null, name: name.trim(), active }));
  return (
    <Dialog
      title={label(ck(reason ? 'reasons.edit' : 'reasons.new'))}
      onClose={onClose}
      buttons={[
        { label: label('views:form.save'), primary: true, onClick: save, disabled: w.busy || !name.trim() },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={ck('reasons.name')}>{(id) => <input id={id} className="o-field__input" value={name} onChange={(e) => setName(e.target.value)} />}</Row>
      <Row labelKey={ck('reasons.active')}>{(id) => <input id={id} type="checkbox" className="o-check" checked={active} onChange={(e) => setActive(e.target.checked)} />}</Row>
      <Refusal error={w.error} />
    </Dialog>
  );
}

export function ReasonsPage() {
  const label = useLabel();
  const granted = usePermissions();
  const canWrite = grants(granted, ['crm.configure']);
  const q = useOp(crmLostReasonsList, {});
  const [editing, setEditing] = useState<Reason | 'new' | null>(null);
  let body;
  if (q.isPending) body = <Loading rows={3} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty title={label(ck('reasons.emptyTitle'))} help={label(ck('reasons.emptyHelp'))} />;
  else
    body = (
      <table data-mobile-rows="reasons" className="o-list o-crm-table">
        <thead>
          <tr>
            <th>{label(ck('reasons.name'))}</th>
            <th>{label(ck('reasons.active'))}</th>
            <th className="o-crm-num">{label(ck('reasons.useCount'))}</th>
          </tr>
        </thead>
        <tbody>
          {q.data.map((r) => (
            <tr key={r.id} className="o-list__row" data-inactive={!r.active || undefined} onClick={canWrite ? () => setEditing(r) : undefined}>
              <td data-rank="1" data-caption={label(ck('reasons.name'))}>
                {canWrite ? (
                  <button type="button" className="o-link" onClick={(e) => { e.stopPropagation(); setEditing(r); }}>
                    {r.name}
                  </button>
                ) : (
                  r.name
                )}
              </td>
              <td data-rank="2" data-caption={label(ck('reasons.active'))}>{label(ck(r.active ? 'reasons.yes' : 'reasons.no'))}</td>
              <td data-rank="3" data-caption={label(ck('reasons.useCount'))} className="o-crm-num">{r.useCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  return (
    <ConfigPage onNew={canWrite ? () => setEditing('new') : null}>
      {body}
      {editing && <ReasonDialog reason={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </ConfigPage>
  );
}
