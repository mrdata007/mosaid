// The chatter under a record (plan W12, design 2026-11-18-plan-4b-chatter.md §9; catalogue G-22 and
// V-03-chatter). Top bar: Envoyer un message (stub: e-mail needs Ali's OK and a mail service), Note,
// WhatsApp (drop), Activités; at the end: search, paperclip (the record's documents), followers, Suivre /
// Abonné(e). Under it: the note composer, the planned activities, the thread. Every write is an op; the
// database decides who may read and write (app.chatter_require). Buttons that need chatter.post are not
// drawn when the summary says canPost = false. A note can be deleted (notes.delete, after a confirmation) by
// its author within 24 hours or by an owner; a planned activity's due date can be moved (activities.reschedule).
import { withArabic } from '../../i18n';
import { useQueryClient } from '@tanstack/react-query';
import {
  activitiesCancel,
  activitiesDone,
  activitiesForRecord,
  activitiesMine,
  activitiesMySummary,
  activitiesReschedule,
  chatterSummary,
  chatterThread,
  followersAdd,
  followersFollow,
  followersList,
  followersRemove,
  followersUnfollow,
  meCompany,
  membersPick,
  notesDelete,
  notesPost,
  type OpDef,
  type RecordType,
  type z,
} from '@erp/contract';
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { usePermissions } from '../../shell/context';
import { Dialog } from '../dialog/Dialog';
import { Dropdown } from '../Dropdown';
import { CloseIcon, ExpandIcon, PaperclipIcon, PencilIcon, PersonIcon, SearchIcon, SmileIcon } from '../icons';
import { showStubs } from '../replica';
import { Empty, ErrorState, Loading } from '../states/states';
import { activityTypeLabel } from './activity-type-label';
import { ActivityDialog } from './ActivityDialog';
import { Thread, type ThreadItem, type ChatterWords } from './Thread';
import { DateInput } from '../form/DateInput';
import { formatDateValue } from '../list/widgets';
import { useMentions, useNotesRead } from './mentions';
import { mayDeleteNote } from './notes';
import { initial } from './time';
import './chatter.css';

export type ChatterRecord = { recordType: z.infer<typeof RecordType>; recordId: string };

/** Ops whose answers change after a chatter write (their cached answers are dropped; the systray clock's too). */
const CHATTER_READS: readonly OpDef[] = [chatterSummary, chatterThread, activitiesForRecord, followersList, activitiesMySummary, activitiesMine];
const PAGE = 30;
// the documents panel (Drive ops, upload code) loads only when the paperclip is opened
const RecordDocuments = lazy(() => withArabic(import('../../apps/documents/RecordDocuments')).then((m) => ({ default: m.RecordDocuments })));

