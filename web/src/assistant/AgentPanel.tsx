import '../i18n/ns/assistant';
import { AgentPreview, agentThreadGet, agentThreadsList, TEXT_CHAT_MAX_MESSAGE, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { ApiFailure } from '../api/errors';
import { useApiClient } from '../api/query';
import { cashForecastSold, findAction, grantsAction, grantsApp } from '../apps/registry';
import { grantedRecordPath } from '../apps/record-links';
import { usePermissions, useShellConfig } from '../shell/context';
import { formatBigIntMoney } from '../i18n/format';
import { currentLanguage, withArabic } from '../i18n';
import { pageContext } from './page-context';
import { streamAgent, type AgentEvent } from './AgentStream';

const AgentProposal = lazy(() => withArabic(import('./AgentProposal')));
type Message = Parameters<typeof streamAgent>[0];
type Proposal = Extract<AgentEvent, { kind: 'proposal' }>;
type Citation = Extract<AgentEvent, { kind: 'citation' }>['recordRefs'][number];
type Props = {
  threads: OpOutput<typeof agentThreadsList>;
  onBack: () => void;
  onLink: () => void;
  onCreditsExhausted?: () => void;
  onRefreshCredits?: () => void;
};

// Never use a route supplied by a model or a streamed row.
function handoff(code?: string) {
  switch (code) {
    case 'bank_handoff': return ['comptabilite', 'rapprocher', 'agent.bankLink'] as const;
    case 'document_unavailable':
    case 'manual_only': return ['inbox', 'boite', 'agent.inboxLink'] as const;
    case 'supplier_not_found': return ['achats', 'fournisseurs', 'agent.supplierLink'] as const;
    case 'follow_up_handoff':
    case 'receivables_handoff': return ['finance', 'creances', 'agent.receivablesLink'] as const;
    case 'weekly_handoff': return ['finance', 'resume', 'agent.weeklyLink'] as const;
    case 'forecast_handoff': return ['comptabilite', 'tresorerie-previsionnelle', 'agent.forecastLink'] as const;
    case 'treasury_handoff': return ['finance', 'tresorerie', 'agent.treasuryLink'] as const;
    default: return undefined;
  }
}

/**
 * 2026-12-18: the cash forecast is sold in Pro and Marchés only. Below Pro the server leaves its tools out; an old
 * thread's forecast handoff (or any reply naming it) reads as the neutral blocked answer, with no link.
 */
function planCode(code: string | undefined, granted: ReadonlySet<string>): string | undefined {
  return (code === 'forecast_handoff' || code === 'treasury_handoff') && !cashForecastSold(granted) ? undefined : code;
}

function statusKey(state: string, code?: string) {
  if (code === 'ai_budget_exceeded') return 'budgetReached';
  if (code === 'follow_up_handoff') return 'agent.followUpHandoff';
  if (code === 'receivables_handoff') return 'agent.receivablesHandoff';
  if (code === 'weekly_handoff') return 'agent.weeklyHandoff';
  if (code === 'forecast_handoff') return 'agent.forecastHandoff';
  if (code === 'treasury_handoff') return 'agent.treasuryHandoff';
  if (code === 'document_unavailable') return 'agent.documentUnavailable';
  if (code === 'manual_only') return 'agent.documentManual';
  if (code === 'supplier_not_found') return 'agent.supplierMissing';
  if (code === 'bank_handoff') return 'agent.bankHandoff';
  if (code === 'payment_handoff') return 'agent.paymentHandoff';
  if (code === 'instrument_required') return 'agent.instrumentRequired';
  if (code === 'order_required') return 'agent.orderRequired';
  if (code?.includes('customer')) return 'agent.customer';
  if (code?.includes('item') || code === 'price_required') return 'agent.item';
  switch (state) {
    case 'received': return 'agent.received';
    case 'routed':
    case 'planning': return 'agent.planning';
    case 'tool_read': return 'agent.reading';
    case 'proposing': return 'agent.proposing';
    case 'awaiting_approval': return 'agent.review';
    case 'done': return 'agent.done';
    case 'expired': return 'agentCard.expired';
    case 'blocked': return 'agent.blocked';
    default: return 'agent.failed';
  }
}

export default function AgentPanel({ threads, onBack, onLink, onCreditsExhausted, onRefreshCredits }: Props) {
  const { t } = useTranslation('assistant');
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const { pathname, search } = useLocation();
  const client = useApiClient();
  const cache = useQueryClient();
  const active = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState('');
  const [message, setMessage] = useState<Message>();
  const [threadId, setThreadId] = useState<string>();
  const [proposal, setProposal] = useState<Proposal>();
  const [target, setTarget] = useState<ReturnType<typeof handoff>>();
  const destination = target && findAction(apps, target[0], target[1]);
  const item = target?.[0] === 'inbox' && message?.page?.app === 'inbox' && message.page.action === 'boite'
    ? message.page.recordId : undefined;
  const [documentResult, setDocumentResult] = useState('');
  const [refs, setRefs] = useState<Citation[]>([]);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [resolvedId, setResolvedId] = useState<string>();
  const resolved = proposal && proposal.id === resolvedId;
  const pending = threads.filter(row => row.waitingActions > 0);

  useEffect(() => {
    input.current?.focus();
    return () => active.current?.abort();
  }, []);

  function clear() {
    setMessage(undefined);
    setThreadId(undefined);
    setProposal(undefined);
    setResolvedId(undefined);
    setRefs([]);
    setDocumentResult('');
    setTarget(undefined);
    setStatus('');
    setRetry(false);
    if (scroll.current) scroll.current.scrollTop = 0;
  }

  async function run(task: Message | string) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    clear();
    setBusy(true);
    setStatus(t('agent.reading'));
    try {
      if (typeof task === 'string') {
        const thread = await client.callOp(agentThreadGet, { id: task }, controller.signal);
        const action = thread?.actions.find(a => a.state === 'awaiting_user_approval' && !a.expired && a.canDecide);
        const preview = AgentPreview.safeParse(action?.preview);
        if (!thread || thread.id !== task || !action || !preview.success) {
          setStatus(t('agent.unavailable'));
          return;
        }
        setThreadId(task);
        setProposal({ kind: 'proposal', id: action.id, preview: preview.data });
        setStatus(t('agent.review'));
        return;
      }
      setMessage(task);
      setDraft('');
      await streamAgent(task, controller.signal, event => {
        if (event.kind === 'proposal') setProposal(event);
        else if (event.kind === 'citation') {
          setRefs(previous => [...previous, ...event.recordRefs]);
          const row = event.rows?.[0];
          if (event.tool === 'document.read_extraction' && row) {
            const amount = (value?: number | null) => value == null ? '—' : formatBigIntMoney(BigInt(value));
            setDocumentResult(t('agent.documentAmounts', { total: amount(row.totalCentimes), vat: amount(row.vatCentimes) }));
          }
          if (event.tool === 'document.verify_invoice' && row?.arithmetic) {
            setDocumentResult(t(row.arithmetic.status === 'valid' ? 'agent.documentValid'
              : row.arithmetic.status === 'mismatch' ? 'agent.documentMismatch' : 'agent.documentIncomplete'));
          }
        } else {
          setThreadId(event.threadId);
          const code = event.kind === 'result' ? planCode(event.code, granted) : undefined;
          setTarget(event.kind === 'result' && event.state === 'blocked' ? handoff(code) : undefined);
          setStatus(t(statusKey(event.state, code)));
          if (event.kind === 'result' && event.replay &&
              !['awaiting_approval', 'done', 'blocked', 'failed', 'expired'].includes(event.state)) setRetry(true);
        }
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiFailure && error.status === 402 && error.code === 'AI_CREDITS_EXHAUSTED' && onCreditsExhausted) {
        setStatus(t('budgetReached'));
        onCreditsExhausted();
      } else if (error instanceof ApiFailure && error.code === 'network' && typeof task !== 'string') {
        setRetry(true);
        setStatus(t('agent.interrupted'));
      } else {
        setStatus(t(statusKey('failed', error instanceof ApiFailure ? error.code : undefined)));
      }
    } finally {
      active.current = null;
      setBusy(false);
      if (!controller.signal.aborted) onRefreshCredits?.();
      void cache.invalidateQueries({ queryKey: [agentThreadsList.name] });
    }
  }

  return (
    <>
      <div className="mo-asst-thread" ref={scroll} data-testid="agent-turn" data-thread-id={threadId}>
        {message && <div className="mo-asst-msg mo-asst-msg--user"><bdi className="mo-asst-msg__text">{message.message}</bdi></div>}
        {!resolved && <div role="status" className="mo-asst-msg__text">{status || t('agent.intro')}</div>}
        {documentResult && <p className="mo-asst-msg__text">{documentResult}</p>}
        {target && destination && (target[1] !== 'rapprocher' || granted.has('bank.view'))
          && grantsApp(granted, destination.app) && grantsAction(granted, destination.action) && (
          <Link className="mo-asst-link" to={'/a/' + target[0] + '/' + target[1] + (item ? '?item=' + item : '')} onClick={onLink}>{t(target[2])}</Link>
        )}
        {refs.map(({ type, id }) => {
          const invoice = type === 'invoice';
          const path = grantedRecordPath(apps, granted, type, id);
          if (!path || (!invoice && type !== 'customer')) return null;
          return (
            <div key={id}>
              {invoice && <p>{t('agent.manual')}</p>}
              <Link className="mo-asst-link" to={path} onClick={onLink}>
                {invoice ? t('agent.invoiceLink') : t('agent.customerLink')}
              </Link>
            </div>
          );
        })}
        {proposal && (
          <Suspense fallback={<span>{t('thinking')}</span>}>
            <AgentProposal key={proposal.id} id={proposal.id} preview={proposal.preview} onPending={setDeciding} onResolved={() => {
              setResolvedId(proposal.id);
              void cache.invalidateQueries({ queryKey: [agentThreadsList.name] });
            }} />
          </Suspense>
        )}
        {!proposal && retry && message && (
          <button className="mo-asst-suggestion" type="button" disabled={busy} onClick={() => void run(message)}>{t('agent.retry')}</button>
        )}
        {!status && pending.length > 0 && (
          <>
            <strong>{t('agent.pending')}</strong>
            {pending.map(row => (
              <button key={row.id} type="button" className="mo-asst-suggestion" onClick={() => void run(row.id)}>
                {t('agent.resume', { date: row.lastActivityAtLocal })}
              </button>
            ))}
          </>
        )}
      </div>
      <form className="mo-asst-dock" onSubmit={e => {
        e.preventDefault();
        if (!draft.trim() || busy || proposal) return;
        const page = pageContext(pathname);
        // The inbox opens its document by query string. Forward only one UUID.
        if (page?.app === 'inbox' && page.action === 'boite') {
          delete page.recordId;
          if (pathname === '/a/inbox/boite') {
            const items = new URLSearchParams(search).getAll('item');
            if (items.length === 1 && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(items[0]!))
              page.recordId = items[0]!.toLowerCase();
          }
        }
        void run({ message: draft.trim(), messageId: crypto.randomUUID(), language: currentLanguage(), ...(page && { page }) });
      }}>
        <div className="mo-asst-composer">
          {!proposal && (
            <textarea ref={input} className="mo-asst-input" rows={2} data-testid="agent-message" aria-label={t('agent.label')}
              placeholder={t('agent.example')} maxLength={Math.min(1000, TEXT_CHAT_MAX_MESSAGE)} value={draft}
              disabled={busy} onChange={e => setDraft(e.target.value)} />
          )}
          <div className="mo-asst-composer__bar" style={{ flexWrap: 'wrap' }}>
            <button type="button" className="mo-asst-suggestion" disabled={deciding} onClick={onBack}>{t('agent.back')}</button>
            {proposal ? (
              <button type="button" className="mo-asst-suggestion" disabled={busy || deciding} onClick={() => {
                clear();
                requestAnimationFrame(() => input.current?.focus());
              }}>{t('agent.new')}</button>
            ) : (
              <button type="submit" className="mo-asst-send" data-testid="agent-send" disabled={busy || !draft.trim()}>{t('send')}</button>
            )}
          </div>
        </div>
      </form>
    </>
  );
}
