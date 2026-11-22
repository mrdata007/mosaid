# Marchés recommendations on real portal data — measures before / after (0505, 0506)

Branch `claude/reco-real-data`. Source: test report §5 (2026-11-21, R1–R6). Data: read-only export of the 2026-11-20
sweep (6 175 notices, 1 992 lots; 6 155 open), loaded into a fresh PGlite database by
`db/test/marches-reco-real.test.ts` (skipped unless `RECO_REAL_NOTICES` points at the export; the data is not
committed). Committed tests use a 32-notice sample: `db/test/fixtures/reco-real-notices.json` (`db/test/reco-real-data.test.ts`).

"Before" = main at 42eb7d9a (migrations to 0500); "after" = + 0505 + 0506. Both measured on the same day (2026-11-22,
Casablanca), same data, same profile, same machine (loaded: other workers running), one after the other.

## Profile used (report §5)

- natures travaux + fournitures; size 0,5 – 20 M DH; caution ceiling 1,5 M DH; 10 days to prepare; 3 deadlines a week
- Bâtiment: construction, extension, réhabilitation, aménagement, salles de classe
- Menuiserie et mobilier: menuiserie, mobilier, aluminium, bois, faux plafond, revêtement, peinture
- Voirie et réseaux: voirie, chaussée, assainissement, électrification, éclairage public
- avoid: nettoyage, gardiennage, véhicule, informatique
- zones: Casablanca-Settat and Rabat-Salé-Kénitra (the place lists of `reco-geo.ts`)
- certificates: A.2 classe 4, L.4 classe 3
- The report's "…" after the word lists is unknown: only the words it names are used. A fresh company: no papers on
  file (papiers = contre for every notice), no results, no feedback.

## 1. Qualification (R1)

Notices with a qualification text: 1 359 of 6 175.

| | code found (1) | sector only (0,5) | none (0) |
|---|---|---|---|
| Before | 0 | 0 | 1 359 |
| After | 417 | 180 | 762 |

The 762 "none" ask other sectors (B, C, J…), laboratory classes (no code), Habitat / Agriculture numbered classes.

## 2. Precision of the top 50 of "Pour vous" (R2)

Labels by reading the object against the profile: **R** squarely in one of the 3 trades · **B** borderline (next to a
trade: landscaping, synthetic pitches, wells, lab benches, kiosks) · **M** miss.

| | R | B | M | precision@50 (R) | R + B |
|---|---|---|---|---|---|
| Before | 33 | 13 | 4 | 66 % | 92 % |
| After | 49 | 1 | 0 | 98 % | 100 % |

Before, the misses were the report's kind: storage bays "extension" (CNSS), projector lamps "salles de classe",
biomedical "mobilier", medico-hospital "mobilier". After, the top 50 are all score 94: right trade confirmed by the
portal's domains, A.2 matched, in the zones, in size. Shaky: the top is now all Bâtiment (A.2 is the certificate the
portal asks most); furniture and roads come lower, as "à étudier".

The report's out-of-context examples after 0505 (open, scored for this profile): every one is **faible** (score 33–59,
out of "Pour vous") or set aside by a rule. E.g. "Extension des licences Veeam" 59 faible (contexte: licence, logiciel…),
"Fourniture de lampes des vidéoprojecteurs des salles de classe" 59 faible (lampe, videoprojecteur), "palettes en bois"
53 faible (palette), "revêtement silicone RTV" 59 faible (silicone), "mobilier médical" faible (medical, medicaux).

## 3. Bands and the size of "Pour vous" (R3)

Same day, 6 155 open notices; 1 921 ranked (status classe) for this profile in both runs, the rest set aside by the rules.

| | Pour vous | Très bon | À étudier | Faible (ranked, hidden after) |
|---|---|---|---|---|
| Before | 1 921 (31 % of open) | 215 (11,2 % of the feed) | 1 070 (55,7 %) | 636 (33,1 %, in the feed) |
| After | **752** (12 % of open) | **50 (6,6 % of the feed)** | 702 (93,4 % of the feed) | 1 169 (not in the feed) |

Of the 1 921 ranked: before 11 % / 56 % / 33 %; after 2,6 % / 36,5 % / 60,9 %.
(On 2026-11-21 the before run gave 2 095 in Pour vous, 246 très bon: one more day of notices still open.)

