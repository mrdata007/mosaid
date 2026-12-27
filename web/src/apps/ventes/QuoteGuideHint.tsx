import { withArabic } from '../../i18n';
import { lazy, Suspense } from 'react';

const GuideHint = lazy(() => withArabic(import('../../onboarding/GuideHint')).then((m) => ({ default: m.GuideHint })));

export function QuoteGuideHint({ state }: { state: unknown }) {
  if (typeof state !== 'object' || state === null || !('onboarding' in state) || state.onboarding !== true) return null;
  return <Suspense fallback={null}><GuideHint step="document" /></Suspense>;
}
