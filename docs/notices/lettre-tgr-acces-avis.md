# Lettre à la TGR — demande d'accès aux avis d'appels d'offres

Brouillon à relire par Ali avant envoi. Les champs entre crochets sont à remplir.
Destinataire : Trésorerie Générale du Royaume, service en charge du Portail marocain des marchés publics.
Vérifier l'adresse sur la page « Contact » du portail avant d'envoyer.
Envoi : courrier signé, ou e-mail avec la lettre en PDF.

---

**[Raison sociale de Mosaid]**
[Adresse]
[RC / ICE]
contact@mosaid.ma — [téléphone]

À l'attention de Monsieur le Trésorier Général du Royaume
Direction en charge du Portail marocain des marchés publics
Trésorerie Générale du Royaume — Rabat

[Ville], le [date]

**Objet : demande d'autorisation pour la lecture automatisée des avis d'appels d'offres publiés sur marchespublics.gov.ma**

Monsieur le Trésorier Général,

Mosaid est une société marocaine. Elle édite un logiciel de gestion pour les PME, surtout dans le BTP. Une partie de ce logiciel aide nos clients à repérer les appels d'offres publics qui correspondent à leur métier et à leur qualification. L'entreprise peut ainsi préparer son offre à temps.

Pour cela, nous souhaitons lire chaque nuit les avis publiés sur le Portail marocain des marchés publics. Le portail reste la seule source officielle. Il reste aussi le seul lieu de consultation des dossiers et de dépôt des offres. Chaque avis affiché dans notre logiciel renvoie vers sa page sur le portail.

Le [20 novembre 2026], notre programme a fait une seule demande au portail : la lecture du fichier robots.txt. La demande a été refusée. Nous avons arrêté aussitôt, et aucune autre page n'a été lue. Nous ne voulons pas contourner ce refus. C'est pourquoi nous vous écrivons.

**Nous vous demandons l'une des deux choses suivantes :**

1. **Un accès officiel aux avis**, si le portail en propose ou en prévoit un : fichier d'export, flux de données ou interface de programmation (API).
2. **À défaut, l'autorisation de lire les avis publics**, dans les limites ci-dessous ou dans celles que vous fixerez.

**Nos engagements :**

- **Identification claire.** Notre programme se présente sous le nom « MosaidBot/1.0 (+https://mosaid.ma/bot/) ». Cette page décrit le programme et donne notre adresse de contact.
- **Faible charge.** Une seule page à la fois. Au moins dix secondes entre deux pages. Au plus 300 pages par nuit. Uniquement entre 1 h et 5 h du matin, en dehors des heures de forte consultation.
- **Contenu public uniquement.** Seulement les avis publiés. Aucune connexion à un compte. Aucun dossier de consultation. Aucun dépôt.
- **Respect des règles du portail.** Nous suivons le fichier robots.txt et toute consigne que vous nous donnerez. Nous arrêtons à la première demande de votre part.
- **Pas de déguisement.** Notre programme ne se fait pas passer pour un navigateur et ne change pas d'adresse pour éviter un blocage.
- **Une adresse fixe, connue de vous.** Nous pouvons vous communiquer l'adresse IP de notre serveur.

Nous restons à votre disposition pour en parler, et pour ajuster ces limites selon vos besoins.

Veuillez agréer, Monsieur le Trésorier Général, l'expression de notre haute considération.

[Nom et prénom]
[Fonction], Mosaid
[Signature]

---

## E-mail d'accompagnement

Pièce jointe : `lettre-tgr-acces-avis.pdf`, remplie, signée, cachetée puis scannée.
Le PDF est produit à partir de `lettre-tgr-acces-avis.html` avec Edge (« Imprimer → PDF »).

**Objet :** Demande d'accès aux avis d'appels d'offres du portail marchespublics.gov.ma — Mosaid

> Monsieur,
>
> Vous trouverez ci-joint une lettre de la société Mosaid. Elle est adressée à Monsieur le Trésorier Général du Royaume.
>
> Nous souhaitons proposer à nos clients PME les avis d'appels d'offres publiés sur le Portail marocain des marchés publics, en renvoyant toujours vers le portail. Notre programme de lecture a été refusé à sa première visite. Nous avons donc arrêté, et nous vous demandons soit un accès officiel aux avis (export, flux ou API), soit l'autorisation de les lire dans des limites strictes. Ces limites sont décrites dans la lettre.
>
> Merci de bien vouloir transmettre cette demande au service concerné. Nous restons joignables à contact@mosaid.ma.
>
> Cordialement,
> [Nom et prénom]
> [Fonction], Mosaid
> [Téléphone]

## Notes pour Ali (ne pas envoyer)

- **La date du refus est réelle :** une seule demande le 20/11/2026 vers 11 h 55 UTC (12 h 55 heure du Maroc). Elle a été refusée, et rien d'autre n'a été envoyé.
- **Adresse IP du serveur :** à ajouter une fois le serveur choisi, si tu veux la proposer.
- **Les limites de la lettre sont celles du code** (`api/src/notices/config.ts`) : au plus 300 pages par nuit, entre 1 h et 5 h, avec 10 secondes entre deux pages. On peut les baisser si la TGR le demande.
- **Contact :** vérifier que contact@mosaid.ma reçoit bien les e-mails avant l'envoi. C'est l'adresse donnée sur la page du programme.
- **Si la TGR répond oui :** il faudra garder sa réponse écrite. On pourra ensuite rouvrir l'import de nuit.
