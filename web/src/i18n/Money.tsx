import { formatMoney } from './format';

/** An amount, isolated left-to-right so it never mirrors inside Arabic text. */
export function Money({ centimes, currency }: { centimes: number; currency?: string }) {
  return (
    <span className="mo-money" dir="ltr">
      {formatMoney(centimes, currency)}
    </span>
  );
}
