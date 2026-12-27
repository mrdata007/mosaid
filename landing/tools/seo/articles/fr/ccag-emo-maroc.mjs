// Article: CCAG-EMO au Maroc (études et maîtrise d'œuvre) et comparaison avec le CCAG-Travaux.
const DECRET_EMO = 'Décret n° 2-01-2332 du 22 rabii I 1423 (4 juin 2002) approuvant le CCAG-EMO, publié au Bulletin officiel n° 5010 du 6 juin 2002, modifié à l’article 20 par le décret n° 2-05-1434 du 26 kaada 1426 (28 décembre 2005), Bulletin officiel n° 5382 bis du 29 décembre 2005 — copie publique consultée par extraits (Casa Aménagement) — https://www.casa-amenagement.ma/uploads/doc/CCAG-EMO.pdf — consulté le 2026-12-27';
const BO_5382 = 'Référence du décret n° 2-05-1434 du 28 décembre 2005 (BO n° 5382 bis du 29 décembre 2005) — Haqia (notice indexée) — https://haqia.ma/fr/textes/50084833-decret-n-2-05-1434-du-26-kaada-1426-28-decembre-2005-approuvant-la-mod — consulté le 2026-12-27';
const DECRET_MP = 'Décret n° 2-22-431 du 8 mars 2023 relatif aux marchés publics (article 170 : maintien transitoire des textes d’application) — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/1f3081fc-2d01-41de-8339-9a2c7de0480f/DECRET+2-22-431+FR.pdf?MOD=AJPERES — consulté le 2026-12-27';
const CCAGT = 'CCAG-Travaux, décret n° 2-14-394 du 13 mai 2016 (BO n° 6470 du 2 juin 2016) — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/48e2b53e-6fa9-4ee9-a6ae-bbde89b37b6f/2-14-394ccag.pdf?MOD=AJPERES — consulté le 2026-12-27';

