import { expect, it } from 'vitest';
import { parseSiteRequest } from '../src/agent/site-request.js';

const fr = 'Prépare une demande de matériel pour ce chantier, 12 unités de l’article S1';
const ar = 'حضّر طلب مواد لهذا الورش، 12 وحدة من المادة S1';
it.each([fr, fr.normalize('NFD'), ar, 'صاوب ليا طلب مواد لهاد الورش 12 وحدة ديال المادة S1.'])(
  'reads an explicit whole quantity and catalogue code (%#)', text => {
    expect(parseSiteRequest(text)).toEqual({ code: 'S1', quantity: 12 });
  });
it.each([fr + ' et commande', fr + '\n', fr + '\u202e', 'Ne ' + fr, fr.replace('12', '0'), fr.replace('12', '1,5'),
  fr.replace('12', '-12'), fr.replace('12', '1000000'), fr.replace('ce chantier', 'Atlas'), ar.replace('12', '١٢'),
  ar + ' ثم حولها', fr.replace('S1', 'S1 S2')])('rejects expanded or unclear requests (%#)', text => {
  expect(parseSiteRequest(text)).toBeNull();
});

it.each(['K1', 'AK1', 'ſ1'])('never folds a non-ASCII catalogue token %s', code => {
  for (const message of [fr, ar]) expect(parseSiteRequest(message.replace('S1', code))).toBeNull();
});
