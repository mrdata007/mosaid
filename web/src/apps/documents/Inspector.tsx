// The dark inspector on the right of DO-01 / DO-02 (catalogue DO-01: 320 wide, bg #3f3f3f; Odoo 20 trial DO-T04:
// with a selection = name + size, folder, owner, tags, linked record, then the chatter). Ours adds the versions
// (download, restore = a new version), the paper's type and dates (M-DO-31) and the log (owner / audit.view).
// Buttons follow canWrite / canManage from drive_documents.get and the codes; a read-only company keeps
// download only. The file is never fetched to draw anything: Aperçu / Télécharger open the file route on click.
import { folderLabel, folderNameLabel } from './folder-label';
import {
  CALC_ANNEX_DOC_TYPE,
  driveDocumentsDeletePermanently,
  driveActionsList,
  driveActionsRun,
  driveDocumentsGet,
  driveDocumentsLock,
  driveDocumentsMove,
  driveDocumentsNewVersion,
  driveDocumentsRename,
  driveDocumentsRestore,
  driveDocumentsSetDetails,
  driveDocumentsSetTags,
  driveDocumentsTrash,
  driveDocumentsUnlink,
  driveEventsList,
  driveVersionsList,
  driveVersionsRestore,
  DRIVE_IDENTITY_TYPES,
  VAULT_DOC_TYPES,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { i18n } from '../../i18n';
import { usePlan } from '../../plan/context';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { CloseIcon, DownloadIcon, LockIcon, TrashIcon } from '../../views/icons';
import { formatDateValue } from '../../views/list/widgets';
import { showStubs } from '../../views/replica';
import { Loading } from '../../views/states/states';
import { useToast } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { uploadKey, uploadThen, withEvent, withEventGoneIsDone } from './events';
import { canDeleteForever, canPreview, categoriesFor, driveRefusalOf, isCancelledLink, formatBytes, tagLabels, writableFolders, type DocDetail, type DriveRefusal, type Folder, type TagCategory } from './logic';
import { useRecordLink } from '../useRecordLink';
import { FileIcon } from './icons';
import { downloadFile, openFile } from './open-file';
import { PortalShareBox } from './PortalShareBox';

export { downloadFile, openFile };

const k = (s: string) => `documents:${s}` as LabelKey;
const SEP = ' · ';
export const refusalKey = (r: DriveRefusal) => k(`refusal.${r}`);

/** Busy flag, refusal and the one-request guard of the inspector's writes. */
export function useDriveWrite(onGone?: () => void) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const label = useLabel();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<DriveRefusal | null>(null);
  async function run(write: () => Promise<unknown>, doneKey: LabelKey = k('done')): Promise<boolean> {
    if (sending.current) return false;
    sending.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      await write();
      await queryClient.invalidateQueries();
      toast.success(label(doneKey));
      return true;
    } catch (e) {
      const r = driveRefusalOf(e);
      setRefusal(r);
      // gone from view (moved by someone, rights changed): say it and drop the selection
      if (r === 'not_found') {
        toast.warning(label(refusalKey('not_found')));
        onGone?.();
      }
      if (r !== 'network') await queryClient.invalidateQueries();
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return { busy, refusal, run, clear: () => setRefusal(null) };
}

export function Refusal({ refusal }: { refusal: DriveRefusal | null }) {
  const label = useLabel();
  return refusal ? (
    <p className="o-docs__refusal" role="alert">
      {label(refusalKey(refusal))}
    </p>
  ) : null;
}

/** No selection (catalogue DO-01): "Documents N / Taille X" of the documents on screen. */
export function InspectorSummary({ total, bytes, compact }: { total: number; bytes: number; compact?: boolean }) {
  const label = useLabel();
  if (compact) return (
    <dl className="o-docs__figures">
      <div><dt>{label(k('inspector.documents'))}</dt><dd>{total}</dd></div>
      <div><dt>{label(k('library.pageSize'))}</dt><dd><bdi>{formatBytes(bytes)}</bdi></dd></div>
    </dl>
  );
  return (
    <aside className="o-docs__inspector" aria-label={label(k('inspector.title'))}>
      <div className="o-docs__preview-zone" />
      <table className="o-docs__info">
        <tbody>
          <tr>
            <th scope="row">{label(k('inspector.documents'))}</th>
            <td>{total}</td>
          </tr>
          <tr>
            <th scope="row">{label(k('inspector.size'))}</th>
            <td>{formatBytes(bytes)}</td>
          </tr>
        </tbody>
      </table>
      <p className="o-docs__muted">{label(k('inspector.none'))}</p>
    </aside>
  );
}

function Row({ labelKey, children }: { labelKey: LabelKey; children: ReactNode }) {
  const label = useLabel();
  return (
    <div className="o-docs__row">
      <span className="o-docs__row-label">{label(labelKey)}</span>
      <span className="o-docs__row-value">{children}</span>
    </div>
  );
}

export function Inspector({ docId, folders, categories, onGone, onMissing, onReady }: { onReady: () => void; onMissing: () => void; docId: string; folders: readonly Folder[]; categories: readonly TagCategory[]; onGone: () => void }) {
  const label = useLabel();
  const granted = usePermissions();
  const plan = usePlan();
  const q = useOp(driveDocumentsGet, { id: docId });
  // The loading placeholder is shorter than the inspector. Scroll only once its content exists.
  useEffect(() => {
    if (!q.isPending) onReady();
  }, [docId, q.isPending, onReady]);
  // A direct link may point at a document we can no longer show. When a
  // previously displayed file disappears after a write, keep its own confirmation.
  const displayed = useRef<string | null>(null);
  useEffect(() => {
    if (q.data) displayed.current = docId;
    if (q.data === null) {
      if (displayed.current === docId) onGone();
      else onMissing();
    }
  }, [docId, q.data, onGone, onMissing]);
  if (q.isPending) {
    return (
      <aside className="o-docs__inspector" aria-label={label(k('inspector.title'))} aria-busy="true">
        <Loading rows={3} />
      </aside>
    );
  }
  if (q.error || !q.data) {
    return (
      <aside className="o-docs__inspector" aria-label={label(k('inspector.title'))}>
        <p className="o-docs__refusal" role="alert">
          {label(q.error ? refusalKey(driveRefusalOf(q.error)) : refusalKey('not_found'))}
        </p>
      </aside>
    );
  }
  const readOnlyCompany = plan?.access === 'read_only';
  const canLog = granted.has('audit.view') || plan?.isOwner === true;
  const canPortalShare = granted.has('portal.manage') && !readOnlyCompany;
  return <InspectorBody key={docId} doc={q.data} folders={folders} categories={categories} readOnlyCompany={readOnlyCompany} canLog={canLog} canPortalShare={canPortalShare} onGone={onGone} />;
}

type Doc = DocDetail;

/** DO-21. See the effect of a configured button before filing this document. */
function WorkspaceButtons({ doc, folders, categories, write }: {
  doc: Doc;
  folders: readonly Folder[];
  categories: readonly TagCategory[];
  write: ReturnType<typeof useDriveWrite>;
}) {
  const label = useLabel();
  const client = useApiClient();
  const actions = useOp(driveActionsList, { folderId: doc.folderId, config: false }, { retry: false });
  type Action = NonNullable<typeof actions.data>[number];
  const [selected, select] = useState<Action | null>(null);
  if (actions.isPending) return <Loading rows={1} />;
  if (actions.error) return <p className="o-docs__muted" role="status">{label(k('workflow.unavailable'))}</p>;
  if (!actions.data?.length) return null;
  const destination = folders.find(f => f.id === selected?.destinationId);
  const tag = selected?.tagId ? tagLabels(categories, [selected.tagId])[0] : null;
  const close = () => select(null);
  const apply = async (action: Action) => {
    const key = `drive.action.${doc.id}.${action.id}.${action.revision}`;
    await write.run(() => withEvent(key, clientEventId => client.callOp(driveActionsRun, {
      documentId: doc.id, actionId: action.id, revision: action.revision, clientEventId,
    })), k('workflow.applied'));
    close();
  };
  return (
    <div className="o-docs__actions" role="group" aria-label={label(k('workflow.title'))}>
      {actions.data.map(action => (
        <button key={action.id} type="button" className="o-btn o-btn--secondary o-docs-workflow-btn"
          disabled={write.busy} onClick={() => select(action)}>
          <bdi>{action.label}</bdi>
        </button>
      ))}
      {selected && <Dialog title={selected.label} onClose={close} busy={write.busy}
        buttons={[
          { label: label(k('workflow.apply')), primary: true, onClick: () => void apply(selected),
            disabled: (!!selected.destinationId && !destination) || (!!selected.tagId && !tag) },
          { label: label(k('workflow.cancel')), onClick: close },
        ]}>
        <strong><bdi>{doc.name}</bdi></strong>
        {selected.destinationId && <p>{label(k('workflow.destination'))} <bdi>{destination ? folderLabel(destination) : label(k('workflow.unavailable'))}</bdi></p>}
        {selected.tagId && <p>{label(k('workflow.tag'))} <bdi>{tag?.text ?? label(k('workflow.unavailable'))}</bdi></p>}
      </Dialog>}
    </div>
  );
}

function InspectorBody({ doc, folders, categories, readOnlyCompany, canLog, canPortalShare, onGone }: { doc: Doc; folders: readonly Folder[]; categories: readonly TagCategory[]; readOnlyCompany: boolean; canLog: boolean; canPortalShare: boolean; onGone: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const session = useSession();
  const w = useDriveWrite(onGone);
  const [name, setName] = useState(doc.name);
  const [binAsk, setBinAsk] = useState(false);
  const [foreverAsk, setForeverAsk] = useState(false);
  const nameId = useId();
  const fileId = useId();
  const trashed = doc.trashedAt !== null;
  // the server's canWrite (drive.upload, folder write, not in the bin, not locked); a read-only company writes nothing
  const canWrite = doc.canWrite && !readOnlyCompany;
  const canManage = doc.canManage && !readOnlyCompany;
  const tags = tagLabels(categories, doc.tagIds);
  const offered = categoriesFor(categories, doc.folderId).flatMap((c) => c.tags.filter((t) => !doc.tagIds.includes(t.id)).map((t) => ({ id: t.id, text: `${c.name} > ${t.name}` })));
  const currentFolder = folders.find((f) => f.id === doc.folderId);
  const currentLabel = currentFolder ? folderLabel(currentFolder) : folderNameLabel(doc.folderName ?? '');
  const targets = writableFolders(folders);
  // the linked record's screen when the person may open it (a supplier payment opens the supplier payments, B7)
  const path = useRecordLink(doc.linkedType, doc.linkedId);

  const rename = () => {
    const n = name.trim();
    if (!canWrite || n === '' || n === doc.name) return setName(doc.name);
    void w.run(() => client.callOp(driveDocumentsRename, { id: doc.id, name: n }));
  };

  function newVersion(file: File | undefined) {
    if (!file) return;
    void w.run(
      () => uploadThen(session.transport, uploadKey(`v:${doc.id}`, file), file, (fid, eventId) => client.callOp(driveDocumentsNewVersion, { clientEventId: eventId, documentId: doc.id, fileId: fid, note: '' })),
      k('versions.added'),
    );
  }

  return (
    <aside className="o-docs__inspector o-docs__inspector--doc" aria-label={label(k('inspector.title'))} data-doc={doc.id}>
      {!showStubs() && <header className="o-docs__inspector-head">
        <h2>{label(k('inspector.title'))}</h2>
        <button type="button" className="o-btn o-btn--link" onClick={onGone}>{label(k('library.close'))}</button>
      </header>}
      <div className="o-docs__details">
        <div className="o-docs__name">
          <FileIcon mime={doc.mime} className="o-docs__name-icon" />
          <label className="o-docs__sr" htmlFor={nameId}>
            {label(k('inspector.name'))}
          </label>
          <input
            id={nameId}
            className="o-docs__name-input"
            dir="auto"
            title={name}
            value={name}
            readOnly={!canWrite}
            maxLength={200}
            onChange={(e) => setName(e.target.value)}
            onBlur={rename}
            onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
          />
          <span className="o-docs__size">{i18n.t('inspector.sizeParen', { ns: 'documents', size: formatBytes(doc.bytes) })}</span>
        </div>
        {doc.locked && (
          <p className="o-docs__badge">
            <LockIcon />
            {label(k('inspector.locked'))}
          </p>
        )}
        {trashed && <p className="o-docs__badge">{label(k('inspector.inTrash'))}</p>}
        {isCancelledLink(doc) && (
          <p className="o-docs__badge o-docs__badge--cancelled" data-state="cancelled">
            {label(k('inspector.cancelled'))}
          </p>
        )}
        <Row labelKey={k('inspector.folder')}>
          {canWrite && targets.length > 1 ? (
            <select aria-label={label(k('inspector.folder'))} className="o-docs__select" value={doc.folderId} disabled={w.busy} onChange={(e) => void w.run(() => client.callOp(driveDocumentsMove, { id: doc.id, folderId: e.target.value }), k('moved'))}>
              {!targets.some((f) => f.id === doc.folderId) && <option value={doc.folderId}>{currentLabel}</option>}
              {targets.map((f) => (
                <option key={f.id} value={f.id}>
                  {folderLabel(f)}
                </option>
              ))}
            </select>
          ) : (
            currentLabel
          )}
        </Row>
        <Row labelKey={k('inspector.owner')}>{doc.ownerName ?? ''}</Row>
        <Row labelKey={k('inspector.tags')}>
          <span className="o-docs__tags">
            {tags.map((t) => (
              <span key={t.id} className="o-docs__tag" title={t.text}>
                <bdi>{t.name}</bdi>
                {canWrite && (
                  <button type="button" className="o-docs__tag-x" aria-label={i18n.t('inspector.removeTag', { ns: 'documents', tag: t.name })} disabled={w.busy} onClick={() => void w.run(() => client.callOp(driveDocumentsSetTags, { id: doc.id, tagIds: doc.tagIds.filter((x) => x !== t.id) }))}>
                    <CloseIcon />
                  </button>
                )}
              </span>
            ))}
            {canWrite && offered.length > 0 && (
              <select aria-label={label(k('inspector.addTags'))} className="o-docs__select" value="" disabled={w.busy} onChange={(e) => e.target.value && void w.run(() => client.callOp(driveDocumentsSetTags, { id: doc.id, tagIds: [...doc.tagIds, e.target.value] }))}>
                <option value="">{label(k('inspector.addTags'))}</option>
                {offered.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.text}
                  </option>
                ))}
              </select>
            )}
            {!canWrite && tags.length === 0 && <span className="o-docs__muted">{label(k('inspector.noTags'))}</span>}
          </span>
        </Row>
        <Row labelKey={k('inspector.linked')}>
          {doc.linkedType ? (
            <>
              {path ? <Link to={path}>{label(k(`recordType.${doc.linkedType}`))}</Link> : label(k(`recordType.${doc.linkedType}`))}
              {canWrite && (
                <button type="button" className="o-btn o-btn--link o-docs__inline-btn" disabled={w.busy} onClick={() => void w.run(() => client.callOp(driveDocumentsUnlink, { id: doc.id }))}>
                  {label(k('inspector.unlink'))}
                </button>
              )}
            </>
          ) : (
            <span className="o-docs__muted">{label(k('inspector.notLinked'))}</span>
          )}
        </Row>
        <div className="o-docs__actions">
          {canPreview(doc.mime) ? (
            <button type="button" className="o-btn o-btn--secondary o-docs__open" onClick={() => openFile(doc.fileId)}>
              {label(k('actions.preview'))}
            </button>
          ) : null}
          <button type="button" className="o-btn o-btn--secondary" onClick={() => downloadFile(doc.fileId, doc.name)}>
            <DownloadIcon />
            {label(k('actions.download'))}
          </button>
          {canWrite && (
            <label className="o-btn o-btn--secondary o-docs__file-btn" htmlFor={fileId}>
              {label(k('actions.newVersion'))}
              <input id={fileId} type="file" className="o-docs__sr" disabled={w.busy} onChange={(e) => (newVersion(e.target.files?.[0]), (e.target.value = ''))} />
            </label>
          )}
          {canManage && !trashed && (
            <button type="button" className="o-btn o-btn--secondary" disabled={w.busy} onClick={() => void w.run(() => client.callOp(driveDocumentsLock, { id: doc.id, locked: !doc.locked }))}>
              <LockIcon />
              {label(k(doc.locked ? 'actions.unlock' : 'actions.lock'))}
            </button>
          )}
          {canManage && !trashed && (
            <button type="button" className="o-btn o-btn--secondary" disabled={w.busy} onClick={() => setBinAsk(true)}>
              <TrashIcon />
              {label(k('actions.trash'))}
            </button>
          )}
          {canManage && trashed && (
            <button type="button" className="o-btn o-btn--primary" disabled={w.busy} onClick={() => void w.run(() => client.callOp(driveDocumentsRestore, { id: doc.id }), k('restored'))}>
              {label(k('actions.restore'))}
            </button>
          )}
          {canManage && canDeleteForever(doc) && (
            <button type="button" className="o-btn o-btn--secondary o-docs__forever-btn" disabled={w.busy} onClick={() => setForeverAsk(true)}>
              <TrashIcon />
              {label(k('actions.deleteForever'))}
            </button>
          )}
        </div>
        {canWrite && <WorkspaceButtons key={doc.folderId} doc={doc} folders={folders} categories={categories} write={w} />}
        {w.busy && <p role="status">{label(k('working'))}</p>}
        <Refusal refusal={w.refusal} />
      </div>
      <PaperDetails doc={doc} canWrite={canWrite} />
      {canPortalShare && !trashed && <PortalShareBox docId={doc.id} />}
      <Versions doc={doc} canWrite={canWrite} />
      {canLog && <Log documentId={doc.id} />}
      {showStubs() && (
        <div className="o-docs__chatter-stub" aria-hidden="true">
          <span className="o-btn o-btn--primary">{label(k('chatter.send'))}</span>
          <span className="o-btn o-btn--secondary">{label(k('chatter.note'))}</span>
          <span className="o-btn o-btn--secondary">{label(k('chatter.activity'))}</span>
        </div>
      )}
      {foreverAsk && (
        <Dialog
          title={label(k('forever.title'))}
          onClose={() => setForeverAsk(false)}
          buttons={[
            {
              label: label(k('forever.confirm')),
              destructive: true,
              disabled: w.busy,
              // fresh PIN: the client asks it on 401 pin_required and sends the same call again
              onClick: () =>
                void w
                  .run(
                    () => withEventGoneIsDone(`forever:${doc.id}`, (eventId) => client.callOp(driveDocumentsDeletePermanently, { id: doc.id, confirmPermanent: true, clientEventId: eventId })),
                    k('forever.done'),
                  )
                  .then((ok) => {
                    setForeverAsk(false);
                    if (ok) onGone();
                  }),
            },
            { label: label(k('forever.cancel')), onClick: () => setForeverAsk(false) },
          ]}
        >
          <p className="o-dialog__text o-docs__warning" role="alert">
            {label(k('forever.body'))}
          </p>
          <p className="o-dialog__text">{label(k('forever.why'))}</p>
        </Dialog>
      )}
      {binAsk && (
        <Dialog
          title={label(k('bin.title'))}
          onClose={() => setBinAsk(false)}
          buttons={[
            {
              label: label(k('bin.confirm')),
              destructive: true,
              disabled: w.busy,
              onClick: () =>
                void w.run(() => client.callOp(driveDocumentsTrash, { id: doc.id }), k('bin.done')).then((ok) => {
                  setBinAsk(false);
                  if (ok) onGone();
                }),
            },
            { label: label(k('bin.cancel')), onClick: () => setBinAsk(false) },
          ]}
        >
          <p className="o-dialog__text">{label(k('bin.body'))}</p>
          <p className="o-dialog__text">{label(k('bin.noSpace'))}</p>
        </Dialog>
      )}
    </aside>
  );
}

