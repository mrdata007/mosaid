// Employés et Paie.
import { tutorial } from './lib';
import { search, tour } from './helpers';

tutorial('13', 'employes-paie', 'Employés et Paie', async (t) => {
  await tour(t, [['/a/employes/employes', '1. La liste des employés']]);
  await t.step('2. Fiche nouvel employé (formulaire)', async () => {
    await t.goto('/a/employes/nouveau');
    await t.pause(2500);
  });
  await t.step('3. Rechercher un employé', async () => { await t.goto('/a/employes/employes'); await search(t, 'a'); });
  await tour(t, [
    ['/a/paie/mois', '4. Paies du mois'],
    ['/a/paie/reglages', '5. Paramètres de paie'],
    ['/a/paie/occasionnels', '6. Paiements occasionnels'],
    ['/a/paie/cnss', '7. Déclaration CNSS'],
    ['/a/paie/declaration', '8. Déclaration annuelle (9421)'],
  ]);
});
