import '../i18n/ns/onboarding';
import { companySetPricesIncludeVat, meCompany } from '@erp/contract';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../api/query';
import './onboarding.css';

/**
 * Ali decision #2 (S4): ask "Vos prix sont-ils HT ou TTC ?" during first-day setup.
 * Saves via company.set_prices_include_vat (company.edit). Existing documents keep the mode they copied.
 */
export function PriceBasisPicker() {
  const { t } = useTranslation('onboarding', { keyPrefix: 'priceBasis' });
  const client = useApiClient();
  const cache = useQueryClient();
  const company = useOp(meCompany, {});
  const save = useMutation({
    mutationFn: (includeVat: boolean) => client.callOp(companySetPricesIncludeVat, { on: includeVat }),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: [meCompany.name] });
    },
  });

  const includeVat = company.data?.pricesIncludeVat;
  const loaded = includeVat !== undefined;
  const busy = company.isPending || save.isPending || !loaded;

  return (
    <div className="mo-price-basis" role="group" aria-label={t('question')} aria-busy={company.isPending || undefined}>
      <p className="mo-price-basis__question">{t('question')}</p>
      <p className="mo-price-basis__hint">{t('hint')}</p>
      <div className="mo-price-basis__choices">
        <button
          type="button"
          className={'o-btn mo-onboarding__button ' + (includeVat === false ? 'o-btn--primary' : 'o-btn--outline')}
          aria-pressed={includeVat === false}
          disabled={busy}
          onClick={() => {
            if (includeVat === true) save.mutate(false);
          }}
        >
          {t('ht')}
        </button>
        <button
          type="button"
          className={'o-btn mo-onboarding__button ' + (includeVat === true ? 'o-btn--primary' : 'o-btn--outline')}
          aria-pressed={includeVat === true}
          disabled={busy}
          onClick={() => {
            if (includeVat === false) save.mutate(true);
          }}
        >
          {t('ttc')}
        </button>
      </div>
      {save.isSuccess && <p role="status" className="mo-price-basis__saved">{t('saved')}</p>}
      {(save.isError || company.isError) && <p role="alert">{t('saveError')}</p>}
    </div>
  );
}
