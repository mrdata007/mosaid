// An independent December-2026 payslip calculation, written from the published rules (CNSS 4,48 % capped at 6 000 DH,
// AMO 2,26 %, frais professionnels 35 % / 25 % capped 35 000 DH a year, the DGI annual IR barème, 600 DH a year per
// dependant) and NOT from the engine. All amounts in centimes. First payslip of the year only (N = 1), so the
// cumulative method equals the plain monthly one.
const round = (x: number) => Math.round(x);
export const BANDS: [number, number, number][] = [
  [4_000_000, 0, 0],
  [6_000_000, 0.1, 400_000],
  [8_000_000, 0.2, 1_000_000],
  [10_000_000, 0.3, 1_800_000],
  [18_000_000, 0.34, 2_200_000],
  [Infinity, 0.37, 2_740_000],
];
export const SENIORITY = (years: number) => (years >= 25 ? 0.25 : years >= 20 ? 0.2 : years >= 12 ? 0.15 : years >= 5 ? 0.1 : years >= 2 ? 0.05 : 0);

export type Expected = { cnss: number; amo: number; fraisPro: number; netTaxable: number; ir: number; net: number };

export function independent(i: { gross: number; cnssGross?: number; cimrDeductible?: number; dependants: number; refunds?: number; advances?: number }): Expected {
  const cnssGross = i.cnssGross ?? i.gross;
  const cnss = round(Math.min(cnssGross, 600_000) * 0.0448);
  const amo = round(cnssGross * 0.0226);
  const rate = i.gross * 12 <= 7_800_000 ? 0.35 : 0.25;
  const fraisPro = Math.min(round(i.gross * rate), round(3_500_000 / 12));
  const netTaxable = i.gross - cnss - amo - fraisPro - (i.cimrDeductible ?? 0);
  const annual = netTaxable * 12;
  const [, r, d] = BANDS.find(([max]) => annual <= max)!;
  const irAnnual = Math.max(0, annual * r - d - Math.min(i.dependants, 6) * 60_000);
  const ir = round(irAnnual / 12);
  const net = i.gross - cnss - amo - (i.cimrDeductible ?? 0) - ir + (i.refunds ?? 0) - (i.advances ?? 0);
  return { cnss, amo, fraisPro, netTaxable, ir, net };
}

/** "1 234,56" like the app prints it (space groups, decimal comma). */
export const fmtMad = (c: number) =>
  new Intl.NumberFormat('fr-MA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).formatToParts(c / 100).map((p) => (p.type === 'group' ? ' ' : p.type === 'decimal' ? ',' : p.value)).join('');

/** The payslip totals the engine returns (centimes), the keys the checks read. */
export interface PayTotals {
  gross_centimes: number; gross_taxable_centimes: number; cnss_gross_centimes: number; cnss_base_centimes: number; cnss_employee_centimes: number;
  amo_employee_centimes: number; cimr_employee_centimes: number; cimr_deductible_centimes: number; frais_pro_centimes: number; net_taxable_centimes: number;
  ir_centimes: number; net_centimes: number; net_to_pay_centimes: number; refunds_centimes: number; advances_centimes: number; employer_total_centimes: number;
  family_reduction_annual_centimes: number; seniority_years: number; seniority_rate_bp: number; ytd_months: number;
  ytd_gross_taxable_centimes: number; ytd_net_taxable_centimes: number; ytd_ir_centimes: number;
}
