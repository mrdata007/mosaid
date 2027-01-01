// Documents : espaces, pièces de la société, étiquettes.
import { tutorial } from './lib';
import { search, tour } from './helpers';

tutorial('14', 'documents', 'Documents', async (t) => {
  await tour(t, [['/a/documents/documents', '1. Vos documents']]);
  await t.step('2. Rechercher un document', async () => { await search(t, 'Tuto'); });
  await tour(t, [
    ['/a/documents/pieces', '3. Pièces de la société'],
    ['/a/documents/espaces', '4. Espaces de travail'],
    ['/a/documents/etiquettes', '5. Étiquettes'],
  ]);
});
