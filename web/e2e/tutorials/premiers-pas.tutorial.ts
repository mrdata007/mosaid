// Premiers pas : la page des applications, le guide de démarrage et le profil.
import { tutorial } from './lib';
import { tour } from './helpers';

tutorial('01', 'premiers-pas', 'Premiers pas', async (t) => {
  await tour(t, [
    ['/apps', '1. Vos applications : une tuile par métier'],
    ['/premiers-pas', '2. Le guide « Premiers pas » pas à pas'],
    ['/profil', '3. Votre profil'],
    ['/installer', '4. Installer Mosaid sur le téléphone'],
  ]);
  await t.step('5. Chercher n’importe quoi avec la recherche globale', async () => {
    await t.goto('/a/accueil/accueil');
    await t.click(t.page.getByRole('button', { name: /Rechercher/ }).or(t.page.getByPlaceholder(/Rechercher/)).first());
    await t.pause(1200);
    await t.page.keyboard.type('Tuto', { delay: 80 });
    await t.pause(1800);
    await t.page.keyboard.press('Escape');
  });
});
