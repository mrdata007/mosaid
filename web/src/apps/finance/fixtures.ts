import type { CashForecast } from '@erp/contract';
import { addDays } from '../pointage/logic';

// The API includes both endpoints. The amount on day eight must not appear in the weekly estimate.
export function weekForecast(asOf: string): CashForecast {
  const start = { cashCentimes: 1250000, bankCentimes: 18640000, bankAsOf: addDays(asOf, -10), stale: true, totalCentimes: 19890000 };
  let balance = start.totalCentimes;
  const days = Array.from({ length: 8 }, (_, i) => {
    const income = [0, 30003, 70008, 0, 0, 0, 0, 999999][i]!;
    const expense = [0, 88009, 0, 0, 11992, 60006, 120000, 0][i]!;
    balance += income - expense;
    return {
      date: addDays(asOf, i),
      agreedInCentimes: income, agreedOutCentimes: expense, agreedBalanceCentimes: balance,
      prudentInCentimes: income, prudentOutCentimes: expense, prudentBalanceCentimes: balance,
    };
  });
  const low = { date: days[6]!.date, balanceCentimes: days[6]!.agreedBalanceCentimes };
  return {
    asOf, start, days, daysCount: 7, until: addDays(asOf, 7), lines: [], answer: 'ok',
    payrollIncluded: false, payrollExcludedBanner: true, vatIncluded: false,
    chequesOutCount: 0, chequesOutCentimes: 0,
    uncertainCount: 1, uncertainTotalCentimes: 79995, lowPoint: { agreed: low, prudent: low },
  };
}