Score spread after (ranked, top): 94 × 50 · 86 × 101 · 83 × 3 · 78 × 34 · 75 × 11 · 72 × 220 · 69 × 6 · 67 × 5 · 64 × 318 · 61 × 4 ·
then < 60 (faible). Before: 93 × 105 · 91 × 2 · 86 · 83 × 12 · 78 × 95 · 69 × 8 · 67 × 493 · 57 × 64 · 56 × 478 …

What moved it (every number in `app._reco_defaults`):
- notice-side unknowns at the neutral 50 % (`neutralPct`): a notice without a qualification text no longer scores as
  if everything unknown were perfect (86 instead of 94 here);
- tier cap by the trade criterion (`tierCaps`): one word alone or unknown -> at most à étudier, no word -> faible;
- tiers 90 / 60 (were 75 / 50);
- Pour vous lists `feedTiers` = très bon + à étudier.

## 4. Speed (PGlite, loaded machine)

| | before | after |
|---|---|---|
| `tender_recommendations('pour_vous', 100, 0)`, 6 155 real open notices | 449 / 474 / 473 ms | 415 / 457 / 421 ms |
| ranking pass alone (`_reco_score` over the candidates) | 179 / 202 ms | 230 / 235 ms |
| existing 5 000-invented-notice test (limit 500 ms) | 361 / 476 / 704 ms | 351 / 334 / 331 ms |

First version of 0505 took 759–818 ms on the real set. Timing each step of the function (old vs new, same database)
showed the cost in the notice step: one regular expression per notice on the portal's domains, plus the stop-context
and family-word patterns. Now every notice stores the stems of its object, domains and place words (generated columns
`reco_object_stems`, `reco_domain_stems`, `reco_place_stems`); a single word hits when its stem is among them (an array
overlap, the same answer as the whole-word rule with a final s / x), phrases still use a pattern. The same is used for
the exclusion and zone words and for the reasons of a page (`app._reco_has`). Results checked identical after the change
(top 50 with their reasons, band counts, qualification counts, score makeup and the probes, compared run to run).

## 4b. After the QA fixes (2026-11-22, merged branch 4674b214)

Stricter qualification parsing (a sector after "secteur" only as an upper-case code followed by a list mark; a numbered
code only in the portal form "/ 9.1" or after "qualification") and a stricter buyer helper. Re-run on the same data:
every number above is unchanged (qualification 417 / 180 / 762; Pour vous 752 = 50 très bon + 702 à étudier; the
ranked 1 921 by tier; the score spread; the top 50 with their reasons; the probes). Speed on the merged branch, machine
loaded (about 40 node processes from other work): real set, three sessions of 3 runs: 481 / 575 / 473, 519 / 582 / 445,
458 / 498 / 441 ms (ranking pass 259–322 ms); 5 000 invented notices 424 / 423 / 367 ms (run alone; 724 ms min inside the
full suite with 2 workers).
Buyer helper on the 1 497 distinct real buyer names: 1 495 made readable, 2 kept raw (a code with a space,
"POLY-EL JADIDA" / "OFPPT INCPHMEDSR").

## 5. Labelled lists

### Before

