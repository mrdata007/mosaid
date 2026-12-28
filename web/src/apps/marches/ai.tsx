// Marchés AI on the tender form (0140 / 0141; contract ops/ai.ts, api/src/ai/routes.ts): the IA tab. "Lire le dossier
// (IA)" picks 1 to 5 PDFs of the tender's own Drive folder and runs POST /v1/ai/tender-read, then opens the review;
// "Avis IA (go / no-go)" runs POST /v1/ai/tender-go and shows the advice card. The AI never decides: the advice says
// "L'IA conseille, c'est vous qui décidez" and the Go / No-go buttons of the form stay the only way to decide
// (tenders.decide_go is never called here). Both routes are called like the bordereau PDF route (session transport,
// answer checked by its schema); one clientEventId per user action, kept on a retry (events.ts, the money.tsx rule).
// The month's AI budget (ai.budget): blocked = buttons off with "Budget IA du mois atteint"; warn = an orange chip.
// Every text from the model is drawn as plain text (React escapes it): it comes from outside files.
import { AiRunAnswer, aiBudget, aiProposalsGet, aiProposalsList, driveDocumentsList, driveFoldersList, type OpInput, type OpOutput } from '@erp/contract';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { request } from '../../api/client';
import { opKey, useApiClient, useOp } from '../../api/query';
import type { Transport } from '../../api/transport';
import { useSession } from '../../auth/session';
import { useAiGate } from '../../terms/ai-gate';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { aiCanRun, failureKey } from './ai-logic';
import { contentKey, tenderCode, withTenderEvent } from './events';
import { TENDER } from './refusals';
import { localText, type Tender } from './logic';
import { mk, mt } from './ui';

export const AI_BASE = '/a/marches/ia';
export const proposalPath = (id: string) => `${AI_BASE}?p=${encodeURIComponent(id)}`;
const NO_ID = '00000000-0000-4000-8000-000000000000';
type Proposal = NonNullable<OpOutput<typeof aiProposalsGet>>;
type Run = OpOutput<typeof aiProposalsGet>['status'];

/** One AI route, called as the bordereau PDF route is (the answer checked by AiRunAnswer). */
export function runAiRoute(transport: Transport, path: '/v1/ai/tender-read' | '/v1/ai/tender-go', body: object) {
  return request(() => transport.post(path, body), AiRunAnswer, false);
}

/** A refusal of an AI write in plain words (marches:errors.*; forbidden_role here is the plain "no right"). */
export function AiRefusal({ error, keys = {} }: { error: unknown; keys?: Partial<Record<string, string>> }) {
  const label = useLabel();
  if (error === null || error === undefined) return null;
  const code = tenderCode(error);
  return (
    <p className="o-mp-refusal" role="alert">
      {label(keys[code] ? mk(keys[code]) : (TENDER[code] ?? mk(`errors.${code === 'forbidden_role' ? 'forbidden' : code}`)))}
    </p>
  );
}

/** "L'IA lit le dossier…" with a spinner while a run is on its way (up to about a minute). */
function Running({ task }: { task: 'read' | 'go' }) {
  return (
    <p className="o-mp-ai__running" role="status">
      <span className="o-mp-ai__spinner" aria-hidden="true" />
      {mt(`ai.running.${task}`)}
    </p>
  );
}

/** Budget state: blocked turns the buttons off; warn draws the chip. Unknown (loading / refused) blocks nothing. */
function useBudget() {
  const q = useOp(aiBudget, {});
  // canRead / canAdvise false = the switch is off or the budget cannot take one more call (unknown: the server decides)
  return { blocked: q.data?.blocked ?? false, warn: q.data?.warn ?? false, canRead: q.data?.canRead ?? true, canAdvise: q.data?.canAdvise ?? true };
}

/** The proposal's outcome sentence when it did not end in a proposal (echec / still en_cours). */
export function Outcome({ status, errorCode }: { status: Run; errorCode: string | null }) {
  if (status === 'echec')
    return (
      <p className="o-mp-refusal" role="alert">
        {mt('ai.outcome.echec', { reason: mt(`ai.failure.${failureKey(errorCode)}`) })}
      </p>
    );
  if (status === 'en_cours')
    return (
      <p className="o-mp-muted" role="status">
        {mt('ai.outcome.en_cours')}
      </p>
    );
  return null;
}

