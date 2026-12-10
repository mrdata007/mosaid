// Pointage : appel du jour, à valider, nouveaux journaliers, état du mois.
import { tutorial } from './lib';
import { tour } from './helpers';

tutorial('12', 'pointage', 'Pointage', async (t) => {
  await tour(t, [
    ['/a/pointage/appel', '1. L’appel du jour : qui est présent'],
    ['/a/pointage/a-valider', '2. Pointages à valider'],
    ['/a/pointage/journaliers', '3. Nouveaux journaliers'],
    ['/a/pointage/mois', '4. État du mois'],
  ]);
  await t.step('5. Marquer une présence dans l’appel du jour', async () => {
    await t.goto('/a/pointage/appel');
    const b = t.page.getByRole('button', { name: /Présent/ }).first();
    if (!(await b.count())) throw new Error('Aucun bouton « Présent » (pas d’employé à pointer ?)');
    await t.click(b);
    await t.pause(1500);
  });
});
