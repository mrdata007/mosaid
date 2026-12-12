// Function test 2026-12-11: the draft supplier credit note showed the raw key "bills.actions.linkReturn" as a button label
// (the text sat under payments.actions). Every default-label action id of the bill form must have a text in both languages.
import { describe, expect, it } from 'vitest';
import fr from '../../../i18n/fr/compta.json';
import ar from '../../../i18n/ar/compta.json';

const IDS = ['confirm', 'requestCheck', 'attach', 'reject', 'pay', 'release', 'linkSupplierReturn', 'linkReturn'];

describe('bill action labels', () => {
  for (const [lang, json] of [['fr', fr], ['ar', ar]] as const) {
    it(`${lang}: bills.actions has a text for every action id`, () => {
      const actions = (json as unknown as { bills: { actions: Record<string, string> } }).bills.actions;
      for (const id of IDS) expect(actions[id], `${lang} bills.actions.${id}`).toBeTruthy();
    });
  }
});
