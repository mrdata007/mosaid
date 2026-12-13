// Function test 2026-12-11: the « Taux non validés par le comptable » banner printed raw codes (payroll.cimr_deduction,
// payroll.overtime, payroll.seniority, payroll.cnss_hourly_days) because rateName had no label for them. Every payroll.*
// legal parameter must have a French and an Arabic name.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const CODES = [
  'amo', 'annual_declaration', 'calculation_defaults', 'cimr_deduction', 'cnss_capped', 'cnss_hourly_days', 'cnss_long_term', 'cnss_short_term',
  'declared_days_warning', 'deductible_contributions', 'exempt_allowances', 'family_allowances', 'family_reduction', 'ir_brackets', 'ir_payment_rounding',
  'ir_remittance', 'monthly_hours', 'occasional_withholding', 'overtime', 'pay_book_retention', 'pay_frequency', 'professional_expenses', 'public_holidays',
  'seniority', 'smig', 'tfp', 'working_time',
];
const names = (lang: string) => (JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'i18n', lang, 'paie.json'), 'utf8')) as { rateName: Record<string, string> }).rateName;

describe('rate names of the unverified-rates banner', () => {
  for (const lang of ['fr', 'ar']) {
    it(`${lang}: every payroll.* parameter has a readable name`, () => {
      const n = names(lang);
      const missing = CODES.filter((c) => !n[c] || n[c]!.includes('payroll.') || n[c] === c);
      expect(missing).toEqual([]);
    });
  }
});