export function Chatter({ record, now: fixedNow, documents, words }: {
  words?: ChatterWords;
  record: ChatterRecord; now?: Date; documents?: { open: boolean; setOpen: (open: boolean) => void };
}) {
  const { t } = useTranslation('views');
  const [now] = useState(() => fixedNow ?? new Date());
  const summary = useOp(chatterSummary, record);
  const [noteOpen, setNoteOpen] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [q, setQ] = useState<string | null>(null);
  const [localOpen, setLocalOpen] = useState(false);
  const docsOpen = documents?.open ?? localOpen;
  const setDocsOpen = documents?.setOpen ?? setLocalOpen;
  const queryClient = useQueryClient();
  const session = useSession();
  // a Marché folder has no documents of its own: they sit on its contract, its invoices, its expenses
  const canSeeDocs = usePermissions().has('drive.view') && record.recordType !== 'marche_folder';
  // come from a line of Messages › Notes: straight to the notes
  const top = useRef<HTMLElement>(null);
  useEffect(() => {
    if (window.location.hash === '#notes') top.current?.scrollIntoView?.({ block: 'start' });
  }, [record.recordId]);
  const refresh = () => queryClient.invalidateQueries({ predicate: (x) => CHATTER_READS.some((op) => x.queryKey[0] === op.name) });

  const canPost = summary.data?.canPost ?? false;
  return (
    <section ref={top} className="o-chatter" aria-label={t('chatter.label')}>
      <div className="o-chatter__topbar">
        <div className="o-chatter__buttons">
          {showStubs() && (
            // the reference: primary at rest, grey while the note composer is open (V-03-chatter-note.jpg)
            <button type="button" className={noteOpen ? 'o-btn o-btn--secondary o-chatter__send' : 'o-btn o-btn--primary o-chatter__send'} aria-disabled="true">
              {t('chatter.sendMessage')}
            </button>
          )}
          {canPost && (
            <button
              type="button"
              className={noteOpen ? 'o-btn o-btn--light-primary' : 'o-btn o-btn--secondary'}
              aria-pressed={noteOpen}
              aria-expanded={noteOpen}
              onClick={() => setNoteOpen(!noteOpen)}
            >
              {t('chatter.note')}
            </button>
          )}
          {showStubs() && (
            <button type="button" className="o-btn o-btn--secondary" aria-disabled="true">
              {t('chatter.whatsapp')}
            </button>
          )}
          {canPost && (
            <button type="button" className="o-btn o-btn--secondary" onClick={() => setPlanning(true)}>
              {t('chatter.activities')}
            </button>
          )}
        </div>
        <div className="o-chatter__tools">
          <button
            type="button"
            className="o-chatter__tool o-chatter__tool--labelled"
            aria-label={t('chatter.searchMessages')}
            title={t('chatter.searchMessages')}
            aria-pressed={searchOpen}
            onClick={() => {
              setSearchOpen(!searchOpen);
              if (searchOpen) setQ(null);
            }}
          >
            <SearchIcon />
            <span>{t('chatter.short.search')}</span>
          </button>
          {canSeeDocs ? (
            <button
              type="button"
              className="o-chatter__tool o-chatter__tool--labelled"
              aria-label={t('chatter.attachments')}
              title={t('chatter.attachments')}
              aria-pressed={docsOpen}
              onClick={() => setDocsOpen(!docsOpen)}
            >
              <PaperclipIcon />
              <span>{t('chatter.attachments')}</span>
            </button>
          ) : (
            showStubs() && (
              <button type="button" className="o-chatter__tool o-chatter__tool--labelled" aria-disabled="true" aria-label={t('chatter.attachments')} title={t('chatter.attachments')}>
                <PaperclipIcon />
                <span>{t('chatter.attachments')}</span>
              </button>
            )
          )}
          {summary.data && <Followers record={record} count={summary.data.followerCount} canPost={canPost} onChanged={refresh} />}
          {summary.data && canPost && <FollowButton record={record} following={summary.data.iFollow} onChanged={refresh} />}
        </div>
      </div>
      {summary.isError && <ErrorState hideForbiddenRetry error={summary.error} onRetry={() => void summary.refetch()} />}
      {searchOpen && <SearchBox onSearch={setQ} />}
      {docsOpen && canSeeDocs && (
        <Suspense fallback={<Loading />}>
          <RecordDocuments record={record} />
        </Suspense>
      )}
      {noteOpen && canPost && <NoteComposer record={record} author={session.displayName} onPosted={refresh} />}
      <PlannedActivities record={record} canPost={canPost} onChanged={refresh} />
      <ThreadLoader words={words} record={record} q={q} now={now} canPost={canPost} onChanged={refresh} />
      {planning && <ActivityDialog record={record} me={session.displayName} now={now} onClose={() => setPlanning(false)} onSaved={() => void refresh()} />}
    </section>
  );
}

