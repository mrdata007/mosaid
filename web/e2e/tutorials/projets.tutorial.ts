// Projets : liste, nouveau projet, étiquettes.
import { tutorial } from './lib';
import { search, tour, STAMP } from './helpers';

tutorial('10', 'projets', 'Projets', async (t) => {
  await tour(t, [['/a/projet/projets', '1. Vos projets']]);
  await t.step('2. Nouveau projet « Tuto Projet »', async () => {
    await t.goto('/a/projet/projets?new=1');
    await t.type(t.page.getByRole('dialog').getByLabel('Nom'), `Tuto Projet ${STAMP}`);
    await t.click(t.page.getByRole('button', { name: 'Créer un projet' }));
    await t.pause(1800);
  });
  await t.step('3. Rechercher un projet', async () => { await t.goto('/a/projet/projets'); await search(t, 'Tuto'); });
  await tour(t, [['/a/projet/etiquettes', '4. Étiquettes']]);
});
