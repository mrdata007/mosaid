// CRM › Configuration: Étapes (rename, fold, "Étape gagnée", order by up / down = crm_stages.reorder with every stage
// once), Étiquettes (CR-31: name, colour) and Motifs de la perte (CR-32: name, active, how many cards use it). Every
// member with crm.view reads; stages and reasons need crm.configure, tags crm.manage (the actions need them). Same name in any case -> 409 code_taken, said
// in plain words. Mes devis / Clients open the Ventes screens.
import { crmLostReasonsList, crmLostReasonsSave, crmStagesList, crmStagesReorder, crmStagesSave, crmTagsList, crmTagsSave } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel, NewLabel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { normalizeDigits } from '../../views/form/parse';
import { ArrowRightIcon, CheckIcon, PencilIcon, PlusIcon } from '../../views/icons';
import { Empty, ErrorState, Loading, errorKey } from '../../views/states/states';
import { grants } from '../permissions';
import { grantsAction } from '../registry';
import { CRM } from './app';
import { stageLabel, ck } from './logic';
import { Refusal, Row } from './ui';
import { InfoHint } from '../../views/info/InfoHint';
import './config.css';
import { lostReasonLabel } from '../../i18n/seed-label';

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

type ConfigKind = 'stages' | 'tags' | 'reasons';
/** The settings menu entry of each list (its name labels the "i" holding the list's description). */
const CONFIG_ROUTE: Record<ConfigKind, string> = { stages: 'etapes', tags: 'etiquettes', reasons: 'motifs' };

/** The same permissions and editors as the individual CRM lists. */
export function SettingsPage() {
  const { crumbs } = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const [editing, setEditing] = useState<ConfigKind | null>(null);
  const navigate = useNavigate();
  const close = () => setEditing(null);
  const sections = [
    { route: 'etapes', kind: 'stages' },
    { route: 'etiquettes', kind: 'tags' },
    { route: 'motifs', kind: 'reasons' },
  ] as const;
  return (
    <div className="o-view o-crm-page" data-bureau="crm-settings" data-config="settings">
      <ControlPanel start={<Breadcrumbs crumbs={crumbs} />} />
      <div className="o-content">
        {sections.filter(({ route }) => grantsAction(granted, CRM.actions[route]!)).map(({ route, kind }) => (
          <section key={route} className="o-crm-settings-row" aria-labelledby={`crm-settings-${route}`}>
            <div>
              <div className="o-crm-settings-row__head">
                <h2 id={`crm-settings-${route}`}>
                  <Link className="o-link" to={`/a/crm/${route}`}>{label(ck(`menu.${route}`))}</Link>
                </h2>
                <InfoHint label={label(ck(`menu.${route}`))}>{label(ck(`${kind}.description`))}</InfoHint>
              </div>
            </div>
            <button type="button" className="o-btn" onClick={() => setEditing(kind)}>
              <PlusIcon />{label(ck(`${kind}.new`))}
            </button>
          </section>
        ))}
      </div>
      {editing === 'stages' && <StageDialog stage={null} onClose={close} onSaved={() => navigate('/a/crm/etapes')} />}
      {editing === 'tags' && <TagDialog tag={null} onClose={close} onSaved={() => navigate('/a/crm/etiquettes')} />}
      {editing === 'reasons' && <ReasonDialog reason={null} onClose={close} onSaved={() => navigate('/a/crm/motifs')} />}
    </div>
  );
}

function ConfigError({ kind, error, retry }: { kind: ConfigKind; error: unknown; retry: () => void }) {
  const label = useLabel();
  // Keep the shared explanations for a locked account, a network issue or a missing permission.
  const account = error instanceof ApiFailure && (error.code === 'account_read_only' || error.code === 'account_blocked');
  const message = !account && errorKey(error) === 'errors.generic' ? label(ck(`${kind}.loadFailed`)) : undefined;
  return <ErrorState error={error} message={message} onRetry={retry} hideForbiddenRetry />;
}

function ConfigPage({ kind, count, onNew, children }: {
  kind: ConfigKind;
  count: number | undefined;
  onNew: (() => void) | null;
  children: ReactNode;
}) {
  const a = useAction();
  const label = useLabel();
  const create = onNew && { label: label('views:new'), onClick: onNew };
  return (
    <div className="o-view o-crm-page" data-bureau="crm-settings" data-config={kind}>
      <ControlPanel
        start={
          <>
            <Breadcrumbs crumbs={a.crumbs} />
            {count !== undefined && <span className="o-crm-config-count" dir="ltr">{count}</span>}
            {count !== undefined && count > 0 && <InfoHint label={label(ck(`menu.${CONFIG_ROUTE[kind]}`))}>{label(ck(`${kind}.description`))}</InfoHint>}
          </>
        }
        create={create && count !== undefined && count > 0 && (
          <button type="button" className="o-btn o-btn--primary" onClick={create.onClick}>
            <NewLabel>{create.label}</NewLabel>
          </button>
        )}
      />
      <div className="o-content">
        {count === 0 ? (
          <Empty
            title={label(ck(`${kind}.emptyTitle`))}
            help={label(ck(`${kind}.emptyHelp`))}
            action={create ?? undefined}
          />
        ) : null}
        {children}
      </div>
    </div>
  );
}

