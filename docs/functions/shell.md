# Shell (barre du haut, grille des applications, recherche, notifications, profil, abonnement, installation, premiers pas, Mosaid IA, connexion)
Menu: no app menu: the shell is the frame around every app. Pieces: top bar / left rail · grille des applications · Recherche globale · Activités · Alertes des comptes · Compteur « À vérifier » · Menu utilisateur · Mon profil · Abonnement · Installer sur le téléphone · Premiers pas · bulle Mosaid IA · écrans de connexion (PIN, mot de passe, activation, récupération) · conditions à accepter · bandeau d'abonnement.
Source: web/src/shell/*, web/src/plan/*, web/src/auth/*, web/src/onboarding/*, web/src/pwa/*, web/src/assistant/*, web/src/connect/*, web/src/terms/*, web/src/router.tsx, i18n fr/shell.json, auth.json, plan.json, onboarding.json, assistant.json. In the replica build the shell is an Odoo-like top bar (`o-navbar`); in the pilot / production build it is the Mosaid layout described below (`CustomerNav`: left rail on a computer, top bar and bottom sheet on a phone). Same destinations either way.

## Routes of the shell (router.tsx)
| Address | Screen |
|---|---|
| `/` | Accueil (if the person chose it, owners land on it by default) or the app grid |
| `/apps` | Grille des applications (« Applications ») |
| `/a/<app>/<action>` and `/a/<app>/<action>/<id>` | an app screen / record (`/…/<id>/apercu` = the customer-document preview, inside the app only) |
| `/a/…` unknown | « Page introuvable » |
| `/premiers-pas` | Premiers pas (guide) |
| `/installer` | Installer sur le téléphone |
| `/abonnement` | Nos offres (also open to a blocked company) |
| `/profil` | Mon profil |
| `/connecteurs/autoriser` | consent page of an AI assistant (no shell around it) |
| `/d/<token>` | public upload page (see inbox.md) |
| anything else | back to `/` |

## Grille des applications  (route /apps, also `/`)
One tile per app the person may open (the app's `needs` held AND at least one of its menu entries allowed by rights / plan), in this order: Accueil, Ventes, CRM, Comptabilité, Achats, Inventaire, Fabrication, Documents, Projet, Marchés publics, Vérification, Chantiers, Contacts, Employés, Paramètres, Pointage, Boîte de réception, Poste de travail, Paie, Calculateur de devis. Each tile = icon + caption; click opens the app's first allowed entry (hovering preloads it). Under the tiles, if the company's plan no longer includes some modules but it holds records there: group « Données de votre ancienne formule » (« Lecture et export seulement : ces modules ne sont plus compris dans votre formule. Rien n'a été supprimé. ») with their tiles. No tile at all: an empty page. An owner (with `users.manage`) with no stored choice lands on Accueil instead of the grid when opening `/`; the « Applications » button always reaches the grid.

## Barre du haut / rail de gauche
Pilot / production layout (`CustomerNav`):
| Control (FR label) | When visible | What it does | Goes to |
|---|---|---|---|
| Logo Mosaid + **Afficher ou réduire le menu** (rail toggle) | computer | folds / unfolds the rail | – |
| Rail: one entry per allowed app (« Ouvrir <app> »), Paramètres + **Se déconnecter** in the rail foot | always | opens the app's first allowed entry; logs out | `/a/<app>/<first action>` / login screen |
| Compteur « N À vérifier » (check mark with count) | `text.check` and at least one waiting check | link to the Checker queue (in the rail on a computer, at the top on a small screen) | Vérification › À vérifier |
| **Rechercher…** field (magnifier; also Ctrl+K / Cmd+K from anywhere) | always | opens Recherche globale | dialog |
| Path bar: **Retour** (back arrow), **Applications** link, then the open app's menu entries (see below) | on app screens | back to previous / grid origin, to the grid | `/apps` |
| App menu entries (the app's menu from registry, with sub-headers), on a phone a **Menu** dropdown « Menu : menus de l'application » | inside an app | opens each action | `/a/<app>/<action>` |
| Activités (clock icon with the count of overdue + today) | always (on a phone inside the user menu) | dropdown of planned activities, see below | the record of each activity |
| Alertes des comptes (bell, unread count) | owner / admins | dropdown of account alerts, see below | – |
| Menu utilisateur (avatar + name): **Mon profil**, **Installer sur le téléphone**, **Rechercher une fiche (Ctrl+K)**, [phone: **Activités**, **Mode clair / Mode sombre**], language item (Français / العربية), **Se déconnecter** | always | | `/profil`, `/installer`, search dialog, activity dialog, theme, language, login |
| Appearance: **Clair / Sombre** buttons (group « Apparence ») | in the bar | switches the colour theme (also follows system) | – |
Replica build adds an inert « Messages » icon. Titles of the bar on special pages: Mon profil, Abonnement, Installer sur le téléphone, Premiers pas.
Wrong or forbidden address: « Cet écran arrive bientôt. » (stub) with « Retour à l'accueil »; « Vous n'avez pas accès à cet écran. — Il demande un droit que votre compte n'a pas. Demandez-le à la personne qui gère les accès de l'entreprise. »; crash of a screen: « Cet écran a rencontré un problème. »; « Page introuvable » with « Aller à <app> ».

## Recherche globale  (dialog « Rechercher une fiche », Ctrl+K)
Placeholder « Un numéro (DV-2026-0211) ou un nom… », needs at least 2 characters (debounced 250 ms). Results grouped: **Pages** (menu entries the person can open, matched on their French label and aliases, e.g. « chèque » → Chèques émis, at most 8) and records by type, each a link: Client, Fournisseur, Devis, Bon de commande client (found by number), Facture client (full printed number), Bon de commande fournisseur, Article (name, reference, barcode), Opportunité, Document, Projet, Appel d'offres (reference or object). A source is asked only when the person may open its screen; a source that fails is just left out (« La recherche n'a pas abouti (réseau ou droits). Réessayez. »). Empty: « Aucune fiche trouvée. Essayez un autre numéro ou un autre nom. » Button **Fermer**; clicking a hit closes the dialog and opens it (Documents open with `?doc=<id>`).

## Activités (planned activities of the person)
Dropdown « Activités »: per record type a group (e.g. Devis, Facture client, Employé…) with counters « N en retard · N aujourd'hui · N à venir », and under it the records with an activity (« N de plus » when cut); each is a link to the record's screen when the person may open it. Empty: « Aucune activité à venir. » Replica only: « Demander un document » (inert). Activities are planned from the chatter (Discussion › Activités) of any record; types come from Paramètres › Activités.

## Alertes des comptes (bell, owner and admins)
Dropdown « Alertes des comptes » (unread count; opening marks them read). Messages and where each opens: « Un chèque ou une LCN émis a été rejeté. Consultez le portefeuille. » → Comptabilité › Portefeuille; « <nom> est bloqué N minutes (5 codes PIN incorrects) » / « …jusqu'au déblocage », « <nom> a récupéré son compte avec un code », « …a changé son e-mail de récupération », « …a changé l'envoi de son code de récupération », « …a activé son compte (fiche d'accès) », « Nouveau navigateur pour <nom> », « …a repris sa première connexion », « …est bloqué N minutes (5 mots de passe incorrects) », « …a changé son mot de passe » → Paramètres › Utilisateurs › <personne>; « Transfert de propriété demandé vers <nom>… » → Paramètres généraux (section Utilisateurs); « <nom> vous propose de devenir propriétaire », « …a annulé le transfert », « Votre adresse e-mail a été confirmée par un autre compte… » → Mon profil; « <nom> est maintenant propriétaire ».
Banners at the top of the page (owner / admins only, once each, button **J'ai compris**): « Qui a un rôle d'administrateur et depuis quand » (list « <nom> : <rôle>, depuis le <date> », link to Paramètres › Utilisateurs) and « <nom> : le propriétaire n'a pas encore activé son compte. — Mosaid lui remettra sa fiche d'accès après l'avoir rappelé sur son numéro. »

## Mon profil  (route /profil, any signed-in person)
Title « Mon profil ». Blocks:
| Block / button | What it does |
|---|---|
| « Mon e-mail » (« Il vous sert d'identifiant, comme votre numéro de téléphone. »): states « Aucun e-mail enregistré. » / « <e-mail> (confirmé) » / « (pas encore confirmé) »; field « Nouvel e-mail » + **Enregistrer l'e-mail** (PIN may be asked) | saves the e-mail; if it already sits unconfirmed on another account: « …Confirmez-la avec le code pour qu'elle devienne la vôtre. » |
| « Confirmez votre e-mail »: **Recevoir un code** → field « Code reçu » + **Confirmer** | confirms by a 6-digit code mailed to the address; « E-mail confirmé. » |
| « Mot de passe »: « Mot de passe actuel », « Nouveau mot de passe » (12 characters min, counter), « Le même mot de passe, encore une fois », **Changer le mot de passe** (« Votre code PIN est demandé avant le changement. Vos autres appareils restent connectés. ») | changes the personal password; with none yet: « Vous n'avez pas encore de mot de passe personnel. Demandez une fiche d'accès à votre administrateur. » |
| « Transfert de propriété » (only for the person proposed as new owner): « <ancien> vous propose de devenir propriétaire… », **Accepter la propriété** → confirm « Devenir propriétaire ? » (PIN) | becomes the only owner; refused: transfer expired, no PIN, PIN reset < 7 days, no verified e-mail |

## Abonnement et plan
- **Bandeau d'abonnement** (top of every page, `PlanStrip`): trial « Essai gratuit : il vous reste N jours. » with **Voir les offres** / **Nous contacter** and **Masquer pour aujourd'hui**; renewal « Votre abonnement Mosaid se termine dans N jours (<date>). Réglez la période suivante par virement. » / overdue « …est échu depuis le <date>. Réglez par virement avant le <date> pour garder l'accès complet : ensuite, votre compte passe en lecture seule. »; before read-only / blocking: « Dans N jours, votre compte passera en lecture seule… » / « …l'accès à vos documents sera bloqué. » An expandable « Paiement par virement bancaire » shows (owner): Montant à virer (TTC / HT), Référence à écrire sur le virement, Bénéficiaire, Banque, RIB de Mosaid, link **Envoyer la preuve de paiement**.
- **Lecture seule** (plan `read_only`): everything can be viewed / printed / downloaded but nothing added (« Essai terminé. Vous pouvez consulter et imprimer vos documents, mais vous ne pouvez plus rien ajouter. » for the owner; « Compte en lecture seule. Parlez-en au propriétaire. » for others).
- **Bloqué** (plan `blocked`): a lock page « Votre essai est terminé. Vos données sont conservées. » (or « Votre abonnement est échu. Vos données sont conservées. ») with **Voir les offres** and **Nous contacter** (owner), a link to Premiers pas, and **Se déconnecter**; others: « Adressez-vous au propriétaire. »
- **Nos offres** (route /abonnement, also when blocked): three tiers **Atelier / Pro / Marchés**, each with price per quarter TTC (« soit … HT + TVA … »), « Ou … TTC par an (… HT) : 12 mois pour le prix de 10. », number of users (« Jusqu'à N utilisateurs »), documents read by Mosaid IA per month, badge « Votre formule actuelle », a contact button (mail / WhatsApp to the Mosaid team); **Retour**. Below (owner): « Vos factures Mosaid » list (period, total TTC, **Télécharger le PDF**). Payment is by bank transfer only; plan changes are made by the Mosaid team (see Paramètres › Formule et limites).
- Plan-locked entries: menu actions with `plan: 'pro' | 'marches'` disappear when the plan is lower (Paie, Espace client, Marchés…).

## Installer sur le téléphone  (route /installer; also a card on Accueil and Paramètres › Ma langue)
Page « Installer Mosaid sur le téléphone »: intro, « Pourquoi installer ? » (S'ouvre en plein écran · Plus rapide à ouvrir · Une icône sur l'écran d'accueil), big **Installer** button when the browser offers installation (Chrome / Edge / Android; « Mosaid est installé. » / « Mosaid est déjà installé sur ce téléphone. »), tabs « Choisir le téléphone »: **Ordinateur** (« Cliquez sur « Installer » » in the address bar), **iPhone / iPad** (open in Safari; Partager › « Sur l'écran d'accueil » › « Ajouter »), **Android** (menu ⋮ › « Installer l'application » › « Installer »), **Samsung** (menu ≡ › « Ajouter à l'écran d'accueil » › « Ajouter »), then « C'est fait ». **Retour**. A small hint « Plus pratique sur le téléphone — Voir comment » appears where a feature needs the phone (e.g. barcode scanner: « Cette fonction s'utilise avec l'application Mosaid sur votre téléphone. »).

## Premiers pas  (route /premiers-pas; opened from Paramètres › Société, Accueil, or the lock page)
For people who manage the company or the team; title « Premiers pas — Préparez votre entreprise pour travailler dans Mosaid. », progress « N étapes terminées sur M ». Steps (state Terminée / À faire / Plus tard):
| Step | Button | Goes to |
|---|---|---|
| Votre métier (« Choisissez ce que fait votre entreprise. ») | tiles: Négoce et distribution, BTP gros œuvre, BTP second œuvre, Charpente métallique, Menuiserie, Peinture, Atelier et fabrication, Transport et logistique, Services, Agroalimentaire, Commerce de détail, Autre; « Activité principale », « Précisez votre activité (80 caractères maximum) », **Oui, confirmer**, **Enregistrer la précision** | saved on the company (helps propose templates) |
| Votre société | **Compléter les informations** | Paramètres › Sociétés › <id> |
| Vos données (« Commencez par un seul fichier Excel. ») | **Importer des clients** / **Importer des fournisseurs** / **Importer des produits** (need `data.import`) | the list with the import wizard open (`?import=new`) |
| Votre équipe | **Ajouter une personne** | Paramètres › Nouvelle personne |
| Premier devis ou première facture | **Créer un devis** / **Ouvrir les factures** | Ventes › Devis › nouveau / Ventes › Factures |
| Votre téléphone | **Configurer un appareil** | Paramètres › Utilisateurs › <owner> |
Per step **Faire plus tard** / **Reprendre**; page buttons **Masquer** (hide the guide for good), **Retour** (to Accueil, or the grid when blocked), **Réessayer**. A first-login welcome card (« Bienvenue, <nom> » + « Votre entreprise en un coup d'œil » / « Vos tâches du jour » / « Découvrez votre espace de travail », **Continuer** / **Passer**) may show once after the first sign-in.

## Mosaid IA — bulle et panneau
A round Mosaid logo bottom-right (bottom-left in Arabic), draggable to the other side, shown on every signed-in app page except login, shop / shared phones, printing and when the person has none of: voice or text (owner / admin) or `inbox.submit`; a dot « Nouveau statut de document dans Mosaid IA » when a document changed state. Click = **Ouvrir Mosaid IA** (non-modal window above the bubble; the page stays usable).
Panel « Mosaid IA »: header buttons **Nouvelle conversation**, **Déplacer de l'autre côté**, **Fermer Mosaid IA**; empty state « Comment puis-je vous aider ? — Posez une question, parlez à Mosaid IA ou envoyez une photo ou un PDF. » with idea chips « Qui me doit de l'argent ? », « Quelles factures sont en retard ? », « Stock bas », « Ventes de ce mois »; mode buttons « Comment parler à Mosaid IA »: **Parler** (voice, owner only when voice is on, else « Bientôt disponible pour votre société »), **Écrire** (message box « Écrivez votre question… », **Envoyer**; « Mosaid IA réfléchit… »), **Fichier** (photo JPEG / PNG / WebP or PDF, 5 Mo; needs `inbox.submit`: else « Vous n'avez pas le droit d'envoyer des fichiers. »): the file goes to the Boîte de réception and a card follows its reading (« Envoi en cours… », « Reçu », « En lecture… », « Lu : facture fournisseur… », **Brouillon prêt — Ouvrir** (needs `purchases.view`), **Ouvrir dans la Boîte de réception**, « À vérifier dans la Boîte de réception », « Document rejeté. »). Errors: budget reached (« Budget Mosaid IA du mois atteint. » with **Choisir une formule** / **WhatsApp**), AI data not accepted (Paramètres › Documents acceptés), rate limit, account read-only / blocked. Assistant answers read data with the person's own rights; pay data (Paie) is never sent to it; proposals it prepares appear in Boîte de réception › Propositions de Mosaid IA.

## Écrans de connexion, PIN et activation (SessionGate)
The gate shows exactly one of these states before the app:
| State / screen | What the person sees | Buttons / links | Leads to |
|---|---|---|---|
| Chargement | « Chargement… » | – | next state |
| **Enregistrement de ce navigateur** (enrol link `?…` opened) | « Enregistrement en cours… » then « Ce navigateur est enregistré. »; if the browser belongs to someone else: « Ce navigateur est déjà enregistré — Il est enregistré pour <nom>. Le lien va le remplacer… Continuer ? » | **Remplacer** / **Ne rien changer**; invalid / used link: « Ce lien a déjà servi ou a expiré. Demandez un nouveau lien à votre administrateur. » | choose PIN |
| **Activation de votre accès** (activation link) | « Le compte de <société> est prêt. » then « Votre numéro de téléphone » (must equal the number the account was created with) ; dead link: « Ce lien n'est plus valable … écrivez-nous sur WhatsApp au +212 6 60 90 41 66 » | **Continuer**, **Réessayer**; refusals: wrong number, too many tries, shared device | Première connexion (setup) |
| **Connexion à Mosaid** (no device, `no_device`) | pitch panel (« Toute votre gestion au même endroit », « Conçu au Maroc, pour les entreprises marocaines », Facturation et TVA · Stock et achats · Comptabilité · Marchés publics · Chantiers · Fabrication, « En français et en arabe, sur téléphone et ordinateur. », « Édité par RISMA Technologies SASU ») + form « Identifiant » (phone or e-mail) / « Mot de passe » with show / hide | **Continuer**; **Mot de passe oublié ?**; **J'ai un code à 12 chiffres** (field « Code à 12 chiffres », **Valider le code**, valid 10 min, once); an access-sheet login leads to setup | PIN screen or setup |
| **Première connexion** (`setup`, from an access sheet) | « Étape 1 sur 3 : votre e-mail » (twice), « Étape 2 sur 3 : votre mot de passe » (12+ characters, twice, rules: not the temporary one, not personal, not common, no repeats / sequences), then « Étape 3 sur 3 · votre code PIN » | **Continuer**, **Enregistrer le mot de passe**, **Retour**, **Enregistrer le code PIN** (PIN 6 digits twice, weak PINs refused) | the app |
| **Connexion** (`login`, known browser) | « Bonjour <nom> » + PIN field « Code PIN (6 chiffres) » | **Se connecter**; **Ce n'est pas moi · Autre compte** (identifiant + mot de passe to replace the remembered user, **Revenir au code PIN**); **Propriétaire : code oublié ou compte bloqué ?** (owner) or « Code PIN oublié ? Demandez au propriétaire. » (others) | the app |
| **Qui êtes-vous ?** (shared phone / shop device) | grid of faces « Sélectionnez votre photo, puis tapez votre code PIN. » | tap a face → PIN → **Se connecter**; **Ce n'est pas moi**; empty: « Aucune personne n'est encore enregistrée sur cet appareil… » | the app |
| **Choisissez votre code PIN** (`choose_pin`, after reset / unlock) | « 6 chiffres, faciles à retenir… », twice | **Enregistrer le code PIN** | the app |
| **Session expirée** | « Pour votre sécurité, reconnectez-vous avec votre code PIN. » | **Se reconnecter** | login |
| **Trop d'essais** (`locked`) | « Votre accès est bloqué après 5 codes PIN incorrects. Réessayez dans 15 minutes … ou demandez à un responsable de vous débloquer. » | – | – |
| **Récupérer le compte du propriétaire** (`recover`) | contact (verified e-mail; phone if SMS is on) → **Recevoir un code** → « Code reçu » → **Valider**, **Recevoir un nouveau code**, **Retour** | 6-digit code valid 10 min, 5 tries | then choose a new PIN |
| **Mot de passe oublié** (`reset`) | « E-mail du compte » → **Recevoir un code** → code + new password twice → **Enregistrer le nouveau mot de passe**; **Revenir à la connexion** | works only for a confirmed e-mail | login |
| **Confirmez avec votre code PIN** (step-up dialog over any screen) | « Cette opération demande votre code PIN. » | **Valider** / **Annuler**; PIN lasts 60 minutes (sliding) | the pending action continues or is cancelled |
| Erreur de session | « Une erreur est survenue. Réessayez. » | Réessayer | – |
After sign-in: **Conditions à accepter** (`TermsGate`, once per new published version): owner title « Avant de démarrer », staff « Bienvenue sur l'espace de <société> »: blocks with one required checkbox each (CGU / confidentialité, + for staff the usage rules) and an optional checkbox for « Envoi de données hors du Maroc (voix et IA) » (without it the AI stays off), each with **Lire** (reader, **Fermer**), then **Accéder à mon espace** / **Commencer**, or **Se déconnecter**. Optional later: AI gate dialog « Activer l'assistant IA ? » (**Activer** / **Plus tard** / **Lire le texte**; staff: « Demandez au gérant d'activer l'assistant IA. »).
Consent page of an AI assistant (`/connecteurs/autoriser`): « Relier <Claude / ChatGPT> à Mosaid » shows Assistant, Société, Vous, « Ce que <assistant> pourra faire » (**Lire**, checkbox **Préparer des brouillons**), « Ce qu'il ne pourra jamais faire » (payments, stock changes, validating / posting, sending); **Autoriser** (PIN) / **Refuser**; needs an enrolled personal browser and `connectors.link`.

---
## Flows
`Lien d'inscription (Paramètres › Ajouter un appareil) --> Enregistrement de ce navigateur --> Choisissez votre code PIN --> Conditions à accepter --> carte de bienvenue --> Accueil / grille`
`Fiche d'accès (Paramètres › Générer des identifiants) --> Connexion (identifiant + mot de passe provisoire) --> Première connexion (e-mail, mot de passe, PIN) --> app`
`Lien d'activation d'un nouveau compte société --> Activation (numéro de téléphone) --> Première connexion --> Premiers pas`
`Barre: compteur À vérifier --> Vérification` ; `Recherche globale (Ctrl+K) --> fiche ou page` ; `Cloche --> Paramètres › Utilisateurs / Comptabilité › Portefeuille / Mon profil`
`Bandeau d'abonnement --> Nos offres --> contact Mosaid ; virement bancaire (preuve de paiement) --> accès complet`
`Menu utilisateur › Installer sur le téléphone --> /installer` ; `Menu utilisateur › Mon profil --> e-mail, mot de passe, acceptation de propriété`
`Mosaid IA › Fichier --> Boîte de réception (lecture) --> Brouillon prêt — Ouvrir --> facture fournisseur / réception (Comptabilité / Achats)`
