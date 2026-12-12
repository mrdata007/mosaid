// Chantiers : liste, nouveau chantier, vue terrain, demandes.
import { tutorial } from './lib';
import { search, tour, STAMP } from './helpers';

tutorial('09', 'chantiers', 'Chantiers', async (t) => {
  await tour(t, [['/a/chantiers/chantiers', '1. Vos chantiers']]);
  await t.step('2. Nouveau chantier « Tuto Chantier »', async () => {
    await t.goto('/a/chantiers/chantiers?new=1');
    await t.type(t.page.getByLabel('Nom du chantier'), `Tuto Chantier ${STAMP}`);
    await t.type(t.page.getByLabel('Ville', { exact: true }), 'Casablanca');
    await t.click(t.page.getByRole('button', { name: 'Créer le chantier' }));
    await t.pause(1800);
  });
  await t.step('3. Rechercher un chantier', async () => { await t.goto('/a/chantiers/chantiers'); await search(t, 'Tuto'); });
  await tour(t, [
    ['/a/chantiers/terrain', '4. Sur le chantier : la vue du chef d’équipe'],
    ['/a/chantiers/demandes', '5. Demandes du chantier'],
  ]);
});
