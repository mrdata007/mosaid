# Official portal — logged-in company area (marchespublics.gov.ma)

Read-only walk-through of the company ("Entreprise") space of the Portail Marocain des Marchés Publics (PMMP), 18 Nov 2026, in the owner's own signed-in Chrome. About 35 pages. Nothing was saved, sent, signed, uploaded, downloaded or subscribed. No personal or company data is recorded here: fields are named generically.

Companion to `marches-inspiration.md` (Maroc Business, J360, public side of the portal).

Platform notes: the site is built on the Atexo "LOCAL TRUST MPE" engine (PRADO PHP, `index.php?page=entreprise.X`, many links are postbacks `javascript:;//ctl0_...`). Signing goes through a desktop plugin, **IntelSign / INTELCIA-SIGN** (Java-era), with Barid eSign certificates (Barid Al-Maghrib CA, "Classe 3"). Open daily 07:30–24:00 (banner on the home page).

**Important:** the portal has a web application firewall. After about 30 normal-pace page views, one page (Réclamations) returned **"403 Accès refusé – votre requête a été bloquée pour des raisons de sécurité"** with a blocking ID. The account itself kept working a minute later. I stopped there, so these pages were **not seen**: Réclamations (both pages), Sociétés exclues, Enchères, Tester la configuration, Mes coordonnées, Comptes bancaires, Utilisateurs du compte entreprise.

---

## 1. Menu tree (logged in, company admin)

Top bar
- Home icon
- **Aide**: Guides d'utilisation · Contact / Assistance · Outils informatiques
- **Panier** (basket) dropdown
  - Consultations: Toutes · Avec retrait / Sans retrait · Avec question posée / Sans question · Avec dépôt / Sans dépôt · Avec message échangé / Sans message
  - Consultations clôturées
  - Recherche avancée (in the basket)
- **Mon profil**: Mon compte · Déconnexion

Main menu
- **Consultations et annonces**
  - Recherche rapide (keywords, OR search, stop-words ignored)
  - Consultations en cours · Toutes les consultations · Recherche avancée
  - Bon de commande: Avis d'achat en cours
  - Autres annonces: Annonces d'information · Extraits de PV · Résultats définitifs · Rapports d'achèvement · Rapports de présentation · Décisions de résiliation · Recherche avancée · Programme prévisionnel · Synthèse de rapport d'audit · Bons de commande attribués · Marchés attribués · Conventions et contrats de droit commun
  - Consultations annulées: Toutes · Recherche avancée
- **Réclamations**: Soumettre une réclamation · Mes réclamations
- **Bourse à la co-traitance**: Recherche de collaboration
- **Outils de signature**: Signer un document · Vérifier la signature
- **Sociétés exclues**: Recherche avancée
- **Se préparer à répondre**: Tester la configuration de mon poste · Consultations de test
- "Menu actif" counters (consultations en ligne, entités inscrites, entreprises inscrites, DCE téléchargés, réponses reçues): all showed 0, so they look broken.
- Guides

Account home ("Mon compte") blocks
- Compte utilisateur: Mes coordonnées · Supprimer mon compte personnel (risky)
- Compte entreprise: Identification du siège social · Description d'activité · Données complémentaires (organisme de formation) · Espace documentaire / Coffre-fort entreprise · Mes comptes bancaires
- Utilisateurs compte entreprise: liste des utilisateurs (role shown on home: "Administrateur")
- Autres services: Mes alertes · Mes réponses · Flux RSS · Mon panier
- Service "Dématérialisation": Appels d'offre · Mes cautions · Enchères
- Bourse à la co-traitance · Se préparer à répondre

Footer: InfoSite · Conditions d'utilisation · Pré-requis techniques · INFO_RGS · INFO_RGAA · Liste des certificats · NOS_PARTENAIRES. Several are raw translation keys, so parts of the site are unfinished.

---

## 2. Page by page

### 2.1 Mon compte (dashboard)
- Purpose: a launcher with links only. No counts, no deadlines, no to-do list.
- Risky actions: "Supprimer mon compte personnel", "Déconnexion".
- For Mosaid: the portal has **no dashboard of what is due**. Mosaid can be that dashboard: next deadlines, bids in progress, guarantees to get back.

