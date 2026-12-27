// Boîte de réception › Propositions de Mosaid IA (1310): what the assistant prepared and a person decides.
// ai_drafts.list shows only what the caller may see (per kind, server side). Buttons follow the person's codes:
// a transfer is validated with stock.post (the client asks the PIN: the op is stepUp), a partner accepted with
// partners.edit, a filing with drive.upload; refusing needs the same code (or being its author: the server says).
import { folderNameLabel } from '../documents/folder-label';
import { aiDraftsAccept, aiDraftsAcceptTransfer, aiDraftsList, aiDraftsReject, type AiDraftRow, type z } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { formatQty } from '../../views/list/widgets';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { localText } from './logic';
import { unitLabel } from '../../i18n/seed-label';
import { locationLabel } from '../inventaire/location-label';

type Draft = z.infer<typeof AiDraftRow>;

const KNOWN = ['already_decided', 'insufficient_stock', 'duplicate_partner', 'not_found', 'forbidden', 'read_only', 'network', 'batch_required'] as const;
type ProposalCode = (typeof KNOWN)[number] | 'other';

/** The sentence key of a refusal. Pure. */
export function proposalCode(e: unknown): ProposalCode {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  if (e.code === 'account_read_only' || e.code === 'account_blocked') return 'read_only';
  if (e.status === 403) return 'forbidden';
  if (e.status === 404) return 'not_found';
  return (KNOWN as readonly string[]).includes(e.code) ? (e.code as ProposalCode) : 'other';
}

/** The code that decides a proposal of this kind (the server checks it again). Pure. */
export function decideCode(kind: Draft['kind']): string {
  return kind === 'transfer' ? 'stock.post' : kind === 'partner' ? 'partners.edit' : 'drive.upload';
}

/** Use the stock list's precision, but never round a proposed movement before approval. */
export function proposalQuantity(value: string, rtl: boolean): string {
  const [whole, fraction = ''] = value.split('.');
  const qty = fraction.length <= 3 ? formatQty(value) : `${formatQty(whole!).split(',')[0]},${fraction}`;
  return rtl ? `\u2066${qty}\u2069` : qty;
}

function Summary({ d }: { d: Draft }) {
  const { t, i18n } = useTranslation('inbox');
  if (d.transfer) {
    return (
      <>
        <p className="o-proposal__title">{t('proposals.transfer.title', { from: locationLabel(d.transfer.fromLocationName ?? '—'), to: locationLabel(d.transfer.toLocationName ?? '—') })}</p>
        <ul className="o-proposal__lines">
          {d.transfer.lines.map((l, i) => (
            <li key={`${l.itemId}-${i}`}>
              {t('proposals.transfer.line', { item: l.itemName ?? '—', qty: proposalQuantity(l.qtyBase, i18n.dir() === 'rtl'), unit: unitLabel(l.unitCode ?? '', l.qtyBase) })}
              {l.batchNumber ? ` (${t('proposals.transfer.batch', { batch: l.batchNumber })})` : ''}
            </li>
          ))}
        </ul>
      </>
    );
  }
  if (d.partner) {
    const p = d.partner;
    return (
      <>
        <p className="o-proposal__title">{t(p.partnerKind === 'customer' ? 'proposals.partner.customer' : 'proposals.partner.supplier', { name: p.name })}</p>
        <p className="o-proposal__meta">
          {[p.ice ? t('proposals.partner.ice', { ice: p.ice }) : null, p.city, p.legalName, p.phone].filter(Boolean).join(' · ') || t('proposals.partner.noDetails')}
        </p>
      </>
    );
  }
  if (d.filing) {
    const f = d.filing;
    const what = [
      f.folderName ? t('proposals.filing.folder', { folder: folderNameLabel(f.folderName) }) : null,
      f.tags.length > 0 ? t('proposals.filing.tags', { tags: f.tags.map((x) => x.name).join(', ') }) : null,
      f.recordType ? t('proposals.filing.link') : null,
    ].filter(Boolean);
    return (
      <>
        <p className="o-proposal__title">{t('proposals.filing.title', { name: f.documentName ?? '—', current: f.currentFolderName ?? '—' })}</p>
        <p className="o-proposal__meta">{what.join(' · ')}</p>
      </>
    );
  }
  return null;
}

function ProposalCard({ d, busy, onAccept, onReject }: { d: Draft; busy: boolean; onAccept: () => void; onReject: () => void }) {
  const { t } = useTranslation('inbox');
  const granted = usePermissions();
  const canDecide = granted.has(decideCode(d.kind));
  return (
    <li className="o-proposal" data-proposal={d.id} data-kind={d.kind}>
      <span className="o-proposal__kind">{t(`proposals.kind.${d.kind}`)}</span>
      <Summary d={d} />
      {d.note && <p className="o-proposal__note">{d.note}</p>}
      <p className="o-proposal__by">
        {t('proposals.by', { name: d.createdByName ?? '—', at: localText(d.createdAtLocal) })}
      </p>
      <div className="o-proposal__actions">
        {canDecide && (
          <button type="button" className="o-btn o-btn--primary" disabled={busy} onClick={onAccept}>
            {d.kind === 'transfer' ? t('proposals.validateTransfer') : t('proposals.accept')}
          </button>
        )}
        <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={onReject}>
          {t('proposals.reject')}
        </button>
      </div>
      {d.kind === 'transfer' && canDecide && <p className="o-proposal__hint">{t('proposals.transfer.pinHint')}</p>}
    </li>
  );
}

export function ProposalsPage() {
  const a = useAction();
  const { t } = useTranslation('inbox');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const q = useOp(aiDraftsList, { status: 'proposed' });
  const [busy, setBusy] = useState<string | null>(null);
  // One clientEventId per transfer validation, kept after a failure of unknown outcome (a retry never moves twice).
  const events = useRef(new Map<string, string>());

  async function decide(d: Draft, accept: boolean) {
    if (busy) return;
    setBusy(d.id);
    try {
      if (!accept) {
        await client.callOp(aiDraftsReject, { id: d.id, reason: null });
        toast.success(t('proposals.rejected'));
      } else if (d.kind === 'transfer') {
        const ev = events.current.get(d.id) ?? crypto.randomUUID();
        events.current.set(d.id, ev);
        await client.callOp(aiDraftsAcceptTransfer, { clientEventId: ev, id: d.id });
        events.current.delete(d.id);
        toast.success(t('proposals.transfer.done'));
      } else {
        await client.callOp(aiDraftsAccept, { id: d.id });
        toast.success(t(d.kind === 'partner' ? 'proposals.partner.done' : 'proposals.filing.done'));
      }
      await queryClient.invalidateQueries();
    } catch (e) {
      const code = proposalCode(e);
      // A refusal that wrote nothing: a new attempt gets a new event.
      if (code !== 'network' && code !== 'other') events.current.delete(d.id);
      toast.warning(t(`proposals.errors.${code}`));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="o-list-view">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content o-proposals">
        <p className="o-inbox__muted">{t('proposals.help')}</p>
        {q.isPending ? (
          <Loading rows={3} />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : q.data.length === 0 ? (
          <Empty title={t('proposals.empty.title')} help={t('proposals.empty.help')} />
        ) : (
          <ul className="o-proposals__list">
            {q.data.map((d) => (
              <ProposalCard key={d.id} d={d} busy={busy !== null} onAccept={() => void decide(d, true)} onReject={() => void decide(d, false)} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