// ---- the advice card ------------------------------------------------------------------------------------

/** The go / no-go advice: recommendation, summary, reasons. Never decides: the form's buttons do. */
export function AdviceCard({ p }: { p: Proposal }) {
  const label = useLabel();
  const a = p.advice;
  if (!a) return <Outcome status={p.status} errorCode={p.errorCode} />;
  const sides = ['pour', 'contre', 'a_verifier'] as const;
  return (
    <section className="o-mp-ai__advice" data-rec={a.recommendation} aria-label={label(mk('ai.advice.title'))}>
      <header className="o-mp-ai__advice-head">
        <h3 className="o-mp-ai__h">{label(mk('ai.advice.title'))}</h3>
        <span className="o-mp-chip" data-tone={a.recommendation === 'go' ? 'green' : a.recommendation === 'no_go' ? 'red' : 'orange'}>
          {label(mk(`ai.advice.rec.${a.recommendation}`))}
        </span>
      </header>
      <p className="o-mp-ai__summary">{a.summary}</p>
      {sides.map((s) => {
        const rows = a.reasons.filter((r) => r.side === s);
        if (rows.length === 0) return null;
        return (
          <div key={s} className="o-mp-ai__reasons" data-side={s}>
            <h4 className="o-mp-ai__h4">{label(mk(`ai.advice.side.${s}`))}</h4>
            <ul>
              {rows.map((r, i) => (
                <li key={i}>{r.text}</li>
              ))}
            </ul>
          </div>
        );
      })}
      <p className="o-mp-ai__decide" role="note">
        <strong>{label(mk('ai.advice.youDecide'))}</strong>
        <span>{label(mk('ai.advice.useButtons'))}</span>
      </p>
    </section>
  );
}

/** The advice of one proposal, read from the server. */
function AdviceOf({ id }: { id: string }) {
  const q = useOp(aiProposalsGet, { id });
  if (q.isPending) return <Loading rows={2} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <AdviceCard p={q.data} />;
}

// ---- the read dialog -----------------------------------------------------------------------------------

/** The sub-folder the AI may read (0141: only "1 Dossier d'appel d'offres" of the tender's folder, and below). */
export const FILE_FOLDER = "1 Dossier d'appel d'offres";

/** That sub-folder then every folder under it (empty when the tender has none). */
export function fileTree(all: readonly { id: string; parentId: string | null; name: string; archived: boolean }[], tenderFolder: string): string[] {
  const top = all.find((f) => f.parentId === tenderFolder && f.name === FILE_FOLDER && !f.archived);
  if (!top) return [];
  const out = [top.id];
  for (let i = 0; i < out.length && out.length < 20; i++) for (const f of all) if (f.parentId === out[i] && !f.archived && !out.includes(f.id)) out.push(f.id);
  return out;
}

const docsInput = (folderId: string): OpInput<typeof driveDocumentsList> => ({ filters: [], groupBy: null, groupKey: null, search: null, sort: { field: 'name', dir: 'asc' }, offset: 0, limit: 80, folderId, tagIds: [], linked: null, docType: null, anyVaultType: false });