### 2.2 Mon panier (basket = watchlist)
- Purpose: the company's saved tenders. You add a tender with the "Ajouter au panier" button (on the card or the detail page) and remove it with "Supprimer du panier".
- The basket can be filtered by what the company did on each tender: **retrait** (downloaded the DCE), **question posée**, **dépôt** (bid sent), **message échangé**, and **clôturées** (closed).
- Card fields: procedure code (AOO, AOS…), Référence, Objet, Estimation TTC (DH), Acheteur public, Date limite de remise des plis (date and time), Lieu d'exécution. Icons: response mode, "Comporte des dispositions environnementales". Card actions: panier, téléchargement (DCE), poser une question, répondre.
- For Mosaid: copy the **per-tender activity flags** (downloaded / question asked / bid sent / messages) as filters on the tender list.

### 2.3 Mes réponses (my bids)
- Table with 14 rows, paginated 10/20/50/100/500. Columns: Référence + Procédure + Catégorie · Contexte/Programme / Objet / Organisme · **Date limite de remise des plis** · **Ma réponse** (date and time the bid was sent) · Actions ("Accéder à la consultation").
- Every column can be sorted.
- For Mosaid: this is the bid history. Mosaid should keep it per tender: deadline, sent-at time, and a margin (sent-at against deadline).

### 2.4 Consultation detail (company view)
Header: Objet · Date de mise en ligne · Date et heure limite de remise des plis · Modalités de réponse (e.g. "Réponse électronique obligatoire … avec signature électronique requise") · Caution provisoire (MAD). Banner: "Se préparer à l'avance… n'attendez pas le dernier jour" with links to "Tester ma configuration" and "Consultation de test".

There is also a collapsible full-detail block, the richest field set:
- Acheteur public (ministry code / buyer acronym, then name) · Référence · Type d'annonce · Procédure (+ "Sur offre de prix") · Catégorie principale · Lieu d'exécution (one or more provinces) · Estimation (Dhs TTC)
- **Réservé à la TPE et PME installées au Maroc, jeunes entreprises innovantes, coopératives et auto-entrepreneurs** (Oui/Non)
- **Considérations environnementales** (Oui/Non, plus which kind, e.g. "Exigences dans les spécifications techniques…")
- Domaines d'activité (tree path, e.g. Fournitures / Matériel, mobilier… / Mobilier de bureau)
- Adresse de retrait des dossiers · Adresse de dépôt des offres · **Lieu d'ouverture des plis** · Prix d'acquisition des plans
- Qualifications · Agréments · **Prospectus/échantillons: date et heure limite + lieu** · Réunion (date) · Visites des lieux (date) · Variante (Oui/Non)
- Contact administratif (name, e-mail, phone)
- Lien d'accès direct (a permanent link)

