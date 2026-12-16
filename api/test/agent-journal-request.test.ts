import { expect, it } from 'vitest';
import { parseJournalRequest } from '../src/agent/journal-request.js';

const fr = 'Prépare un brouillon d’écriture OD du 2026-11-30, débit 61254 125,50 DH, crédit 61251 125.5 MAD';
const ar = 'حضّر مسودة قيد OD بتاريخ 2026-11-30، مدين 61254 125.50 درهم، دائن 61251 125,5 درهم';
it.each([fr, fr.normalize('NFD'), ar, ar.replace('حضّر', 'صاوب ليا')])('requires balanced explicit OD lines (%#)', text => {
  expect(parseJournalRequest(text)).toEqual({ date: '2026-11-30', debit: '61254', credit: '61251', amount: 12550 });
});
it.each([fr + ' et valide', 'Ne ' + fr, fr + '\n', fr + '\u202e', fr.replace('125,50', '125,51'),
  fr.replace('125,50', '125,500'), fr.replace('61254', '61251'), fr.replace('OD', 'BQ'),
  fr.replace('11-30', '02-30'), fr.replace('11-30', '13-29'), fr.replace('125,50', '-125,50'),
  fr.replace('125,50', '0').replace('125.5', '0'), ar.replace('125.50', '١٢٥.٥٠'),
  ar.replace('مسودة ', ''), ar + ' ثم رحل القيد',
])('rejects an unsafe or ambiguous draft request (%#)', text => {
  expect(parseJournalRequest(text)).toBeNull();
});
