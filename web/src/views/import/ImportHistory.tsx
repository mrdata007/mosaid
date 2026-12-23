// "Imports récents" (plan §6): the caller's recent jobs of every target (the owner sees everyone's; BUG-11: an
// open test of another kind is listed too, so it can be found and cancelled), newest first, with what was
// imported, "Reprendre" on an open job of his own, "Voir" on the others, and "Annuler" (imports.cancel: lines
// already imported stay). Dates are the server's text (createdAtText, already Moroccan time).
import '../../i18n/ns/views';
import { IMPORT_TARGET_METAS, importsCancel, importsList, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { i18n } from '../../i18n';
import { useApiClient, useOp } from '../../api/query';
import { Dialog } from '../dialog/Dialog';
import { Empty, ErrorState, Loading } from '../states/states';
import { countOf, formatCount, isOpen, problemKey } from './logic';
import '../list/list.css';
import './import.css';
import { tk } from './text';

type Job = OpOutput<typeof importsList>[number];

/** "12 créées · 3 refusées" from a job's counts (the statuses that matter at its stage). */
export function countsText(job: Pick<Job, 'status' | 'counts'>): string {
  const keys = job.status === 'done' || job.status === 'importing' ? ['created', 'updated', 'exists', 'already_imported', 'error'] : ['ok', 'warning', 'error'];
  return keys
    .filter((k) => countOf(job.counts, k) > 0)
    .map((k) => `${formatCount(countOf(job.counts, k))} ${tk(`counts.${k}`).toLocaleLowerCase('fr')}`)
    .join(' · ');
}

/** "Clients", "Factures clients impayées d'ouverture"…: the target's French name (its key if unknown). */
export function targetLabel(key: string): string {
  const metas = IMPORT_TARGET_METAS as Readonly<Record<string, { labelFr: string; labelAr?: string } | undefined>>;
  if (!Object.prototype.hasOwnProperty.call(metas, key)) return key;
  const m = metas[key];
  return (i18n.language === 'ar' && m?.labelAr ? m.labelAr : m?.labelFr) ?? key;
}

export function ImportHistory({ onOpen }: { onOpen: (jobId: string) => void }) {
  const { t } = useTranslation('views');
  const q = useOp(importsList, {});
  const [cancelling, setCancelling] = useState<Job | null>(null);
  if (q.isPending) return <Loading rows={4} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const jobs = q.data;
  if (jobs.length === 0) return <Empty help={t('import.history.empty')} />;
  return (
    <div className="o-import">
      <div className="o-list__scroll">
        <table className="o-list o-import__table">
          <thead>
            <tr>
              <th scope="col">{tk('history.target')}</th>
              <th scope="col">{tk('history.file')}</th>
              <th scope="col">{tk('history.date')}</th>
              <th scope="col">{tk('history.state')}</th>
              <th scope="col">{tk('history.lines')}</th>
              <th scope="col">{tk('history.result')}</th>
              <th scope="col">
                <span className="o-import__sr">{tk('history.resume')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((j) => {
              const open = isOpen(j.status);
              return (
                <tr key={j.id} className="o-list__row" data-status={j.status}>
                  <td>{targetLabel(j.target)}</td>
                  <td>{j.fileName}</td>
                  <td>{j.createdAtText}</td>
                  <td>{tk(`history.jobStatus.${j.status}`)}</td>
                  <td>{formatCount(j.rowCount)}</td>
                  <td>{countsText(j)}</td>
                  <td className="o-import__row-actions">
                    {j.mine && (
                      <button type="button" className={open ? 'o-btn o-btn--primary' : 'o-btn o-btn--secondary'} onClick={() => onOpen(j.id)}>
                        {tk(open ? 'history.resume' : 'history.open')}
                      </button>
                    )}
                    {open && (
                      <button type="button" className="o-btn o-btn--secondary" onClick={() => setCancelling(j)}>
                        {tk('history.cancel')}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {cancelling && <CancelDialog job={cancelling} onClose={() => setCancelling(null)} />}
    </div>
  );
}

function CancelDialog({ job, onClose }: { job: Job; onClose: () => void }) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function confirm() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      await client.callOp(importsCancel, { jobId: job.id });
      await queryClient.invalidateQueries({ queryKey: [importsList.name] });
      onClose();
    } catch (e) {
      setProblem(problemKey(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={tk('history.cancelTitle')}
      onClose={onClose}
      buttons={[
        { label: tk('history.cancelConfirm'), destructive: true, disabled: busy, onClick: () => void confirm() },
        { label: tk('history.keep'), onClick: onClose },
      ]}
    >
      <p className="o-dialog__text">
        <span className="o-import__strong">{job.fileName}</span>
        <span className="o-import__dash">{tk('history.cancelBody')}</span>
      </p>
      {problem && (
        <p className="o-import__problem" role="alert">
          {tk(`errors.${problem}`)}
        </p>
      )}
    </Dialog>
  );
}