| # | Score | Nature | Object (cut) | Words | Label |
|---|---|---|---|---|---|
| 1 | 93 | travaux | Travaux divers au niveau des sites de BAM : Lot n°1 : Travaux de réhabilitation au niveau du CM | réhabilitation | R |
| 2 | 93 | fournitures | l’acquisition et l’installation de mobilier et matériel de bureau en deux lots : - Lot n°1 : ac | mobilier | R |
| 3 | 93 | fournitures | ACQUISITION ET INSTALLATION DU MOBILIER D’ENSIEGNEMENT POUR LES AMPHIS MESSOUAK ET AARAFA ET D' | mobilier | R |
| 4 | 93 | travaux | Entretien de la voirie : revêtement des voies à Sidi Bernoussi (lot unique) | revêtement, voirie | R |
| 5 | 93 | travaux | Entretien de la voirie : revêtement des voies en enrobe Et Autobloquant à Sidi Bernoussi (lot u | revêtement, voirie | R |
| 6 | 93 | fournitures | Acquisition, installation et mise en place de Mobilier de Bureau au profit de la polyclinique C | mobilier | R |
| 7 | 93 | travaux | Travaux d’aménagement des circuits sportifs dans la Forêt Urbaine de Saknia, au profit de la Di | aménagement | B |
| 8 | 93 | travaux | TRAVAUX DE CONSTRUCTION DE 40 SALLES DE CLASSE ET LEURS BLOCS SANITAIRES POUR L’ENSEIGNEMENT PR | construction, salles de classe | R |
| 9 | 93 | travaux | Travaux de construction de salles de classe pour l’extension des établissements scolaires prima | construction, extension, salles de classe | R |
| 10 | 93 | fournitures | l’extension de l’infrastructure réseaux, système et téléphonie ‎‎: acquisition des baies de ‎‎s | extension | M |
| 11 | 93 | travaux | Travaux d’équipement en paillasses et en mobilier de laboratoires nécessaires à la construction | construction, mobilier | B |
| 12 | 93 | travaux | Travaux d’aménagement dans la Forêt Urbaine de Saknia, au profit de la Direction Provinciale de | aménagement | B |
| 13 | 93 | travaux | TRAVAUX DE CONSTRUCTION DU SIEGE DE LA DIRECTION PROVINCIALE DE L’AGRICULTURE DE BERRECHID | construction | R |
| 14 | 93 | fournitures | l’acquisition et l’installation de mobilier de bureau pour le compte de l'Administration Centra | mobilier | R |
| 15 | 93 | fournitures | FOURNITURE DE LAMPES DES VIDEOPROJECTEURS DES SALLES DE CLASSE DES ETABLISSEMENTS SCOLAIRES DAN | salles de classe | M |
| 16 | 93 | travaux | Travaux de déplacement et de protection des réseaux D’ELECTRICITE MT ET BT EXISTANTS SUR L’EMPR | aménagement | B |
| 17 | 93 | travaux | TRAVAUX D’AMÉNAGEMENT DU SIEGE CENTRALE ET DES ANTENNES REGIONALES DE L'OMPIC | aménagement | R |
| 18 | 93 | travaux | Travaux d’aménagement des locaux de la Faculté de Médecine et de Pharmacie de Casablanca en lot | aménagement | R |
| 19 | 93 | travaux | TRAVAUX DE RÉALISATION ET D’ÉQUIPEMENT DE PUITS, CONSTRUCTION DE BÂCHES À EAU ET ÉQUIPEMENT DES | construction | B |
| 20 | 93 | travaux | Travaux d’aménagement de 15 unités préscolaires -Province de Sidi Kacem- lot unique. | aménagement | R |
| 21 | 93 | travaux | Travaux d’électrification de quelques foyers sis aux différents douars de la Commune Territoria | extension, électrification | R |
| 22 | 93 | travaux | TRAVAUX DE CONSTRUCTION DES TERRAINS DE PROXIMITE EN GAZON SYNTHÉTIQUE DANS LES COMMUNES DE TEM | construction | B |
| 23 | 93 | travaux | TRAVAUX D’AMENAGEMENT D’INSTALLATION ET DE REHABILITATION DE MAISON DE JEUNES DAR GUEDDARI RELV | aménagement, réhabilitation | R |
| 24 | 93 | travaux | Travaux de réfection des peintures des locaux relevant de l’Institut National des Postes et Tél | peinture | R |
| 25 | 93 | fournitures | Acquisition du mobilier de bureau au profit de l’Ecole Nationale des Sciences Appliquées de l’U | mobilier | R |
| 26 | 93 | travaux | Travaux de construction de deux terrains de Padel au niveau du parc ACHABAB de BEN MSIK pour le | construction | B |
| 27 | 93 | travaux | Travaux d’aménagement des places publics au profit de la commune Had Soualem – Province de Berr | aménagement | R |
| 28 | 93 | fournitures | Acquisition des équipements biomédicaux, chirurgie sur animaux, stérilisation, matériel de simu | mobilier | M |
| 29 | 93 | travaux | TRAVAUX DE CONSTRUCTION DE LA PISTE TAHANOUTE RELEVANT DE LA COMMUNE BOUQACHMIR | construction | R |
| 30 | 93 | travaux | Travaux d'adduction d'eau potable, construction de réservoir, forages et creusement de puits da | construction | B |
| 31 | 93 | travaux | Travaux d’aménagement à la faculté des sciences Aïn Chock Casablanca en lot unique. | aménagement | R |
| 32 | 93 | travaux | Travaux d’aménagement paysager du polyclinique CNSS El Jadida, en lot unique. | aménagement | B |
| 33 | 93 | travaux | Travaux d’Aménagement d'une salle de réunion et d'une salle d'accueil à la Faculté des Lettres  | aménagement | R |
| 34 | 93 | travaux | TRAVAUX D'AMÉNAGEMENT DE SALLES DE TRAVAUX PRATIQUES À L'ECOLE NATIONALE SUPÉRIEURE D'ELECTRICI | aménagement | R |
| 35 | 93 | travaux | TRAVAUX D'AMÉNAGEMENT DES TERRAINS ET SALLES DE SPORTS ET ESPACES VERTS À L'ECOLE NATIONALE SUP | aménagement | B |
| 36 | 93 | fournitures | L’acquisition et l’installation de mobilier de bureau pour le compte de l'Administration Centra | mobilier | R |
| 37 | 93 | travaux | TRAVAUX DE CONSTRUCTION DU CODE 212 A LA FACULTE DES LETTRES ET DES SCIENCES HUMAINES (FLSH) D’ | construction | R |
| 38 | 93 | travaux | Travaux d'aménagement d'un terrain de football à Tiflet en gazon synthétique. | aménagement | B |
| 39 | 93 | travaux | Travaux d'aménagement de café littéraire au sein de Théâtre Mohammed V A RABAT | aménagement | R |
| 40 | 93 | travaux | L'exécution des travaux de réhabilitation et d’entretien de la clôture de la Vallée Verte, rele | réhabilitation | B |
| 41 | 93 | travaux | TRAVAUX DE DEMOLITION ET DE CONSTRUCTION DE MUR DE CLOTURE AU SEIN DE LYCEE COLLEGIAL AL HANA E | construction | R |
| 42 | 93 | travaux | Electrification HTA/BT des foyers dans différent douars relevant de la commune à SIDI EL RHANDO | électrification | R |
| 43 | 93 | fournitures | ACQUISITION DU MOBILIER MEDICO-HOSPITALIER DESTINE AUX SERVICES D’IMAGERIE, STERILISATION, EXPL | mobilier | M |
| 44 | 93 | travaux | Travaux d’aménagement et de rénovation des installations techniques de l’internat OMAR AL KHIYA | aménagement | R |
| 45 | 93 | fournitures | l’acquisition de mobilier de bureau pour le compte de l’École Nationale de l’Administration. | mobilier | R |
| 46 | 93 | travaux | TRAVAUX D’ELECTRIFICATION HTA /BT DU DOUAR OULED GAMRA A LA COMMUNE OULED HCINE-PROVINCE DE SID | électrification | R |
| 47 | 93 | travaux | TRAVAUX D’AMENAGEMENT ET DE REHABILITATION DU LYCEE QUALIFIANT ABDERRAHIM BOUABID à Lamrissa- P | aménagement, réhabilitation | R |
| 48 | 93 | travaux | TRAVAUX DE CONSTRUCTION DE DEUX LOGEMENTS DE FONCTION A AIN AOUDA -PREFECTURE SKHIRATE TEMARA-. | construction | R |
| 49 | 93 | travaux | :TRAVAUX D’AMENAGEMENT ET DE REHABILITATION DU LYCEE QUALIFIANT SALAMA MOUSADDAK à Laayayda- Pr | aménagement, réhabilitation | R |
| 50 | 93 | travaux | Fourniture et pose de kiosques au niveau du site du projet d’aménagement de la Vallée du Boureg | aménagement | B |

### After

| # | Score | Nature | Object (cut) | Words (support) | Label |
|---|---|---|---|---|---|
| 1 | 94 | travaux | TRAVAUX DE CONSTRUCTION DU LYCEE COLLEGIAL MOHAMED FEROUAT A LA COMMUNE DE SIDI TAIBI– PROVINCE | construction (domaines_portail) | R |
| 2 | 94 | travaux | Travaux divers au niveau des sites de BAM : Lot n°1 : Travaux de réhabilitation au niveau du CM | réhabilitation (domaines_portail) | R |
| 3 | 94 | travaux | TRAVAUX DE CONSTRUCTION DU LYCEE QUALIFIANT FARABI A LA COMMUNE DE LALLA MIMOUNA PROVINCE DE KE | construction (domaines_portail) | R |
| 4 | 94 | travaux | TRAVAUX DE CONSTRUCTION DU LYCEE COLLEGIALE EL ALAOUIYINE A LA COMMUNE DE BNI KHLOUG, RELEVANT  | construction (domaines_portail) | R |
| 5 | 94 | travaux | TRAVAUX DE CONSTRUCTION DU LYCÉE QUALIFIANT ABDELKRIM EL KHATTABI A LA COMMUNE DE BENMANSOUR PR | construction (domaines_portail) | R |
| 6 | 94 | travaux | Travaux de construction de l’école primaire Mohamed Sbaai à la commune de Kénitra relevant de l | construction (domaines_portail) | R |
| 7 | 94 | travaux | TRAVAUX D’EXTENSION PAR HUIT (08) SALLES DE CLASSE AU LYCEE QUALIFIANT RAHAL MESKINI A LA COMMU | extension, salles de classe (domaines_portail) | R |
| 8 | 94 | travaux | Travaux de construction de l’école primaire Mohamed Guessous à la commune de Mehdia relevant de | construction (domaines_portail) | R |
| 9 | 94 | travaux | TRAVAUX D’EXTENSION PARHUIT (08) SALLES DE CLASSE ET UN MUR DE CLÔTURE AU LYCEE QUALIFIANT BOHT | extension, salles de classe (domaines_portail) | R |
| 10 | 94 | travaux | TRAVAUX DE CONSTRUCTION DE 40 SALLES DE CLASSE ET LEURS BLOCS SANITAIRES POUR L’ENSEIGNEMENT PR | construction, salles de classe (domaines_portail) | R |
| 11 | 94 | travaux | TRAVAUX D’EXTENSION PAR SIX (06) SALLES DE CLASSE AU LYCEE COLLEGIALE SIDI AHMED EL KHADIR A LA | extension, salles de classe (domaines_portail) | R |
| 12 | 94 | travaux | Travaux de construction de 24 salles de classe pour l’extension au sein des établissements suiv | construction, extension, salles de classe (domaines_portail) | R |
| 13 | 94 | travaux | TRAVAUX DE CONSTRUCTION DE 30 SALLES DE CLASSE POUR L’EXTENSION AU SEIN DES ETABLISSEMENTS SUIV | construction, extension, salles de classe (domaines_portail) | R |
| 14 | 94 | travaux | Travaux de construction de l’école Alirfane à la commune de Lalla Mimouna relevant de la Direct | construction (domaines_portail) | R |
| 15 | 94 | travaux | Travaux de construction de salles de classe pour l’extension des établissements scolaires prima | construction, extension, salles de classe (domaines_portail) | R |
| 16 | 94 | travaux | Travaux de construction du siège District Assam à Kenitra. | construction (domaines_portail) | R |
| 17 | 94 | travaux | TRAVAUX DE CONSTRUCTION DE L’ECOLE COMMUNAUTAIRE AIT OURIBAL À LA PROVINCE DE KHEMISSET | construction (domaines_portail) | R |
| 18 | 94 | travaux | TRAVAUX DE CONSTRUCTION D’UNE ANNEXE DU SIÈGE DE LA PROVINCE DE MÉDIOUNA | construction (domaines_portail) | R |
| 19 | 94 | travaux | TRAVAUX DE CONSTRUCTION DE DEUX SALLES DE CLASSE POUR LE PRESCOLAIRE A L’ECOLE PRIMAIRE MOUSSA  | construction, salles de classe (domaines_portail) | R |
| 20 | 94 | travaux | CONSTRUCTION DU CENTRE SOCIO-SPORTIF « RIAD AL OULFA » PRÉFÉCTURE DES ARRONDISSEMENTS HAY HASSA | construction (domaines_portail) | R |
| 21 | 94 | travaux | Travaux de construction de deux logements administratifs à la commune EL GARA - Province de Ber | construction (domaines_portail) | R |
| 22 | 94 | travaux | CONSTRUCTION DU CENTRE DE SANTE P113 SIS A LA PREFECTUR D’ARRONDISSEMENT DE HAY HASSANI (MARCHE | construction (domaines_portail) | R |
| 23 | 94 | travaux | TRAVAUX DE CONSTRUCTION DE LA RESIDENCE OFFICIELLE DE LA PROVINCE DE NOUACEUR | construction (domaines_portail) | R |
| 24 | 94 | travaux | travaux de construction de la 1ère Annexe Administrative à kenitra – Province de Kénitra. | construction (domaines_portail) | R |
| 25 | 94 | travaux | TRAVAUX DE CONSTRUCTION DES LOGEMENTS DE FONCTION DE … VILLE DE ZEMAMRA ET … ZEMAMRA -PROVINCE  | construction (domaines_portail) | R |
| 26 | 94 | travaux | Fourniture et pose de cloisons vitrées acoustiques et menuiseries associées. En lot unique. | menuiserie (domaines_portail) | R |
| 27 | 94 | travaux | TRAVAUX DE CONSTRUCTION D’UNE MOSQUEE AU DOUAR MEKZAZ (LOT GROS ŒUVRES-ÉTANCHÉITÉ) | construction (domaines_portail) | R |
| 28 | 94 | travaux | Travaux d’aménagement et réhabilitation des salles Travaux Dirigés de la FSAC dans le cadre du  | aménagement, réhabilitation (domaines_portail) | R |
| 29 | 94 | travaux | Travaux de construction de murs de cloture pour les cimetieres à la commune d’Ait Ichou. | construction (domaines_portail) | R |
| 30 | 94 | travaux | Travaux de construction des bâtiments administratifs au sein du Siège de la Préfecture d’Arrond | construction (domaines_portail) | R |
| 31 | 94 | travaux | Travaux de construction en RDC de 55 locaux commerciaux, deux cafés et un bloc sanitaire, ainsi | aménagement, construction (domaines_portail) | R |
| 32 | 94 | travaux | travaux d’achèvement de la construction d’un bâtiment des enseignants à la Faculté des langues  | construction (domaines_portail) | R |
| 33 | 94 | travaux | Travaux de construction de sept (07) salles de classes préscolaires dans des établissements pri | construction, salles de classe (domaines_portail) | R |
| 34 | 94 | travaux | Achèvement des travaux de construction de la Cité de Recherche et de l’Innovation de Settat – P | construction (domaines_portail) | R |
| 35 | 94 | travaux | TRAVAUX DE CONSTRUCTION D’UN CENTRE DE DEUXIÈME CHANCE À LA VILLE DE SIDI BENNOUR-PROVINCE DE S | construction (domaines_portail) | R |
| 36 | 94 | travaux | construction et aménagement d’un espace pour réorganisation des marchands ambulants à la commun | aménagement, construction (domaines_portail) | R |
| 37 | 94 | travaux | Travaux de construction de dix (10) salles de classes préscolaires dans des établissements prim | construction, salles de classe (domaines_portail) | R |
| 38 | 94 | travaux | Travaux de construction de huit (08) salles de classes préscolaires dans des établissements pri | construction, salles de classe (domaines_portail) | R |
| 39 | 94 | travaux | TRAVAUX DES AMENAGEMENTS EXTERIEURS DE LA ZONE VTS AU PORT DE CASABLANCA | aménagement (domaines_portail) | B |
| 40 | 94 | travaux | Travaux de construction de 10 unités préscolaires dans des établissements primaires relevant de | construction (domaines_portail) | R |
| 41 | 94 | travaux | TRAVAUX DE CONSTRUCTION D’UN CENTRE D’ÉPANOUISSEMENT SCOLAIRE AU NIVEAU DE LA VILLE DE SIDI BEN | construction (domaines_portail) | R |
| 42 | 94 | travaux | Travaux de construction de 10 unités préscolaires dans des établissements primaires relevant de | construction (domaines_portail) | R |
| 43 | 94 | travaux | TRAVAUX DE CONSTRUCTION D’UN CENTRE DE FORMATION POLYVALENTE AU PROFIT DES PERSONNES EN SITUATI | construction (domaines_portail) | R |
| 44 | 94 | travaux | Travaux de construction de 10 unités préscolaires dans des établissements primaires relevant de | construction (domaines_portail) | R |
| 45 | 94 | travaux | Travaux de construction de huit (08) salles de classes préscolaires dans des établissements pri | construction, salles de classe (domaines_portail) | R |
| 46 | 94 | travaux | Travaux de construction de neuf (09) salles de classes préscolaires dans des établissements pri | construction, salles de classe (domaines_portail) | R |
| 47 | 94 | travaux | Travaux de construction de dix (10) salles de classes préscolaires dans des établissements prim | construction, salles de classe (domaines_portail) | R |
| 48 | 94 | travaux | Travaux de construction des logements administratifs à la Préfecture d’Arrondissements d’Ain Se | construction (domaines_portail) | R |
| 49 | 94 | travaux | TRAVAUX DE CONSTRUCTION D’UN INTERNAT AU NIVEAU DU ZOOPOLE D’AIN JEMAA RELEVANT DE LA PROVINCE  | construction (domaines_portail) | R |
| 50 | 94 | travaux | TRAVAUX DE CONSTRUCTION DE L’ANNEXE ADMINISTRATIVE ET LOGEMENT ADMINISTRATIF A TECHNOPOLIS A SA | construction (domaines_portail) | R |
