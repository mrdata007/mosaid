import { expect, it } from 'vitest';
import { parseContactPhone } from '../src/agent/contact-phone-request.js';

const fr = 'Remplace le téléphone de ce client par 0612345678';
it.each([
  [fr.normalize('NFD'), 'customer', '0612345678'],
  ['Change le numéro de téléphone de ce fournisseur en +212522000000', 'supplier', '+212522000000'],
  ['غيّر رقم هاتف هذا الزبون إلى ٠٦١٢٣٤٥٦٧٨', 'customer', '0612345678'],
  ['غير رقم هاتف هذا المورد إلى 00212522000000', 'supplier', '00212522000000'],
  ['بدل نمرة هاد الزبون ب 0712345678', 'customer', '0712345678'],
  ['بدّل نمرة هاد الفورنيسور ب 0522000000', 'supplier', '0522000000'],
])('captures only the specified partner type and number (%#)', (text, kind, phone) => {
  expect(parseContactPhone(text)).toEqual({ kind, phone });
});
it.each([
  'Ne ' + fr, fr + ' et appelle', fr + '\n', fr + '\u202e', fr + ' ou 0712345678',
  fr.replace('ce client', 'Samir'), fr.replace('ce client', 'ce client et ce fournisseur'),
  ...['', '06123', '061234567890', '06123 45678', '+2120612345678', '1234567890', '0612345678/0712345678']
    .map(value => fr.replace('0612345678', value)),
])('refuses ambiguity, malformed numbers and secondary instructions (%#)', text => {
  expect(parseContactPhone(text)).toBeNull();
});
