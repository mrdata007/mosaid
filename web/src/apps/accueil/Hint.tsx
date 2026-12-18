// The page's small "i" is the app's shared one (views/info/InfoHint): the card's details in its pop-up, named
// "Information : <card title>". This wrapper only adds the page's class (placement in the cards, the detail lines).
import type { ReactNode } from 'react';
import { InfoHint } from '../../views/info/InfoHint';

export function Hint({ label, children }: { label: string; children: ReactNode }) {
  return (
    <InfoHint label={label} className="o-home-hint">
      {children}
    </InfoHint>
  );
}
