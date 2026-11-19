// Boîte de réception › list (Odoo list look): the class counters on the left (inbox.counts; "Tous" without a count,
// as Odoo's search panel), the rows of inbox.list on the right, newest first, "Téléverser" in the control panel.
// ?f=<panel entry> filters, ?p=<page> pages, ?item=<id> opens the item form (item.tsx) under the list it came from.
// A sender without inbox.view lists "Mes envois" (mine = true): the read fields come null and show "—".
import { inboxCounts, inboxList } from '@erp/contract';
import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction, type Crumb } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { ChevronIcon } from '../../views/icons-shell';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { ItemForm } from './item';
import { countOf, listInput, localText, PAGE_SIZE, PANEL, parsePanel, partnerText, senderOnly, type PanelFilter, type Row } from './logic';
import { ClassLabel, StatusBadge } from './ui';
import { UploadDialog } from './upload';
import './inbox.css';

const rowKey = (open: () => void) => (e: KeyboardEvent) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    open();
  }
};

function InboxTable({ rows, onOpen }: { rows: Row[]; onOpen: (id: string) => void }) {
  const { t } = useTranslation('inbox');
  const none = t('none');
  return (
    <div className="o-list__scroll">
      <table className="o-list o-inbox__list">
        <thead>
          <tr>
            <th className="o-list__head">{t('col.receivedAt')}</th>
            <th className="o-list__head">{t('col.sender')}</th>
            <th className="o-list__head">{t('col.class')}</th>
            <th className="o-list__head">{t('col.partner')}</th>
            <th className="o-list__head">{t('col.reference')}</th>
            <th className="o-list__head" data-num="">
              {t('col.total')}
            </th>
            <th className="o-list__head">{t('col.status')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="o-list__row" tabIndex={0} data-item={r.id} data-unread={r.class === null || undefined} onClick={() => onOpen(r.id)} onKeyDown={rowKey(() => onOpen(r.id))}>
              <td className="o-list__cell">
                <span dir="ltr">{localText(r.receivedAtLocal)}</span>
              </td>
              <td className="o-list__cell">{r.senderName ?? none}</td>
              <td className="o-list__cell">
                <ClassLabel cls={r.class} />
              </td>
              <td className="o-list__cell">{partnerText(r) ?? none}</td>
              <td className="o-list__cell">{r.reference ?? none}</td>
              <td className="o-list__cell" data-num="">
                {r.totalCentimes === null ? none : <Money centimes={r.totalCentimes} />}
              </td>
              <td className="o-list__cell">
                <StatusBadge status={r.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Panel({ active, mine, onChoose }: { active: PanelFilter; mine: boolean; onChoose: (f: PanelFilter) => void }) {
  const { t } = useTranslation('inbox');
  const counts = useOp(inboxCounts, {});
  return (
    <nav className="o-inbox__panel" aria-label={t('panel.title')}>
      <h2 className="o-inbox__panel-title">{t('panel.title')}</h2>
      {counts.isError && <ErrorState error={counts.error} onRetry={() => void counts.refetch()} />}
      <ul className="o-inbox__filters">
        {PANEL.map((f) => {
          const n = countOf(counts.data, f);
          return (
            <li key={f}>
              <button type="button" className="o-inbox__filter" data-filter={f} aria-current={f === active || undefined} onClick={() => onChoose(f)}>
                <span className="o-inbox__filter-name">{f === 'all' && mine ? t('mine') : t(`panel.${f}`)}</span>
                {n !== null && n > 0 && <span className="o-inbox__count">{n}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function InboxPage() {
  const { t } = useTranslation('inbox');
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const [params, setParams] = useSearchParams();
  const [uploading, setUploading] = useState(false);
  const mine = senderOnly(granted);
  const f = parsePanel(params.get('f'));
  const page = Math.max(1, Number(params.get('p')) || 1);
  const open = params.get('item');
  const q = useOp(inboxList, listInput(f, mine, page), { keepPrevious: true });
  const title = mine ? t('mine') : label(a.action.titleKey);
  const base = `/a/${a.app.id}/${a.actionId}`;

  const set = (patch: Record<string, string | null>, replace = false) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v === null) p.delete(k);
    else p.set(k, v);
    setParams(p, { replace });
  };

  if (open) {
    const back = new URLSearchParams(params);
    back.delete('item');
    const qs = back.toString();
    const crumbs = (itemTitle: string): Crumb[] => [{ label: title, to: `${base}${qs ? `?${qs}` : ''}` }, { label: itemTitle }];
    return <ItemForm itemId={open} crumbs={crumbs} onOpen={(id) => set({ item: id })} />;
  }

  const rows = q.data ?? [];
  // inbox.list has no total: a full page means there may be a next one
  const more = rows.length === PAGE_SIZE;
  let body;
  if (q.isPending) body = <Loading rows={6} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (rows.length === 0) body = f === 'all' ? <Empty title={t('empty.title')} help={t('empty.help')} /> : <Empty title={t('empty.filter')} />;
  else body = <InboxTable rows={rows} onOpen={(id) => set({ item: id })} />;

  return (
    <div className="o-list-view o-inbox">
      <ControlPanel
        start={
          <>
            {granted.has('inbox.submit') && (
              <button type="button" className="o-btn o-btn--primary o-inbox__upload" onClick={() => setUploading(true)}>
                {t('upload.button')}
              </button>
            )}
            <Breadcrumbs crumbs={[{ label: title }]} />
          </>
        }
        end={
          page > 1 || more ? (
            <span className="o-inbox__pager" role="group" aria-label={t('pager.label')}>
              <span className="o-inbox__pager-value">{t('pager.page', { n: page })}</span>
              <button type="button" className="o-btn o-btn--secondary" aria-label={t('pager.prev')} disabled={page === 1} onClick={() => set({ p: page === 2 ? null : String(page - 1) })}>
                <ChevronIcon className="o-inbox__prev" />
              </button>
              <button type="button" className="o-btn o-btn--secondary" aria-label={t('pager.next')} disabled={!more} onClick={() => set({ p: String(page + 1) })}>
                <ChevronIcon />
              </button>
            </span>
          ) : undefined
        }
      />
      <div className="o-inbox__body">
        <Panel active={f} mine={mine} onChoose={(x) => set({ f: x === 'all' ? null : x, p: null }, true)} />
        <main className="o-inbox__main" aria-label={title}>
          {body}
        </main>
      </div>
      {uploading && (
        <UploadDialog
          onClose={() => setUploading(false)}
          onSent={() => {
            setUploading(false);
            // back to "Tous", first page: the new row is on top
            set({ f: null, p: null });
          }}
        />
      )}
    </div>
  );
}
