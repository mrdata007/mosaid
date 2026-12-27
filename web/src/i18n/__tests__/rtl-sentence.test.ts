// A status word, a row title or a choice takes its direction from its text where it is cut (unicode-bidi: plaintext):
// an Arabic one that opens on a Latin word must say it is right-to-left, or "PIN بانتظار الاختيار" is drawn backwards.
import { describe, expect, it } from 'vitest';
import compta from '../ar/compta.json';
import documents from '../ar/documents.json';
import parametres from '../ar/parametres.json';
import ventes from '../ar/ventes.json';

describe('an Arabic word list that opens on a Latin word', () => {
  it('is marked right-to-left', () => {
    const words = [
      parametres.users.state.no_pin, parametres.users.filters.noPin, parametres.recovery.channelSms,
      parametres.recovery.channelSmsNoPhone, parametres.recovery.channelSmsOff, compta.cashForecast.kinds.vat,
      documents.filters.pdf, ventes.wholesale.customer.vatMissing, ventes.wholesale.rules.preview.vatMissing,
    ];
    expect(words.filter((w) => !w.startsWith('\u200F'))).toEqual([]);
  });
});
