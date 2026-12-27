// Boîte de réception › list (Odoo list look): the class counters on the left (inbox.counts; "Tous" without a count,
// as Odoo's search panel), the rows of inbox.list on the right, newest first, "Téléverser" in the control panel.
// ?f=<panel entry> filters, ?p=<page> pages, ?item=<id> opens the item form (item.tsx) under the list it came from.
// A sender without inbox.view lists "Mes envois" (mine = true): the read fields come null and show "—".
import { inboxBinList, inboxCounts, inboxList, inboxRestore } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction, type Crumb } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { ControlPanel } from '../../views/ControlPanel';
import { ChevronIcon } from '../../views/icons-shell';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { BinEvent } from './events';
import { ItemForm } from './item';
import { LinksView } from './LinksView';
import { binAllowed, countOf, inboxCode, linksAllowed, listInput, localText, PAGE_SIZE, PANEL, parsePanel, partnerText, purgeDay, senderOnly, type BinRow, type InboxCode, type PanelFilter, type Row } from './logic';
import { ClassLabel, StatusBadge } from './ui';
import { UploadDialog } from './upload';
import { canImportBill } from './app';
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
  // a phone card starts with its name and leaves out what was not read yet; the table keeps its columns
  const phone = useMediaQuery('(width < 48em)');
  const name = (r: Row) => partnerText(r) ?? (phone ? (r.reference ?? t('item.untitled', { date: localText(r.receivedAtLocal) })) : none);
  const blank = phone ? null : none;
  return (
    <div className="o-list__scroll mo-tfit" tabIndex={0} role="region" aria-label={t('title')}>
      <table data-mobile-rows="mail" className="o-list o-inbox__list">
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
              <td data-rank="6" data-caption={t('col.receivedAt')} className="o-list__cell">
                <span dir="ltr">{localText(r.receivedAtLocal)}</span>
              </td>
              <td data-rank="5" data-caption={t('col.sender')} className="o-list__cell">
                {r.senderName ?? blank}
                {r.external && <span className="o-inbox__ext-badge">{t('external.badge')}</span>}
              </td>
              <td data-rank="2" data-caption={t('col.class')} className="o-list__cell">
                <ClassLabel cls={r.class} />
              </td>
              <td data-rank="1" data-caption={t('col.partner')} className="o-list__cell">{name(r)}</td>
              <td data-rank="7" data-caption={t('col.reference')} className="o-list__cell">{r.reference ?? blank}</td>
              <td data-rank="3" data-caption={t('col.total')} className="o-list__cell" data-num="">
                {r.totalCentimes === null ? blank : <Money centimes={r.totalCentimes} />}
              </td>
              <td data-rank="4" data-caption={t('col.status')} className="o-list__cell">
                <StatusBadge status={r.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The Corbeille: inbox.bin_list as a list, "Restaurer" per row (one event id per row until it works, kept on retry). */
function BinTable() {
  const { t } = useTranslation('inbox');
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const q = useOp(inboxBinList, {});
  const events = useRef(new Map<string, BinEvent>());
  const sending = useRef(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<InboxCode | null>(null);
  const none = t('none');

  async function restore(r: BinRow) {
    if (sending.current) return;
    sending.current = true;
    setBusyId(r.id);
    setRefusal(null);
    let event = events.current.get(r.id);
    if (!event) events.current.set(r.id, (event = new BinEvent()));
    try {
      await client.callOp(inboxRestore, { clientEventId: event.current, id: r.id });
      events.current.delete(r.id);
      toast.success(t('actions.restored'));
      await queryClient.invalidateQueries();
    } catch (e) {
      const code = inboxCode(e);
      event.afterFailure(code);
      setRefusal(code);
      if (code === 'not_found' || code === 'already_decided' || code === 'not_ready') await queryClient.invalidateQueries();
    } finally {
      sending.current = false;
      setBusyId(null);
    }
  }

  let body;
  if (q.isPending) body = <Loading rows={4} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} message={t(`errors.${inboxCode(q.error)}`)} />;
  else if (q.data.length === 0) body = <Empty title={t('bin.empty')} help={t('bin.help')} />;
  else
    body = (
      <div className="o-list__scroll">
        <table className="o-list o-inbox__list" data-bin="">
          <thead>
            <tr>
              <th className="o-list__head">{t('col.receivedAt')}</th>
              <th className="o-list__head">{t('col.sender')}</th>
              <th className="o-list__head">{t('col.class')}</th>
              <th className="o-list__head">{t('bin.binnedAt')}</th>
              <th className="o-list__head">{t('bin.binnedBy')}</th>
              <th className="o-list__head">{t('bin.purgeOn')}</th>
              <th className="o-list__head" />
            </tr>
          </thead>
          <tbody>
            {q.data.map((r) => (
              <tr key={r.id} className="o-list__row" data-item={r.id}>
                <td className="o-list__cell">
                  <span dir="ltr">{localText(r.receivedAtLocal)}</span>
                </td>
                <td className="o-list__cell">
                {r.senderName ?? none}
                {r.external && <span className="o-inbox__ext-badge">{t('external.badge')}</span>}
              </td>
                <td className="o-list__cell">
                  <ClassLabel cls={r.class} />
                </td>
                <td className="o-list__cell">
                  <span dir="ltr">{localText(r.binnedAtLocal)}</span>
                </td>
                <td className="o-list__cell">{r.binnedByName ?? none}</td>
                <td className="o-list__cell">
                  <span dir="ltr">{purgeDay(r.purgeOnLocal)}</span>
                </td>
                <td className="o-list__cell">
                  <button type="button" className="o-btn o-btn--secondary" disabled={busyId !== null} aria-label={t('bin.restoreRow', { date: localText(r.receivedAtLocal) })} onClick={() => void restore(r)}>
                    {t('bin.restore')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  return (
    <>
      {refusal && (
        <p className="o-form-banner o-inbox-item__banner" role="alert" data-tone="danger">
          {t(`errors.${refusal}`)}
        </p>
      )}
      {body}
    </>
  );
}

function Panel({
  active,
  mine,
  binActive,
  linksActive,
  onChoose,
  onBin,
  onLinks,
}: {
  active: PanelFilter;
  mine: boolean;
  binActive: boolean;
  linksActive: boolean;
  onChoose: (f: PanelFilter) => void;
  onBin?: () => void;
  onLinks?: () => void;
}) {
  const { t } = useTranslation('inbox');
  const counts = useOp(inboxCounts, {});
  return (
    <nav className="o-inbox__panel" aria-label={t('panel.title')}>
      <h2 className="o-inbox__panel-title">{t('panel.title')}</h2>
      {counts.isError && <ErrorState error={counts.error} onRetry={() => void counts.refetch()} />}
      <select className="o-inbox__choose o-field__input" aria-label={t('panel.title')}
        value={binActive ? 'bin' : linksActive ? 'links' : active}
        onChange={e => {
          const f = e.target.value;
          if (f === 'bin') onBin?.();
          else if (f === 'links') onLinks?.();
          else onChoose(parsePanel(f));
        }}>
        {PANEL.filter(f => !(mine && f === 'external')).map(f => (
          <option key={f} value={f}>
            {f === 'all' && mine ? t('mine') : t(`panel.${f}`)} {countOf(counts.data, f) ?? ''}
          </option>
        ))}
        {onLinks && <option value="links">{t('links.title')}</option>}
        {onBin && <option value="bin">{t('bin.title')}</option>}
      </select>
      <ul className="o-inbox__filters">
        {PANEL.filter((f) => !(mine && f === 'external')).map((f) => {
          const n = countOf(counts.data, f);
          return (
            <li key={f}>
              <button type="button" className="o-inbox__filter" data-filter={f} aria-current={(!binActive && !linksActive && f === active) || undefined} onClick={() => onChoose(f)}>
                <span className="o-inbox__filter-name">{f === 'all' && mine ? t('mine') : t(`panel.${f}`)}</span>
                {n !== null && n > 0 && <span className="o-inbox__count">{n}</span>}
              </button>
            </li>
          );
        })}
        {onLinks && (
          <li className="o-inbox__bin-entry">
            <button type="button" className="o-inbox__filter" data-filter="links" aria-current={linksActive || undefined} onClick={onLinks}>
              <span className="o-inbox__filter-name">{t('links.title')}</span>
            </button>
          </li>
        )}
        {onBin && (
          <li className="o-inbox__bin-entry">
            <button type="button" className="o-inbox__filter" data-filter="bin" aria-current={binActive || undefined} onClick={onBin}>
              <span className="o-inbox__filter-name">{t('bin.title')}</span>
            </button>
          </li>
        )}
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
  const bin = binAllowed(granted) && params.get('f') === 'bin';
  const links = linksAllowed(granted) && params.get('f') === 'links';
  const billUpload = params.get('upload') === 'bill' && !bin && !links && canImportBill(granted);
  const q = useOp(inboxList, { external: null, ...listInput(f, mine, page) }, { keepPrevious: true, enabled: !bin && !links });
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
    return <ItemForm itemId={open} crumbs={crumbs} onOpen={(id) => set({ item: id })} onBack={() => set({ item: null })} />;
  }

  const rows = q.data ?? [];
  // inbox.list has no total: a full page means there may be a next one
  const more = !bin && !links && rows.length === PAGE_SIZE;
  let body;
  if (bin) body = <BinTable />;
  else if (links) body = <LinksView />;
  else if (q.isPending) body = <Loading rows={6} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (rows.length === 0) body = f === 'all' ? <Empty title={t('empty.title')} help={t('empty.help')} /> : <Empty title={t('empty.filter')} />;
  else body = <InboxTable rows={rows} onOpen={(id) => set({ item: id })} />;

  const pageCrumbs: Crumb[] = bin
    ? [{ label: title, to: base }, { label: t('bin.title') }]
    : links
      ? [{ label: title, to: base }, { label: t('links.title') }]
      : [{ label: title }];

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
            <Breadcrumbs crumbs={pageCrumbs} />
          </>
        }
        end={
          !bin && !links && (page > 1 || more) ? (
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
        <Panel
          active={f}
          mine={mine}
          binActive={bin}
          linksActive={links}
          onChoose={(x) => set({ f: x === 'all' ? null : x, p: null }, true)}
          onBin={binAllowed(granted) ? () => set({ f: 'bin', p: null }, true) : undefined}
          onLinks={linksAllowed(granted) ? () => set({ f: 'links', p: null }, true) : undefined}
        />
        <section className="o-inbox__main" aria-label={title}>
          {body}
        </section>
      </div>
      {(uploading || billUpload) && granted.has('inbox.submit') && (
        <UploadDialog
          onClose={() => {
            setUploading(false);
            if (billUpload) set({ upload: null }, true);
          }}
          onSent={(itemId) => {
            setUploading(false);
            if (billUpload) {
              set({ f: null, p: null, upload: null, item: itemId }, true);
              return;
            }
            // back to "Tous", first page: the new row is on top
            set({ f: null, p: null });
          }}
        />
      )}
    </div>
  );
}
