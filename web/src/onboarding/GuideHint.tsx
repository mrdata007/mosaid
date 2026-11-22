import '../i18n/ns/onboarding';
import { useTranslation } from 'react-i18next';
import type { OnboardingStep } from '@erp/contract';
import { StarIcon } from '../views/icons';
import './onboarding.css';

export function GuideHint({ step }: { step: OnboardingStep['key'] }) {
  const { t } = useTranslation('onboarding');
  return (
    <p className="mo-onboarding__hint">
      <StarIcon />
      <span><strong>{t('assistant')}</strong> {t(`step.${step}.hint`)}</span>
    </p>
  );
}
