// The documents of one record, opened from the paperclip of the chatter (plan W12b, audit 2026-11-20 S1).
// Lists drive.record_documents (what the person may see, newest first) and, with drive.upload, attaches a new file:
// the bytes go to the Drive (POST /v1/files, 25 MB), then drive_documents.create links the document to this record.
// Nothing is deleted or unlinked here: papers of a posted record are kept (the Drive screen decides). The panel is
// loaded only when the paperclip is opened, so a form never asks for its documents before the person wants them.
import '../../i18n/ns/documents';
import '../../i18n/ns/compta';
import { folderLabel } from './folder-label';
import { driveDocumentsCreate, driveFoldersList, driveRecordDocuments, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { usePlan } from '../../plan/context';
import { usePermissions } from '../../shell/context';
import { formatDateValue } from '../../views/list/widgets';
import { ErrorState, Loading, useToast } from '../../views/states/states';
import type { ChatterRecord } from '../../views/chatter/Chatter';
import { uploadKey, uploadThen } from './events';
import { IdentityTypePicker, IdentityUploadDialog, type IdentityType } from './IdentityTypePicker';
import { FileIcon } from './icons';
import { downloadFile, openFile } from './open-file';
import { canPreview, defaultFolderKey, docName, driveRefusalOf, folderPath, formatBytes, writableFolders, type DriveRefusal } from './logic';
import './record-documents.css';

type Doc = OpOutput<typeof driveRecordDocuments>['rows'][number];
const SEP = ' · ';

export function RecordDocuments({ record, scan }: { record: ChatterRecord; scan?: { setBusy: (busy: boolean) => void } }) {
  const { t } = useTranslation('documents');
  const granted = usePermissions();
  const plan = usePlan();
  const client = useApiClient();
  const session = useSession();
  const toast = useToast();
  const queryClient = useQueryClient();
  const docs = useOp(driveRecordDocuments, record);
  const canUpload = granted.has('drive.upload') && plan?.access !== 'read_only';
  const folders = useOp(driveFoldersList, { includeArchived: false }, { enabled: canUpload });
  const [chosen, setChosen] = useState<string | null>(null);
  const [identityType, setIdentityType] = useState<IdentityType | ''>('');
  const [identityUploadFolder, setIdentityUploadFolder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<DriveRefusal | null>(null);
  const inputId = useId();
  const cameraId = useId();
  const folderId = useId();

  const writable = writableFolders(folders.data ?? []).filter(f => !scan || !f.identityTypeRequired);
  const target = writable.find((f) => f.id === chosen) ?? writable.find((f) => f.systemKey === defaultFolderKey(record.recordType)) ?? writable[0] ?? null;

  async function send(file: File, docType: IdentityType | null = target?.identityTypeRequired ? identityType || null : null) {
    if (!target || busy || (target.identityTypeRequired && !docType)) return;
    setBusy(true);
    scan?.setBusy(true);
    setRefusal(null);
    try {
      const destination = `r:${record.recordType}:${record.recordId}:${target.id}`;
      const key = uploadKey(docType ? `${destination}:identity:${docType}` : destination, file);
      await uploadThen(session.transport, key, file, (fileId, eventId) =>
        client.callOp(driveDocumentsCreate, { clientEventId: eventId, folderId: target.id, name: docName(file.name), fileId, linked: record, docType, issuedOn: null, expiresOn: null }),
      );
      toast.success(t('recordDocs.added'));
      // only the Drive's reads (this list, the folder counters); the form and its chatter stay as they are
      void queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && q.queryKey[0].startsWith('drive') });
    } catch (e) {
      setRefusal(driveRefusalOf(e));
    } finally {
      setBusy(false);
      scan?.setBusy(false);
    }
  }

  return (
    <section className="o-recdocs" aria-label={t('recordDocs.title')}>
      <h3 className="o-recdocs__title">{t('recordDocs.title')}</h3>
      {scan && <p>{t('recordDocs.scanHelp')}</p>}
      {docs.isPending && <Loading />}
      {docs.isError && <ErrorState error={docs.error} onRetry={() => void docs.refetch()} />}
      {docs.data && docs.data.rows.length === 0 && <p className="o-recdocs__empty">{t('recordDocs.none')}</p>}
      {docs.data && docs.data.rows.length > 0 && (
        <ul className="o-recdocs__list">
          {docs.data.rows.map((d) => (
            <DocRow key={d.id} doc={d} />
          ))}
        </ul>
      )}
      {docs.data && docs.data.count > docs.data.rows.length && <p className="o-recdocs__more">{t('recordDocs.more', { shown: docs.data.rows.length, count: docs.data.count })}</p>}
      {canUpload && folders.isError && <ErrorState error={folders.error} onRetry={() => void folders.refetch()} />}
      {canUpload && folders.data && (
        <div className="o-recdocs__add">
          {target === null ? (
            <p className="o-recdocs__empty">{t('recordDocs.noFolder')}</p>
          ) : (
            <>
              {writable.length > 1 && (
                <label className="o-recdocs__folder" htmlFor={folderId}>
                  <span>{t('recordDocs.folder')}</span>
                  <select
                    id={folderId}
                    value={target.id}
                    disabled={busy}
                    onChange={(e) => {
                      setChosen(e.target.value);
                      setIdentityType('');
                    }}
                  >
                    {writable.map((f) => (
                      <option key={f.id} value={f.id}>
                        {folderPath(folders.data, f.id, folderLabel)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {target.identityTypeRequired && <IdentityTypePicker label={(key) => t(key)} value={identityType} onChange={setIdentityType} disabled={busy} />}
              {scan && <>
                <label htmlFor={cameraId} className="o-btn o-btn--primary o-recdocs__pick" aria-disabled={busy || undefined}>
                  {t('recordDocs.photo')}
                </label>
                <input id={cameraId} type="file" className="o-recdocs__file" capture="environment"
                  accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={e => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void send(file);
                  }} />
              </>}
              <label className="o-btn o-btn--secondary o-recdocs__pick" htmlFor={inputId}
                aria-disabled={busy || (target.identityTypeRequired && !identityType) || undefined}>
                {busy ? t('upload.sending') : t('recordDocs.attach')}
              </label>
              <input
                id={inputId}
                type="file"
                className="o-recdocs__file"
                disabled={busy || (target.identityTypeRequired && !identityType)}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void send(file);
                }}
              />
              {!scan && !target.identityTypeRequired && (
                <button type="button" className="o-btn o-btn--secondary" disabled={busy}
                  onClick={() => setIdentityUploadFolder(target.id)}>{t('identityType.upload')}</button>
              )}
              <span className="o-recdocs__hint">{t('recordDocs.hint')}</span>
            </>
          )}
        </div>
      )}
      {canUpload && identityUploadFolder && identityUploadFolder === target?.id && (
        <IdentityUploadDialog label={(key) => t(key)} onClose={() => setIdentityUploadFolder(null)} onFiles={(files, type) => {
          const file = files[0];
          if (file) void send(file, type);
          setIdentityUploadFolder(null);
        }} />
      )}
      {refusal && (
        <p className="o-recdocs__refusal" role="alert">
          {refusal === 'not_found' || refusal === 'invalid_transition' ? t(`recordDocs.refusal.${refusal}`) : t(`refusal.${refusal}`)}
        </p>
      )}
    </section>
  );
}

function DocRow({ doc }: { doc: Doc }) {
  const { t } = useTranslation('documents');
  const preview = canPreview(doc.mime);
  return (
    <li className="o-recdocs__row">
      <FileIcon mime={doc.mime} className="o-recdocs__icon" />
      <button type="button" className="o-btn o-btn--link o-recdocs__name" onClick={() => (preview ? openFile(doc.fileId) : downloadFile(doc.fileId, doc.name))}>
        {doc.name}
      </button>
      {doc.linkedRecordState === 'cancelled' && <span className="o-recdocs__tag">{t('inspector.cancelled')}</span>}
      <span className="o-recdocs__meta">
        {formatBytes(doc.bytes)}
        {SEP}
        {formatDateValue(doc.createdAt.slice(0, 10))}
      </span>
      {preview && (
        <button type="button" className="o-btn o-btn--link" aria-label={t('recordDocs.downloadNamed', { name: doc.name })} onClick={() => downloadFile(doc.fileId, doc.name)}>
          {t('actions.download')}
        </button>
      )}
    </li>
  );
}