// ---- the paper's type (S2-1): the vault types by their French names, or "Autre…" with a free code ---------------

/** The select's value for "Autre…" (a free code typed beside it). */
export const OTHER_DOC_TYPE = '__other';
const DOC_TYPE_RE = /^[a-z][a-z0-9_]{0,39}$/;

/**
 * A typed paper type -> its code: accents folded (NFD, marks stripped: "Références" -> "references"), lower case,
 * anything else -> one "_", none at the ends, 40 characters at most. May still be refused (e.g. starts with a digit).
 */
export function docTypeCode(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/œ/gi, 'oe')
    .replace(/æ/gi, 'ae')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
    .replace(/_+$/, '');
}

/** What the picker holds: a named type, '' (none) or OTHER_DOC_TYPE with the free text. */
export interface DocTypeValue {
  pick: string;
  free: string;
}

export function docTypeValue(code: string | null): DocTypeValue {
  if (!code) return { pick: '', free: '' };
  const named = [...VAULT_DOC_TYPES, ...DRIVE_IDENTITY_TYPES].some((type) => type === code);
  return named ? { pick: code, free: '' } : { pick: OTHER_DOC_TYPE, free: code };
}

/** The code to send: null for none, the vault type, the free text's code; 'invalid' when it cannot be a code. */
export function docTypeOf(v: DocTypeValue): string | null | 'invalid' {
  if (v.pick === '') return null;
  if (v.pick !== OTHER_DOC_TYPE) return v.pick;
  const c = docTypeCode(v.free);
  return DOC_TYPE_RE.test(c) ? c : 'invalid';
}

