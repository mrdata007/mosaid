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
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../api/query';
import { CheckIcon } from '../views/icons';
import { IndustryIcon } from './industry-icons';
import './onboarding.css';

/**
 * "Votre métier": picture tiles, one tap each (it saves at once), several allowed, one main. A suggestion from the
 * demo request shows preselected until the owner confirms it. It only records what the owner says: it never sets a
 * sector, a pack or a plan feature.
 *
 * A tap shows at once (the choice is kept here until the server has it) and is never dropped while a save is still
 * running: saves go one at a time, in order, and the taps made meanwhile are sent as ONE save with the latest full
 * choice when the running one returns. A failed save puts back what the server holds and says so.
 */

interface Draft {
  industries: CompanyIndustry[];
  primary: CompanyIndustry | null;
  detail: string | null;
}
type SaveInput = OpInput<typeof companySetIndustry>;
export function IndustryPicker() {
  const { t } = useTranslation('onboarding', { keyPrefix: 'industry' });
  const client = useApiClient();
  const cache = useQueryClient();
  const current = useOp(companyIndustryGet, {});
  const detailId = useId();
  const [detailDraft, setDetailDraft] = useState<string>();
  // What the screen shows until the server has caught up (null = show what the server holds).
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const queued = useRef<SaveInput | null>(null);
  const flushing = useRef(false);
  const refresh = () =>
    Promise.all([
      cache.invalidateQueries({ queryKey: [companyIndustryGet.name] }),
      cache.invalidateQueries({ queryKey: [onboardingStatus.name] }),
    ]);
  // One save at a time; whatever was tapped meanwhile waits in `queued` (only the latest full choice is kept).
  const flush = async () => {
    if (flushing.current) return;
    flushing.current = true;
    setSaveState('saving');
    let failed = false;
    try {
      for (;;) {
        while (queued.current) {
          const input = queued.current;
          queued.current = null;
          await client.callOp(companySetIndustry, input);
        }
        await refresh();
        if (!queued.current) break;
      }
    } catch {
      failed = true;
      queued.current = null;
      await refresh().catch(() => undefined);
    }
    flushing.current = false;
    setDraft(null);
    setSaveState(failed ? 'error' : 'saved');
  };

  if (current.isError) {
    return (
      <div role="alert" className="mo-industry__error">
        <p>{t('loadError')}</p>
        <button type="button" className="o-btn o-btn--secondary mo-onboarding__button" onClick={() => void current.refetch()}>{t('retry')}</button>
      </div>
    );
  }
  if (!current.data) return null;

  const { suggested } = current.data;
  const shown: Draft = draft ?? { industries: current.data.industries, primary: current.data.primary, detail: current.data.detail };
  const savedDetail = shown.detail;
  const pending = draft === null && shown.industries.length === 0 && suggested !== null;
  const selected: readonly CompanyIndustry[] = pending ? [suggested] : shown.industries;
  const primary = pending ? suggested : shown.primary;
  const detailText = detailDraft ?? savedDetail ?? '';
  const parsedDetail = CompanyIndustryDetail.safeParse(detailText);
  const detailInvalid = detailText.trim() !== '' && !parsedDetail.success;
  const detailChanged = detailDraft !== undefined && (parsedDetail.success ? parsedDetail.data : null) !== savedDetail;
  const withAutre = selected.includes('autre');

  const commit = (industries: readonly CompanyIndustry[], main: CompanyIndustry | null, detail: string | null) => {
    const input: SaveInput = { industries: [...industries], primary: industries.length ? main : null };
    if (industries.includes('autre')) input.detail = detail;
    setDraft({ industries: [...industries], primary: input.primary ?? null, detail: industries.includes('autre') ? detail : null });
    setDetailDraft(undefined);
    queued.current = input;
    void flush();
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
          <button type="button" className="o-btn o-btn--primary mo-onboarding__button" onClick={() => commit([suggested], suggested, null)}>
            <CheckIcon /> {t('confirm')}
          </button>
        </div>
      )}
      <div role="group" aria-label={t('tiles')}>
      <ul className="mo-industry__tiles">
        {COMPANY_INDUSTRIES.map((code) => (
          <li key={code}>
            <button
              type="button"
              className="mo-industry__tile"
              aria-pressed={selected.includes(code)}
              data-suggested={pending && code === suggested ? 'true' : undefined}
              onClick={() => toggle(code)}
            >
              <span className="mo-industry__picture"><IndustryIcon industry={code} /></span>
              <span className="mo-industry__label">{t(`item.${code}`)}</span>
              {selected.includes(code) && !pending && <span className="mo-industry__tick"><CheckIcon /></span>}
            </button>
          </li>
        ))}
      </ul>
      </div>
      {!pending && selected.length > 1 && (
        <div className="mo-industry__primary" role="group" aria-label={t('primary')}>
          <span>{t('primary')}</span>
          {selected.map((code) => (
            <button
              key={code}
              type="button"
              className="o-btn o-btn--outline mo-onboarding__button"
              aria-pressed={code === primary}
              disabled={code === primary}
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
            disabled={detailInvalid || !detailChanged}
            onClick={() => commit(selected, primary, parsedDetail.success ? parsedDetail.data : null)}
          >
            {t('saveDetail')}
          </button>
        </div>
      )}
      {saveState === 'error' && <p role="alert">{t('saveError')}</p>}
      {saveState === 'saved' && shown.industries.length > 0 && <p role="status" className="mo-industry__saved">{t('saved')}</p>}
    </div>
  );
}