Tabs:
1. **Publicité / Téléchargement**: Avis de publicité (attached files) · Pièces de la consultation ("Dossier de consultation – size") · **Liste des pièces téléchargées** (a log of the company's own downloads: date/time, file, e.g. "DCE intégral").
2. **Question**: "Poser une question" button and "Liste des questions posées" (the company's questions and the answers).
3. **Groupement**: "Ajouter un groupement" · Liste des groupements · Groupements pour lesquels je suis invité. Consortium bids are built here.
4. **Caution**: "Demander une caution" (electronic bank guarantee request) · Liste des cautions: Intitulé, Banque / compte, Montant, Demande (signed PDF + signer certificate), Statut (e.g. "Validée par la banque" + date, "Rattachée à une offre").
5. **Dépôt**: "Répondre à la consultation" (while open). Once closed: "Suivi de commission" with a **"Suivre la commission"** button (subscribe to follow the opening committee; risky, not clicked) and **Contenus transmis**: Déposé le (timestamp), Par (user + e-mail), Entreprise, then the list of files **per envelope**, each with its signer and certificate authority, plus "Détail signature" and "Télécharger la signature".
6. **Messagerie sécurisée**: Liste des messages (buyer ↔ company secure messages).

Risky buttons: Ajouter au panier, Poser une question, Demander une caution, Ajouter un groupement, Répondre, Suivre la commission, every download.

### 2.5 Poser une question (form, not submitted)
- Step 1 is "Formulaire d'identification préalable à la question": a checkbox to accept the general conditions, then contact details (Nom*, Prénom*, Adresse électronique*, Raison sociale, Établie au Maroc → ICE / Non établie, address, CP, ville, tel, fax). The reason given: the buyer needs to reach you "en cas de modification de la consultation".
- Step 2 (not opened) is the question text.
- This also tells us how **rectificatifs** are sent: the companies that identified themselves (DCE download or question) are e-mailed when the consultation changes.

### 2.6 Répondre à la consultation — bid deposit flow (seen on the official TEST consultation, stopped before any action)
See §3.

### 2.7 Mes cautions (bank guarantees)
- Status filter: Tous · En cours · Non restituées · En cours de restitution · Restituées. Further filters include "Référence du contrat".
- Row: Référence + procedure / category · Objet · Date limite · Organisme · **Type** (Caution provisoire; definitive ones probably appear later) · Groupement (Oui/Non) · Banque / identifiant bancaire · Montant · signed request PDF · Statut + date ("Validée par la banque", "Rattachée à une offre"). Actions: Télécharger, Voir le détail de la signature, **Restitutions** (ask for the guarantee back).
- 17 guarantees on the account. This is a full **e-caution lifecycle** run between the company, the bank and the buyer.
- For Mosaid: strong idea. Track every guarantee (provisoire / définitive / retenue de garantie): amount, bank, tender, status, **date to ask for it back**. Money tied up in guarantees is a real cash item for a small company.

### 2.8 Mes alertes
- List: alert name, with Modifier · Supprimer · Recherche (run it now). One alert exists.
- "Nouvelle alerte" form (opened, not saved):
  - Nom de l'alerte
  - Etat / CL / EEP (classification: État, Collectivité locale, Établissement public)
  - Entité publique (78 options), then Acheteur public, with "Seulement cet acheteur" or "Inclure les descendances"
  - Type d'annonce: fixed to "Annonce consultation" · Type de procédure: fixed to "Tous"
  - Catégorie principale (Travaux / Fournitures / Services)
  - Lieu d'exécution (picker) · Domaines d'activité (tree picker) · Qualifications (picker) · Agréments (picker)
  - Mots clés (in référence, intitulé or objet)
  - Périodicité: Tous les jours · Toutes les semaines · Désactiver temporairement
  - Format: HTML · Texte
- E-mail only. No instant alert, no push, no rectificatif or result alerts.
- Screenshot: `screens/marches-portal/01-alerte-nouvelle-form.jpg`

### 2.9 Recherche avancée (consultations)
Fields: Etat/CL/EEP · Entité publique · Acheteur public · Référence · **Type d'annonce** (Information, Consultation, Résultat définitif, Extrait de PV, Rapport d'achèvement, Décision de résiliation, Rapport de présentation) · **Mode de passation** (28 procedure types, listed below) · Catégorie principale · **Caution provisoire** · Réservé TPE/PME/coopératives/auto-entrepreneurs (Non/Oui/Indifférent) · Considérations environnementales (Non/Oui/Indifférent) · Lieu d'exécution · Domaines d'activité · Qualifications · Agréments · Date limite between two dates · Date de mise en ligne between two dates · Mots clés (approchée / exacte).

The 28 procedure types (useful as an enum for the importer): Appel à manifestation d'intérêt · AO avec présélection Ph1/Ph2 · AO ouvert · AO ouvert simplifié · AO restreint · AO avec préqualification PPP Ph1/Ph2 · AO avec présélection PPP Ph1/Ph2 · Concours Ph1/Ph2 · Concours architectural · Consultation architecturale négociée avec publicité Ph1/Ph2 · Consultation architecturale négociée sans publicité · Consultation architecturale ouverte / ouverte simplifiée / restreinte · Demande de cotation ouverte / restreinte (banques multilatérales) · Dialogue compétitif Ph1/Ph2/Ph3 · Enchère électronique inversée · Marché négocié avec publicité Ph1/Ph2 · Marché négocié sans publicité.

Results are shown as cards (`screens/marches-portal/03-liste-consultations-cartes.jpg`), with a "Légende" that lists the 6 response modes:
- électronique obligatoire / non obligatoire, each with or without signature
- pas de réponse électronique
- obligatoire avec signature requise **pour tous les documents**

### 2.10 Extraits de PV · Résultats définitifs · other announcements
- Same card list as consultations (95,852 PV extracts; 39,304 final results).
- Opening one gives a detail page with **Type d'annonce = "Annonce d'extrait de PV"** (or résultat définitif), the **same Référence and buyer as the original tender**, Date de mise en ligne, **Date de fin d'affichage** (about 3 years later), and the content as an **attached file** ("Avis complémentaire en ligne").
- I found **no structured winner or amount fields** in the page. The winner and amount live in the attached file.
- Annonces d'information: none at the moment.
- Programme prévisionnel / Marchés attribués / Bons de commande attribués / Conventions: a search form with Acheteur + Année (2021–2026; programmes up to 2027).

### 2.11 Compte entreprise — Identification du siège social (edit form, `action=ChangingCompany`, not saved)
Read-only header: Lieu d'établissement (country), RC (number / city), ICE.
Editable: Raison sociale* · Adresse* · Adresse suite · Code postal* · Ville* · Région* (12 regions) · Province* (filtered by region) · Pays* · Téléphone · Fax · CNSS* · Capital social · N° Taxe professionnelle* · ICE* · Forme juridique* (SA, SARL, SCA, SNC, SCS, coopératives, EPIC, EPA, Autre…) · Domaines d'activité* (tree) · Contacts demande de devis: Adresses électroniques* (comma-separated).

### 2.12 Compte entreprise — Description d'activité
Dirigeants de l'entreprise (+ add) · quote-request contact e-mails · Site internet · Description d'activité (text) · Documents commerciaux · Qualifications · Agréments · Moyens techniques · Moyens humains · **Prestations réalisées ou en cours** (+ add a reference) · **Informations clés des 3 derniers exercices**: dates, Chiffre d'affaires, Besoin/excédent de financement, Cash-flow, Capacité d'endettement (DH HT) · Effectif moyen and Dont encadrement.
- For Mosaid: this is the company's **standing bid profile** (references, means, 3-year figures). Mosaid already holds most of it (accounts, staff, projects) and could pre-fill it.

### 2.13 Espace documentaire (Coffre-fort entreprise)
- "Documents déposés", empty, with "Ajouter un document". Clicking it asks for a local file straight away (no form first). Closed with Escape; nothing was uploaded.
- For Mosaid: a **company documents vault with expiry dates** (attestation fiscale, CNSS, RC model J, statutes, references) is an obvious feature. The portal's vault is unused and has no expiry tracking.

### 2.14 Flux RSS
- 4 feeds: all online consultations, Travaux, Services, Fournitures. **All 4 links are disabled** (no URL). The feature exists in the engine but is switched off.

### 2.15 Outils de signature
- Signer un document: checks the IntelSign plugin, warns "files must not be on a network share", then a file picker.
- Vérifier la signature: document + separate signature file.
- Outils informatiques page: Java VM, "INTELCIA CoSign v4" offline signing utility, zip tool, PDF reader/creator, LibreOffice, DWF viewer.

### 2.16 Other
- Bourse à la co-traitance: keyword search in other companies' activity descriptions, to find consortium partners.
- Guides: one zip ("Guide d'utilisation à destination des fournisseurs", 423 KB) and a raw placeholder `@@TEXT_MSG_AIDE_ASSISTANCE_ENTREPRISE@@`.
- Contact / Assistance: one support e-mail address.

---

## 3. Electronic bid deposit, step by step (official test consultation "CONSULTATION DE TEST", buyer "MOTEST")

0. **Prepare**: a Barid eSign (or other recognised) signing certificate, and the IntelSign plugin installed. Run "Tester ma configuration" and try the test consultation (3 test tenders, deadline 31 Dec of each year).
1. Optional **Caution tab**: "Demander une caution". The request PDF is signed and sent to the bank; the bank validates it ("Validée par la banque"). It is later attached to the offer ("Rattachée à une offre"). At submit time, if no guarantee is chosen, a warning appears ("Aucune caution choisie").
2. **Dépôt tab → "Répondre à la consultation"** opens the "Répondre" page:
   - Consultation summary and **"Temps restant pour répondre (délai d'acheminement inclus)"**, e.g. 42 d 23 h 16 min. Upload-time hint: "128 kbps ≈ 1 min per MB". The terms stress that **the end of the upload is what counts against the deadline**.
   - Mes coordonnées (who is depositing, and the e-mail address for the acknowledgement of receipt)
   - Légende (signature check states: OK / KO (expired or revoked certificate) / Incertaine (CA not recognised))
   - If the consultation allows it: **Offre de base / Offre variante** choice
3. **Ma réponse**, three envelopes, each with "Ajouter une ou plusieurs pièces libres":
   - **Dossier de l'enveloppe 1** (administrative: e.g. caution provisoire, déclaration sur l'honneur, pièces justifiant les pouvoirs)
   - **Dossier d'offre technique** (e.g. note sur les moyens humains et techniques, attestations de références, CPS and RC initialled)
   - **Dossier d'offre financière** (acte d'engagement, bordereau des prix – détail estimatif)
   - The envelope 1 / technique / financière structure and file names come from a real past bid on the account (the closed one only showed envelope 1 and financière).
   - "Sélectionner toutes les pièces" then **"Signer les pièces sélectionnées"**: **each file is signed separately** with the certificate in the browser plugin. "Retirer" removes a file.
