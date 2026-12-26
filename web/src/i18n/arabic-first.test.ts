// An Arabic screen is drawn once its Arabic words are there, never in French first (index.ts withArabic); a file that
// does not arrive leaves French, as before.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import calcAr from './ar/calc.json';
import calc from './fr/calc.json';
import crm from './fr/crm.json';
import { addNamespace, i18n, setLanguage, withArabic } from './index';

vi.mock('./ar/crm.json', () => {
  throw new Error('offline');
});

describe('a chunk in Arabic', () => {
  beforeAll(async () => {
    await setLanguage('ar', document, '', { persist: false });
  });

  it('is handed over once the Arabic catalogue it added is in', async () => {
    const chunk = Promise.resolve().then(() => addNamespace('calc', calc));
    await withArabic(chunk);
    expect(i18n.getResource('ar', 'calc', 'app')).toBe(calcAr.app);
  });

  it('is handed over in French when its Arabic file does not arrive', async () => {
    const chunk = Promise.resolve('screens').then((m) => (addNamespace('crm', crm), m));
    await expect(withArabic(chunk)).resolves.toBe('screens');
    expect(i18n.t('crm:teams.help')).toBe(crm.teams.help);
  });
});
