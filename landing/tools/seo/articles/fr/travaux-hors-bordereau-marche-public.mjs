// Article: Travaux hors bordereau et travaux supplémentaires dans un marché public au Maroc (CCAG-Travaux).
const CCAGT = 'CCAG-Travaux, décret n° 2-14-394 du 13 mai 2016 (BO n° 6470 du 2 juin 2016, articles 11, 12, 43, 55, 57, 59, 60, 61 et 81) — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/48e2b53e-6fa9-4ee9-a6ae-bbde89b37b6f/2-14-394ccag.pdf?MOD=AJPERES — consulté le 2026-12-27';
const DECRET_MP = 'Décret n° 2-22-431 du 8 mars 2023 relatif aux marchés publics (articles 89 et 170) — Trésorerie Générale du Royaume — https://www.tgr.gov.ma/wps/wcm/connect/1f3081fc-2d01-41de-8339-9a2c7de0480f/DECRET+2-22-431+FR.pdf?MOD=AJPERES — consulté le 2026-12-27';

export default [
  {
    slug: 'travaux-hors-bordereau-marche-public',
    published: '2026-12-27',
    title: 'Travaux hors bordereau : prix nouveaux et avenant au Maroc',
    description: 'Travaux hors bordereau au Maroc : écart avec les quantités en plus, prix nouveaux, pièces à garder et démarches avant de commencer les travaux.',
    h1: 'Travaux hors bordereau et travaux supplémentaires en marché public au Maroc',
    lead: 'Dans un marché public de travaux au Maroc, on parle de travaux hors bordereau lorsqu’une prestation indispensable et imprévue n’existe dans aucun poste du bordereau des prix-détail estimatif (BPDE). Ces ouvrages relèvent en principe du régime des travaux supplémentaires (article 55 du CCAG-Travaux) : ils exigent un ordre de service écrit, un plafond de 10 % du montant initial et un avenant fixant les nouveaux prix avant le règlement définitif.',
    crumb: 'Travaux hors bordereau',
    card: ['Travaux hors bordereau', 'Différence avec les quantités en plus, prix nouveaux, pièces à conserver et avenant.'],
    keywords: [
      { k: 'travaux hors bordereau', intent: 'informationnel' },
      { k: 'hors bordereau', intent: 'informationnel' },
      { k: 'travaux supplémentaires', intent: 'informationnel' },
      { k: 'prix nouveaux marché public maroc', intent: 'informationnel' },
      { k: 'augmentation dans la masse des travaux', intent: 'informationnel' },
      { k: 'avenant travaux supplémentaires', intent: 'informationnel' },
    ],
    sections: [
      {
        id: 'definition',
        h2: '1. Définition simple des travaux hors bordereau',
        toc: 'Définition',
        body: `<p>Un ouvrage <strong>hors bordereau</strong> est une prestation qui ne figure ni au <a href="articles/bordereau-prix-offre-financiere.html">bordereau des prix</a> ni au détail estimatif du marché initial. Sur un chantier marocain, cela arrive par exemple lorsqu’une fouille révèle une canalisation à dévier, un sol instable exigeant un drainage non prévu, ou un renforcement localisé d’ouvrage.</p>
<p>Le CCAG-Travaux (décret n° 2-14-394, maintenu à titre transitoire par l’article 170 du décret n° 2-22-431) n’emploie pas l’expression « hors bordereau » : il parle d’<strong>ouvrages ou travaux supplémentaires</strong> à son article 55. Ce régime s’applique lorsque quatre conditions sont réunies :</p>
<ul><li>les travaux sont imprévus au moment de la passation et accessoires à l’objet du marché ;</li><li>ils ne changent pas l’objet ni le lieu d’exécution du contrat ;</li><li>il est avantageux, pour le délai ou la bonne exécution, de ne pas introduire un nouvel entrepreneur, et les travaux utilisent un matériel déjà mobilisé sur place ;</li><li>leur montant ne dépasse pas <strong>10 % du montant du marché initial</strong> auquel ils se rattachent.</li></ul>
<p>L’article 89 (paragraphe II, 9°) du décret n° 2-22-431 rappelle que ces prestations supplémentaires s’établissent sous forme d’avenant au marché initial.</p>`,
      },
      {
        id: 'difference',
        h2: '2. Quantités en plus vs travaux hors bordereau : ne pas confondre',
        toc: 'Quantités vs hors bordereau',
        body: `<p>Une erreur fréquente consiste à traiter un dépassement de quantité comme un travail hors bordereau. Or le CCAG-Travaux sépare nettement les deux mécanismes et leurs plafonds :</p>
<table><thead><tr><th>Critère</th><th>Quantités en plus (art. 57)</th><th>Travaux hors bordereau (art. 55)</th></tr></thead><tbody><tr><td>Poste au BPDE</td><td>Existe déjà au bordereau initial</td><td>Absent du bordereau initial</td></tr><tr><td>Prix appliqué</td><td>Prix unitaires initiaux du marché</td><td>Prix analogues ou prix nouveaux négociés</td></tr><tr><td>Plafond</td><td>10 % de la masse initiale (hors art. 55)</td><td>10 % du montant du marché initial</td></tr><tr><td>Acte de déclenchement</td><td>Avis 20 jours avant le seuil + OS de décision de poursuivre</td><td>OS immédiatement exécutable prescrivant les travaux</td></tr><tr><td>Avenant</td><td>Seulement si un délai supplémentaire est accordé</td><td>Avenant constatant nature, prix et délai éventuel</td></tr></tbody></table>
<p>Si un poste déjà prévu au bordereau subit une variation de quantité importante (et non la création d’un nouveau prix), consultez aussi l’article 59 du CCAG-Travaux et votre CPS.</p>`,
      },
      {
        id: 'prix-nouveaux',
        h2: '3. Comment fixer et approuver des prix nouveaux en marché public au Maroc ?',
        toc: 'Prix nouveaux',
        body: `<p>Selon l’article 55 du CCAG-Travaux, les prix des <strong>travaux supplémentaires</strong> sont fixés à partir des prix du marché initial lorsqu’il existe des ouvrages analogues, ou par négociation entre le maître d’ouvrage et l’entrepreneur pour les prestations entièrement nouvelles.</p>
<p>Pour éviter les blocages au contrôle financier, structurez chaque proposition de prix nouveau en trois étapes :</p>
<ol><li><strong>Justifier la base technique :</strong> plan modifié, note du maître d’œuvre ou bureau de contrôle, relevé contradictoire et métré précis.</li><li><strong>Décomposer le prix unitaire HT :</strong> matériaux, main-d’œuvre, matériel déjà mobilisé, frais de chantier, frais généraux et marge, en cohérence avec vos sous-détails de l’offre initiale.</li><li><strong>Formaliser par avenant approuvé :</strong> l’article 12 du CCAG-Travaux précise que l’avenant n’est valable et définitif qu’après approbation par l’autorité compétente (et visa préalable lorsqu’il est requis).</li></ol>
<p>Pour préparer le document lui-même, partez de notre <a href="modeles/modele-avenant-marche-public.html">modèle d’avenant pour travaux supplémentaires (Word)</a> et lisez notre guide détaillé sur les <a href="articles/avenant-marche-public-travaux.html">avenants de marché public au Maroc</a>.</p>`,
      },
      {
        id: 'exemple',
        h2: '4. Exemple chiffré en dirhams (marché de bâtiment)',
        toc: 'Exemple en DH',
        body: `<p><strong>Exemple fictif à titre illustratif :</strong> un marché de réhabilitation est signé pour <strong>2 000 000 DH HT</strong>. En cours de terrassement, un réseau d’eaux pluviales impose deux ajustements distincts :</p>
<ul><li><strong>Poste déjà au BPDE (art. 57) :</strong> +80 m³ de déblai supplémentaire au prix initial de 60 DH/m³ = <strong>4 800 DH HT</strong> (0,24 % de la masse initiale, bien sous les 10 %).</li><li><strong>Prestation hors bordereau (art. 55) :</strong> création de 45 mètres de drain périphérique géotextile absent du BPDE, prix nouveau négocié à 380 DH/m = <strong>17 100 DH HT</strong> (0,855 % du montant initial, sous le plafond de 10 %, soit 200 000 DH HT).</li></ul>
<p>Les deux sommes se suivent dans deux compteurs séparés : 4 800 DH HT au titre de l’augmentation dans la masse des travaux (art. 57) et 17 100 DH HT dans l’avenant de travaux supplémentaires (art. 55). Au total, les travaux s’élèvent à 2 021 900 DH HT avant TVA et éventuelle révision des prix.</p>`,
      },
      {
        id: 'avant-demarrer',
        h2: '5. Que faire avant de démarrer et quelles pièces conserver ?',
        toc: 'Pièces et réflexes',
        body: `<p>Ne démarrez jamais un ouvrage hors bordereau sur une simple demande verbale. L’article 43 du CCAG-Travaux interdit à l’entrepreneur d’apporter de lui-même un changement aux stipulations techniques : il s’expose sinon à devoir refaire l’ouvrage à ses frais ou à ne percevoir aucune augmentation de prix.</p>
<p>Avant d’engager les équipes, vérifiez cinq points et archivez les pièces suivantes :</p>
<ul><li><strong>L’ordre de service écrit, daté, numéroté et signé</strong> (article 11) prescrivant les travaux. Si vous contestez la portée ou le plafond, retournez-le avec la mention « signé avec réserve » et motivez par écrit dans les <strong>10 jours</strong>. Consultez notre article sur l’<a href="articles/ordre-de-service-marche-public-maroc.html">ordre de service en marché public</a>.</li><li><strong>Le constat contradictoire et les photos datées</strong> avant toute fermeture ou remblaiement des ouvrages cachés (article 61).</li><li><strong>La note technique justifiant l’imprévisibilité</strong> et l’intérêt de confier les travaux au titulaire en place.</li><li><strong>Le projet de bordereau de prix nouveaux</strong> avec devis fournisseurs et sous-détails de calcul.</li><li><strong>L’avenant signé, approuvé et notifié par OS</strong> (article 12), seul titre permettant le paiement définitif.</li></ul>
<p>Pour suivre vos ordres de service, avenants, prix nouveaux, attachements et plafonds de 10 % dans le même dossier de chantier, découvrez le <a href="logiciel-marches-publics-maroc.html">logiciel marchés publics Mosaid</a>.</p>`,
      },
    ],
    faq: [
      ['Peut-on exécuter des travaux hors bordereau sans ordre de service ?', 'Non. Selon l’article 43 du CCAG-Travaux, tout changement technique décidé sans ordre écrit expose l’entreprise à une reconstruction à ses frais ou au refus de paiement du surcoût.'],
      ['Quelle limite financière s’applique aux travaux hors bordereau ?', 'L’article 55 du CCAG-Travaux plafonne les travaux supplémentaires à 10 % du montant du marché initial. Au-delà, l’entrepreneur doit refuser d’exécuter un deuxième ordre de service prescrivant le dépassement (article 11).'],
      ['Faut-il un avenant pour des quantités supplémentaires sur un prix existant ?', 'En principe non pour la seule hausse de quantité dans la limite de 10 % de la masse initiale : l’article 57 prévoit une décision de poursuivre notifiée par ordre de service. Un avenant devient nécessaire si un délai supplémentaire est accordé.'],
      ['Que faire en cas de désaccord sur le prix nouveau proposé ?', 'Consignez vos observations et réserves par écrit dans les délais de l’article 11, appuyez votre demande sur des sous-détails et devis datés, et suivez si besoin la procédure de réclamation de l’article 81 du CCAG-Travaux.'],
      ['Les attachements doivent-ils isoler les travaux hors bordereau ?', 'Oui, en pratique. Distinguez clairement les postes du bordereau initial et les postes issus de l’avenant de travaux supplémentaires afin d’éviter toute erreur sur les décomptes provisoires et sur la révision des prix.'],
    ],
    related: ['avenant-marche-public-travaux', 'bordereau-prix-offre-financiere', 'ordre-de-service-marche-public-maroc'],
    sources: [CCAGT, DECRET_MP],
  },
];