/** The translated name of a known type, else the custom code. */
export function docTypeName(code: string | null): string {
  if (!code) return '';
  if (code === CALC_ANNEX_DOC_TYPE) return i18n.t('filters.docTypes.calc_annex', { ns: 'documents' });
  if (DRIVE_IDENTITY_TYPES.some((type) => type === code)) return i18n.t(`identityType.${code}` as never, { ns: 'documents' }) as string;
  return (VAULT_DOC_TYPES as readonly string[]).includes(code) ? (i18n.t(`filters.docTypes.${code}` as never, { ns: 'documents' }) as string) : code;
}

/** The select of the vault types (French names) + "Autre…" and its free text; the code it will save is shown. */
export function DocTypeField({ id, value, onChange, className }: { id: string; value: DocTypeValue; onChange: (v: DocTypeValue) => void; className: string }) {
  const label = useLabel();
  const code = docTypeOf(value);
  return (
    <>
      <select id={id} className={className} value={value.pick} onChange={(e) => onChange({ pick: e.target.value, free: value.free })}>
        <option value="">{label(k('paper.typeNone'))}</option>
        {VAULT_DOC_TYPES.map((t) => (
          <option key={t} value={t}>
            {label(k(`filters.docTypes.${t}`))}
          </option>
        ))}
        {DRIVE_IDENTITY_TYPES.map((t) => <option key={t} value={t}>{label(k(`identityType.${t}`))}</option>)}
        <option value={OTHER_DOC_TYPE}>{label(k('paper.typeOther'))}</option>
      </select>
      {value.pick === OTHER_DOC_TYPE && (
        <>
          <input className={className} aria-label={label(k('paper.typeFree'))} maxLength={60} aria-invalid={(value.free.trim() !== '' && code === 'invalid') || undefined} value={value.free} onChange={(e) => onChange({ pick: OTHER_DOC_TYPE, free: e.target.value })} />
          {value.free.trim() !== '' && <span className="o-docs__muted">{code === 'invalid' ? label(k('paper.typeInvalid')) : i18n.t('paper.typeCode', { ns: 'documents', code })}</span>}
        </>
      )}
    </>
  );
}

