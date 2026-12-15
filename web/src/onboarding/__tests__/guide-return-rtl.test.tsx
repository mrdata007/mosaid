// Live 2026-12-15 (owner): a step opened from Premiers pas left no way back. Arabic, right to left.
import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetGuideReturn } from '../guide-return';
import { setLanguage } from '../../i18n';
import { renderAt, settled } from './guide-return.harness';

describe('Retour aux premiers pas', () => {
  beforeEach(() => resetGuideReturn());

  it('reads in Arabic, right to left, with the arrow mirrored by the shared class', async () => {
    try {
      await setLanguage('ar');
      const { user } = renderAt('/premiers-pas');
      await user.click(await screen.findByRole('link', { name: 'إضافة شخص' }, { timeout: 10_000 }));
      const back = await within(await screen.findByTestId('guide-return', {}, { timeout: 20_000 })).findByRole('link', { name: 'العودة إلى الخطوات الأولى' });
      expect(document.documentElement).toHaveAttribute('dir', 'rtl');
      expect(back.querySelector('svg')).toHaveClass('mo-mirror');
      await user.click(back);
      await settled('إضافة شخص');
    } finally {
      await setLanguage('fr');
    }
  });
});