function SearchBox({ onSearch }: { onSearch: (q: string | null) => void }) {
  const { t } = useTranslation('views');
  const [text, setText] = useState('');
  return (
    <form
      className="o-chatter__search"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        const v = text.trim();
        onSearch(v === '' ? null : v.slice(0, 100));
      }}
    >
      <input
        className="o-chatter__search-input"
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened by the person on purpose (search icon)
        autoFocus
        type="search"
        aria-label={t('chatter.searchMessages')}
        placeholder={t('chatter.searchPlaceholder')}
        maxLength={100}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button type="submit" className="o-btn o-btn--secondary" aria-label={t('chatter.searchMessages')}>
        <SearchIcon />
      </button>
    </form>
  );
}

/** The note area opens one line high and grows with the text (no resize handle). */
function grow(el: HTMLTextAreaElement) {
  el.style.blockSize = 'auto';
  el.style.blockSize = `${el.scrollHeight}px`;
}

function NoteComposer({ record, author, onPosted }: { record: ChatterRecord; author: string | undefined; onPosted: () => Promise<unknown> }) {
  const { t } = useTranslation('views');
  const client = useApiClient();
  const [body, setBody] = useState('');
  // one id per note: a retry of the same note is the same event (the database keeps one row)
  const [eventId, setEventId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    box.current?.focus();
  }, []);
  const mention = useMentions({ record, body, setBody, box });
  const empty = body.trim() === '';

  const publish = async () => {
    if (empty || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await client.callOp(notesPost, { ...record, body: body.slice(0, 4000), clientEventId: eventId, mentions: mention.named(body) });
      setBody('');
      mention.reset();
      if (box.current) box.current.style.blockSize = '';
      setEventId(crypto.randomUUID());
      await onPosted();
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="o-chatter__composer">
      <span className="o-chatter__avatar" aria-hidden="true">
        {initial(author)}
      </span>
      <div className="o-chatter__composer-main">
        {/* F2: one box; the text area has no frame of its own and grows with the text; the icon row is inside */}
        <div className="o-chatter__composer-box">
          <textarea
            ref={box}
            className="o-chatter__textarea"
            rows={1}
            aria-label={t('chatter.notePlaceholder')}
            placeholder={t('chatter.notePlaceholder')}
            maxLength={4000}
            value={body}
            {...mention.aria}
            onChange={(e) => {
              setBody(e.target.value);
              mention.onCaret();
              grow(e.target);
            }}
            onSelect={mention.onCaret}
            onKeyDown={(e) => {
              if (mention.onKey(e)) return;
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void publish();
            }}
          />
          {showStubs() && (
            // Emojis (drop), Joindre des fichiers (W12b), Éditeur avancé (drop): drawn inert in the replica build
            <div className="o-chatter__composer-tools">
              <button type="button" className="o-chatter__tool" aria-disabled="true" aria-label={t('chatter.emojis')}>
                <SmileIcon />
              </button>
              <button type="button" className="o-chatter__tool" aria-disabled="true" aria-label={t('chatter.attach')}>
                <PaperclipIcon />
              </button>
              <button type="button" className="o-chatter__tool o-chatter__tool--end" aria-disabled="true" aria-label={t('chatter.fullComposer')}>
                <ExpandIcon />
              </button>
            </div>
          )}
        </div>
        {mention.list}
        {mention.on && <p className="o-chatter__hint">{t(mention.nobody ? 'chatter.mention.nobody' : 'chatter.mention.hint')}</p>}
        <div>
          <button type="button" className="o-btn o-btn--primary" disabled={empty || busy} onClick={() => void publish()}>
            {t('chatter.publish')}
          </button>
        </div>
        {failure !== null && <ErrorState error={failure} />}
      </div>
    </div>
  );
}

