// /whatsapp and /whatsapp/:id — the messages sent to Mosaid's WhatsApp number. Wide screen: the conversations beside the
// open one. Phone: one at a time, the answer box above the keyboard. Role exploitation and up (the server refuses too).
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useParams } from 'react-router';
import { Pager } from '../../views/Pager';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { WA_PAGE_SIZE, type AdminWaListAnswer, type z } from '@erp/contract';
import { adminErrorKey } from '../api';
import { useAdminSession } from '../session';
import { ownDrafts } from './drafts';
import { useDates, useT } from './i18n';
import { LIST_MS, useLive } from './live';
import { contactName, previewOf, type WaRow } from './model';
import { Thread } from './Thread';
import './whatsapp.css';

type Filter = 'all' | 'unread';

/**
 * A phone's keyboard covers the bottom of the page without making it smaller. While it is open the inbox takes exactly
 * the part of the screen that is left (visualViewport), so the answer box sits on top of the keyboard.
 */
function useKeyboardRoom() {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    const el = root.current;
    if (!vv || !el) return;
    const fit = () => {
      const open = vv.scale < 1.05 && window.innerHeight - vv.height > 120;
      el.toggleAttribute('data-keyboard', open);
      el.style.setProperty('--wa-top', `${Math.round(vv.offsetTop)}px`);
      el.style.setProperty('--wa-room', `${Math.round(vv.height)}px`);
    };
    fit();
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    return () => {
      vv.removeEventListener('resize', fit);
      vv.removeEventListener('scroll', fit);
    };
  }, []);
  return root;
}

function Row({ row, open }: { row: WaRow; open: boolean }) {
  const t = useT();
  const dates = useDates();
  const said = previewOf(row.preview, t);
  return (
    <li>
      <Link className="mo-wa-row" to={`/whatsapp/${row.id}`} aria-current={open ? 'page' : undefined} data-unread={row.unread > 0 || undefined}>
        <span className="mo-wa-row__name">
          <bdi className="mo-wa-clip">{contactName(row, t)}</bdi>
        </span>
        <time className="mo-wa-meta" dateTime={row.lastMessageAt}>
          {dates.short(row.lastMessageAt)}
        </time>
        {row.companies.length > 0 && (
          <span className="mo-wa-row__co">
            <bdi className="mo-wa-clip">{row.companies.map((c) => c.name).join(', ')}</bdi>
          </span>
        )}
        <span className="mo-wa-row__text">
          {said.who && <span>{said.who} </span>}
          <bdi className="mo-wa-clip">{said.text}</bdi>
        </span>
        {row.unread > 0 && (
          <span className="mo-wa-count">
            <span aria-hidden="true">{row.unread > 99 ? '99+' : row.unread}</span>
            <span className="mo-wa-sr">{t('list.newCount', { n: row.unread })}</span>
          </span>
        )}
      </Link>
    </li>
  );
}

export function WhatsAppPage() {
  const { canWrite, session } = useAdminSession();
  const staffId = session?.staffId ?? '';
  useEffect(() => {
    ownDrafts(staffId);
  }, [staffId]);
  return canWrite ? <Inbox /> : <Navigate to="/apercu" replace />;
}

function Inbox() {
  const t = useT();
  const admin = useTranslation('admin').t;
  const { id } = useParams();
  const [filter, setFilter] = useState<Filter>('all');
  const [page, setPage] = useState(1);
  const list = useLive<z.output<typeof AdminWaListAnswer>>(`/whatsapp/conversations?filter=${filter}&page=${page}`, LIST_MS);
  const root = useKeyboardRoom();
  const rows = list.data?.rows;
  const total = list.data?.total ?? 0;

  return (
    <div className="mo-wa" ref={root} data-open={id ? '' : undefined}>
      <section className="mo-wa-list" aria-label={t('list.label')}>
        <div className="mo-wa-list__top">
          <h1 className="mo-wa-title">{t('title')}</h1>
          <div className="mo-wa-filter" role="group" aria-label={t('list.filter')}>
            {(['all', 'unread'] as const).map((f) => (
              <button
                key={f}
                type="button"
                className="mo-wa-tap"
                aria-pressed={filter === f}
                onClick={() => {
                  setFilter(f);
                  setPage(1);
                }}
              >
                {t(`list.${f}`)}
              </button>
            ))}
          </div>
        </div>
        <div className="mo-wa-list__scroll">
          {rows && list.error !== null && (
            <p className="mo-wa-offline" role="status">
              {t('offline')}
            </p>
          )}
          {!rows ? (
            list.error ? (
              <ErrorState error={list.error} message={admin(adminErrorKey(list.error))} onRetry={list.reload} />
            ) : (
              <Loading />
            )
          ) : rows.length === 0 ? (
            filter === 'unread' ? (
              <Empty title={t('list.emptyUnread')} />
            ) : (
              <Empty title={t('list.empty')} help={t('list.emptyHelp')} />
            )
          ) : (
            <ul className="mo-wa-rows">
              {rows.map((r) => (
                <Row key={r.id} row={r} open={r.id === id} />
              ))}
            </ul>
          )}
          {total > WA_PAGE_SIZE && <Pager page={page} pageSize={WA_PAGE_SIZE} total={total} onPage={setPage} />}
        </div>
      </section>
      <section className="mo-wa-thread" aria-label={t('thread.messages')}>
        {id ? <Thread key={id} id={id} /> : <Empty title={t('list.choose')} help={t('list.chooseHelp')} />}
      </section>
    </div>
  );
}