4. Bottom: "Signature électronique des plis: Oui (outil de la plateforme, sur mon poste, avec mon certificat)" · "Transmission sécurisée des plis: Oui" · checkbox **"Je reconnais avoir pris connaissance des Conditions d'utilisation… et je les accepte"** · **Valider**. I stopped here; nothing was added, signed or validated.
5. Checks before sending: "Vous devez joindre au moins une pièce sur chaque enveloppe" · "Aucune caution choisie — poursuivre ?" · "Au moins un problème de signature… poursuivre ?". If the platform's signalling server is down, depositing is blocked.
6. **Receipt**: "Votre réponse a bien été enregistrée", **Horodatage du dépôt**, list of Contenus transmis, an acknowledgement e-mail, and a per-file signature report (certificate holder/issuer/validity; checks: période de validité, chaîne de certification, non-révocation, intégrité du fichier, non-répudiation; "Les listes de confiance européennes (TSL) sont consultées").
7. **After the deadline**: Dépôt tab shows the deposited files per envelope with their signers. "Suivre la commission" follows the bid opening. Results come later as **Extrait de PV**, then **Résultat définitif** announcements under the same reference.

Screens: `02-consultation-detail-tabs.jpg`, `04-repondre-enveloppes.jpg`.

---

## 4. Conditions d'utilisation — full read