function FollowButton({ record, following, onChanged }: { record: ChatterRecord; following: boolean; onChanged: () => Promise<unknown> }) {
  const { t } = useTranslation('views');
  const client = useApiClient();
  const [busy, setBusy] = useState(false);
  const toggle = async () => {
    setBusy(true);
    try {
      await client.callOp(following ? followersUnfollow : followersFollow, record);
      await onChanged();
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="o-chatter__follow" data-following={following || undefined} aria-pressed={following} disabled={busy} onClick={() => void toggle().catch(() => undefined)}>
      <span className="o-chatter__follow-on">{t(following ? 'chatter.following' : 'chatter.follow')}</span>
      {following && <span className="o-chatter__follow-off">{t('chatter.unfollow')}</span>}
    </button>
  );
}

function Followers({ record, count, canPost, onChanged }: { record: ChatterRecord; count: number; canPost: boolean; onChanged: () => Promise<unknown> }) {
  const { t } = useTranslation('views');
  const [adding, setAdding] = useState(false);
  return (
    <>
      <Dropdown
        label={t('chatter.followers')}
        align="end"
        buttonClassName="o-chatter__tool o-chatter__tool--labelled o-chatter__followers-btn"
        menuClassName="o-menu o-chatter__followers"
        button={
          <>
            <PersonIcon />
            <span>{t('chatter.short.followers')}</span>
            <sup className="o-chatter__count">{t('chatter.followerCount', { count })}</sup>
          </>
        }
      >
        {(close) => <FollowersMenu record={record} canPost={canPost} onChanged={onChanged} onAdd={() => (close(), setAdding(true))} />}
      </Dropdown>
      {adding && <AddFollowerDialog record={record} onClose={() => setAdding(false)} onAdded={onChanged} />}
    </>
  );
}

function FollowersMenu({ record, canPost, onChanged, onAdd }: { record: ChatterRecord; canPost: boolean; onChanged: () => Promise<unknown>; onAdd: () => void }) {
  const { t } = useTranslation('views');
  const client = useApiClient();
  const list = useOp(followersList, record);
  return (
    <>
      {canPost && (
        <button type="button" role="menuitem" className="o-menu__item" onClick={onAdd}>
          {t('chatter.addFollowers')}
        </button>
      )}
      {list.isPending && <Loading rows={1} />}
      {list.isError && <ErrorState hideForbiddenRetry error={list.error} onRetry={() => void list.refetch()} />}
      {list.data?.map((p) => (
        <div key={p.userId} className="o-chatter__follower">
          <span className="o-chatter__avatar o-chatter__avatar--sm" aria-hidden="true">
            {initial(p.displayName)}
          </span>
          <span className="o-chatter__follower-name">{p.displayName}</span>
          {showStubs() && (
            <button type="button" className="o-chatter__tool" aria-disabled="true" aria-label={t('chatter.editFollower')} title={t('chatter.editFollower')}>
              <PencilIcon />
            </button>
          )}
          {canPost && (
            <button
              type="button"
              role="menuitem"
              className="o-chatter__tool"
              aria-label={t('chatter.removeFollower')}
              title={t('chatter.removeFollower')}
              onClick={() => void client.callOp(followersRemove, { ...record, userId: p.userId }).then(onChanged, () => undefined)}
            >
              <CloseIcon />
            </button>
          )}
        </div>
      ))}
    </>
  );
}

function AddFollowerDialog({ record, onClose, onAdded }: { record: ChatterRecord; onClose: () => void; onAdded: () => Promise<unknown> }) {
  const { t } = useTranslation('views');
  const client = useApiClient();
  const members = useOp(membersPick, { q: null });
  const [userId, setUserId] = useState('');
  const [failure, setFailure] = useState<unknown>(null);
  const id = useId();
  const add = async () => {
    try {
      await client.callOp(followersAdd, { ...record, userId });
      await onAdded();
      onClose();
    } catch (e) {
      setFailure(e);
    }
  };
  return (
    <Dialog
      title={t('chatter.addFollower.title')}
      onClose={onClose}
      buttons={[
        { label: t('chatter.addFollower.add'), primary: true, disabled: userId === '', onClick: () => void add() },
        { label: t('dialog.cancel'), onClick: onClose },
      ]}
    >
      {members.isPending ? (
        <Loading rows={1} />
      ) : members.isError ? (
        <ErrorState hideForbiddenRetry error={members.error} onRetry={() => void members.refetch()} />
      ) : (
        <div className="o-activity-form__group">
          <label className="o-activity-form__label" htmlFor={id}>
            {t('chatter.addFollower.person')}
          </label>
          <select id={id} className="o-activity-form__input" value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="" />
            {members.data.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.displayName}
              </option>
            ))}
          </select>
        </div>
      )}
      {failure !== null && <ErrorState error={failure} />}
    </Dialog>
  );
}

