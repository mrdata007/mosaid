import '../i18n/ns/assistant';

import { AgentRecordRef, z, type AgentPreview } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ApiFailure } from '../api/errors';
import { refreshAfterWrite } from '../api/query';
import { findAction, grantsAction, grantsApp } from '../apps/registry';
import { grantedRecordPath } from '../apps/record-links';
import { useSession } from '../auth/session';
import { withStepUp } from '../auth/step-up';
import { formatBigIntMoney } from '../i18n/format';
import { usePermissions, useShellConfig } from '../shell/context';
import { parseMoney } from '../views/form/parse';

// The form parser owns the accepted dirham suffixes. Probe only the suffix
// so large amounts stay in integer centimes and foreign codes stay visible.
function proposalMoney(centimes: number, currency: string): string {
  const local = parseMoney('0 ' + currency) === 0;
  return formatBigIntMoney(BigInt(centimes), local ? undefined : currency);
}

type Props = { id: string; preview: z.infer<typeof AgentPreview>; onResolved: (state: string) => void; onPending?: (pending: boolean) => void };
type Decision = 'approve' | 'reject';
const answer = z.strictObject({
  state: z.enum(['committing', 'executed', 'rejected', 'expired', 'failed', 'stale']),
  resultRefs: z.array(AgentRecordRef),
});
type Result = z.infer<typeof answer>;
const section: CSSProperties = { display: 'grid', gap: 6, margin: 0, paddingBlockStart: 10, borderBlockStart: '1px solid var(--asst-rule)' };
const pair: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: '2px 10px' };
const muted: CSSProperties = { color: 'var(--asst-muted)' };

// A new proposal can occupy the same slot in the panel. Never carry a previous decision over.
export default function AgentProposal(props: Props) {
  return <Proposal key={props.id} {...props} />;
}