/** Picks 1 to 5 PDFs of the tender's "1 Dossier d'appel d'offres" sub-folder, runs the reading, then opens the review. */
export function AiReadDialog({ rec, onClose }: { rec: Tender; onClose: () => void }) {
  const label = useLabel();
  const { transport } = useSession();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [dialogId] = useState(() => crypto.randomUUID());
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [outcome, setOutcome] = useState<{ id: string; status: Run } | null>(null);
  const sending = useRef(false);
  const folders = useOp(driveFoldersList, { includeArchived: false }, { enabled: rec.driveFolderId !== null });
  const tree = rec.driveFolderId && folders.data ? fileTree(folders.data, rec.driveFolderId) : [];
  const folder = tree[0] ?? null;
  const lists = useQueries({ queries: tree.map((f) => ({ queryKey: opKey(driveDocumentsList, docsInput(f)), queryFn: () => client.callOp(driveDocumentsList, docsInput(f)) })) });
  const docs = { isPending: folders.isPending || lists.some((l) => l.isPending), error: folders.error ?? lists.find((l) => l.isError)?.error ?? null };
  const retry = () => (void folders.refetch(), lists.forEach((l) => void l.refetch()));
  const failed = useOp(aiProposalsGet, { id: outcome?.id ?? NO_ID }, { enabled: outcome !== null && outcome.status === 'echec' });
  const pdfs = lists.flatMap((l) => l.data?.rows ?? []).filter((d) => d.mime === 'application/pdf' && d.trashedAt === null);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= 5 ? p : [...p, id]));
  const run = async () => {
    if (sending.current || picked.length === 0) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    setOutcome(null);
    try {
      const documentIds = [...picked].sort();
      const key = contentKey('ai.read', rec.id, { dialogId, documentIds });
      const a = await withTenderEvent(key, (clientEventId) => runAiRoute(transport, '/v1/ai/tender-read', { clientEventId, tenderId: rec.id, documentIds }));
      await queryClient.invalidateQueries({ queryKey: [aiProposalsList.name] });
      await queryClient.invalidateQueries({ queryKey: [aiBudget.name] });
      if (a.status === 'propose') {
        onClose();
        void navigate(proposalPath(a.proposalId));
      } else setOutcome({ id: a.proposalId, status: a.status });
    } catch (e) {
      setError(e);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  let body;
  if (rec.driveFolderId === null) body = <p className="o-mp-muted">{label(mk('ai.noFolder'))}</p>;
  else if (docs.isPending && !docs.error) body = <Loading rows={3} />;
  else if (docs.error) body = <ErrorState error={docs.error} onRetry={retry} />;
  else if (folder === null) body = <p className="o-mp-muted">{label(mk('ai.pick.noSubFolder'))}</p>;
  else if (pdfs.length === 0)
    body = (
      <>
        <Empty help={label(mk('ai.pick.none'))} />
        <Link to={`/a/documents/documents?ws=${folder ?? rec.driveFolderId}`}>{label(mk('ai.pick.openFolder'))}</Link>
      </>
    );
  else
    body = (
      <fieldset className="o-mp-ai__pick" disabled={busy}>
        <legend className="o-mp-muted">{mt('ai.pick.count', { count: picked.length })}</legend>
        {pdfs.map((d) => (
          <label key={d.id} className="o-mp-ai__pick-row">
            <input type="checkbox" checked={picked.includes(d.id)} disabled={!picked.includes(d.id) && picked.length >= 5} onChange={() => toggle(d.id)} />
            <span>{d.name}</span>
          </label>
        ))}
      </fieldset>
    );
  return (
    <Dialog
      title={label(mk('ai.pick.title'))}
      onClose={onClose}
      buttons={[
        { label: label(mk('ai.pick.run')), primary: true, onClick: () => void run(), disabled: busy || picked.length === 0 },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <p className="o-mp-dialog__text o-mp-muted">{label(mk('ai.pick.help'))}</p>
      {body}
      {busy && <Running task="read" />}
      {outcome && <Outcome status={outcome.status} errorCode={failed.data?.errorCode ?? null} />}
      <AiRefusal error={error} />
    </Dialog>
  );
}

// ---- the IA tab ------------------------------------------------------------------------------------------

type Row = OpOutput<typeof aiProposalsList>['rows'][number];

function appliedText(r: Row): string {
  return r.applied ? mt('ai.list.appliedText', r.applied) : '';
}

/** IA tab of the tender form: the two AI buttons (managers, open tender), the advice, the proposals of the tender. */
export function AiPanel({ rec }: { rec: Tender }) {
  const label = useLabel();
  const { transport } = useSession();
  const queryClient = useQueryClient();
  const budget = useBudget();
  const list = useOp(aiProposalsList, { tenderId: rec.id });
  const [reading, setReading] = useState(false);
  const [going, setGoing] = useState(false);
  const aiGate = useAiGate();
  const [goError, setGoError] = useState<unknown>(null);
  const [goRun, setGoRun] = useState<{ id: string; status: Run } | null>(null);
  const goKey = useRef<string | null>(null);
  const can = aiCanRun(rec);
  const readOff = !budget.canRead || going;
  const goOff = !budget.canAdvise || going;
  const rows = list.data?.rows ?? [];
  // the advice shown: the one just asked, else the newest advice still standing
  const latestGo = rows.find((r) => r.task === 'tender_go' && (r.status === 'propose' || r.status === 'accepte'));
  const adviceId = goRun?.status === 'propose' ? goRun.id : goRun === null ? (latestGo?.id ?? null) : null;

  const askGo = async () => {
    if (going) return;
    setGoing(true);
    setGoError(null);
    goKey.current ??= `ai.go:${rec.id}:${crypto.randomUUID()}`;
    try {
      const a = await withTenderEvent(goKey.current, (clientEventId) => runAiRoute(transport, '/v1/ai/tender-go', { clientEventId, tenderId: rec.id }));
      goKey.current = null;
      setGoRun({ id: a.proposalId, status: a.status });
      await queryClient.invalidateQueries({ queryKey: [aiProposalsList.name] });
      await queryClient.invalidateQueries({ queryKey: [aiBudget.name] });
    } catch (e) {
      setGoError(e);
    } finally {
      setGoing(false);
    }
  };

  return (
    <div className="o-mp-tab o-mp-ai">
      {can && (
        <section className="o-mp-ai__run" aria-label={label(mk('tabs.ai'))}>
          <p className="o-mp-muted">{label(mk('ai.help'))}</p>
          <div className="o-mp-buttons">
            <button type="button" className="o-btn o-btn--secondary" disabled={readOff || rec.driveFolderId === null} onClick={() => aiGate(() => setReading(true))}>
              {label(mk('ai.read'))}
            </button>
            <button type="button" className="o-btn o-btn--secondary" disabled={goOff} onClick={() => aiGate(() => void askGo())}>
              {label(mk('ai.go'))}
            </button>
            {budget.blocked ? (
              <span className="o-mp-chip" data-tone="red" role="status">
                {label(mk('ai.budgetBlocked'))}
              </span>
            ) : budget.warn ? (
              <span className="o-mp-chip" data-tone="orange" role="status">
                {label(mk('ai.budgetWarn'))}
              </span>
            ) : null}
          </div>
          {rec.driveFolderId === null && <p className="o-mp-hint">{label(mk('ai.noFolder'))}</p>}
          {going && <Running task="go" />}
          {goRun && goRun.status !== 'propose' && <GoOutcome run={goRun} />}
          <AiRefusal error={goError} />
        </section>
      )}
      {adviceId && <AdviceOf id={adviceId} />}
      <ProposalsTable q={list} />
      {reading && <AiReadDialog rec={rec} onClose={() => setReading(false)} />}
    </div>
  );
}

function GoOutcome({ run }: { run: { id: string; status: Run } }) {
  const q = useOp(aiProposalsGet, { id: run.id }, { enabled: run.status === 'echec' });
  return <Outcome status={run.status} errorCode={q.data?.errorCode ?? null} />;
}

function ProposalsTable({ q }: { q: ReturnType<typeof useOp<typeof aiProposalsList>> }) {
  const label = useLabel();
  if (q.isPending) return <Loading rows={2} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.rows.length === 0) return <Empty help={label(mk('ai.list.empty'))} />;
  return (
    <div className="o-mp-table-wrap" tabIndex={0} role="region" aria-label={label(mk('ai.list.title'))}>
      <table className="o-mp-table" aria-label={label(mk('ai.list.title'))}>
        <thead>
          <tr>
            <th>{label(mk('ai.list.task'))}</th>
            <th>{label(mk('ai.list.status'))}</th>
            <th>{label(mk('ai.list.date'))}</th>
            <th>{label(mk('ai.list.who'))}</th>
            <th>{label(mk('ai.list.applied'))}</th>
            <th className="o-mp-end" />
          </tr>
        </thead>
        <tbody>
          {q.data.rows.map((r) => (
            <tr key={r.id} data-status={r.status}>
              <td>{label(mk(`ai.task.${r.task}`))}</td>
              <td>
                <span className="o-mp-chip" data-tone={statusTone(r.status)}>
                  {label(mk(`ai.status.${r.status}`))}
                </span>
              </td>
              <td dir="ltr">{localText(r.createdAtLocal)}</td>
              <td>{r.createdByName ?? ''}</td>
              <td>{appliedText(r)}</td>
              <td className="o-mp-end">
                <Link to={proposalPath(r.id)}>{label(mk('ai.list.open'))}</Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function statusTone(s: Run): 'green' | 'orange' | 'red' | 'grey' {
  return s === 'accepte' ? 'green' : s === 'propose' ? 'orange' : s === 'echec' ? 'red' : 'grey';
}
