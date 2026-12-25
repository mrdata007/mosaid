// G5 (UI review 2026-11-30, lead decision "money is never truncated"): the big figures of Accueil shrink to fit
// their card. The box (.o-accueil__big / .o-accueil__fitbox) is a CSS size container; the figure's font size is
// min(the card's size, box width / (characters x 0.56)), never below a readable 14 px (accueil.css .o-fit). Only past
// that minimum does "DH" go under the number, and as a very last resort the number breaks between thousand groups
// (never inside a group). The full value is always in the text and in the title.
import { Fragment, type CSSProperties } from 'react';
import { formatMoney, formatNumber2, CURRENCY_LABEL } from '../../i18n/format';

const SP = ' ';
/** The thousands separator of formatNumber2 (narrow no-break space): a break may follow it, nowhere else. */
const GROUP = ' ';

/** The fit hint: how many characters the box must hold on one line. */
// the invisible direction marks of an Arabic amount (i18n/format.ts) take no room
export const fitStyle = (text: string): CSSProperties => ({ ['--o-fit-chars' as string]: Math.max(1, text.replace(/[\u2066\u2069]/g, '').length) }) as CSSProperties;

/** A big amount: number, then DH (they may wrap apart only at the minimum size), isolated left-to-right. */
export function FitMoney({ centimes }: { centimes: number }) {
  const full = formatMoney(centimes);
  const groups = formatNumber2(centimes / 100).split(GROUP);
  return (
    <span className="mo-money mo-money--wrap-currency o-fit" dir="ltr" title={full} style={fitStyle(full)}>
      <span className="mo-money__num">
        {groups.map((g, i) => (
          <Fragment key={i}>
            {g}
            {i < groups.length - 1 && (
              <>
                {GROUP}
                <wbr />
              </>
            )}
          </Fragment>
        ))}
      </span>
      {SP}
      <span className="mo-money__cur">{CURRENCY_LABEL}</span>
    </span>
  );
}

/** A big count or short figure ("12", "200+"), same fit rule. */
export function FitText({ text }: { text: string }) {
  return (
    <bdi dir="ltr" className="o-fit" style={fitStyle(text)}>
      {text}
    </bdi>
  );
}
