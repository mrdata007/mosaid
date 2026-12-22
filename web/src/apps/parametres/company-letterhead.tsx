// 1605: the company's A4 letterhead picture (Informations générales, under the logo): see it, replace it, remove it.
// The server checks the picture (type from its bytes, A4 shape, pixels, weight) and is the only judge; here one sentence
// says what it accepts. The legal mentions are printed by Mosaid at the foot of each page, from the company's details.
import { companyLetterheadGet, companyLetterheadRemove, LETTERHEAD_PATH, LetterheadUploadAnswer } from '@erp/contract';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { request } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { apiBase } from '../../api/transport';
import { useSession } from '../../auth/session';
import { usePlan } from '../../plan/context';
import { FilePicker } from '../../views/form/FilePicker';
import { ErrorState, Loading } from '../../views/states/states';
import { Field } from './ui';

export function CompanyLetterhead() {
  const { t } = useTranslation('parametres', { keyPrefix: 'letterhead' });
  const { identity, transport } = useSession();
  const client = useApiClient();
  const plan = usePlan();
  const restricted = plan !== null && plan.access !== 'full';
  const current = useOp(companyLetterheadGet, {});
  const id = useId();
  const picker = useRef<HTMLInputElement>(null);
  const live = useRef(true);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<'saved' | 'removed' | 'refused' | 'failed' | null>(null);
  useLayoutEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, [identity]);

  if (!current.data) return current.error ? <ErrorState error={current.error} onRetry={() => void current.refetch()} /> : <Loading rows={2} />;
  const { fileId } = current.data;

  async function run(work: () => Promise<unknown>, done: 'saved' | 'removed') {
    setBusy(true);
    setNote(null);
    try {
      await work();
      await current.refetch();
      if (!live.current) return;
      setFile(null);
      if (picker.current) picker.current.value = '';
      setNote(done);
    } catch (e) {
      if (live.current) setNote(e instanceof ApiFailure && (e.code === 'invalid_file' || e.code === 'too_large') ? 'refused' : 'failed');
    } finally {
      if (live.current) setBusy(false);
    }
  }
  const save = () => run(async () => {
    const upload = transport.upload?.bind(transport);
    if (!upload || !file) throw new Error('unsupported');
    // A new id for each try: the same id with other bytes would be refused.
    await request(() => upload(`${LETTERHEAD_PATH}?id=${crypto.randomUUID()}`, file), LetterheadUploadAnswer, false);
  }, 'saved');

  return (
    <fieldset className="o-company-metadata o-company-letterhead" disabled={busy || restricted}>
      <legend>{t('title')}</legend>
      <p id={`${id}-help`}>{t('help')}</p>
      <Field label={t('picture')} htmlFor={id} error={note === 'refused' ? t('refused') : undefined}>
        {fileId ? <img src={`${apiBase()}/v1/files/${fileId}`} alt={t('current')} /> : <p>{t('none')}</p>}
        <FilePicker
          inputRef={picker}
          id={id}
          accept="image/png,image/jpeg"
          fileName={file?.name ?? null}
          onChange={(e) => {
            setFile(e.currentTarget.files?.[0] ?? null);
            setNote(null);
          }}
        />
      </Field>
      <button type="button" className="o-btn o-btn--outline" disabled={!file} onClick={() => void save()}>
        {t('save')}
      </button>
      {fileId && (
        <button type="button" className="o-btn o-btn--outline" onClick={() => void run(() => client.callOp(companyLetterheadRemove, {}), 'removed')}>
          {t('remove')}
        </button>
      )}
      {note === 'failed' && <p role="alert">{t('failed')}</p>}
      {(note === 'saved' || note === 'removed') && <p role="status">{t(note)}</p>}
    </fieldset>
  );
}
