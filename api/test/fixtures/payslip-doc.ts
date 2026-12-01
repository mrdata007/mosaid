// An invented posted payslip, as payroll.payslip_print answers it (invented company, invented person, invented
// figures: never a real payslip). The renderer prints these values; it computes none of them.
import type { PayslipDocument } from '@erp/contract';

type Line = PayslipDocument['lines'][number];
const line = (position: number, rubric: string, kind: Line['kind'], labelFr: string, labelAr: string, o: Partial<Line> = {}): Line => ({
  position, rubric, kind, labelFr, labelAr, ledgerKey: null, quantity: null, unit: null, baseCentimes: null, rateBp: null,
  gainCentimes: 0, deductionCentimes: 0, employerCentimes: 0, ...o,
});

export function payslipDoc(o: Partial<PayslipDocument> = {}, mentions: Partial<PayslipDocument['mentions']> = {}): PayslipDocument {
  return {
    id: '00000000-0000-4000-8000-00000000d701',
    employeeId: '00000000-0000-4000-8000-00000000e701',
    year: 2026,
    month: 3,
    number: 'BP-2026-0007',
    status: 'valide',
    cancelledAt: null,
    runNumber: 'PAIE-2026-0003',
    postedAt: '2026-04-01T09:00:00.000Z',
    payBasis: 'mois',
    payMethod: 'virement',
    dependents: 2,
    daysDeclared: 26,
    totals: {
      gross_centimes: 766_532, cnss_base_centimes: 600_000, net_taxable_centimes: 590_000, ir_centimes: 61_234,
      net_centimes: 661_094, net_to_pay_centimes: 661_094, employer_total_centimes: 146_707, days_declared: 26,
    },
    lines: [
      line(1, 'base', 'gain', 'Salaire de base', 'الأجر الأساسي', { ledgerKey: 'payroll_wages', gainCentimes: 650_000 }),
      line(2, 'hs_day', 'gain', 'Heures supplémentaires de jour', 'ساعات إضافية نهارية',
        { ledgerKey: 'payroll_wages', quantity: 8, unit: 'hour', baseCentimes: 3_403, rateBp: 2500, gainCentimes: 34_032 }),
      line(3, 'anciennete', 'gain', "Prime d'ancienneté", 'منحة الأقدمية',
        { ledgerKey: 'payroll_wages', baseCentimes: 650_000, rateBp: 500, gainCentimes: 32_500 }),
      line(4, 'prime_imposable', 'gain', 'Prime imposable', 'منحة خاضعة للضريبة', { ledgerKey: 'payroll_bonuses', gainCentimes: 50_000 }),
      line(5, 'cnss', 'deduction', 'Cotisation CNSS', 'اشتراك الضمان الاجتماعي',
        { ledgerKey: 'payroll_cnss', baseCentimes: 600_000, rateBp: 448, deductionCentimes: 26_880 }),
      line(6, 'amo', 'deduction', 'Cotisation AMO', 'اشتراك التأمين الإجباري عن المرض',
        { ledgerKey: 'payroll_cnss', baseCentimes: 766_532, rateBp: 226, deductionCentimes: 17_324 }),
      line(7, 'ir', 'deduction', 'Impôt sur le revenu (IR)', 'الضريبة على الدخل',
        { ledgerKey: 'payroll_ir', baseCentimes: 590_000, deductionCentimes: 61_234 }),
      line(8, 'cnss_employer', 'employer', 'CNSS part patronale', 'حصة المشغل في الضمان الاجتماعي',
        { ledgerKey: 'payroll_social_employer', baseCentimes: 600_000, rateBp: 898, employerCentimes: 53_880 }),
      line(9, 'allocations_familiales', 'employer', 'Allocations familiales', 'التعويضات العائلية',
        { ledgerKey: 'payroll_family_allowances', baseCentimes: 766_532, rateBp: 640, employerCentimes: 49_058 }),
      line(10, 'amo_employer', 'employer', 'AMO part patronale', 'حصة المشغل في التأمين الإجباري عن المرض',
        { ledgerKey: 'payroll_social_employer', baseCentimes: 766_532, rateBp: 411, employerCentimes: 31_504 }),
      line(11, 'tfp', 'employer', 'Taxe de formation professionnelle', 'رسم التكوين المهني',
        { ledgerKey: 'payroll_tfp', baseCentimes: 766_532, rateBp: 160, employerCentimes: 12_265 }),
    ],
    mentions: {
      employerName: 'Atelier Fictif SARL',
      employerAddress: '12 rue des Essais, Casablanca',
      employerCnss: '7654321',
      employerIce: '001122334000055',
      employerTaxId: '40404040',
      employeeName: 'Salma Fictive',
      employeeCin: 'ZZ123456',
      employeeCnss: '123456789',
      employeeJob: 'Menuisière',
      employeeHiredOn: '2019-02-01',
      paidOn: '2026-03-31',
      layoutVersion: 'v1',
      printedAt: '2026-04-02T10:15:00.000Z',
      ...mentions,
    },
    ...o,
  };
}
