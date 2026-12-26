// Fabrication › the run's Vue d'ensemble (catalogue F-03 "Aperçu de l'ordre de fabrication", opened from the run's
// button; ?run=<id>) and Atelier en direct (Mosaid, no reference: the office's view of the shop floor now).
// Vue d'ensemble = runs.get as the server sends it: minutes per step and per employee for every reader (frozen at
// close, live while open), labour per step / employee and the output value only when the server sends them
// (costs.view; + stock_value.view for the value): null = the column is not drawn, never a 0. Nothing is added up
// here: the totals are the server's. Material lines: a confirmed line can be reversed with a reason
// (usages.reverse, production.confirm); the other decisions are on Consommations à valider.
// Atelier en direct = runs.open: each open run, its product's steps in order and who is on each step now (step taps
// from the shop phone). Names come from products.list (steps) and employees.faces (every member).
import { employeesFaces, moroccoFormat, productsList, runsOpen, usagesReverse } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { Dialog } from '../../views/dialog/Dialog';
import { qtyInput } from '../../views/form/parse';
import { showStubs } from '../../views/replica';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { grants } from '../permissions';
import { initialsOf } from '../pointage/initials';
import type { LabelKey } from '../registry';
import { minutesText, RUN_STATE, runCode, runRef, runRefusalText, useRun, type Run } from './ordres';
import { unitLabel } from '../../i18n/seed-label';

const k = (s: string) => `fabrication:overview.${s}` as LabelKey;
const tf = (key: string, o: Record<string, unknown> = {}) => i18n.t(key as 'app', { ns: 'fabrication', ...o });
const BASE = '/a/fabrication';

/** Employee names by id (employees.faces: every member); an unknown id shows nothing rather than a guess. */
export function useEmployeeNames(): (id: string) => string {
  const q = useOp(employeesFaces, {});
  const names = new Map((q.data ?? []).map((e) => [e.id, e.displayName]));
  return (id) => names.get(id) ?? '';
}

