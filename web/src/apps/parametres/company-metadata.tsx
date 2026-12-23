import { companyOnboardingGet, companySetOnboarding, CompanyVatLabel, COMPANY_VAT_LABEL_MAX, FILE_MAX_BYTES, FileUploadAnswer, meCompany, type OpInput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { request } from '../../api/client';
import { refreshAfterWrite, useApiClient, useOp } from '../../api/query';
import { apiBase } from '../../api/transport';
import { useSession } from '../../auth/session';
import { usePlan } from '../../plan/context';
import { FilePicker } from '../../views/form/FilePicker';
import { ErrorState } from '../../views/states/states';
import { IndustryPicker } from '../../onboarding/IndustryPicker';
import { CompanyLetterhead } from './company-letterhead';
import { Field } from './ui';

/** previewUrl: the picked file's local address for <img> (blob:, allowed by the app's CSP). */
type PickedLogo = { id: string; file: File; previewUrl: string | null };

function CompanyMetadataFields() {
  const { t } = useTranslation('parametres', { keyPrefix: 'onboardingMetadata' });
  const { identity, transport } = useSession();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const plan = usePlan();
  const restricted = plan !== null && plan.access !== 'full';
  const metadata = useOp(companyOnboardingGet, {});
  const logoId = useId();
  const vatId = useId();
  const [vatDraft, setVatDraft] = useState<string>();
  /** undefined: untouched (the saved logo shows); null: removed; a file: the new logo. Nothing is sent before save(). */
  const [logoDraft, setLogoDraft] = useState<PickedLogo | null>();
  const previewRef = useRef<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const scope = useRef<object | null>(null);
  const saving = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    scope.current = {};
    return () => { scope.current = null; };
  }, [identity]);
  useEffect(() => () => {
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
  }, []);

  /** Every change of the draft goes through here: the previous preview is freed. */
  function changeLogo(next: File | null | undefined) {
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    previewRef.current = next && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(next) : null;
    setLogoDraft(next ? { id: crypto.randomUUID(), file: next, previewUrl: previewRef.current } : next);
  }

  if (!metadata.data) {
    if (metadata.error) return <ErrorState error={metadata.error} onRetry={() => void metadata.refetch()} />;
    return null;
  }

  const { logoFileId, vatLabel } = metadata.data;
  const vatText = vatDraft ?? vatLabel ?? '';
  const parsed = CompanyVatLabel.safeParse(vatText);
  const vatError = vatText.trim() !== '' && !parsed.success;
  const nextVat = parsed.success ? parsed.data : null;
  const vatChanged = vatDraft !== undefined && nextVat !== vatLabel;
  const logoChanged = logoDraft !== undefined && (logoDraft !== null || logoFileId !== null);
  const logoTooLarge = logoDraft !== null && logoDraft !== undefined && logoDraft.file.size > FILE_MAX_BYTES;
  const logoSrc = logoDraft === undefined ? logoFileId && `${apiBase()}/v1/files/${logoFileId}` : logoDraft?.previewUrl;

  async function save() {
    if (restricted || saving.current || vatError || logoTooLarge || (!vatChanged && !logoChanged)) return;
    const currentScope = scope.current;
    const input: OpInput<typeof companySetOnboarding> = {};
    if (vatChanged) input.vatLabel = nextVat;
    saving.current = true;
    setBusy(true);
    setFailed(false);
    setSaved(false);
    try {
      if (logoChanged) {
        if (logoDraft) {
          const upload = transport.upload?.bind(transport);
          if (!upload) throw new Error('unsupported');
          const uploaded = await request(() => upload(`/v1/files?id=${logoDraft.id}&kind=catalog`, logoDraft.file), FileUploadAnswer, false);
          input.logoFileId = uploaded.id;
        } else {
          input.logoFileId = null;
        }
      }
      if (scope.current !== currentScope) return;
      await client.callOp(companySetOnboarding, input);
      await refreshAfterWrite(queryClient, { only: [meCompany.name] });
      const refreshed = await metadata.refetch();
      if (scope.current !== currentScope) return;
      if (refreshed.error) throw refreshed.error;
      setVatDraft(undefined);
      changeLogo(undefined);
      if (picker.current) picker.current.value = '';
      setSaved(true);
    } catch {
      if (scope.current === currentScope) setFailed(true);
    } finally {
      saving.current = false;
      if (scope.current === currentScope) setBusy(false);
    }
  }

  return (
    <fieldset className="o-company-metadata" disabled={busy || restricted}>
      <legend>{t('title')}</legend>
      <Field label={t('logo')} htmlFor={logoId} error={logoTooLarge ? t('tooLarge') : undefined}>
        {logoSrc && <img src={logoSrc} alt={t('logo')} />}
        <FilePicker
          inputRef={picker}
          id={logoId}
          accept="image/jpeg,image/png,image/webp"
          fileName={logoDraft?.file.name ?? null}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            // the file window was cancelled: keep what is on screen (a removed logo must not come back)
            if (!file) return;
            changeLogo(file);
            setSaved(false);
          }}
        />
        {(logoDraft || (logoFileId && logoDraft !== null)) && (
          <button type="button" className="o-btn o-btn--outline" onClick={() => {
            changeLogo(null);
            setSaved(false);
            if (picker.current) picker.current.value = '';
          }}>
            {t('removeLogo')}
          </button>
        )}
        {logoChanged && !logoTooLarge && (
          <p role="status" className="o-company-metadata__pending">{t(logoDraft ? 'logoPending' : 'logoRemovePending', { save: t('save') })}</p>
        )}
      </Field>
      <Field label={t('vat')} htmlFor={vatId} error={vatError ? t('invalidVat', { max: COMPANY_VAT_LABEL_MAX }) : undefined}>
        <input
          id={vatId}
          className="o-field__input"
          aria-describedby={`${vatId}-hint`}
          aria-invalid={vatError || undefined}
          value={vatText}
          onChange={(event) => {
            setVatDraft(event.currentTarget.value);
            setSaved(false);
          }}
        />
        <small id={`${vatId}-hint`}>{t('vatHint')}</small>
      </Field>
      <button type="button" className={`o-btn ${logoChanged ? 'o-btn--primary' : 'o-btn--outline'}`} disabled={vatError || logoTooLarge || (!vatChanged && !logoChanged)} onClick={() => void save()}>
        {t('save')}
      </button>
      {failed && <p role="alert">{t('saveError')}</p>}
      {saved && <p role="status">{t('saved')}</p>}
    </fieldset>
  );
}

/** The "Informations générales" tab: the owner's industry (1370), then the optional logo and VAT label. */
export function CompanyMetadata() {
  const { t } = useTranslation('onboarding', { keyPrefix: 'industry' });
  const plan = usePlan();
  const restricted = plan !== null && plan.access !== 'full';
  return (
    <>
      {!restricted && (
        <fieldset className="o-company-metadata o-company-industry">
          <legend>{t('title')}</legend>
          <IndustryPicker />
        </fieldset>
      )}
      <CompanyMetadataFields />
      <CompanyLetterhead />
    </>
  );
}
