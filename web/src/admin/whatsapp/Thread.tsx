// One conversation: who it is, the messages (the last ones first on screen, older ones on request), the answer box.
// Refreshed every 6 seconds. The reader stays where he is when something arrives; "read" goes up to the last message he
// has on screen, so one that arrives while he reads further up stays unread.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { moroccoDay } from '@erp/contract';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { Dropdown } from '../../views/Dropdown';
import { MoreIcon } from '../../views/icons';
import { ChevronIcon } from '../../views/icons-shell';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import { AdminFailure, adminErrorKey } from '../api';
import { SafeReasonDialog } from '../SafeReasonDialog';
import { useAdminSession } from '../session';
import { useSafeWrite } from '../useSafeWrite';
import { Bubble } from './Bubble';
import { Composer, type BoxHandle } from './Composer';
import { takeBack } from './drafts';
import { useDates, useT } from './i18n';
import { announceChange, isAwake, isGone, THREAD_MS, useLive } from './live';
import { contactName, lastShown, mergeShown, untilText, type Shown, type WaThread } from './model';

const NEAR_END_PX = 80;
/** Below this the header has no room for its two actions on one line: they go behind « ⋯ ». */
const NARROW = '(width < 68em)';

function Header({ head, onDeleted }: { head: WaThread; onDeleted: () => void }) {
  const t = useT();
  const admin = useTranslation('admin').t;
  const s = useAdminSession();
  const toast = useToast();
  const [paused, setPaused] = useState<boolean | null>(null); // what was just asked, until the server says it
  const [deleting, setDeleting] = useState(false);
  const safe = useSafeWrite(null, announceChange, t('remove.checkFirst'));
  const base = `/whatsapp/conversations/${encodeURIComponent(head.id)}`;
  const name = contactName(head, t);
  const narrow = useMediaQuery(NARROW);
  const botOn = !(paused ?? head.botPaused);
  const askDelete = () => {
    safe.begin(head.id);
    setDeleting(true);
  };

  async function setBot(next: boolean) {
    if (paused !== null) return;
    setPaused(next);
    try {
      await s.api.post(`${base}/bot`, { clientEventId: crypto.randomUUID(), paused: next });
      announceChange();
    } catch (e) {
      toast.warning(admin(adminErrorKey(e)));
    }
    setPaused(null);
  }
  async function remove(reason: string) {
    if (await safe.run(head.id, (clientEventId) => s.api.write(`${base}/delete`, {}, { reason, clientEventId }))) {
      setDeleting(false);
      toast.success(t('remove.done'));
      announceChange();
      onDeleted();
    }
  }

  return (
    <header className="mo-wa-head">
      <Link className="o-btn o-btn--secondary mo-wa-back mo-wa-tap" to="/whatsapp" aria-label={t('thread.back')}>
        <ChevronIcon />
      </Link>
      <div className="mo-wa-head__who">
        <h2 className="mo-wa-head__name">
          <bdi className="mo-wa-clip">{name}</bdi>
        </h2>
        <p className="mo-wa-head__more">
          {head.phone && (
            <a href={`tel:${head.phone}`} dir="ltr">
              {head.phone}
            </a>
          )}
          {head.companies.map((c) => (
            <Link key={c.id} to={`/entreprises/${c.id}`} dir="auto">
              {c.name}
            </Link>
          ))}
        </p>
      </div>
      {narrow ? (
        <Dropdown label={t('thread.more')} button={<MoreIcon />} buttonClassName="o-btn o-btn--secondary mo-wa-more" menuClassName="o-menu mo-wa-menu" align="end">
          {(close) => (
            <>
              <button type="button" role="menuitemcheckbox" aria-checked={botOn} aria-disabled={paused !== null} className="o-menu__item" onClick={() => void setBot(botOn)}>
                <input type="checkbox" className="mo-wa-check" checked={botOn} readOnly tabIndex={-1} aria-hidden="true" />
                <span>
                  {t('bot.label')}
                  <small className="mo-wa-meta">{t('bot.help')}</small>
                </span>
              </button>
              {s.isAdmin && (
                <button
                  type="button"
                  role="menuitem"
                  className="o-menu__item"
                  onClick={() => {
                    close();
                    askDelete();
                  }}
                >
                  {t('remove.open')}
                </button>
              )}
            </>
          )}
        </Dropdown>
      ) : (
        <div className="mo-wa-head__acts">
          <label className="mo-wa-bot">
            <input type="checkbox" role="switch" checked={botOn} disabled={paused !== null} onChange={() => void setBot(botOn)} />
            <span>
              {t('bot.label')}
              <small className="mo-wa-meta">{t('bot.help')}</small>
            </span>
          </label>
          {s.isAdmin && (
            <button type="button" className="o-btn o-btn--secondary mo-wa-tap" onClick={askDelete}>
              {t('remove.open')}
            </button>
          )}
        </div>
      )}
      {deleting && (
        <SafeReasonDialog safe={safe} title={t('remove.title', { name })} onClose={() => setDeleting(false)} onConfirm={(reason) => void remove(reason)}>
          <p>{t('remove.help')}</p>
        </SafeReasonDialog>
      )}
    </header>
  );
}

