// Paramètres : on montre les écrans (société, utilisateurs et droits, appareils), sans rien modifier.
import { tutorial } from './lib';
import { tour } from './helpers';

tutorial('17', 'parametres', 'Paramètres (lecture seule)', async (t) => {
  await tour(t, [
    ['/a/parametres/general?section=societe', '1. Société : nom, identifiants légaux'],
    ['/a/parametres/utilisateurs', '2. Utilisateurs'],
    ['/a/parametres/roles', '3. Rôles et droits'],
    ['/a/parametres/appareils', '4. Appareils connectés'],
    ['/a/parametres/general?section=recuperation', '5. Récupération du compte et code PIN'],
    ['/a/parametres/general?section=emails', '6. E-mails automatiques'],
    ['/a/parametres/general?section=voix', '7. Voix'],
    ['/a/parametres/general?section=ia', '8. Mosaid IA : assistants'],
    ['/a/parametres/general?section=langue', '9. Ma langue'],
    ['/a/parametres/general?section=formule', '10. Formule et limites'],
  ]);
});
