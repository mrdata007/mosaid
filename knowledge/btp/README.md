# Pack BTP — ce que l'IA sait du bâtiment et des travaux publics

Ce dossier dit à l'IA comment lire les papiers d'un chantier. Le fichier `pack.yaml` est du texte simple : on peut l'ouvrir avec le Bloc-notes. Le pack `commun` (dossier `knowledge/commun`) sert à tous les métiers : TVA, ICE, nombres, dates, darija.

## Ce qu'il y a dans `pack.yaml`

- **glossary** : les mots du métier. `term` = le mot, `meaning` = ce qu'il veut dire, `also` = les autres façons de le dire (français, darija en lettres arabes et en lettres latines).
- **doc_types** : les 8 papiers que l'IA sait lire : avis d'appel d'offres, règlement de consultation, CPS, bordereau des prix, ordre de service, attachement, décompte, PV de réception. Pour chacun : à quoi il ressemble (`looks_like`) et les cases à remplir (`fields`). `required: true` = la case doit être sur le papier.
- **checks** : les calculs que l'IA vérifie. Exemple sur le décompte : décomptes précédents + période = cumul.
- **rules** : les règles du métier, une par entrée. `source` dit d'où vient la règle (article du CCAG-T 2016, du décret 2-16-344, ou « règle Mosaid » pour nos choix de lecture).
  `kind: lecture` = règle de lecture (comment lire un papier) : c'est la seule sorte de règle envoyée à l'IA quand elle lit un papier. Sans `kind` (= `metier`) : savoir du métier (valeurs légales, valeurs par défaut du CCAG-T, règles « à vérifier ») ; jamais envoyé à la lecture, gardé pour les conseils (phase 3). Une règle « à vérifier » ne peut pas être `lecture`.
  `reads` = les papiers concernés ; `reads: []` = tous les papiers.
- **owner_questions** : les questions qu'un patron BTP pose. Les réponses viendront plus tard (phase 3).

Les chiffres du CCAG-T sont des **valeurs par défaut**. Si le CPS d'un marché dit autre chose, c'est le CPS qui compte, et l'IA lit le CPS.

## Comment corriger

1. Ouvrir `pack.yaml`, trouver l'entrée par son `id` (règles) ou son `term` (mots).
2. Changer le texte. Garder les guillemets `"…"` quand le texte contient une virgule ou deux-points.
3. Quand une règle « à vérifier » est confirmée, remplacer `source: à vérifier` par la vraie source (exemple : `source: décret 2-22-431 art. 24`).
4. Augmenter la version en haut du fichier (exemple : 1.1.0 → 1.1.1) et demander à Claude de lancer `npm --prefix knowledge run check-packs`. Il doit répondre `OK btp v…`.

Versions actuelles : `commun` 1.2.0, `btp` 1.1.0. Une lecture utilise les deux packs ensemble ; sa version s'écrit `commun@1.2.0+btp@1.1.0` (c'est ce que le rapport sector-test affiche, et ce qu'on donne à `set-ai-switch --pack-version`).

Pour un mot darija faux ou manquant : le dire à Claude, il l'ajoute dans `also`.

## Règles « à vérifier » (pas encore lues dans le texte officiel)

Ces règles ne sont **jamais envoyées à l'IA quand elle lit un papier**, et **aucun chiffre de ces règles n'est montré comme sûr** tant que la source n'est pas confirmée.

**Pack BTP**

| id | Quoi | Qui vérifie |
|---|---|---|
| `decret_marches_en_vigueur` | Le décret 2-22-431 du 8 mars 2023 est en vigueur depuis le 1er septembre 2023 | avocat |
| `caution_provisoire_plafond` | Caution provisoire au plus 2 % de l'estimation, rendue sous 48 h (art. 24 ?) | avocat |
| `pieces_dossier` | Liste des pièces de chaque enveloppe sous le décret de 2023 | avocat |
| `qualification_classification` | Décret 2-94-223 ; durée de validité du certificat | avocat |
| `sous_traitance` | Part sous-traitable et information du maître d'ouvrage (article non trouvé) | avocat |
| `revision_prix` | Règles et formules de révision des prix | avocat |
| `avance` | Avance sur marché (décret 2-14-272, pas lu) | avocat |
| `retenue_tva_source` | Retenue de TVA à la source (CGI art. 117) sur les travaux | comptable |
| `comptabilite_retenue_penalites` | Écriture comptable de la retenue et des pénalités | comptable |
| `marche_prive_conditions` | Marché privé : retenue et garantie viennent du contrat (10 % / 7 % = habitude) | avocat |
| `responsabilite_decennale` | Responsabilité de 10 ans du constructeur (DOC art. 769) | avocat |
| `assurances_chantier` | Assurances obligatoires du chantier (tous risques, décennale) | avocat |

**Pack commun**

| id | Quoi | Qui vérifie |
|---|---|---|
| `tva_taux` | Taux de TVA : 20 % normal ; 7, 10, 14 % en cours de réforme (loi de finances 2024) | comptable |
| `ice_format` | L'ICE a 15 chiffres | comptable |
| `facture_mentions` | Mentions obligatoires d'une facture | comptable |
| `cheque_lettres_priment` | Chèque : la somme en lettres prime sur les chiffres (loi 15-95, article non vérifié) | avocat |
| `cheque_payable_a_vue` | Chèque payable à vue ; durée du délai de présentation | avocat |
| `cheque_barre_non_endossable` | Chèque barré ou non endossable : encaissement par une banque (articles non vérifiés) | avocat |

**À surveiller aussi :** le décret 2-16-344 (délais de paiement) a été modifié par le décret 2-19-184 en 2019 ; la modification n'a pas été lue. Les règles `paiement_…` citent le texte de départ.