/** Type and dates of a paper (M-DO-31 "Pièces de la société": the expiry colours come from the server). */
function PaperDetails({ doc, canWrite }: { doc: Doc; canWrite: boolean }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useDriveWrite();
  const [type, setType] = useState<DocTypeValue>(() => docTypeValue(doc.docType));
  const [issued, setIssued] = useState(doc.issuedOn);
  const [expires, setExpires] = useState(doc.expiresOn);
  const typeId = useId();
  const issuedId = useId();
  const expiresId = useId();
  const code = docTypeOf(type);
  const typeOk = code !== 'invalid';
  const changed = code !== (doc.docType ?? null) || issued !== doc.issuedOn || expires !== doc.expiresOn;
  if (!canWrite && !doc.docType && !doc.issuedOn && !doc.expiresOn) return null;
  return (
    <section className="o-docs__section" aria-label={label(k('paper.title'))}>
      <h3 className="o-docs__section-title">{label(k('paper.title'))}</h3>
      {doc.expiryState && (
        <p className="o-docs__expiry" data-state={doc.expiryState}>
          {label(k(`expiry.${doc.expiryState}`))}
        </p>
      )}
      <div className="o-docs__row">
        <label className="o-docs__row-label" htmlFor={typeId}>
          {label(k('paper.type'))}
        </label>
        {canWrite ? <DocTypeField id={typeId} value={type} onChange={setType} className="o-docs__input" /> : <span id={typeId}>{docTypeName(doc.docType)}</span>}
      </div>
      <div className="o-docs__row">
        <label className="o-docs__row-label" htmlFor={issuedId}>
          {label(k('paper.issued'))}
        </label>
        {canWrite ? <DateInput id={issuedId} value={issued} onChange={setIssued} invalid={false} /> : <span id={issuedId}>{issued ? formatDateValue(issued) : ''}</span>}
      </div>
      <div className="o-docs__row">
        <label className="o-docs__row-label" htmlFor={expiresId}>
          {label(k('paper.expires'))}
        </label>
        {canWrite ? <DateInput id={expiresId} value={expires} onChange={setExpires} invalid={false} /> : <span id={expiresId}>{expires ? formatDateValue(expires) : ''}</span>}
      </div>
      {canWrite && changed && (
        <button type="button" className="o-btn o-btn--primary" disabled={w.busy || !typeOk} onClick={() => void w.run(() => client.callOp(driveDocumentsSetDetails, { id: doc.id, docType: code === 'invalid' ? null : code, issuedOn: issued, expiresOn: expires }))}>
          {label(k('paper.save'))}
        </button>
      )}
      <Refusal refusal={w.refusal} />
    </section>
  );
}

