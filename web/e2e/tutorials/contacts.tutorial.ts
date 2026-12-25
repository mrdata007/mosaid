// Contacts : personnes et fournisseurs.
import { tutorial } from './lib';
import { createSimple, search, tour } from './helpers';

tutorial('16', 'contacts', 'Contacts', async (t) => {
  await tour(t, [['/a/contacts/contacts', '1. Vos contacts']]);
  await t.step('2. Nouveau contact « Tuto Contact »', async () => {
    await t.goto('/a/contacts/contacts');
    await createSimple(t, 'Contact', /^Nom/);
  });
  await t.step('3. Rechercher un contact', async () => { await t.goto('/a/contacts/contacts'); await search(t, 'Tuto'); });
  await tour(t, [['/a/contacts/fournisseurs', '4. Fournisseurs']]);
});
