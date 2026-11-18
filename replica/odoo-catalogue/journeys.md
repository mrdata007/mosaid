# Journeys — screen by screen

Screens in `replica/screens/journeys/` (gitignored: they show Ali's e-mail and phone). Notes here hold no
personal data. Version note: trials created 2026-11-17 run a newer Odoo than Ali's `mon-atelier1` (17.0):
URLs `/odoo` instead of `/web`, dark home screen by default.

## J01 — Sign-up (visitor → first login), captured end to end on trial 2

| # | Screen | Shot | What is on it (labels as shown) | Notes |
|---|---|---|---|---|
| 1 | Pricing | J01-01 | Handwritten-style title; toggle **Par an / Par mois**; 3 plan cards (free single app, Standard, Personnalisé) with crossed old price, "/ utilisateur / mois", buttons **Démarrer maintenant / Acheter maintenant / Essai gratuit**; savings calculator; FAQ accordion | top-right **Essai gratuit** button on every page |
| 2 | App choice | J01-02, J01-03 | Title "Sélectionnez vos Applications", subtitle "Accès gratuit et instantané. Aucune carte de crédit nécessaire."; apps grouped by family (Site Web, Ventes, Finance, Services, Productivité, Chaîne d'approvisionnement, Marketing, RH, Personnalisations); tile = icon + name, selected = outline + check badge; sticky right panel "N Apps sélectionnée(s)" listing chosen apps, blue box "15 jours d'essai gratuit. Aucune carte de crédit requise.", button **Continuer** | clicking a tile toggles it |
| 3 | Sign-up form | J01-04, J01-05, J01b-* | Title "Démarrez maintenant"; bar "N applications sélectionnées" + link **Modifier la sélection d'applications**; fields Nom et prénom · Nom de l'entreprise (live sub-domain preview `<slug>.odoo.com` + pencil to edit) · E-mail · Numéro de téléphone (+212 prefilled) · Pays (Maroc) · Langue (Français) · Taille de l'entreprise (1 - 5 employés) · Intérêt principal (L'utiliser dans mon entreprise); line "En cliquant sur Démarrer maintenant, vous acceptez nos Conditions d'Abonnement et Politique vie privée"; button **Démarrez maintenant** (disabled until valid) | a hidden SMS-code dialog exists ("Entrez un code à 6 chiffres", **Valider**, "Essayez plutôt WhatsApp"); not shown on trial 2 |
| 4 | Intro splash | J01b (first after submit) | Dark navy full screen, one centred white sentence (platform slogan) | ~2 s |
| 5 | Building | J01b | White screen, "Nous construisons votre" + a word typed letter by letter, cycling through the chosen apps, ending on "Expérience." with a blinking cursor | ~15 s total |
| 6 | Blank | J01b | Light grey empty page | ~1 s, app loading |
| 7 | First home (not activated) | J01b-last | App grid (dark theme), red banner "E-mail d'activation envoyé ! Votre base de données expire dans 3 heures. Vous n'avez pas reçu l'e-mail ?", red badge **En attente d'activation** in the navbar | trial 1 home showed instead a gold banner "Votre essai gratuit expire dans 14 jours. Enregistrez votre abonnement ou achetez un abonnement." (J01-06) |
| 8 | Activation e-mail | J01c-01, J01c-02 | Subject "Activate <db>.odoo.com"; header band "Database Confirmation" + logo; "<db> has been created!", "Please activate your database by clicking the link below.", "Any question? Schedule a call with an expert."; green button **Click to activate your database**; plain link fallback; "Welcome to Odoo! — The Odoo Online Team" | English even for a French sign-up |
| 9 | Activate form | J01c-03, -04, -05 | Title "Activate your Database"; E-mail (read-only, grey); Choose a password + eye toggle; rule "Password must be at least 8 characters" (green check when met); Confirm your password + eye; rule "Passwords must match"; button **Activate your database** (spinner while working) | live validation |
| 10 | Invite colleagues | J01c-06, -07 | "Invite your colleagues", 3 numbered rows Name + Email; buttons **Skip** (teal) and **Send Invites** | |
| 11 | All done | J01c-08 | "All done!", ✓ Your database has been activated, ✓ N invitations have been sent, ☐ 0/N Invited users logged-in (amber); button **Go to <db>.odoo.com** | |
| 12 | Login page | J01c-09 | Card: E-mail, Mot de passe + link **Réinitialiser le mot de passe** + eye, button **Se connecter**, link "Vous n'avez pas de compte ?", "- ou -", button **Utiliser une clé d'accès** (QR icon), footer "Généré par Odoo" | J03 starts here |

Still to capture: onboarding inside the trial (first-run tours / set-up checklists per app), the trial and
expiry banners over time, "Enregistrer votre abonnement" / "Acheter un abonnement" pages up to the card field (J02).

## Mosaid notes (for our own sign-up, later)
- Their flow asks for e-mail + phone + password and sends an e-mail link; ours is QR / one-time link + 6-digit PIN
  (no password, no e-mail needed by workers). Keep their *shape* (app choice → company → building animation →
  first home) for the owner's set-up; the "building" animation is a good moment for a spoken Darija welcome.

## J02 / J04 in the trial — not captured (2026-11-18 00:11)
`mosaid-test-2.odoo.com/odoo` redirected to the login page: the trial is signed out in Chrome. Signing in is
forbidden to the agent, so first-run tours / set-up checklists, trial banners and the subscription pages (up to the card
field) are still to do. Needs Ali to sign in to the trial in Chrome first.

2026-11-18 (second try): still signed out - `mosaid-test-2.odoo.com/odoo` redirected to `/web/login?redirect=/odoo`. Nothing captured; waits for Ali's sign-in in Chrome.

## J02 / J04 in the trial — captured (2026-11-18 11:05-11:18, Odoo 20.0+e, dark mode)
Ali signed in himself. Screens `replica/screens/journeys/J0x-T*`.
- **J02 trial banner** (home grid, top): `.database_expiration_panel.alert.alert-warning` 850×53, centred over the grid
  (x 207), p 16, m-bottom 16, r 6, **left border 2.67 px (4 device px)** `#5b3e20`, bg `#9f6d38`, text `#f4d7b9`
  14/400/21 (dark theme). Text: "Votre essai gratuit expire dans **14 jours**. **Enregistrez votre abonnement** ou
  **achetez un abonnement.**" Links 14/500 teal `#1cbcb1`.
- *Enregistrez votre abonnement* → the banner grows to 109 high with "Code d'abonnement :" + input (184×32,
  placeholder "Coller le code ici", bg `#fff/0.5`) + **Envoyer** (primary, r `0 6 6 0`). Nothing typed.
- *achetez un abonnement* → leaves to `odoo.com/fr_FR/pricing-configurator` ("PLAN STANDARD": Nombre d'utilisateurs
  standards / Légers, Service de mise en œuvre: En self-service / Avec un partenaire local, Annuel ⟷ Mensuel switch,
  summary box with lines + Total / mois, "(*) Facturé annuellement", **Acheter maintenant**).
  *Acheter maintenant* → `odoo.com/fr_FR/shop/address`: steps **Commande › Adresse › Paiement**, "Modifier l'adresse",
  form pre-filled from the account, cart summary, Code de remise, Conditions de vente. **Stopped there**: no field
  touched, payment step never reached. That page's screenshot was NOT kept (it shows Ali's own e-mail and phone).
  Side effect: the plan sits in an odoo.com cart (cart badge 3); nothing confirmed, nothing paid.
