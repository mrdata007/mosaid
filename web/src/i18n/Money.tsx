import { CURRENCY_LABEL, formatMoney, formatNumber2 } from './format';

const SP = ' ';

/** An amount, isolated left-to-right so it never mirrors inside Arabic text.
 *  With `wrapCurrency`, narrow cards may break between the number and "DH", never inside the number. */
export function Money({ centimes, currency, wrapCurrency = false }: { centimes: number; currency?: string; wrapCurrency?: boolean }) {
  if (wrapCurrency) {
    if (!Number.isSafeInteger(centimes)) throw new RangeError('money must be integer centimes');
    return (
      <span className="mo-money mo-money--wrap-currency" dir="ltr">
        <span className="mo-money__num">{formatNumber2(centimes / 100)}</span>
        {SP}
        <span className="mo-money__cur">{currency ?? CURRENCY_LABEL}</span>
      </span>
    );
  }
  return (
    <span className="mo-money" dir="ltr">
      {formatMoney(centimes, currency)}
    </span>
  );
}