function Versions({ doc, canWrite }: { doc: Doc; canWrite: boolean }) {
  const label = useLabel();
  const client = useApiClient();
  const q = useOp(driveVersionsList, { documentId: doc.id });
  const w = useDriveWrite();
  return (
    <section className="o-docs__section" aria-label={label(k('versions.title'))}>
      <h3 className="o-docs__section-title">{label(k('versions.title'))}</h3>
      {q.isPending && <Loading rows={2} />}
      {q.error && <Refusal refusal={driveRefusalOf(q.error)} />}
      <ol className="o-docs__versions">
        {(q.data ?? []).map((v) => (
          <li key={v.versionNo} className="o-docs__version" data-current={v.versionNo === doc.currentVersion || undefined}>
            <span className="o-docs__version-no">{i18n.t('versions.no', { ns: 'documents', n: v.versionNo })}</span>
            <span className="o-docs__version-meta">
              {[formatDateValue(v.createdAt), v.createdByName ?? '', formatBytes(v.bytes)].filter(Boolean).join(SEP)}
              {v.restoredFrom !== null && <span className="o-docs__muted o-docs__after">{i18n.t('versions.restoredFrom', { ns: 'documents', n: v.restoredFrom })}</span>}
              {v.note && <span className="o-docs__muted o-docs__after">{v.note}</span>}
            </span>
            <span className="o-docs__version-btns">
              <button type="button" className="o-btn o-btn--link" aria-label={i18n.t('versions.download', { ns: 'documents', n: v.versionNo })} onClick={() => downloadFile(v.fileId, doc.name)}>
                <DownloadIcon />
              </button>
              {canWrite && v.versionNo !== doc.currentVersion && (
                <button
                  type="button"
                  className="o-btn o-btn--link"
                  disabled={w.busy}
                  onClick={() => void w.run(() => withEvent(`restore:${doc.id}:${v.versionNo}`, (eventId) => client.callOp(driveVersionsRestore, { clientEventId: eventId, documentId: doc.id, versionNo: v.versionNo })), k('versions.restored'))}
                >
                  {i18n.t('versions.restore', { ns: 'documents', n: v.versionNo })}
                </button>
              )}
            </span>
          </li>
        ))}
      </ol>
      <Refusal refusal={w.refusal} />
    </section>
  );
}

function Log({ documentId }: { documentId: string }) {
  const label = useLabel();
  const q = useOp(driveEventsList, { documentId, folderId: null, beforeSeq: null, limit: 20 });
  return (
    <section className="o-docs__section" aria-label={label(k('log.title'))}>
      <h3 className="o-docs__section-title">{label(k('log.title'))}</h3>
      {q.isPending && <Loading rows={2} />}
      {q.error && <Refusal refusal={driveRefusalOf(q.error)} />}
      {q.data && q.data.rows.length === 0 && <p className="o-docs__muted">{label(k('log.empty'))}</p>}
      <ul className="o-docs__log">
        {(q.data?.rows ?? []).map((e) => (
          <li key={e.seq}>
            <span className="o-docs__muted">{formatDateValue(e.at)}</span>
            <span className="o-docs__after">{[e.userName ?? '', label(k(`log.action.${e.action}`)) + (e.versionNo ? ` ${i18n.t('versions.no', { ns: 'documents', n: e.versionNo })}` : '')].filter(Boolean).join(SEP)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
