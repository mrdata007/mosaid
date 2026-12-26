import { checksDecideMany } from '@erp/contract';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApiClient } from '../../api/query';
import { Dialog } from '../../views/dialog/Dialog';
import { makeChunks, sendChunks, type Chunk, type ChunkResult, type Selected } from './bulk';

interface Run {
  cards: Selected[];
  chunks: Chunk[];
  replies: ChunkResult[];
}
interface Props {
  selected: Map<string, Selected>;
  selecting: boolean;
  onClear: () => void;
  onProcessed: (ids: string[]) => void;
  onBusy: (busy: boolean) => void;
}

export function BulkActions({ selected, selecting, onClear, onProcessed, onBusy }: Props) {
  const { t } = useTranslation('verification');
  const api = useApiClient();
  const [approve, setApprove] = useState<boolean | null>(null);
  const [note, setNote] = useState('');
  const [run, setRun] = useState<Run | null>(null);
  const [phase, setPhase] = useState<'running' | 'stopping' | 'finished' | 'error'>('finished');
  const locked = useRef(false);
  const stop = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; stop.current = true; };
  }, []);

  async function submit(job: Run) {
    if (locked.current) return;
    locked.current = true;
    stop.current = false;
    onBusy(true);
    setApprove(null);
    setPhase('running');
    setRun(job);
    const replies = [...job.replies];
    try {
      await sendChunks(job.chunks, replies.length, chunk => api.callOp(checksDecideMany, chunk), reply => {
        replies.push(reply);
        if (mounted.current) setRun({ ...job, replies: [...replies] });
      }, () => stop.current);
      if (mounted.current) setPhase('finished');
    } catch {
      if (mounted.current) setPhase('error');
    } finally {
      locked.current = false;
      if (mounted.current) onProcessed(replies.flatMap(r => r.results.map(i => i.checkId)));
    }
  }

  function confirm() {
    if (approve === null || (!approve && !note.trim())) return;
    const cards = [...selected.values()];
    void submit({ cards, chunks: makeChunks(cards, approve, note.trim() || null), replies: [] });
  }
  const close = () => { setRun(null); onBusy(false); };
  if (run) {
    const running = phase === 'running' || phase === 'stopping';
    const results = run.replies.flatMap(r => r.results);
    const counts = { approved: 0, rejected: 0, skipped: 0 };
    for (const r of run.replies) for (const k of ['approved','rejected','skipped'] as const) counts[k] += r.counts[k];
    const skipped = results.filter(r => r.outcome !== 'approved' && r.outcome !== 'rejected');
    const cards = new Map(run.cards.map((c, i) => [c.checkId, { ...c, number: i + 1 }]));
    return <Dialog title={t(running ? 'bulk.progress' : 'bulk.result')} onClose={() => { if (!running) close(); }}
      buttons={running ? [{ label: t('bulk.stop'), disabled: phase === 'stopping', onClick: () => { stop.current = true; setPhase('stopping'); } }] : [
        ...(phase === 'error' ? [{ label: t('review.retry'), primary: true, onClick: () => void submit(run) }] : []),
        { label: t('bulk.back'), onClick: close },
      ]}>
      <div className="o-verif__result" aria-live="polite">
        <progress max={run.cards.length} value={results.length} aria-label={t('bulk.progress')} />
        <span dir="ltr">{t('bulk.completed', { n: results.length, total: run.cards.length })}</span>
        {phase === 'error' && <p role="alert">{t('bulk.interrupted')}</p>}
        <p>{t('bulk.approved', { count: counts.approved })}</p>
        <p>{t('bulk.rejected', { count: counts.rejected })}</p>
        <p>{t('bulk.skipped', { count: counts.skipped })}</p>
        {!running && results.length < run.cards.length && <p>{t('bulk.remaining', { count: run.cards.length - results.length })}</p>}
        {skipped.length > 0 && <ul>{skipped.map(r => {
          if (r.outcome === 'approved' || r.outcome === 'rejected') return null;
          const card = cards.get(r.checkId)!;
          const label = <bdi>{card.label || t('bulk.card', { type: t(`subject.${card.type}`), n: card.number })}</bdi>;
          return <li key={r.checkId}>{r.outcome === 'not_found' ? label : <Link to={'/a/verification/attente?c=' + r.checkId} onClick={close}>{label}</Link>}<span className="o-verif__hint">{t(`bulk.outcomes.${r.outcome}`)}</span></li>;
        })}</ul>}
      </div>
    </Dialog>;
  }
  if (!selected.size) return null;
  return <>
    <div className="o-verif__bulk" role="region" aria-busy={selecting} aria-label={t('bulk.selection')}>
      <strong>{t('bulk.selected', { count: selected.size })}</strong>
      <button type="button" className="o-btn" disabled={selecting} onClick={onClear}>{t('bulk.clear')}</button>
      <button type="button" className="o-btn o-btn--primary" disabled={selecting} onClick={() => { setNote(''); setApprove(true); }}>{t('bulk.approve')}</button>
      <button type="button" className="o-btn o-btn--secondary" disabled={selecting} onClick={() => { setNote(''); setApprove(false); }}>{t('bulk.reject')}</button>
    </div>
    {approve !== null && <Dialog title={t(approve ? 'bulk.approve' : 'bulk.reject')} onClose={() => setApprove(null)}
      buttons={[{ label: t(approve ? 'bulk.confirm' : 'bulk.reject'), primary: approve, destructive: !approve, disabled: !approve && !note.trim(), onClick: confirm },
        { label: t('rejectDialog.cancel'), onClick: () => setApprove(null) }]}>
      <ul>{(['customer','supplier'] as const).map(type => {
        const n = [...selected.values()].filter(c => c.type === type).length;
        return n > 0 && <li key={type}>{t('bulk.byType', { type: t(`subject.${type}`), n })}</li>;
      })}</ul>
      {!approve && <label>{t('rejectDialog.reason')}<textarea className="o-field__input" required maxLength={500} value={note}
        onChange={e => setNote(e.target.value)} /></label>}
    </Dialog>}
  </>;
}
