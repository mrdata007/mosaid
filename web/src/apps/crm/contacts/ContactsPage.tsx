// Contacts à trier (1635, docs/contact-sources.md): what Google and the phone brought, sorted by hand: Client (a customer),
// Prospect (an opportunity) or Ignorer. Nothing enters the CRM without that choice, and each person sees only their own list.
import { contactSourcesEdit, contactSourcesList, contactSourcesSort, contactSourcesStatus, type FoundContact, type OpInput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ApiFailure } from '../../../api/errors';
import { refreshAfterWrite, useOp, useOpMutation } from '../../../api/query';
import { i18n } from '../../../i18n';
import { formatPhone } from '../../../i18n/format';
import { Breadcrumbs, useAction } from '../../../shell/ActionPage';
import { useLabel, usePermissions } from '../../../shell/context';
import { ControlPanel, NewLabel } from '../../../views/ControlPanel';
import { Dialog } from '../../../views/dialog/Dialog';
import { PencilIcon } from '../../../views/icons';
import { Pager, pageCount } from '../../../views/Pager';
import { Empty, ErrorState, Loading, useToast } from '../../../views/states/states';
import { grants } from '../../permissions';
import { ck } from '../logic';
import { Row } from '../ui';
import { GoogleCard } from './GoogleCard';
import { ImportDialog } from './ImportDialog';
import '../../../views/status-tabs.css';
import '../config.css';
import './contacts.css';

type As = OpInput<typeof contactSourcesSort>['as'];
type View = 'new' | 'known' | 'ignored';
type Note = 'same_name' | 'invalid';
const VIEWS: View[] = ['new', 'known', 'ignored'];
const PAGE = 50;
const SYNC_MS = 4000;

const fk = (id: string) => ck(`found.${id}`);
const say = (k: string, o: Record<string, unknown>) => i18n.t(`found.${k}` as 'found.search', { ns: 'crm', ...o } as never) as unknown as string;
export const shownName = (c: FoundContact, none: string) => c.name || c.companyName || none;

function EditDialog({ contact, onClose }: { contact: FoundContact; onClose: () => void }) {
  const label = useLabel();
  const qc = useQueryClient();
  const save = useOpMutation(contactSourcesEdit);
  const [v, setV] = useState({ name: contact.name, companyName: contact.companyName, phone: contact.phone, email: contact.email, city: contact.city });
  const field = (k: keyof typeof v, key: string, max: number, extra: Record<string, unknown> = {}) => (
    <Row labelKey={fk(`edit.${key}`)}>
      {(id) => <input id={id} className="o-field__input" dir="auto" maxLength={max} value={v[k]} disabled={save.isPending} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...extra} />}
    </Row>
  );
  const submit = () => {
    if (save.isPending || !v.name.trim()) return;
    save.mutate({ id: contact.id, ...v, name: v.name.trim() }, {
      onSuccess: () => {
        void refreshAfterWrite(qc);
        onClose();
      },
    });
  };
  return (
    <Dialog title={label(fk('edit.title'))} centered compact busy={save.isPending} onClose={onClose} buttons={[
      { label: label('views:form.save'), primary: true, disabled: save.isPending || !v.name.trim(), onClick: submit },
      { label: label('views:dialog.cancel'), onClick: onClose },
    ]}>
      {field('name', 'name', 120, { required: true })}
      {field('companyName', 'company', 120)}
      <p className="o-crm-muted">{label(fk('edit.companyHelp'))}</p>
      {field('phone', 'phone', 40, { type: 'tel', inputMode: 'tel' })}
      {field('email', 'email', 160, { type: 'email', inputMode: 'email', autoCapitalize: 'none' })}
      {field('city', 'city', 80)}
      {save.error && <ErrorState error={save.error} message={save.error.code === 'invalid_input' ? label(fk('edit.failed')) : undefined} />}
    </Dialog>
  );
}

