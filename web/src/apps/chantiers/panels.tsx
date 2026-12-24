// The tabs of the chantier form (M-CW-10): Lots (typed progress per lot; planned amount only with costs.view, as
// project_lots.list sends it), Équipe (chantiers.set_members: the members are who sees the site) and Demandes (the
// material requests of this site, site_requests.list projectId). Each tab mounts, and so fetches, only while open.
import { chantiersAssignLot, chantiersCostsByLot, chantiersSetMembers, membersPick, projectLotsList, projectLotsSave, projectLotsSetProgress, siteRequestsList, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { parseMoney } from '../../views/form/parse';
import { PlusIcon } from '../../views/icons';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { grants } from '../permissions';
import type { Chantier } from './chantiers';
import { isKept, keptText, refreshKept } from '../../offline/kept';
import { ck, lotLabel, MEMBER_ROLES, parsePercent, roleKey, type MemberRole } from './logic';
import { Progress, Refusal, RequestBadge, Row } from './ui';

/** Runs one write: busy guard, the refusal kept for the dialog, everything read again after. */
export function useWrite() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const label = useLabel();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const sending = useRef(false);
  async function run(write: () => Promise<unknown>, onDone: () => void = () => {}) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      if (isKept(await write())) {
        await refreshKept(queryClient);
        toast.success(keptText());
      } else {
        await queryClient.invalidateQueries();
        toast.success(label(ck('done')));
      }
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run, setError };
}

/** sites.manage, or a member chef / conducteur of this site (project_lots.set_progress). */
export function canSetProgress(granted: ReadonlySet<string>, rec: Pick<Chantier, 'myRole'>): boolean {
  return granted.has('sites.manage') || rec.myRole === 'chef' || rec.myRole === 'conducteur';
}

// ---- Lots --------------------------------------------------------------------------------------------

type Lot = Chantier['lots'][number];