Sections: Protection des données personnelles (**an empty placeholder, `@@TEXT_PROTECTION_DONNEES_PERSONNELLES@@`**) · Appropriation de l'application · Avertissement aux entreprises (upload time; the end of the upload counts; leave a margin; upload speed is 5–10× lower than download) · Certificat électronique (RGS list, EU Trusted Lists; why a certificate: identity, plus legally binding signature) · Pré-requis techniques (HTTPS whitelisting, session cookies, admin rights to install the plugin, Windows 7/8/10, IE 6+/Firefox 1.5+ 32-bit, Java 32-bit, CPU > 2 GHz, RAM > 1 GB, JVM > 512 MB; certificates in the Windows store or password-protected).

**On automated access: the terms say nothing.** I searched for robot, automat*, aspir*, extract*, réutilis*, reproduc*, propriét*, scrap*, interdit and responsab*: zero hits. There is no API, no data-reuse licence, and no rule allowing or forbidding scraping.

In practice, though, the **WAF blocked a normal human-paced session** after about 30 pages (403 with a blocking ID), and the RSS feeds are switched off. So automated crawling is both unclear legally and fragile technically.

---

## 5. What Mosaid should mirror vs link out to

Mirror (Mosaid's own data, better than the portal):
- Tender watchlist with **activity flags** (DCE downloaded, question asked, bid sent, messages) and a **deadline countdown** that includes a margin for upload and signing.
- **Bid file checklist per envelope** (enveloppe 1 / technique / financière), built from the RC, with a status per piece (ready / signed) and the reusable standard documents.
- **Guarantees register** (provisoire / définitive / retenue): amount, bank, tender, status, **date to request it back**, and the total cash tied up.
- **Company documents vault with expiry alerts** (attestation fiscale, CNSS, RC, statutes, references, 3-year financials).
- **Bid history** (deadline against sent-at time, result: won / lost / infructueux) and the link to the contract, invoices and payments once won. Neither the portal nor competitors cover this.
- **Alerts** at least as rich as the portal's (classification, buyer + sub-buyers, category, place, domains, qualifications, agréments, keywords, daily/weekly), plus instant alerts and **change alerts** (rectificatif, result).
- **Consortium (groupement) partners** and a co-traitance contact list.

Link out (must stay on the portal; legal acts done with the certificate):
- DCE download (logged as "retrait" by the portal), asking questions, secure messages, guarantee requests to the bank, **signing and depositing the bid**, following the committee, réclamations.
- Mosaid stores the **direct link** ("Lien d'accès direct" / `EntrepriseDetailsConsultation&refConsultation=…&orgAcronyme=…`) for each tender and opens it in one click.

---

## 6. Implications for the notice importer

- **Stable key** = `refConsultation` (numeric) + `orgAcronyme` (buyer code) from the detail URL. The buyer's human "Référence" (e.g. `31/BG2/2026`) is **not unique** (`39/2026` exists for many buyers) and is reused by follow-up announcements.
- **Fields to capture** (all public on the detail page): objet, référence, type d'annonce, procédure (+ "sur offre de prix"), catégorie, buyer (ministry code / acronym / name), lieu(x) d'exécution, estimation TTC, caution provisoire, date de mise en ligne, date-heure limite, modalités de réponse (6-value enum), réservé TPE/PME (bool), considérations environnementales (bool + kind), domaines d'activité (tree paths), qualifications, agréments, prospectus/échantillons deadline + place, réunion date, visite des lieux date, variante (bool), lieu d'ouverture des plis, prix des plans, DCE size, date de fin d'affichage (for announcements), lots (in the objet text; there is also a lot-selection control).
- **Update events to watch:**
  1. **Rectificatif**: the same record is modified (deadline and other fields change; the Avis de publicité gains files). There is no separate "rectificatif" list in the company menu. Detect by **re-fetching and diffing** deadline, caution, estimation, attachments. The portal itself only e-mails companies that downloaded the DCE or asked a question.
  2. **Annulation**: the record moves to "Consultations annulées".
  3. **Extrait de PV** and **Résultat définitif**: new announcement records with the **same buyer + Référence**. Link them to the original tender by (orgAcronyme/buyer, Référence). Winner and amount are **only in an attached file**, so they need manual entry or PDF parsing.
  4. Rapport de présentation / d'achèvement / résiliation follow the same pattern.
- **Enums to seed**: the 28 procedure types (§2.9), 7 announcement types, 3 categories, 3 buyer classifications, 12 regions + provinces, the activity-domain tree, legal forms.
- **Terms and access**: no API, RSS disabled, terms silent, and an active WAF that blocks bursts. A crawler would be fragile and could get the user's IP or account flagged. Prefer **user-triggered import of one notice** (paste a link; fetch that one page at human pace, ideally from the user's own browser session), or manual entry with smart paste. Avoid background bulk crawling of the portal. If Ali wants bulk data, ask the TGR (the platform owner) for a data feed or open-data agreement.

---

## 7. Screenshots (gitignored, no personal data)

`replica/screens/marches-portal/`
- `01-alerte-nouvelle-form.jpg`: alert criteria form
- `02-consultation-detail-tabs.jpg`: tender header and the six tabs
- `03-liste-consultations-cartes.jpg`: result card layout (test consultations)
- `04-repondre-enveloppes.jpg`: deposit page, three envelopes and the "Signer les pièces sélectionnées" button

Skipped on purpose (they show company, bank or personal data): Mes réponses, Mes cautions, Dépôt tab of a real bid, company profile pages.
