// Ali's official Arabic for the employee's own CNSS number: the display label is the new wording, the old
// phrasings stay accepted as import column names so old files still import.
import { describe, expect, it } from 'vitest';
import { EMPLOYEES_IMPORT_META } from '../../src/imports/meta-employees.js';

describe('employee CNSS number import column', () => {
  const f = EMPLOYEES_IMPORT_META.fields.find((x) => x.key === 'cnssNumber')!;

  it('shows the official Arabic wording', () => {
    expect(f.labelAr).toBe('رقم التسجيل في الصندوق الوطني للضمان الاجتماعي');
  });

  it('still accepts the old and short phrasings as aliases', () => {
    for (const a of ['رقم CNSS', 'رقم الضمان الاجتماعي', 'رقم التسجيل في CNSS', 'Numéro CNSS']) {
      expect(f.aliases, a).toContain(a);
    }
  });
});