export function LotsPanel({ rec }: { rec: Chantier }) {
  const label = useLabel();
  const granted = usePermissions();
  const q = useOp(projectLotsList, { projectId: rec.projectId });
  const [editing, setEditing] = useState<Lot | null>(null);
  const [adding, setAdding] = useState(false);
  const progressOk = canSetProgress(granted, rec);
  const manage = grants(granted, ['sites.manage']);
  if (q.isPending) return <Loading rows={4} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const showAmount = grants(granted, ['costs.view']);
  return (
    <div className="o-cw-tab">
      {q.data.length === 0 ? (
        <Empty title={label(ck('lots.emptyTitle'))} help={label(ck('lots.emptyHelp'))} />
      ) : (
        <div className="o-cw-table-wrap" tabIndex={0} role="region" aria-label={label(ck('tabs.lots'))}>
          <table className="o-cw-table o-cw-lots" aria-label={label(ck('tabs.lots'))}>
            <thead>
              <tr>
                <th className="o-cw-num">{label(ck('lots.no'))}</th>
                <th>{label(ck('lots.name'))}</th>
                {showAmount && <th className="o-cw-num">{label(ck('lots.planned'))}</th>}
                <th>{label(ck('lots.progress'))}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {q.data.map((l) => (
                <tr key={l.id}>
                  <td className="o-cw-num">{l.no}</td>
                  <td>{lotLabel(l.name)}</td>
                  {showAmount && <td className="o-cw-num" data-label={label(ck('lots.planned'))}>{l.plannedAmountCentimes === null ? null : <Money centimes={l.plannedAmountCentimes} />}</td>}
                  <td>
                    <Progress bp={l.progressBp} />
                  </td>
                  <td className="o-cw-actions">
                    {progressOk && (
                      <button type="button" className="o-btn o-btn--secondary" onClick={() => setEditing(l)} aria-label={`${label(ck('lots.setProgress'))} ${lotLabel(l.name)}`}>
                        {label(ck('lots.setProgress'))}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {manage && (
        <button type="button" className="o-cw-linkbtn" onClick={() => setAdding(true)}>
          {label(ck('lots.add'))}
        </button>
      )}
      {editing && <ProgressDialog lot={editing} onClose={() => setEditing(null)} />}
      {adding && <NewLotDialog rec={rec} showAmount={showAmount} onClose={() => setAdding(false)} />}
    </div>
  );
}

const costDetailSeparator = ' · ';

type LotCostReport = OpOutput<typeof chantiersCostsByLot>;
type AssignableCost = NonNullable<LotCostReport['assignableCosts']>[number];

export function LotCostsPanel({ rec }: { rec: Chantier }) {
  const label = useLabel();
  const granted = usePermissions();
  const canAssign = grants(granted, ['sites.manage', 'costs.view']);
  const costs = useOp(chantiersCostsByLot, { projectId: rec.projectId, ...(canAssign ? { includeAssignable: true } : {}) });
  const [editing, setEditing] = useState<AssignableCost | null>(null);
  if (costs.isPending) return <Loading rows={3} />;
  if (costs.isError) return <ErrorState error={costs.error} onRetry={() => void costs.refetch()} />;
  const report = costs.data;
  return (
    <div className="o-cw-tab">
      <div className="o-cw-table-wrap" tabIndex={0} role="region" aria-label={label(ck('bilan.lotCosts'))}>
        <table className="o-cw-table" aria-label={label(ck('bilan.lotCosts'))}>
          <thead>
            <tr>
              <th scope="col">{label(ck('bilan.lot'))}</th>
              <th scope="col" className="o-cw-num">{label(ck('lots.planned'))}</th>
              <th scope="col" className="o-cw-num">{label(ck('bilan.actual'))}</th>
            </tr>
          </thead>
          <tbody>
            {report.lots.map((lot) => (
              <tr key={lot.lotId}>
                <th scope="row">{lotLabel(lot.name)}</th>
                <td className="o-cw-num">{lot.plannedAmountCentimes === null ? null : <Money centimes={lot.plannedAmountCentimes} />}</td>
                <td className="o-cw-num"><Money centimes={lot.actualCentimes} /></td>
              </tr>
            ))}
            <tr>
              <th scope="row" colSpan={2}>{label(ck('bilan.unassigned'))}</th>
              <td className="o-cw-num"><Money centimes={report.unassignedCentimes} /></td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" colSpan={2}>{label(ck('bilan.total'))}</th>
              <td className="o-cw-num"><Money centimes={report.totalCentimes} /></td>
            </tr>
          </tfoot>
        </table>
      </div>
      {canAssign && report.assignableCosts && (
        report.assignableCosts.length === 0 ? (
          <p className="o-cw-muted">{label(ck('bilan.noCosts'))}</p>
        ) : (
          <ul role="list" className="o-cw-assignable" aria-label={label(ck('bilan.assignable'))}>
            {report.assignableCosts.map((cost) => {
              const source = label(ck(`bilan.sources.${cost.source}`));
              const name = cost.label || source;
              const lot = report.lots.find((entry) => entry.lotId === cost.lotId);
              return (
                <li key={`${cost.source}:${cost.sourceId}`}>
                  <div className="o-cw-cost-label">
                    <strong dir="auto">{name}</strong>
                    <span className="o-cw-muted">
                      {cost.label && source}
                      {cost.label && cost.occurredOn && costDetailSeparator}
                      {cost.occurredOn && formatDateValue(cost.occurredOn)}
                    </span>
                  </div>
                  {cost.actualCentimes !== null && <Money centimes={cost.actualCentimes} />}
                  <span dir="auto">{(lot ? lotLabel(lot.name) : null) ?? label(ck('bilan.unassigned'))}</span>
                  {report.lots.length > 0 && (
                    <button type="button" className="o-btn o-btn--secondary" onClick={() => setEditing(cost)}
                      aria-label={`${label(ck('bilan.assignTo'))} ${name}`}>
                      {label(ck('bilan.assign'))}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )
      )}
      {canAssign && editing && (
        <AssignCostLotDialog projectId={rec.projectId} cost={editing} lots={report.lots} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

function AssignCostLotDialog({ projectId, cost, lots, onClose }: {
  projectId: string;
  cost: AssignableCost;
  lots: LotCostReport['lots'];
  onClose: () => void;
}) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [lotId, setLotId] = useState(cost.lotId ?? '');
  return (
    <Dialog title={label(ck('bilan.assign'))} onClose={onClose} buttons={[
      {
        label: label(ck('save')), primary: true, disabled: w.busy || lotId === (cost.lotId ?? ''),
        onClick: () => void w.run(() => client.callOp(chantiersAssignLot, {
          projectId, source: cost.source, sourceId: cost.sourceId, lotId: lotId || null,
        }), onClose),
      },
      { label: label('views:dialog.cancel'), onClick: onClose, disabled: w.busy },
    ]}>
      <p>
        <bdi>{cost.label || label(ck(`bilan.sources.${cost.source}`))}</bdi>
        {cost.occurredOn && <>{costDetailSeparator}{formatDateValue(cost.occurredOn)}</>}
        {cost.actualCentimes !== null && <>{costDetailSeparator}<Money centimes={cost.actualCentimes} /></>}
      </p>
      <Row labelKey={ck('bilan.lot')}>
        {(id) => (
          <select id={id} className="o-field__input" value={lotId} onChange={(event) => setLotId(event.target.value)} disabled={w.busy}>
            <option value="">{label(ck('bilan.unassigned'))}</option>
            {lots.map((lot) => <option key={lot.lotId} value={lot.lotId}>{lotLabel(lot.name)}</option>)}
          </select>
        )}
      </Row>
      <Refusal error={w.error} />
    </Dialog>
  );
}

function ProgressDialog({ lot, onClose }: { lot: Lot; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [text, setText] = useState(lot.progressBp === null ? '' : String(lot.progressBp / 100).replace('.', ','));
  const [bad, setBad] = useState(false);
  const submit = () => {
    const bp = parsePercent(text);
    if (bp === null || Number.isNaN(bp)) return setBad(true);
    void w.run(() => client.callOp(projectLotsSetProgress, { lotId: lot.id, progressBp: bp }), onClose);
  };
  return (
    <Dialog
      title={`${label(ck('lots.progressTitle'))} ${lotLabel(lot.name)}`}
      onClose={onClose}
      buttons={[
        { label: label(ck('save')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={ck('lots.progressPct')}>
        {(id) => <input id={id} className="o-field__input o-cw-pct" inputMode="decimal" value={text} aria-invalid={bad || undefined} onChange={(e) => (setText(e.target.value), setBad(false))} />}
      </Row>
      {bad && (
        <p className="o-field__error" role="alert">
          {label(ck('lots.progressInvalid'))}
        </p>
      )}
      <Refusal error={w.error} />
    </Dialog>
  );
}

function NewLotDialog({ rec, showAmount, onClose }: { rec: Chantier; showAmount: boolean; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useWrite();
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [bad, setBad] = useState<'name' | 'amount' | null>(null);
  const submit = () => {
    if (!name.trim()) return setBad('name');
    const cents = amount.trim() ? parseMoney(amount) : null;
    if (amount.trim() && cents === null) return setBad('amount');
    // the amount key is sent only by a costs.view holder who typed one (sent even null without it -> 403)
    const input = { projectId: rec.projectId, id: null, name: name.trim(), ...(showAmount && cents !== null ? { plannedAmountCentimes: cents } : {}) };
    void w.run(() => client.callOp(projectLotsSave, input), onClose);
  };
  return (
    <Dialog
      title={label(ck('lots.addTitle'))}
      onClose={onClose}
      buttons={[
        { label: label(ck('save')), primary: true, onClick: submit, disabled: w.busy },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <Row labelKey={ck('lots.name')}>{(id) => <input id={id} className="o-field__input" value={name} aria-invalid={bad === 'name' || undefined} onChange={(e) => (setName(e.target.value), setBad(null))} />}</Row>
      {showAmount && (
        <Row labelKey={ck('lots.planned')}>{(id) => <input id={id} className="o-field__input" inputMode="decimal" value={amount} aria-invalid={bad === 'amount' || undefined} onChange={(e) => (setAmount(e.target.value), setBad(null))} />}</Row>
      )}
      {bad && (
        <p className="o-field__error" role="alert">
          {label(bad === 'name' ? 'views:form.required' : ck('lots.amountInvalid'))}
        </p>
      )}
      <Refusal error={w.error} />
    </Dialog>
  );
}

// ---- Équipe ------------------------------------------------------------------------------------------

type Member = { userId: string; displayName: string | null; role: MemberRole };

/** The member list after one change (pure): add (or move) a person, change a role, remove. */
export function withMember(list: readonly Member[], m: Member): Member[] {
  return [...list.filter((x) => x.userId !== m.userId), m];
}
export function withoutMember(list: readonly Member[], userId: string): Member[] {
  return list.filter((x) => x.userId !== userId);
}

export function TeamPanel({ rec }: { rec: Chantier }) {
  const label = useLabel();
  const granted = usePermissions();
  const client = useApiClient();
  const manage = grants(granted, ['sites.manage']) && !rec.archived;
  const [members, setMembers] = useState<Member[]>(rec.members);
  const [pick, setPick] = useState('');
  const [role, setRole] = useState<MemberRole>('chef');
  const people = useOp(membersPick, { q: null }, { enabled: manage });
  const w = useWrite();
  const dirty = JSON.stringify(members) !== JSON.stringify(rec.members);
  const save = () => void w.run(() => client.callOp(chantiersSetMembers, { projectId: rec.projectId, members: members.map((m) => ({ userId: m.userId, role: m.role })) }));
  const add = () => {
    const p = (people.data ?? []).find((x) => x.userId === pick);
    if (!p) return;
    setMembers((l) => withMember(l, { userId: p.userId, displayName: p.displayName, role }));
    setPick('');
  };
  return (
    <div className="o-cw-tab">
      <p className="o-cw-muted">{label(ck('team.help'))}</p>
      {members.length === 0 ? (
        <Empty title={label(ck('team.emptyTitle'))} help={label(ck('team.emptyHelp'))} />
      ) : (
        <div className="o-cw-table-wrap" tabIndex={0} role="region" aria-label={label(ck('tabs.team'))}>
          <table className="o-cw-table" aria-label={label(ck('tabs.team'))}>
            <thead>
              <tr>
                <th>{label(ck('team.person'))}</th>
                <th>{label(ck('team.role'))}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {members.map((m) => (
                <tr key={m.userId}>
                  <td>{m.displayName ?? label(ck('team.unknown'))}</td>
                  <td>
                    {manage ? (
                      <select className="o-field__input" aria-label={`${label(ck('team.role'))} ${m.displayName ?? ''}`} value={m.role} onChange={(e) => setMembers((l) => withMember(l, { ...m, role: e.target.value as MemberRole }))}>
                        {MEMBER_ROLES.map((r) => (
                          <option key={r} value={r}>
                            {label(roleKey(r))}
                          </option>
                        ))}
                      </select>
                    ) : (
                      label(roleKey(m.role))
                    )}
                  </td>
                  <td className="o-cw-actions">
                    {manage && (
                      <button type="button" className="o-btn o-btn--secondary" onClick={() => setMembers((l) => withoutMember(l, m.userId))} aria-label={`${label(ck('team.remove'))} ${m.displayName ?? ''}`}>
                        {label(ck('team.remove'))}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {manage && (
        <div className="o-cw-team-add">
          <select className="o-field__input" aria-label={label(ck('team.person'))} value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">{label(ck('team.pick'))}</option>
            {(people.data ?? [])
              .filter((p) => !members.some((m) => m.userId === p.userId))
              .map((p) => (
                <option key={p.userId} value={p.userId}>
                  {p.displayName}
                </option>
              ))}
          </select>
          <select className="o-field__input" aria-label={label(ck('team.role'))} value={role} onChange={(e) => setRole(e.target.value as MemberRole)}>
            {MEMBER_ROLES.map((r) => (
              <option key={r} value={r}>
                {label(roleKey(r))}
              </option>
            ))}
          </select>
          <button type="button" className="o-btn o-btn--secondary" onClick={add} disabled={!pick}>
            {label(ck('team.add'))}
          </button>
          <button type="button" className="o-btn o-btn--primary" onClick={save} disabled={!dirty || w.busy}>
            {label(ck('team.save'))}
          </button>
        </div>
      )}
      <Refusal error={w.error} />
    </div>
  );
}

// ---- Demandes ----------------------------------------------------------------------------------------

export function RequestLink({ rec, siteName }: { rec: Pick<Chantier, 'archived' | 'projectId'>; siteName?: string }) {
  const label = useLabel();
  const granted = usePermissions();
  if (rec.archived || !grants(granted, ['site_requests.draft'])) return null;
  return (
    <Link
      className="o-btn o-btn--secondary o-cw-add"
      to={`/a/chantiers/demande?p=${rec.projectId}`}
      aria-label={siteName ? `${label(ck('request.new'))} · ${siteName}` : undefined}
    >
      <PlusIcon />
      {label(ck('request.new'))}
    </Link>
  );
}

export function RequestsPanel({ rec }: { rec: Chantier }) {
  const label = useLabel();
  const q = useOp(siteRequestsList, { filters: [], groupBy: null, search: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 80, groupKey: null, projectId: rec.projectId });
  let body;
  if (q.isPending) body = <Loading rows={3} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.rows.length === 0) body = <Empty title={label(ck('requests.emptyTitle'))} help={label(ck('requests.emptyHelp'))} />;
  else
    body = (
      <div className="o-cw-table-wrap" tabIndex={0} role="region" aria-label={label(ck('tabs.requests'))}>
        <table className="o-cw-table" aria-label={label(ck('tabs.requests'))}>
          <thead>
            <tr>
              <th>{label(ck('requests.number'))}</th>
              <th>{label(ck('requests.askedBy'))}</th>
              <th>{label(ck('requests.neededOn'))}</th>
              <th className="o-cw-num">{label(ck('requests.lines'))}</th>
              <th>{label(ck('requests.status'))}</th>
            </tr>
          </thead>
          <tbody>
            {q.data.rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <Link className="o-cw-link" to={`/a/chantiers/demandes/${r.id}`}>
                    {r.displayNumber}
                  </Link>
                </td>
                <td>{r.askedByName ?? ''}</td>
                <td dir="ltr">{r.neededOn ? formatDateValue(r.neededOn) : ''}</td>
                <td className="o-cw-num">{r.lineCount}</td>
                <td>
                  <RequestBadge status={r.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  return (
    <div className="o-cw-tab">
      {body}
      <RequestLink rec={rec} />
    </div>
  );
}