function Proposal({ id, preview, onResolved, onPending }: Props) {
  const { t } = useTranslation('assistant', { keyPrefix: 'agentCard' });
  const session = useSession();
  const query = useQueryClient();
  const { apps } = useShellConfig();
  const granted = usePermissions();
  const titleId = useId();
  const [result, setResult] = useState<Result>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<'denied' | 'decided' | 'unknown'>();
  const [retry, setRetry] = useState<Decision>();
  const busy = useRef(false);
  const events = useRef<Partial<Record<Decision, string>>>({});

  async function decide(decision: Decision) {
    if (busy.current || result || (retry && retry !== decision)) return;
    busy.current = true;
    setPending(true);
    onPending?.(true);
    setError(undefined);
    let response: Result;
    try {
      const clientEventId = events.current[decision] ??= crypto.randomUUID();
      // StepUpDialog belongs to SessionGate. Both requests use the exact same event.
      response = await withStepUp(session, () => session.client.route(
        () => session.transport.post('/v1/agent/actions/' + encodeURIComponent(id) + '/' + decision, { agentVersion: 1, clientEventId }),
        answer,
      ));
    } catch (e) {
      if (e instanceof ApiFailure && e.code === 'pin_required') return;
      if (e instanceof ApiFailure && e.code === 'deadline_passed') {
        response = { state: 'expired', resultRefs: [] };
      } else {
        if (e instanceof ApiFailure && e.code === 'already_decided') setError('decided');
        else if (e instanceof ApiFailure && (e.status === 403 || e.status === 404)) setError('denied');
        else {
          // A lost response can follow a committed action. Offer only a replay of that decision.
          setRetry(decision);
          setError('unknown');
        }
        return;
      }
    } finally {
      busy.current = false;
      setPending(false);
      onPending?.(false);
    }
    if (response.state === 'committing') {
      setRetry(decision);
      setError('unknown');
      return;
    }
    setResult(response);
    if (response.state === 'executed') void refreshAfterWrite(query);
    onResolved(response.state);
  }

  return (
    <article aria-labelledby={titleId} data-testid="agent-proposal" style={{
      display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0, gap: 12, padding: 14, borderRadius: 16,
      border: '1px solid var(--asst-rule-strong)', background: 'var(--asst-surface)', color: 'var(--asst-ink)',
      fontSize: 14, lineHeight: 1.5, textAlign: 'start', overflowWrap: 'anywhere',
    }}>
      <header>
        <h3 id={titleId} style={{ fontSize: 16, margin: 0 }}><bdi>{preview.title}</bdi></h3>
        {preview.summary.map((line, i) => <div style={muted} key={i}><bdi>{line}</bdi></div>)}
      </header>
      {preview.diff.length > 0 && <dl style={section}>
        {preview.diff.map((item, i) => <div key={item.field + i}>
          <dt style={{ fontWeight: 600 }}><bdi>{item.label}</bdi></dt>
          {item.before !== null && <dd style={{ ...muted, margin: 0 }}>{t('before')} <bdi>{item.before}</bdi></dd>}
          <dd style={{ margin: 0 }}>{item.before !== null && <span style={muted}>{t('after')} </span>}<bdi>{item.after ?? '—'}</bdi></dd>
        </div>)}
      </dl>}
      {preview.amounts.length > 0 && <dl style={section}>
        {preview.amounts.map((a, i) => <div key={i} style={{ ...pair, fontWeight: i === preview.amounts.length - 1 ? 700 : 400 }}>
          <dt><bdi>{a.label}</bdi></dt>
          <dd style={{ margin: 0, fontVariantNumeric: 'tabular-nums' }}>
            <bdi dir="ltr">{proposalMoney(a.centimes, a.currency)}</bdi>
          </dd>
        </div>)}
      </dl>}
      {preview.records.length > 0 && <div style={section}>
        {preview.records.map((record, i) => {
          const path = record.id && grantedRecordPath(apps, granted, record.type, record.id);
          return <div key={i} style={pair}>
            <span style={muted}>{t(record.change)}</span>
            {path ? <Link to={path}><bdi>{record.label}</bdi></Link> : <bdi>{record.label}</bdi>}
          </div>;
        })}
      </div>}
      {!result && <>
        {!preview.reversible && <strong>{t('irreversible')}</strong>}
        {preview.needsPin && <span style={muted}>{t('pin')}</span>}
      </>}
      <div role="status" data-testid="agent-decision-status" data-state={result?.state ?? (pending ? 'pending' : error)}>
        {pending ? t('pending') : result && result.state !== 'committing' ? <strong>{t(result.state)}</strong> : null}
      </div>
      {result?.resultRefs.map(ref => {
        if (ref.type === 'journal_draft') {
          const journal = findAction(apps, 'comptabilite', 'journal-cgnc');
          if (!journal || !granted.has('ledger.post_manual') || !granted.has('ledger.view') ||
              !grantsApp(granted, journal.app) || !grantsAction(granted, journal.action)) return null;
          return <Link className="mo-asst-budget__cta" key={ref.type + ref.id}
            to="/a/comptabilite/journal-cgnc?new=OD">{t('openOdDrafts')}</Link>;
        }
        if (ref.type === 'ai_draft') {
          const queue = findAction(apps, 'inbox', 'propositions-ia');
          if (!granted.has('stock.view_movements') || !queue || !grantsApp(granted, queue.app) || !grantsAction(granted, queue.action)) return null;
          return <Link className="mo-asst-budget__cta" key={ref.type + ref.id}
            to="/a/inbox/propositions-ia">{t('openProposals')}</Link>;
        }
        if (ref.type === 'payment_proposal') {
          const queue = findAction(apps, 'comptabilite', 'paiements-proposes');
          if (!queue || !grantsApp(granted, queue.app) || !grantsAction(granted, queue.action)) return null;
          return <Link className="mo-asst-budget__cta" key={ref.type + ref.id}
            to="/a/comptabilite/paiements-proposes">{t('openPayments')}</Link>;
        }
        const path = grantedRecordPath(apps, granted, ref.type, ref.id);
        return path ? <Link className="mo-asst-budget__cta" key={ref.type + ref.id} to={path}>{t('open')}</Link> : null;
      })}
      {error && <div role="alert">{t(error)}</div>}
      {!result && error !== 'decided' && <div className="mo-asst-budget__actions" style={{ flexWrap: 'wrap' }}>
        {(['approve', 'reject'] as const).map(choice => (
          <button key={choice} type="button" data-testid={'agent-' + choice} disabled={pending || (!!retry && retry !== choice)}
            className={'mo-asst-budget__cta' + (choice === 'approve' ? ' mo-asst-budget__cta--primary' : '')}
            style={{ minBlockSize: 44, opacity: pending || (retry && retry !== choice) ? 0.55 : 1 }}
            onClick={() => void decide(choice)}>
            {t(choice)}
          </button>
        ))}
      </div>}
    </article>
  );
}