function PlannedActivities({ record, canPost, onChanged }: { record: ChatterRecord; canPost: boolean; onChanged: () => Promise<unknown> }) {
  const { t } = useTranslation('views');
  const client = useApiClient();
  const list = useOp(activitiesForRecord, record);
  const [failure, setFailure] = useState<unknown>(null);
  const [moving, setMoving] = useState<{ id: string; dueDate: string } | null>(null);
  if (list.isError) return <ErrorState hideForbiddenRetry error={list.error} onRetry={() => void list.refetch()} />;
  if (!list.data || list.data.length === 0) return null;
  const act = (p: Promise<unknown>) =>
    void p.then(
      () => onChanged(),
      (e: unknown) => setFailure(e),
    );
  return (
    <div className="o-chatter__activities">
      <h3 className="o-chatter__activities-title">{t('chatter.planned')}</h3>
      {list.data.map((a) => (
        <div key={a.id} className="o-chatter__activity" data-due={a.dueState}>
          <span className="o-chatter__avatar o-chatter__avatar--sm" aria-hidden="true">
            {initial(a.assignedName)}
          </span>
          <div className="o-chatter__activity-main">
            <div className="o-chatter__activity-head">
              <span className="o-chatter__due">{t(`chatter.due.${a.dueState}`)}</span>
              <span className="o-chatter__when">{formatDateValue(a.dueDate)}</span>
              <strong className="o-chatter__activity-type">{activityTypeLabel(a.typeName, a.typeKey)}</strong>
              {a.summary !== '' && <span>{t('chatter.summaryQuoted', { summary: a.summary })}</span>}
              <span className="o-chatter__when">{t('chatter.assignedTo', { name: a.assignedName })}</span>
            </div>
            {a.note !== '' && <p className="o-chatter__body">{a.note}</p>}
            {canPost && (
              <div className="o-chatter__activity-actions">
                <button type="button" className="o-chatter__link" onClick={() => act(client.callOp(activitiesDone, { activityId: a.id, feedback: null }))}>
                  {t('chatter.markDone')}
                </button>
                <button type="button" className="o-chatter__link" onClick={() => setMoving({ id: a.id, dueDate: a.dueDate })}>
                  {t('chatter.reschedule.open')}
                </button>
                <button type="button" className="o-chatter__link" onClick={() => act(client.callOp(activitiesCancel, { activityId: a.id }))}>
                  {t('chatter.cancelActivity')}
                </button>
              </div>
            )}
          </div>
        </div>
      ))}
      {failure !== null && <ErrorState error={failure} />}
      {moving && <RescheduleDialog activity={moving} onClose={() => setMoving(null)} onSaved={onChanged} />}
    </div>
  );
}

/** Change a planned activity's due date (activities.reschedule: a key left null keeps its value). */
function RescheduleDialog({ activity, onClose, onSaved }: { activity: { id: string; dueDate: string }; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const { t } = useTranslation('views');
  const client = useApiClient();
  const id = useId();
  const [due, setDue] = useState(activity.dueDate);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const save = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await client.callOp(activitiesReschedule, { activityId: activity.id, dueDate: due, assignedUserId: null, summary: null });
      await onSaved();
      onClose();
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={t('chatter.reschedule.title')}
      onClose={onClose}
      buttons={[
        { label: t('chatter.reschedule.save'), primary: true, disabled: busy || due === '' || due === activity.dueDate, onClick: () => void save() },
        { label: t('dialog.cancel'), onClick: onClose },
      ]}
    >
      <div className="o-activity-form__group">
        <label className="o-activity-form__label" htmlFor={id}>
          {t('chatter.plan.due')}
        </label>
        <DateInput id={id} value={due} required invalid={false} onChange={(v) => setDue(v ?? '')} />
      </div>
      {failure !== null && <ErrorState error={failure} />}
    </Dialog>
  );
}