export function Thread({ id }: { id: string }) {
  const t = useT();
  const admin = useTranslation('admin').t;
  const dates = useDates();
  const { api } = useAdminSession();
  const navigate = useNavigate();
  const path = `/whatsapp/conversations/${encodeURIComponent(id)}`;
  const live = useLive<WaThread>(path, THREAD_MS);
  const [shown, setShown] = useState<Shown | null>(null);
  const [seen, setSeen] = useState<WaThread | null>(null);
  const [olderState, setOlderState] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [atEnd, setAtEnd] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);
  const box = useRef<BoxHandle>(null);
  /** Distance to the end kept while older messages come in above. */
  const keep = useRef<number | null>(null);
  const readTo = useRef<string | null>(null);

  // a new answer of the server joins what is on screen (state set while rendering: no flash of the old list)
  if (live.data && live.data !== seen) {
    setSeen(live.data);
    setShown((prev) => mergeShown(prev, live.data as WaThread, 'last'));
  }

  const messages = shown?.messages;
  const last = messages?.at(-1)?.id;
  const ready = messages !== undefined;

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (keep.current !== null) {
      el.scrollTop = el.scrollHeight - keep.current;
      keep.current = null;
    } else if (atEnd) el.scrollTop = el.scrollHeight;
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- only when the messages change, never when the reader scrolls
  }, [messages]);

  // a photo that loads, or the keyboard that opens, must not push the last message out of sight
  useEffect(() => {
    const el = scroller.current;
    const list = el?.firstElementChild;
    if (!el || !list || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (atEnd) el.scrollTop = el.scrollHeight;
    });
    ro.observe(list);
    ro.observe(el);
    return () => ro.disconnect();
  }, [atEnd, ready]);

  // read = shown: at the end of the conversation, in a tab that is on screen
  const upTo = useMemo(() => (messages ? lastShown(messages) : null), [messages]);
  const unread = seen?.unread ?? 0;
  useEffect(() => {
    if (upTo === null || unread === 0 || !atEnd || !isAwake() || readTo.current === upTo) return;
    readTo.current = upTo;
    api.post(`${path}/read`, { upTo }).then(announceChange, () => {
      readTo.current = null;
    });
  }, [api, path, upTo, unread, atEnd, seen]);

  const loadOlder = useCallback(async () => {
    const first = messages?.[0];
    if (!first) return;
    setOlderState('loading');
    try {
      const page = await api.get<WaThread>(path, { before: first.id });
      const el = scroller.current;
      keep.current = el ? el.scrollHeight - el.scrollTop : null;
      setShown((prev) => mergeShown(prev, page, 'older'));
      setOlderState('idle');
    } catch {
      setOlderState('failed');
    }
  }, [api, path, messages]);

  if (isGone(live.error)) return <Empty title={t('thread.gone')} action={{ label: t('thread.back'), onClick: () => void navigate('/whatsapp') }} />;
  if (!seen || !messages) {
    if (live.error) return <ErrorState error={live.error} message={admin(adminErrorKey(live.error))} onRetry={live.reload} />;
    return <Loading />;
  }

  const onTakeBack = (text: string) => {
    flushSync(() => takeBack(id, text));
    box.current?.toEnd();
  };
  const until = untilText(seen.replyUntil, Date.now(), t, dates);
  const lines: ReactNode[] = [];
  let day = '';
  for (const m of messages) {
    const d = moroccoDay(new Date(m.at));
    if (d !== day) {
      day = d;
      lines.push(
        <li key={`day-${d}-${m.id}`} className="mo-wa-event mo-wa-event--day">
          {dates.day(m.at)}
        </li>,
      );
    }
    lines.push(<Bubble key={m.id} message={m} onTakeBack={until === null || seen.answersId === null ? null : onTakeBack} />);
  }

  return (
    <>
      <Header head={seen} onDeleted={() => void navigate('/whatsapp', { replace: true })} />
      {live.error !== null && !(live.error instanceof AdminFailure && live.error.code === 'no_session') && (
        <p className="mo-wa-offline" role="status">
          {t('offline')}
        </p>
      )}
      <div className="mo-wa-scrollbox">
        <div
          ref={scroller}
          className="mo-wa-scroll"
          tabIndex={0}
          role="region"
          aria-label={t('thread.messages')}
          onScroll={(e) => {
            const el = e.currentTarget;
            setAtEnd(el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END_PX);
          }}
        >
          <div>
            {shown?.older && (
              <p className="mo-wa-older">
                <button type="button" className="o-btn o-btn--secondary mo-wa-tap" disabled={olderState === 'loading'} onClick={() => void loadOlder()}>
                  {t('thread.older')}
                </button>
                {olderState === 'failed' && <span role="alert">{admin('error.network')}</span>}
              </p>
            )}
            <ol className="mo-wa-lines" data-last={last}>
              {lines}
            </ol>
          </div>
        </div>
        {!atEnd && unread > 0 && (
          <button
            type="button"
            className="o-btn o-btn--primary mo-wa-new mo-wa-tap"
            onClick={() => {
              const el = scroller.current;
              if (el) el.scrollTop = el.scrollHeight;
              setAtEnd(true);
            }}
          >
            {t('thread.newBelow')}
          </button>
        )}
      </div>
      <Composer handle={box} conversation={id} answersId={seen.answersId} phone={seen.phone} reachable={seen.reachable} until={until} />
    </>
  );
}