/** Does any figure of this column come from the server? (null everywhere = the column is not drawn.) */
export const anyValue = (xs: readonly { labourCentimes?: number | null; valueCentimes?: number | null }[], key: 'labourCentimes' | 'valueCentimes') => xs.some((x) => x[key] != null);

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="o-fab-figure">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function RunOverview({ run }: { run: Run }) {
  const label = useLabel();
  const granted = usePermissions();
  const nameOf = useEmployeeNames();
  const [reversing, setReversing] = useState<string | null>(null);
  const stepName = new Map(run.steps.map((s) => [s.stepId, `${s.position}. ${s.name}`]));
  const seeCosts = grants(granted, ['costs.view']);
  const stepLabour = seeCosts && anyValue(run.steps, 'labourCentimes');
  const workLabour = seeCosts && anyValue(run.work, 'labourCentimes');
  const usageValue = anyValue(run.usages, 'valueCentimes');
  // W2-E (FAB-04): a closed or cancelled run's lines are frozen (the server answers run_closed)
  const canReverse = grants(granted, ['production.confirm']) && run.status === 'open';
  const state = RUN_STATE[run.status];
  return (
    <div className="o-fab-overview">
      <dl className="o-fab-figures">
        <Figure label={label('fabrication:runs.fields.product')}>{run.productName}</Figure>
        <Figure label={label('fabrication:runs.fields.qty')}>{qtyInput(run.quantity)}</Figure>
        <Figure label={label('fabrication:runs.columns.status')}>
          <span className="o-fab-badges">
            <span className="o-badge" data-tone={state.tone}>
              {label(state.labelKey)}
            </span>
            {run.status === 'closed' && run.costDeclared && (
              <span className="o-badge" data-tone="warning">
                {label('fabrication:runCost.declaredBadge')}
              </span>
            )}
          </span>
        </Figure>
        <Figure label={label(k('totalMinutes'))}>{minutesText(run.minutes)}</Figure>
        {seeCosts && run.labourCentimes !== null && (
          <Figure label={label('fabrication:runs.fields.labour')}>
            <Money centimes={run.labourCentimes} />
          </Figure>
        )}
        {run.outputValueCentimes !== null && (
          <Figure label={label('fabrication:runs.fields.value')}>
            <Money centimes={run.outputValueCentimes} />
          </Figure>
        )}
      </dl>

      <h2 className="o-fab-h2">{label(k('steps'))}</h2>
      {run.steps.length === 0 ? (
        <p className="o-fab-none">{label(k('noSteps'))}</p>
      ) : (
        <div className="o-fab-card-table">
          <table className="o-fab-table" aria-label={label(k('steps'))}>
            <thead>
              <tr>
                <th>{label(k('step'))}</th>
                <th data-num>{label(k('minutes'))}</th>
                {stepLabour && <th data-num>{label('fabrication:runs.fields.labour')}</th>}
              </tr>
            </thead>
            <tbody>
              {run.steps.map((s) => (
                <tr key={s.stepId} data-inactive={!s.active || undefined}>
                  <td>{stepName.get(s.stepId)}</td>
                  <td data-num>{minutesText(s.minutes)}</td>
                  {stepLabour && <td data-num>{s.labourCentimes !== null && <Money centimes={s.labourCentimes} />}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="o-fab-h2">{label(k('work'))}</h2>
      {run.work.length === 0 ? (
        <p className="o-fab-none">{label(k('noWork'))}</p>
      ) : (
        <div className="o-fab-card-table">
          <table className="o-fab-table" aria-label={label(k('work'))}>
            <thead>
              <tr>
                <th>{label(k('step'))}</th>
                <th>{label(k('employee'))}</th>
                <th data-num>{label(k('minutes'))}</th>
                {workLabour && <th data-num>{label('fabrication:runs.fields.labour')}</th>}
              </tr>
            </thead>
            <tbody>
              {run.work.map((w) => (
                <tr key={`${w.stepId}-${w.employeeId}`}>
                  <td>{stepName.get(w.stepId) ?? ''}</td>
                  <td>{nameOf(w.employeeId)}</td>
                  <td data-num>{minutesText(w.minutes)}</td>
                  {workLabour && <td data-num>{w.labourCentimes !== null && <Money centimes={w.labourCentimes} />}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="o-fab-h2">{label(k('components'))}</h2>
      {run.usages.length === 0 ? (
        <p className="o-fab-none">{label(k('noComponents'))}</p>
      ) : (
        <div className="o-fab-card-table">
          <table className="o-fab-table" aria-label={label(k('components'))}>
            <thead>
              <tr>
                <th>{label('fabrication:runs.lines.item')}</th>
                <th>{label('fabrication:runs.lines.direction')}</th>
                <th data-num>{label('fabrication:runs.lines.qty')}</th>
                <th>{label('fabrication:runs.lines.unit')}</th>
                <th>{label('fabrication:runs.lines.status')}</th>
                <th>{label(k('employee'))}</th>
                {usageValue && <th data-num>{label(k('value'))}</th>}
                {canReverse && <th />}
              </tr>
            </thead>
            <tbody>
              {run.usages.map((u) => (
                <tr key={u.id}>
                  <td>{[u.itemCode, u.itemName].join(' ')}</td>
                  <td>{tf(`usage.direction.${u.direction}`)}</td>
                  <td data-num>{usedQtyText(u)}</td>
                  <td>{unitLabel(u.unitCode)}</td>
                  <td>{tf(`usage.status.${u.status}`)}</td>
                  <td>{nameOf(u.employeeId)}</td>
                  {usageValue && <td data-num>{u.valueCentimes !== null && <Money centimes={u.valueCentimes} />}</td>}
                  {canReverse && (
                    <td>
                      {u.status === 'confirmed' && u.stockMovementId && (
                        <button type="button" className="o-btn o-btn--secondary o-fab-rowbtn" onClick={() => setReversing(u.id)}>
                          {label(k('reverse'))}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {reversing && <ReverseDialog usageId={reversing} onClose={() => setReversing(null)} />}
    </div>
  );
}

/**
 * The "Consommé" cell (W2-E FAB-08): a confirmed line's quantity; a line still waiting shows the proposed one; a
 * rejected or reversed line consumed nothing (blank, as on the run's form).
 */
export function usedQtyText(u: { status: string; qtyBase: string | null; proposedQtyBase: string }): string {
  if (u.qtyBase !== null) return qtyInput(u.qtyBase);
  return u.status === 'proposed' || u.status === 'needs_check' ? qtyInput(u.proposedQtyBase) : '';
}

export function ReverseDialog({ usageId, onClose }: { usageId: string; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const fid = useId();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function submit() {
    if (!reason.trim()) return setMessage(label(k('reverseReasonRequired')));
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await client.callOp(usagesReverse, { usageId, reason: reason.trim() });
      await queryClient.invalidateQueries();
      toast.success(label(k('reversed')));
      onClose();
    } catch (e) {
      setMessage(runRefusalText(e));
      if (runCode(e) === 'already_decided' || runCode(e) === 'run_closed') await queryClient.invalidateQueries();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={label(k('reverseTitle'))}
      onClose={onClose}
      buttons={[
        { label: label(k('reverse')), destructive: true, disabled: busy, onClick: () => void submit() },
        { label: label('fabrication:runs.dialog.back'), onClick: onClose },
      ]}
    >
      <p className="o-fab-dialog__text">{label(k('reverseBody'))}</p>
      <div className="o-fab-dialog__fields">
        <label className="o-fab-dialog__label" htmlFor={fid}>
          {label(k('reverseReason'))}
        </label>
        <textarea id={fid} className="o-field__input o-field__textarea" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      {message && (
        <p className="o-fab-dialog__error" role="alert">
          {message}
        </p>
      )}
    </Dialog>
  );
}

/** F-03: the run's figures, ?run=<id>. */
export function RunOverviewPage() {
  const label = useLabel();
  const [params] = useSearchParams();
  const id = params.get('run');
  const q = useRun(id);
  const ref = q.data ? runRef(q.data) : '';
  const crumbs = [
    { label: label('fabrication:menu.ordres'), to: `${BASE}/ordres` },
    ...(q.data ? [{ label: ref, to: `${BASE}/ordres/${encodeURIComponent(q.data.id)}` }] : []),
    { label: label(k('title')) },
  ];
  const body = () => {
    if (!id) return <Empty help={label(k('noRun'))} />;
    if (q.isPending) return <Loading rows={6} />;
    if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
    if (!q.data) return <Empty help={label(k('notFound'))} />;
    return <RunOverview run={q.data} />;
  };
  return (
    <div className="o-fab-page" data-bureau={showStubs() ? undefined : 'page'} data-back-beside="">
      <ControlPanel start={<Breadcrumbs crumbs={crumbs} />} />
      <div className="o-content o-fab-content">{body()}</div>
    </div>
  );
}

// ---- Atelier en direct (runs.open) ---------------------------------------------------------------------------

export interface FloorStep {
  stepId: string;
  name: string;
  people: string[];
}

/** One open run's steps in order with the names of who is on each; a step the product no longer lists keeps its id's place. */
export function floorSteps(steps: readonly { stepId: string; position: number; running: string[] }[], stepNames: ReadonlyMap<string, string>, nameOf: (id: string) => string): FloorStep[] {
  return [...steps]
    .sort((a, b) => a.position - b.position)
    .map((s) => ({ stepId: s.stepId, name: stepNames.get(s.stepId) ?? `${s.position}`, people: s.running.map(nameOf).filter((n) => n !== '') }));
}

export function AtelierPage() {
  const a = useAction();
  const label = useLabel();
  const runs = useOp(runsOpen, {});
  const products = useOp(productsList, {});
  const nameOf = useEmployeeNames();
  const productName = new Map((products.data ?? []).map((p) => [p.id, p.name]));
  const stepNames = new Map((products.data ?? []).flatMap((p) => p.steps.map((s) => [s.id, s.name] as const)));
  const body = () => {
    if (runs.isPending || products.isPending) return <Loading rows={4} />;
    const failed = runs.error ?? products.error;
    if (failed)
      return (
        <ErrorState
          error={failed}
          onRetry={() => {
            void runs.refetch();
            void products.refetch();
          }}
        />
      );
    const open = runs.data ?? [];
    if (open.length === 0) return <Empty help={label('fabrication:atelier.empty')} />;
    return (
      <div className="o-fab-floor">
        {open.map((r) => {
          const steps = floorSteps(r.steps, stepNames, nameOf);
          const busy = steps.some((s) => s.people.length > 0);
          return (
            <article key={r.runId} className="o-fab-run" aria-labelledby={`run-${r.runId}`}>
              <header className="o-fab-run__head">
                <Link id={`run-${r.runId}`} className="o-fab-run__title" to={`${BASE}/ordres/${encodeURIComponent(r.runId)}`}>
                  {productName.get(r.productId) ?? runRef(r)}
                </Link>
                <span className="o-fab-run__sub">{[runRef(r), qtyInput(r.quantity)].join(' · ')}</span>
                <span className="o-badge" data-tone={busy ? 'info' : 'neutral'}>
                  {label(busy ? 'fabrication:atelier.working' : 'fabrication:atelier.idle')}
                </span>
              </header>
              <ol className="o-fab-run__steps">
                {steps.map((s) => (
                  <li key={s.stepId} className="o-fab-run__step" data-busy={s.people.length > 0 || undefined}>
                    <span className="o-fab-run__step-name">{s.name}</span>
                    <span className="o-fab-run__people">
                      {s.people.length === 0 ? (
                        <>
                          <span className="o-fab-run__initials" data-empty aria-hidden="true" />
                          <span className="o-sr-only">{tf('atelier.nobody')}</span>
                        </>
                      ) : (
                        s.people.map((name, i) => (
                          <span key={i} className="o-fab-run__person">
                            <span className="o-fab-run__initials" aria-hidden="true">{initialsOf(name)}</span>
                            <bdi>{name}</bdi>
                          </span>
                        ))
                      )}
                    </span>
                  </li>
                ))}
              </ol>
            </article>
          );
        })}
      </div>
    );
  };
  return (
    <div className="o-fab-page" data-bureau={showStubs() ? undefined : 'page'}>
      <ControlPanel
        start={<Breadcrumbs crumbs={a.crumbs} />}
        end={
          <div className="o-summary-controls">
            {runs.isRefetchError && <span role="alert">{label('fabrication:staleRefresh')}</span>}
            {runs.dataUpdatedAt > 0 && <small>{label('fabrication:lastRefresh')} <bdi dir="ltr">{moroccoFormat('fr-MA', { hour: '2-digit', minute: '2-digit', second: '2-digit' })(new Date(runs.dataUpdatedAt))}</bdi></small>}
            <button type="button" className="o-btn o-btn--secondary" disabled={runs.isFetching} onClick={() => void runs.refetch()}>
            {label('fabrication:atelier.refresh')}
            </button>
          </div>
        }
      />
      <div className="o-content o-fab-content">{body()}</div>
    </div>
  );
}
