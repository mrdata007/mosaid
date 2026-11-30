/** Operations with personal pay data. They require the company switch and are never model tools. */
export const PAYROLL_OP_PREFIXES = ['payroll.', 'payslips.', 'pay_runs.', 'salary_advances.'] as const;

export function isPayrollOp(name: string): boolean {
  return PAYROLL_OP_PREFIXES.some((prefix) => name.startsWith(prefix));
}