function ConfigName({ name, onEdit, children }: { name: string; onEdit?: () => void; children?: ReactNode }) {
  const text = <bdi>{normalizeDigits(name)}</bdi>;
  return (
    <div className="o-crm-config-name">
      {children}
      {onEdit ? (
        <button type="button" className="o-link" onClick={(event) => { event.stopPropagation(); onEdit(); }}>
          {text}
          <PencilIcon />
        </button>
      ) : text}
    </div>
  );
}

// ---- Étapes ----------------------------------------------------------------------------------------------

type Stage = { id: string; name: string; folded: boolean; isWon: boolean };

export function StageDialog({ stage, onClose, onSaved = onClose }: { stage: Stage | null; onClose: () => void; onSaved?: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useSave(crmStagesList.name, onSaved);
  const [name, setName] = useState(stage?.name ?? '');
  const [folded, setFolded] = useState(stage?.folded ?? false);
  const [isWon, setIsWon] = useState(stage?.isWon ?? false);
  const save = () => name.trim() && void w.run(() => client.callOp(crmStagesSave, { id: stage?.id ?? null, name: name.trim(), folded, isWon }));
  return (
    <Dialog
      centered
      compact
      busy={w.busy}
      title={label(ck(stage ? 'stages.edit' : 'stages.new'))}
      onClose={onClose}
      buttons={[
        { label: label('views:form.save'), primary: true, onClick: save, disabled: w.busy || !name.trim() },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={ck('stages.name')}>{(id) => <input id={id} className="o-field__input" required dir="auto" value={name} onChange={(e) => setName(e.target.value)} />}</Row>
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
  else if (q.isError) body = <ConfigError kind="stages" error={q.error} retry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = null;
  else
    body = (
      <table className="o-crm-table" aria-label={label(ck('menu.etapes'))}>
        <thead>
          <tr>
            <th scope="col">{label(ck('stages.name'))}</th>
            <th scope="col">{label(ck('stages.display'))}</th>
            <th scope="col">{label(ck('stages.outcome'))}</th>
            {canWrite && <th scope="col" className="o-crm-config-order">{label(ck('stages.order'))}</th>}
          </tr>
        </thead>
        <tbody>
          {q.data.map((s, i) => {
            const name = normalizeDigits(stageLabel(s.name));
            return (
              <tr key={s.id}>
                <td>
                  <ConfigName name={name} onEdit={canWrite ? () => setEditing(s) : undefined}>
                    <span className="o-crm-config-index" dir="ltr" aria-hidden="true">{i + 1}</span>
                  </ConfigName>
                </td>
                <td>{label(ck(s.folded ? 'stages.folded' : 'stages.expanded'))}</td>
                <td>
                  <span className="o-crm-config-status" data-positive={s.isWon || undefined}>
                    {label(ck(s.isWon ? 'state.won' : 'state.open'))}
                  </span>
                </td>
                {canWrite && (
                  <td className="o-crm-config-order">
                    <div className="o-crm-config-arrows">
                      <button type="button" aria-label={i18n.t('stages.up', { ns: 'crm', name })} disabled={busy || i === 0} onClick={() => void shift(i, -1)}>
                        <ArrowRightIcon />
                      </button>
                      <button type="button" aria-label={i18n.t('stages.down', { ns: 'crm', name })} disabled={busy || i === q.data.length - 1} onClick={() => void shift(i, 1)}>
                        <ArrowRightIcon />
                      </button>
                    </div>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    );
  return (
    <ConfigPage kind="stages" count={q.data?.length} onNew={canWrite ? () => setEditing('new') : null}>
      <Refusal error={error} />
      {body}
      {editing && <StageDialog stage={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </ConfigPage>
  );
}

// ---- Étiquettes (CR-31) ------------------------------------------------------------------------------------

type Tag = { id: string; name: string; color: number };

function TagDialog({ tag, onClose, onSaved = onClose }: { tag: Tag | null; onClose: () => void; onSaved?: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useSave(crmTagsList.name, onSaved);
  const [name, setName] = useState(tag?.name ?? '');
  const [color, setColor] = useState(tag?.color ?? 0);
  const save = () => name.trim() && void w.run(() => client.callOp(crmTagsSave, { id: tag?.id ?? null, name: name.trim(), color }));
  return (
    <Dialog
      centered
      compact
      busy={w.busy}
      title={label(ck(tag ? 'tags.edit' : 'tags.new'))}
      onClose={onClose}
      buttons={[
        { label: label('views:form.save'), primary: true, onClick: save, disabled: w.busy || !name.trim() },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={ck('tags.name')}>{(id) => <input id={id} className="o-field__input" required dir="auto" value={name} onChange={(e) => setName(e.target.value)} />}</Row>
      <fieldset className="o-crm-palette">
        <legend>{label(ck('tags.color'))}</legend>
        <div>
          {Array.from({ length: 12 }, (_, i) => (
            <label key={i}>
              <input type="radio" name="tag-color" value={i} checked={color === i} onChange={() => setColor(i)} />
              <span className="o-crm-tag" data-color={i} aria-hidden="true">{color === i && <CheckIcon />}</span>
              {label(ck(`colors.${i}`))}
            </label>
          ))}
        </div>
      </fieldset>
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
  else if (q.isError) body = <ConfigError kind="tags" error={q.error} retry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = null;
  else
    body = (
      <table className="o-crm-table" aria-label={label(ck('menu.etiquettes'))}>
        <thead>
          <tr>
            <th scope="col">{label(ck('tags.name'))}</th>
            <th scope="col">{label(ck('tags.color'))}</th>
          </tr>
        </thead>
        <tbody>
          {q.data.map((t) => (
            <tr key={t.id} onClick={canWrite ? () => setEditing(t) : undefined}>
              <td>
                <ConfigName name={t.name} onEdit={canWrite ? () => setEditing(t) : undefined}>
                  <span aria-hidden="true" className="o-crm-tag o-crm-config-swatch" data-color={t.color} />
                </ConfigName>
              </td>
              <td><span className="o-crm-tag" data-color={t.color}>{label(ck(`colors.${t.color}`))}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  return (
    <ConfigPage kind="tags" count={q.data?.length} onNew={canWrite ? () => setEditing('new') : null}>
      {body}
      {editing && <TagDialog tag={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </ConfigPage>
  );
}

// ---- Motifs de la perte (CR-32) ----------------------------------------------------------------------------

type Reason = { id: string; name: string; active: boolean };

function ReasonDialog({ reason, onClose, onSaved = onClose }: { reason: Reason | null; onClose: () => void; onSaved?: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useSave(crmLostReasonsList.name, onSaved);
  const [name, setName] = useState(reason?.name ?? '');
  const [active, setActive] = useState(reason?.active ?? true);
  const save = () => name.trim() && void w.run(() => client.callOp(crmLostReasonsSave, { id: reason?.id ?? null, name: name.trim(), active }));
  return (
    <Dialog
      centered
      compact
      busy={w.busy}
      title={label(ck(reason ? 'reasons.edit' : 'reasons.new'))}
      onClose={onClose}
      buttons={[
        { label: label('views:form.save'), primary: true, onClick: save, disabled: w.busy || !name.trim() },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={ck('reasons.name')}>{(id) => <input id={id} className="o-field__input" required dir="auto" value={name} onChange={(e) => setName(e.target.value)} />}</Row>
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
  else if (q.isError) body = <ConfigError kind="reasons" error={q.error} retry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = null;
  else
    body = (
      <table className="o-crm-table" aria-label={label(ck('menu.motifs'))}>
        <thead>
          <tr>
            <th scope="col">{label(ck('reasons.name'))}</th>
            <th scope="col">{label(ck('reasons.active'))}</th>
            <th scope="col" className="o-crm-num">{label(ck('reasons.useCount'))}</th>
          </tr>
        </thead>
        <tbody>
          {q.data.map((r) => (
            <tr key={r.id} onClick={canWrite ? () => setEditing(r) : undefined}>
              <td><ConfigName name={lostReasonLabel(r.name)} onEdit={canWrite ? () => setEditing(r) : undefined} /></td>
              <td>
                <span className="o-crm-config-caption" aria-hidden="true">{label(ck('reasons.active'))}</span>
                <span className="o-crm-config-status" data-positive={r.active || undefined}>
                  {label(ck(r.active ? 'reasons.yes' : 'reasons.no'))}
                </span>
              </td>
              <td className="o-crm-num">
                <span className="o-crm-config-caption" aria-hidden="true">{label(ck('reasons.useCount'))}</span>
                <bdi>{r.useCount}</bdi>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  return (
    <ConfigPage kind="reasons" count={q.data?.length} onNew={canWrite ? () => setEditing('new') : null}>
      {body}
      {editing && <ReasonDialog reason={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </ConfigPage>
  );
}