- **J04 first run** (no guided tour or tooltip popped up in 20.0 during this session):
  - Comptabilité dashboard = set-up cards: KPI tiles Factures / Charges / Client / Fournisseur (234×101, r 8, p `8 16`)
    + a dashed tile "Configurer la mise en page de vos factures" (b 2 px dashed `#6c7a89`); cards **Ventes** ("Recevez vos
    paiements en ligne. Envoyez des factures électroniques." · Nouveau · Définir les données de la société *et* Activer la
    facturation électronique), **Achats** ("L'intelligence artificielle scanne votre facture. Payez en toute simplicité." ·
    Uploader · dashed **Glisser-déposer** (dashed primary border, bg `#3b3140`) *ou* Créer une facture manuellement),
    **Banque** ("Connectez votre banque. Rapprochez les factures automatiquement." + bank logo tiles), **Déclarations
    fiscales** (Définir les périodes, Revoir le plan comptable).
  - Ventes › Devis, empty: KPI buttons **À confirmer** (bg `#653208`) / **À livrer** (`#2c1a4d`) / **À facturer**
    (`#09414a`), 56 high, p `8 24`, r 6, 14/500/17.5; sample list behind a video tile + "Démarquez-vous de vos
    concurrents avec des offres incroyables !" (h2 21/500) / "Stimulez les ventes grâce à des paiements ou des
    signatures en ligne, à des ventes incitatives et à un excellent portail client." (16.1/400).
  - Projet: sample-data empty state (projet.md PR-T01).
