// Boîte de réception et Mosaid IA.
import { tutorial } from './lib';
import { tour } from './helpers';

tutorial('15', 'inbox', 'Boîte de réception et Mosaid IA', async (t) => {
  await tour(t, [
    ['/a/inbox/boite', '1. La boîte de réception : factures et pièces reçues'],
    ['/a/inbox/propositions-ia', '2. Les propositions de Mosaid IA'],
  ]);
  await t.step('3. Parler à Mosaid IA (bouton en bas à gauche)', async () => {
    await t.goto('/a/accueil/accueil');
    const b = t.page.getByRole('button', { name: /Mosaid IA|assistant|Discuter/i }).first();
    if (!(await b.count())) throw new Error('Bouton Mosaid IA introuvable');
    await t.click(b);
    await t.pause(2500);
  });
});