/** First page from the cache (refreshed after each write); older pages on demand (keyset on at, id). */
function ThreadLoader({ record, q, now, canPost, onChanged, words }: { words?: ChatterWords; record: ChatterRecord; q: string | null; now: Date; canPost: boolean; onChanged: () => Promise<unknown> }) {
  const { t } = useTranslation('views');
  const client = useApiClient();
  const session = useSession();
  // owners may delete any note: me.company says who is one (asked only when the caller may write at all)
  const company = useOp(meCompany, {}, { enabled: canPost });
  const isOwner = company.data?.isOwner ?? false;
  const [deleting, setDeleting] = useState<ThreadItem | null>(null);
  const first = useOp(chatterThread, { ...record, before: null, limit: PAGE, q });
  const [older, setOlder] = useState<{ key: string; items: ThreadItem[]; hasMore: boolean } | null>(null);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  useNotesRead(record, first.dataUpdatedAt);
  const key = JSON.stringify([record, q, first.dataUpdatedAt]);
  const extra = older?.key === key ? older : null;

  if (first.isPending) return <Loading rows={2} />;
  if (first.isError) return <ErrorState hideForbiddenRetry error={first.error} onRetry={() => void first.refetch()} />;
  const items = [...first.data.items, ...(extra?.items ?? [])];
  const hasMore = extra ? extra.hasMore : first.data.hasMore;
  if (items.length === 0) return <Empty title={t(q ? 'chatter.noMatch' : 'chatter.noMessages')} />;

  const more = async () => {
    const last = items[items.length - 1]!;
    setLoading(true);
    setFailure(null);
    try {
      const page = await client.callOp(chatterThread, { ...record, before: { at: last.cursorAt, id: last.id }, limit: PAGE, q });
      setOlder({ key, items: [...(extra?.items ?? []), ...page.items], hasMore: page.hasMore });
    } catch (e) {
      setFailure(e);
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Thread
        items={items}
        now={now}
        recordType={record.recordType}
        words={words}
        canDelete={canPost ? (item) => mayDeleteNote(item, session.displayName, isOwner, now) : undefined}
        onDelete={canPost ? setDeleting : undefined}
      />
      {hasMore && (
        <button type="button" className="o-chatter__link o-chatter__more" disabled={loading} onClick={() => void more()}>
          {t('chatter.loadMore')}
        </button>
      )}
      {failure !== null && <ErrorState error={failure} />}
      {deleting && <DeleteNoteDialog note={deleting} onClose={() => setDeleting(null)} onDeleted={onChanged} />}
    </>
  );
}

/** "Supprimer cette note ?" then notes.delete; the database refuses anyone but the author (24 h) or an owner. */
function DeleteNoteDialog({ note, onClose, onDeleted }: { note: ThreadItem; onClose: () => void; onDeleted: () => Promise<unknown> }) {
  const { t } = useTranslation('views');
  const client = useApiClient();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const remove = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await client.callOp(notesDelete, { noteId: note.id });
      await onDeleted();
      onClose();
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={t('chatter.deleteNoteTitle')}
      onClose={onClose}
      buttons={[
        { label: t('chatter.deleteNote'), destructive: true, disabled: busy, onClick: () => void remove() },
        { label: t('dialog.cancel'), onClick: onClose },
      ]}
    >
      <p>{t('chatter.deleteNoteBody')}</p>
      <p className="o-chatter__body">{note.body}</p>
      {failure !== null && <ErrorState error={failure} />}
    </Dialog>
  );
}
