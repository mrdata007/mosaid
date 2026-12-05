import '../i18n/ns/onboarding';
import {
  COMPANY_INDUSTRIES,
  COMPANY_INDUSTRY_DETAIL_MAX,
  CompanyIndustryDetail,
  companyIndustryGet,
  companySetIndustry,
  onboardingStatus,
  type CompanyIndustry,
  type OpInput,
} from '@erp/contract';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../api/query';
import { CheckIcon } from '../views/icons';
import { IndustryIcon } from './industry-icons';
import './onboarding.css';

/**
 * "Votre métier": picture tiles, one tap each (it saves at once), several allowed, one main. A suggestion from the
 * demo request shows preselected until the owner confirms it. It only records what the owner says: it never sets a
 * sector, a pack or a plan feature.
 */
export function IndustryPicker() {
  const { t } = useTranslation('onboarding', { keyPrefix: 'industry' });
  const client = useApiClient();
  const cache = useQueryClient();
  const current = useOp(companyIndustryGet, {});
  const detailId = useId();
  const [detailDraft, setDetailDraft] = useState<string>();
  const save = useMutation({
    mutationFn: (input: OpInput<typeof companySetIndustry>) => client.callOp(companySetIndustry, input),
    onSuccess: async () => {
      setDetailDraft(undefined);
      await Promise.all([
        cache.invalidateQueries({ queryKey: [companyIndustryGet.name] }),
        cache.invalidateQueries({ queryKey: [onboardingStatus.name] }),
      ]);
    },
  });

  if (current.isError) {
    return (
      <div role="alert" className="mo-industry__error">
        <p>{t('loadError')}</p>
        <button type="button" className="o-btn o-btn--secondary mo-onboarding__button" onClick={() => void current.refetch()}>{t('retry')}</button>
      </div>
    );
  }
  if (!current.data) return null;

  const { industries: saved, primary: savedPrimary, detail: savedDetail, suggested } = current.data;
  const pending = saved.length === 0 && suggested !== null;
  const selected: readonly CompanyIndustry[] = pending ? [suggested] : saved;
  const primary = pending ? suggested : savedPrimary;
  const busy = save.isPending;
  const detailText = detailDraft ?? savedDetail ?? '';
  const parsedDetail = CompanyIndustryDetail.safeParse(detailText);
  const detailInvalid = detailText.trim() !== '' && !parsedDetail.success;
  const detailChanged = detailDraft !== undefined && (parsedDetail.success ? parsedDetail.data : null) !== savedDetail;
  const withAutre = selected.includes('autre');

  const commit = (industries: readonly CompanyIndustry[], main: CompanyIndustry | null, detail: string | null) => {
    const input: OpInput<typeof companySetIndustry> = { industries: [...industries], primary: industries.length ? main : null };
    if (industries.includes('autre')) input.detail = detail;
    save.mutate(input);
  };
  const keepDetail = () => (parsedDetail.success ? parsedDetail.data : savedDetail);

  const toggle = (code: CompanyIndustry) => {
    const next = selected.includes(code) ? selected.filter((c) => c !== code) : [...selected, code];
    const main = next.includes(primary as CompanyIndustry) ? primary : (next[0] ?? null);
    commit(next, main, keepDetail());
  };

  return (
    <div className="mo-industry">
      <p className="mo-industry__help">{t('help')}</p>
      {pending && (
        <div className="mo-industry__suggestion" role="status">
          <span>{t('suggested', { name: t(`item.${suggested}`) })}</span>
          <button type="button" className="o-btn o-btn--primary mo-onboarding__button" disabled={busy} onClick={() => commit([suggested], suggested, null)}>
            <CheckIcon /> {t('confirm')}
          </button>
        </div>
      )}
      <ul className="mo-industry__tiles" role="group" aria-label={t('tiles')}>
        {COMPANY_INDUSTRIES.map((code) => (
          <li key={code}>
            <button
              type="button"
              className="mo-industry__tile"
              aria-pressed={selected.includes(code)}
              data-suggested={pending && code === suggested ? 'true' : undefined}
              disabled={busy}
              onClick={() => toggle(code)}
            >
              <span className="mo-industry__picture"><IndustryIcon industry={code} /></span>
              <span className="mo-industry__label">{t(`item.${code}`)}</span>
              {selected.includes(code) && !pending && <span className="mo-industry__tick"><CheckIcon /></span>}
            </button>
          </li>
        ))}
      </ul>
      {!pending && selected.length > 1 && (
        <div className="mo-industry__primary" role="group" aria-label={t('primary')}>
          <span>{t('primary')}</span>
          {selected.map((code) => (
            <button
              key={code}
              type="button"
              className="o-btn o-btn--outline mo-onboarding__button"
              aria-pressed={code === primary}
              disabled={busy || code === primary}
              onClick={() => commit(selected, code, keepDetail())}
            >
              {t(`item.${code}`)}
            </button>
          ))}
        </div>
      )}
      {!pending && withAutre && (
        <div className="mo-industry__detail">
          <label htmlFor={detailId}>{t('detail')}</label>
          <input
            id={detailId}
            className="o-field__input"
            maxLength={COMPANY_INDUSTRY_DETAIL_MAX}
            value={detailText}
            aria-invalid={detailInvalid || undefined}
            onChange={(event) => setDetailDraft(event.currentTarget.value)}
          />
          <button
            type="button"
            className="o-btn o-btn--outline mo-onboarding__button"
            disabled={busy || detailInvalid || !detailChanged}
            onClick={() => commit(selected, primary, parsedDetail.success ? parsedDetail.data : null)}
          >
            {t('saveDetail')}
          </button>
        </div>
      )}
      {save.isError && <p role="alert">{t('saveError')}</p>}
      {save.isSuccess && !busy && saved.length > 0 && <p role="status" className="mo-industry__saved">{t('saved')}</p>}
    </div>
  );
}