export function ContactsPage() {
  const { crumbs } = useAction();
  const label = useLabel();
  const toast = useToast();
  const qc = useQueryClient();
  const granted = usePermissions();
  const canClient = grants(granted, ['partners.edit', 'partners.view']);
  const [params, setParams] = useSearchParams();
  const asked = params.get('v');
  const view: View = VIEWS.includes(asked as View) ? (asked as View) : 'new';
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [notes, setNotes] = useState<Record<string, Note>>({});
  const [editing, setEditing] = useState<FoundContact | null>(null);
  const [importing, setImporting] = useState(false);
  const [confirming, setConfirming] = useState<'client' | 'prospect' | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(typed.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const status = useOp(contactSourcesStatus, {});
  const list = useOp(contactSourcesList, { view, ...(search ? { search } : {}), limit: PAGE, offset: (page - 1) * PAGE }, { keepPrevious: true });
  const sort = useOpMutation(contactSourcesSort);
  const rows = list.data?.rows ?? [];
  const total = list.data?.total ?? 0;
  const chosen = rows.filter((r) => picked.has(r.id)).map((r) => r.id);

  // while Google is being read, the list fills by itself
  const syncing = status.data?.google?.syncing === true;
  useEffect(() => {
    if (!syncing) return;
    const timer = setInterval(() => {
      void qc.invalidateQueries({ queryKey: [contactSourcesStatus.name] });
      void qc.invalidateQueries({ queryKey: [contactSourcesList.name] });
    }, SYNC_MS);
    return () => {
      clearInterval(timer);
      void qc.invalidateQueries({ queryKey: [contactSourcesList.name] });
    };
  }, [syncing, qc]);

  // the last contacts of the last page were sorted: go back to a page that exists
  const pages = pageCount(total, PAGE);
  if (list.data && !list.isPlaceholderData && page > pages) setPage(pages);

  const go = (v: View) => {
    setParams(v === 'new' ? {} : { v }, { replace: true });
    setPage(1);
    setPicked(new Set());
    setNotes({});
    sort.reset();
  };
  const toggle = (id: string) => setPicked((s) => {
    const next = new Set(s);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  function run(ids: string[], as: As) {
    if (sort.isPending || ids.length === 0) return;
    sort.mutate({ ids, as }, {
      onSuccess: (results) => {
        const n = (r: string) => results.filter((x) => x.result === r).length;
        const bad = results.filter((x): x is { id: string; result: Note } => x.result === 'same_name' || x.result === 'invalid');
        setNotes((old) => ({ ...Object.fromEntries(Object.entries(old).filter(([id]) => !ids.includes(id))), ...Object.fromEntries(bad.map((x) => [x.id, x.result])) }));
        setPicked((old) => new Set(ids.length > 1 ? bad.map((x) => x.id) : [...old].filter((id) => id !== ids[0]))); // one row's own button leaves the ticks alone
        const text = [
          n('done') > 0 && say(`result.${as}`, { count: n('done') }),
          n('known') > 0 && say('result.known', { count: n('known') }),
          bad.length > 0 && say('result.problem', { count: bad.length }),
        ].filter(Boolean).join(' ');
        if (text) (n('done') > 0 || bad.length === 0 ? toast.success : toast.warning)(text);
      },
      onSettled: () => {
        setConfirming(null);
        void refreshAfterWrite(qc);
      },
    });
  }

  const choices: As[] = view === 'ignored' ? ['restore'] : view === 'known' ? ['ignore'] : [...(canClient ? ['client' as const] : []), 'prospect', 'ignore'];
  const counts = list.data?.counts;
  const none = label(fk('noName'));
  const googleOffered = status.data?.googleAvailable === true && !status.data.google;
  const empty = search ? 'search' : view;

  let body;
  if (list.isPending) body = <Loading rows={6} />;
  else if (list.isError && !list.data) body = <ErrorState error={list.error} onRetry={() => void list.refetch()} hideForbiddenRetry />;
  else if (rows.length === 0) {
    body = (
      <Empty
        title={label(fk(`empty.${empty}Title`))}
        help={label(fk(empty === 'new' && googleOffered ? 'empty.newHelpGoogle' : `empty.${empty}Help`))}
        secondary={empty === 'new' ? { label: label(fk('import.open')), onClick: () => setImporting(true) } : undefined}
      />
    );
  } else {
    body = (
      <>
        <div className="o-found-bar">
          <label className="o-found-all">
            <input type="checkbox" checked={chosen.length === rows.length} disabled={sort.isPending}
              ref={(el) => { if (el) el.indeterminate = chosen.length > 0 && chosen.length < rows.length; }}
              onChange={() => setPicked(chosen.length === rows.length ? new Set() : new Set(rows.map((r) => r.id)))} />
            <span>{chosen.length > 0 ? say('selected', { count: chosen.length }) : label(fk('selectPage'))}</span>
          </label>
          {chosen.length > 0 && (
            <div className="o-found-actions">
              {choices.map((as) => (
                <button key={as} type="button" className="o-btn o-btn--secondary" disabled={sort.isPending}
                  onClick={() => (as === 'client' || as === 'prospect') && chosen.length > 1 ? setConfirming(as) : run(chosen, as)}>{label(fk(`as.${as}`))}</button>
              ))}
            </div>
          )}
        </div>
        <ul className="o-found-list" aria-busy={list.isPlaceholderData || undefined}>
          {rows.map((c) => {
            const name = shownName(c, none);
            const note = notes[c.id];
            return (
              <li key={c.id} className="o-found-item" data-note={note ? true : undefined}>
                <label className="o-found-item__pick">
                  <input type="checkbox" checked={picked.has(c.id)} disabled={sort.isPending} aria-label={say('row.select', { name })} onChange={() => toggle(c.id)} />
                </label>
                <div className="o-found-item__who">
                  {view === 'new' ? (
                    <button type="button" className="o-link" aria-label={say('row.edit', { name })} onClick={() => setEditing(c)}><bdi>{name}</bdi><PencilIcon /></button>
                  ) : <strong><bdi>{name}</bdi></strong>}
                  {c.companyName && c.name && <span className="o-found-item__more"><bdi>{c.companyName}</bdi></span>}
                </div>
                <div className="o-found-item__reach">
                  {c.phone && c.phone !== name && <bdi dir="ltr">{formatPhone(c.phone)}</bdi>}
                  {c.email && c.email !== name && <bdi dir="ltr" className="o-found-item__mail">{c.email}</bdi>}
                </div>
                <div className="o-found-item__from">
                  <span>{label(fk(`source.${c.source}`))}</span>
                  {c.city && <bdi>{c.city}</bdi>}
                </div>
                <div className="o-found-item__do" role="group" aria-label={say('row.actions', { name })}>
                  {choices.map((as) => <button key={as} type="button" className="o-btn o-btn--secondary" disabled={sort.isPending} onClick={() => run([c.id], as)}>{label(fk(`as.${as}`))}</button>)}
                </div>
                {c.known && (
                  <p className="o-found-item__note">
                    <Link className="o-link" to={c.known.kind === 'customer' ? `/a/ventes/clients/${c.known.id}` : `/a/crm/pipeline/${c.known.id}`}>
                      {say(c.known.kind === 'customer' ? 'row.knownCustomer' : 'row.knownOpportunity', { name: `\u2068${c.known.name}\u2069` })}
                    </Link>
                  </p>
                )}
                {note && <p className="o-found-item__note o-crm-refusal" role="alert">{label(fk(`note.${note}`))}</p>}
              </li>
            );
          })}
        </ul>
      </>
    );
  }

  return (
    <div className="o-view o-crm-page" data-bureau="crm-settings" data-config="contacts">
      <ControlPanel start={<Breadcrumbs crumbs={crumbs} />} create={
        <button type="button" className="o-btn o-btn--primary" onClick={() => setImporting(true)}><NewLabel>{label(fk('import.open'))}</NewLabel></button>
      } />
      <div className="o-content">
        <p className="o-crm-config-help">{label(fk('intro'))}</p>
        {status.data && <GoogleCard status={status.data} />}
        <div className="o-found-tools">
          <nav className="o-status-tabs" aria-label={label(fk('view.label'))}>
            {VIEWS.map((v) => (
              <button key={v} type="button" className="o-status-tabs__chip" aria-pressed={view === v} onClick={() => go(v)}>
                <span>{label(fk(`view.${v}`))}</span>
                {counts && <bdi dir="ltr" className="o-status-tabs__n">{counts[v]}</bdi>}
              </button>
            ))}
          </nav>
          <input type="search" className="o-field__input" dir="auto" maxLength={100} value={typed} aria-label={label(fk('search'))} placeholder={label(fk('search'))} onChange={(e) => setTyped(e.target.value)} />
        </div>
        {sort.error instanceof ApiFailure && <ErrorState error={sort.error} reveal />}
        {body}
        <Pager page={page} pageSize={PAGE} total={total} onPage={(p) => { setPage(p); setPicked(new Set()); }} />
      </div>
      {editing && <EditDialog contact={editing} onClose={() => { setNotes((old) => Object.fromEntries(Object.entries(old).filter(([id]) => id !== editing.id))); setEditing(null); }} />}
      {importing && <ImportDialog onClose={() => { setImporting(false); go('new'); }} />}
      {confirming && (
        <Dialog title={say(`confirm.${confirming}`, { count: chosen.length })} centered compact busy={sort.isPending} onClose={() => setConfirming(null)} buttons={[
          { label: label(fk('confirm.yes')), primary: true, disabled: sort.isPending, onClick: () => run(chosen, confirming) },
          { label: label('views:dialog.cancel'), onClick: () => setConfirming(null) },
        ]}>
          <p>{label(fk(`confirm.${confirming}Help`))}</p>
        </Dialog>
      )}
    </div>
  );
}