export default [
  {
    slug: 'ccag-emo-maroc',
    published: '2026-12-27',
    title: 'CCAG-EMO Maroc : études, maîtrise d’œuvre et règles clés',
    description: 'Guide du CCAG-EMO au Maroc (décret 2-01-2332) : champ d’application, règles clés, délais, garanties et tableau comparatif complet avec le CCAG-Travaux.',
    h1: 'CCAG-EMO au Maroc : champ d’application, règles clés et différences avec le CCAG-T',
    lead: 'Le CCAG-EMO (Cahier des clauses administratives générales applicable aux marchés de services portant sur les prestations d’études et de maîtrise d’œuvre) fixe les règles d’exécution des marchés d’études, de maîtrise d’œuvre, de contrôle technique et d’essais de laboratoire liés au BTP au Maroc. Approuvé par le décret n° 2-01-2332 du 4 juin 2002 (BO n° 5010), il reste appliqué en 2026 à côté du décret n° 2-22-431 pour la passation.',
    crumb: 'CCAG-EMO Maroc',
    card: ['CCAG-EMO Maroc', 'Périmètre, garanties, délais, pénalités et tableau comparatif avec le CCAG-Travaux.'],
    keywords: [
      { k: 'ccag emo maroc', intent: 'informationnel' },
      { k: 'ccag emo', intent: 'informationnel' },
      { k: 'décret 2-01-2332', intent: 'informationnel' },
      { k: 'maîtrise d’œuvre marché public maroc', intent: 'informationnel' },
      { k: 'différence ccag emo et ccag-t', intent: 'informationnel' },
      { k: 'pénalités de retard ccag emo', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'champ',
        h2: '1. Ce que couvre le CCAG-EMO et à qui il s’applique',
        toc: 'Champ d’application',
        body: `<p>Selon son article premier (décret n° 2-01-2332 du 4 juin 2002, BO n° 5010 du 6 juin 2002), le <strong>CCAG-EMO</strong> s’applique aux marchés de services portant sur les prestations d’études et de maîtrise d’œuvre passés pour le compte de l’État. En pratique, il encadre la maîtrise d’œuvre en marché public au Maroc, les bureaux d’études techniques (BET), les architectes lorsqu’un contrat s’y réfère, les bureaux de contrôle technique, ainsi que les laboratoires d’essais et d’analyses BTP.</p>
<p>Le maître d’ouvrage peut également y renvoyer dans le cahier des prescriptions spéciales (CPS) pour d’autres marchés de services intellectuels ou techniques. Comme le rappelle l’article 170 du décret n° 2-22-431 du 8 mars 2023, les textes d’application antérieurs demeurent en vigueur à titre transitoire jusqu’à leur abrogation ou leur remplacement. L’article 20 du décret n° 2-01-2332, relatif aux assurances, a été modifié par le décret n° 2-05-1434 du 28 décembre 2005 (BO n° 5382 bis du 29 décembre 2005).</p>
<p>Attention pour les entreprises de travaux : ce cahier ne remplace jamais le <a href="guides/ccag-travaux-maroc.html">guide du CCAG-Travaux au Maroc</a>. Sur un même projet public, le chantier suit le CCAG-T tandis que l’étude technique et le contrôle suivent souvent ce texte de 2002.</p>`,
      },
      {
        id: 'regles',
        h2: '2. Les règles clés du CCAG-EMO à connaître',
        toc: 'Règles clés',
        body: `<p>Plusieurs articles structurent l’exécution quotidienne d’un marché régi par ce cahier des études (vérifiez toujours les dérogations éventuelles dans votre CPS) :</p>
<ul><li><strong>Pièces constitutives (article 4) :</strong> acte d’engagement, CPS (complété le cas échéant par l’offre technique), bordereau des prix ou décomposition, CPC et cahier général.</li><li><strong>Timbre et enregistrement (article 6) :</strong> les droits de timbre et d’enregistrement éventuels sont à la charge du titulaire selon la réglementation fiscale en vigueur.</li><li><strong>Ordres de service (article 9) :</strong> le titulaire dispose en principe de 8 jours pour retourner l’ordre de service signé et de 10 jours pour présenter ses observations écrites.</li><li><strong>Avenants (article 10) :</strong> ils constatent notamment le changement de maître d’ouvrage, de raison sociale ou de domiciliation bancaire, ainsi que les cas prévus par le cahier. Ils ne sont valables qu’après approbation par l’autorité compétente.</li><li><strong>Documents remis par l’acheteur (article 11) :</strong> le prestataire a 15 jours pour signaler ses observations sur les données mises à sa disposition ; passé ce délai, il est réputé en avoir vérifié la conformité.</li><li><strong>Cautionnement définitif (article 12) :</strong> sauf clause contraire du CPS, son taux est de 3 % du montant initial du marché, à constituer dans les 30 jours suivant la notification de l’approbation.</li><li><strong>Retenue de garantie (articles 13 et 40) :</strong> sauf stipulation différente du CPS, un dixième (1/10<sup>e</sup>) est prélevé sur chaque acompte. La retenue cesse de croître à 7 % du montant initial du marché.</li><li><strong>Restitution des garanties (article 16) :</strong> le cautionnement définitif et la retenue de garantie sont restitués sur mainlevée dans un délai maximum de <strong>3 mois</strong> après la réception définitive (article 49).</li><li><strong>Discrétion et indépendance (articles 22 et 26) :</strong> obligation stricte de confidentialité sur les documents reçus et indépendance absolue vis-à-vis des entreprises de travaux ou de fournitures du projet.</li><li><strong>Force majeure et résiliation (articles 30, 32 et 52) :</strong> notification de force majeure par lettre recommandée dans les 7 jours ; incapacité civile ou physique traitée à l’article 30 ; mesures coercitives à l’article 52.</li><li><strong>Pénalités de retard (article 42) :</strong> sauf clause contraire du CPS, le cumul des pénalités de retard du CCAG-EMO est plafonné à <strong>10 %</strong> du montant initial du marché. Vérifiez le taux journalier applicable dans votre CPS et la copie complète du texte.</li></ul>`,
      },
      {
        id: 'comparatif',
        h2: '3. Tableau comparatif : différence entre CCAG-EMO et CCAG-T',
        toc: 'Comparatif CCAG-T',
        body: `<p>Beaucoup de soumissionnaires confondent les deux cahiers généraux. Ce tableau résume la différence CCAG-EMO et CCAG-T sur les points les plus sensibles (sous réserve de dérogation prévue au CPS) :</p>
<table><thead><tr><th>Point</th><th>Cahier études (2002, modifié en 2005)</th><th>CCAG-Travaux (2016)</th></tr></thead><tbody><tr><td>Texte d’approbation</td><td>Décret n° 2-01-2332 (BO n° 5010)</td><td>Décret n° 2-14-394 (BO n° 6470)</td></tr><tr><td>Objet principal</td><td>Études, maîtrise d’œuvre, contrôle technique, essais</td><td>Exécution de travaux de chantier (BTP)</td></tr><tr><td>Cautionnement définitif</td><td>3 %, délai de 30 jours (art. 12)</td><td>3 %, délai de 20 jours</td></tr><tr><td>Retenue de garantie</td><td>1/10<sup>e</sup> par acompte, plafond 7 % du montant initial (art. 40)</td><td>1/10<sup>e</sup> par acompte, plafond 7 % (avenants compris)</td></tr><tr><td>Restitution des garanties</td><td>Maximum 3 mois après réception définitive (art. 16)</td><td>Dès la signature du PV de réception définitive</td></tr><tr><td>Plafond des pénalités</td><td>10 % du montant initial (art. 42)</td><td>8 % du montant du marché</td></tr><tr><td>Indépendance / confidentialité</td><td>Obligations spécifiques (art. 22 et 26)</td><td>Règles de chantier et secret professionnel général</td></tr></tbody></table>
<p>Pour lire en détail le régime des chantiers et télécharger le PDF officiel, consultez notre <a href="guides/ccag-travaux-maroc.html">guide CCAG-Travaux Maroc</a> ainsi que notre fiche sur la <a href="articles/lire-cps-reglement-consultation.html">lecture du CPS et du règlement de consultation</a>.</p>`,
      },
      {
        id: 'exemple',
        h2: '4. Exemple chiffré en dirhams (marché d’études)',
        toc: 'Exemple en DH',
        body: `<p><strong>Exemple fictif à titre illustratif :</strong> un bureau d’études remporte un marché de maîtrise d’œuvre et de suivi technique d’un montant initial de <strong>400 000 DH HT</strong> (480 000 DH TTC avec TVA à 20 %), soumis à ce cahier sans clause dérogatoire.</p>
<ul><li><strong>Cautionnement définitif (3 %, art. 12) :</strong> 14 400 DH si calculé sur la base TTC (ou 12 000 DH sur la base HT : confirmez la base dans le CPS), à constituer sous 30 jours après notification de l’approbation.</li><li><strong>Retenue de garantie (plafond 7 %, art. 40) :</strong> 33 600 DH sur une base TTC (28 000 DH HT), prélevée à raison de 10 % sur chaque acompte jusqu’au plafond.</li><li><strong>Restitution (art. 16) :</strong> la mainlevée et le remboursement interviennent au plus tard 3 mois après la réception définitive des prestations.</li><li><strong>Plafond de pénalités de retard (10 %, art. 42) :</strong> 48 000 DH sur une base TTC (contre 8 %, soit 38 400 DH, dans un marché soumis au CCAG-T).</li></ul>`,
      },
      {
        id: 'suivi',
        h2: '5. Ce que les BET et entreprises doivent suivre',
        toc: 'Suivi pratique',
        body: `<p>Sur un marché d’études comme sur un chantier, les litiges naissent presque toujours des dates : date de remise des livrables, délai de validation par le maître d’ouvrage, date d’effet de l’ordre de service et échéance des cautions. Tenez un tableau daté de chaque phase, de chaque observation (article 11) et de chaque mainlevée (article 16).</p>
<p>Pour centraliser vos contrats publics, garanties, ordres de service et échéances dans un même dossier, découvrez le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics Mosaid</a>.</p>`,
      },
    ],
    faq: [
      ['Ce cahier de 2002 est-il encore en vigueur en 2026 ?', 'Oui. Approuvé par le décret n° 2-01-2332 (modifié en 2005 à l’article 20), il reste maintenu à titre transitoire par l’article 170 du décret n° 2-22-431 du 8 mars 2023 tant qu’un nouveau texte ne le remplace pas. Vérifiez toujours le cahier visé dans votre CPS.'],
      ['Un marché de maîtrise d’œuvre suit-il le CCAG-T ou le cahier des études ?', 'Il suit en principe le cahier des études et de maîtrise d’œuvre, car il porte sur des prestations intellectuelles. Le chantier lui-même (exécution physique des ouvrages) suit le CCAG-Travaux.'],
      ['Quel est le délai pour constituer la caution définitive ?', 'Selon l’article 12, le cautionnement définitif de 3 % doit être constitué dans les 30 jours suivant la notification de l’approbation, contre 20 jours sous CCAG-Travaux. Lisez toutefois votre CPS qui peut fixer une autre règle.'],
      ['Quand récupère-t-on la retenue de garantie dans un marché d’études ?', 'L’article 16 prévoit la restitution et la mainlevée dans un délai maximum de 3 mois suivant la date de réception définitive des prestations (article 49). Retrouvez les mécanismes généraux dans notre article sur la caution définitive et la retenue de garantie.'],
    ],
    related: ['lire-cps-reglement-consultation', 'caution-definitive-retenue-garantie', 'avenant-marche-public-travaux'],
    sources: [DECRET_EMO, BO_5382, DECRET_MP, CCAGT],
  },
];
