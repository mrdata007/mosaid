# Mosaid Design Critique — 2026-11-22

**Product:** Mosaid (`https://app.mosaid.ma`) — Tested strictly read-only on company **`Swarm Test`**
**Devices & Languages:** Phone `375×812`, Tablet `768×1024`, Desktop `1440×900` — **French** and **Arabic (RTL)**
**Evidence:** 320+ screenshots in `screenshots/` plus 6 annotated critique plates in `critique/` and live DOM measurements (fonts, WCAG contrast, touch targets, keyboard focus, ARIA labels).

---

## Executive Summary

Mosaid has solid bones: crisp `#3B2BF5` focus rings, 100% ARIA-labeled icon buttons, clean Odoo-familiar navigation for office staff, and a strong Arabic RTL shell. Today, however, it looks like a styled template rather than one confident Moroccan product — and it fails its two hardest users (a busy workshop boss on a phone, and a low-literacy Arabic shop-floor worker).

**The 5 changes that will most improve how Mosaid looks and feels, in order:**

1. **Fix action hierarchy & make inputs visible:** One filled `#3B2BF5` primary button per screen, replace microscopic cloud-save icons with a labeled `Enregistrer` / `حفظ` button, and give every form input a visible border or bottom rule + placeholder.
2. **Give modules and KPIs semantic colour + icons (for low-literacy & 30-second scanning):** Replace the wall of identical purple app tiles, monochrome Accueil KPI circles, and icon-less Stock cards with distinct semantic colours (emerald = money in / stock in, amber = pending / owed, red = overdue / stock out, indigo = primary action).
3. **Redesign Phone (`375 px`) around thumb reach & mobile cards:** Add a 4–5 item bottom tab bar, convert cramped tables (`Factures`, `Devis`, `Paiements`, `Utilisateurs`) into scannable stacked cards showing Client + Amount + Status, and remove the Dark Mode toggle from the global top bar.
4. **Complete the Brand & Arabic RTL polish:** Actually load **Outfit ExtraBold (800)** for titles (currently missing — everything renders in `Archivo`), add an FR / العربية switch on sign-in, wrap numbers/phones/VAT pills in `dir="ltr"`, translate seeded stages/folders/weekdays, and replace the giant indigo sidebar verification slab with a compact badge.
5. **Fix broken layouts & contrast:** Replace the 8-column `Marchés publics` notice grid (which shreds words mid-letter), fix the `#A06C3A` trial banner (`4.47:1` — fails WCAG AA) and washed-out lavender disabled buttons, unify number formatting (`7 788,00 DH` everywhere), and retire the dark-charcoal Documents inspector slab.

---

## Annotated Visual Plates (`critique/`)

- `critique/01-accueil-hierarchy-desktop-fr.png` — Accueil competing focal points, monochrome KPIs, trial banner contrast.
- `critique/02-ventes-arabic-rtl-desktop.png` — Arabic RTL quote form: flipped `% TVA 20`, broken `:(TTC)` wrap, missing thousands space (`7788,00 DH`).
- `critique/03-achats-inverted-actions-desktop-fr.png` — Inverted CTA hierarchy on `/new` (glowing `Nouveau` vs microscopic cloud-save icon) + invisible ghost inputs.
- `critique/04-stock-low-literacy-phone-ar.png` — Zero icons/colour coding on Arabic Stock cards + top-left out-of-thumb-reach menu.
- `critique/05-marches-notice-grid-desktop-fr.png` — Overflowing 11-item subnav (`C...`) and shredded 8-column tender metadata grid.
- `critique/06-mobile-nav-and-tables-phone-fr.png` — Hidden Client column, sliced `Brouillon` badge, and un-scrimmed floating mobile submenu.

---

## Screen-by-Screen Critique

### 1. Sign-in & First Sign-in Steps (`/` — Login, Email, Password, PIN)

- **First impression (5s):** Clean centered card with a friendly `m mosaid` mark, but the first thing a new user reads is an alarming red-flag sentence: *"Ce navigateur n'est pas enregistré"*.
- **Visual hierarchy:** Logo -> Title -> 2 inputs -> Disabled lavender `Continuer` -> 2 recovery buttons. Too many stacked white recovery buttons compete with the primary CTA.
- **Consistency:** Steps 1 & 2 show *"Première connexion"*, user greeting, *"Étape X sur 3"*, and a `Retour` button. Step 3 (*"Choisissez votre code PIN"*) abruptly drops all four.
- **Low literacy:** Zero icons on inputs (phone/envelope, padlock, eye toggle). A low-literacy Arabic worker on an `ar-MA` phone faces 100% French prose with no visual cues.
- **Phone (`375 px`):** All 5 inputs/buttons pass 44 px height (`0/5` undersized), no horizontal scroll, but the `?` in *"Propriétaire : code oublié ou compte bloqué ?"* wraps onto a line by itself.
- **Arabic RTL:** Completely ignores `ar-MA` browser locale (`dir="ltr"`, `lang="fr"`). No language toggle anywhere on login or onboarding.
- **Accessibility:** Crisp `3px solid #3B2BF5` focus ring with white offset. Disabled `Continuer` button uses white text on pale lavender (`~2.8:1` contrast — hard to read and looks half-active). No show/hide password toggle.
- **Brand:** Uses `#3B2BF5` and `#0E0E14`, but titles render in `Archivo 600` (`20px`) instead of `Outfit ExtraBold`.

**What works (keep it):**
- Clean, calm centered card on light `#F4F4F9` canvas with strong `#3B2BF5` keyboard focus rings (`p7-login-phone-fr.png`).
- Helpful inline character counter on Step 2 (*"0 caractère (12 au moins)"*) and clear lockout explanation after a wrong password.

| Severity | Lens | Screenshot | Problem | Concrete proposed fix |
|---|---|---|---|---|
| **Blocker** | Arabic RTL / Low literacy | `p2-login-phone-ar.png`, `p8-login-desktop-ar_locale.png` | Sign-in and all 3 setup steps stay 100% French (`dir="ltr"`) even when the browser locale is `ar-MA`, with no language switcher. | Add a top-right `FR | العربية` pill toggle on the auth card header and auto-default to Arabic (`dir="rtl"`) when `navigator.language` starts with `ar`. |
| **Major** | Visual hierarchy / UX | `00-login-desktop-fr.png`, `p7-login-phone-fr.png` | Heading *"Ce navigateur n'est pas enregistré"* sounds like a security error to a brand-new user. | Change title to *"Connexion à Mosaid"* / *"تسجيل الدخول إلى مساعد"* and move device-trust explanation into a small info line below. |
| **Major** | Consistency | `p7-step3-pin-desktop-fr.png`, `p7-step3-pin-phone-fr.png` | Step 3 drops *"Première connexion"*, user greeting, *"Étape 3 sur 3"*, and the `Retour` button. | Reuse the exact 3-step stepper header (`1 E-mail -> 2 Mot de passe -> 3 Code PIN`) and `Retour` button across all three steps. |
| **Major** | Accessibility / Low literacy | `p7-login-phone-fr.png`, `p7-step2-password-desktop-fr.png` | No show/hide password eye icon; disabled `Continuer` button uses white text on pale lavender (`< 3:1` contrast) and gives no feedback when tapped empty. | Add an eye toggle icon (`44×44px`) inside every password/PIN input. Style disabled buttons with `#E5E7EB` fill + `#6B7280` text (`4.8:1`), or keep `Continuer` clickable and show inline red field hints. |
| **Polish** | Phone typography | `p7-login-phone-fr.png` | Question mark `?` wraps alone onto a new line in *"Propriétaire : code oublié ou compte bloqué ?"*. | Insert a non-breaking space (`\u00A0?`) before `?` in all French UI strings and demote the two recovery buttons to compact text links. |

---

### 2. Welcome Overlay & *Premiers pas* (`/apps`, `/premiers-pas`)

- **First impression (5s):** The indigo gradient Welcome modal (`03-owner-dashboard-desktop-fr.png`) feels branded and celebratory — then immediately undercuts itself with only a *"Passer"* button. On `/premiers-pas` (`p7-premiers-pas-desktop-fr.png`), the eye hits a clean 4-step checklist, which is good, until every card's button looks identical.
- **Visual hierarchy:** On `/premiers-pas`, the only remaining task (*"Votre société — À faire"*) has the exact same white outline button as the three completed (`Terminée`) steps. Meanwhile, the giant purple *"4 vérifications en attente"* block in the sidebar screams louder than the onboarding guide itself.
- **Consistency:** Top bar still says *"Applications"* instead of *"Premiers pas"*. A floating shadowed pill *"Retour"* sits awkwardly inside the hero card above the H1. Clicking *"Importer des produits"* opens a screen titled *"Importer : Articles"*.
- **Low literacy:** *"Mosaid IA Recopiez les informations..."* has a tiny star icon but looks like a decorative slogan, not a clickable helper. In the company setup form (`p7-pp-societe-phone-fr.png`), borderless fields look like static labels, and file uploads show raw English *"Choose File / No file chosen"*.
- **Phone (`375 px`):** Cards stack cleanly (`p7-premiers-pas-phone-fr.png`), but on the linked Import page (`p7-pp-import-clients-phone-fr.png`) the dashed upload box clips off the right edge.
- **Arabic RTL:** `/premiers-pas` (`p8-premiers-pas-desktop-ar.png`) translates cleanly and fills its progress bar right-to-left — one of the best Arabic screens in the app.
- **Accessibility:** Crisp contrast on step cards (`#251D4D` on `#FFFFFF`). `Terminée` green pill passes AA.
- **Brand:** `/premiers-pas` uses `#251D4D` (dark plum-navy) instead of brand ink `#0E0E14`, and renders H1 (`35px`) in `Archivo 700` instead of `Outfit ExtraBold`.

**What works (keep it):**
- The *"3 sur 4 étapes faites"* progress banner on both `/premiers-pas` and `Accueil` gives instant orientation (`p7-premiers-pas-desktop-fr.png`, `p8-premiers-pas-desktop-ar.png`).
- Clean card spacing and clear Arabic translation on `/premiers-pas`.

| Severity | Lens | Screenshot | Problem | Concrete proposed fix |
|---|---|---|---|---|
| **Major** | Visual hierarchy | `p7-welcome-desktop-fr.png`, `03-owner-dashboard-desktop-fr.png` | Welcome modal says *"Retrouvez votre espace de travail"* to a brand-new user and only offers *"Passer"*, with no CTA to start setup. | Make filled `#3B2BF5` *"Démarrer les premiers pas"* the primary CTA and demote *"Passer"* to a subtle text link underneath. |
| **Major** | Visual hierarchy | `p7-premiers-pas-desktop-fr.png`, `p7-premiers-pas-phone-fr.png` | Completed (`Terminée`) cards and the sole pending (`À faire`) card have identical white buttons — nothing guides the eye to the next action. | Style the first `À faire` card's button as filled `#3B2BF5` primary, collapse or mute `Terminée` cards (grey border, check icon, subtle link), and move `Retour` into the top breadcrumb bar. |
| **Major** | Low literacy / Consistency | `p7-pp-societe-phone-fr.png`, `p7-pp-societe-desktop-fr.png` | Linked company form uses borderless inputs with no placeholders and raw browser English *"Choose File / No file chosen"*, and hides the Save button until edited. | Add visible `#D1D5DB` input borders, Moroccan placeholders (`Ex. 001234567000089`), a custom localized *"Choisir un logo"* / *"اختيار شعار"* button, and a sticky labeled `Enregistrer` button. |
| **Minor** | Phone layout | `p7-pp-import-clients-phone-fr.png` | Dashed import dropzone overflows the right edge on `375 px` phone. | Constrain dropzone to `width: 100%; box-sizing: border-box` with `16 px` horizontal screen padding. |

---

### 3. Accueil (Home Dashboard — `/a/accueil/accueil`)

*(See annotated plate `critique/01-accueil-hierarchy-desktop-fr.png`)*

- **First impression (5s):** For a busy workshop owner on a phone (`p1-accueil-phone-fr.png`), the eye hits a muddy brown trial bar, then `Premiers pas`, then four white cards reading **`0,00 DH`**. Even after `7 788,00 DH` came in today via Virement, nothing shows today's cash in or who to chase. On Desktop (`p1-accueil-desktop-fr.png`), the eye is hijacked by two decorative indigo blocks: *"2 vérifications en attente"* in the sidebar and the purple gradient header of the right-hand Profile card.
- **Visual hierarchy:** Completely inverted. Decorative purple gradients get 10× the visual weight of real money (`On vous doit`, `Trésorerie`). The *"Encaissements clients"* card on the right repeats `0,00 DH` (`En retard` / `À échéance`) — duplicating *"On vous doit"* under a misleading cash-in label.
- **Consistency:** KPI cards use tiny `14px` regular `#535467` labels and `20px` numbers; meanwhile `Clair / Sombre` occupies 180 px of the global header on every screen.
- **Low literacy:** All 4 KPI icons are dark blue/purple circles with abstract shapes (a sheet, two arrows, four tiny squares for `Trésorerie`!). No green money-in badge, no red overdue alert, no red dot on low stock.
- **Phone (`375 px`):** 2×2 KPI grid fits without horizontal overflow (`p1-accueil-phone-fr.png`), which is clean. However, `Ventes HT` chart is pushed to the bottom edge of the first viewport, `Voir les offres` is `21 px` tall, and the trial banner `×` is `14×14 px`.
- **Arabic RTL:** Clean RTL card mirroring (`p8-accueil-desktop-ar.png`, `p8-accueil-phone-ar.png`) and authentic Moroccan Arabic months (`دجنبر`, `يناير`, `شتنبر`, `نونبر`). However, amounts mix Latin `DH` right next to Arabic `(درهم)` in the chart title, and the `فاتح / داكن` pill crowds the sun icon.
- **Accessibility:** Trial banner `#FFFFFF` on `#A06C3A` measures **`4.47:1`** (fails WCAG AA `4.5:1`). All icon buttons have `aria-label`, and focus rings are visible.
- **Brand:** Indigo `#3B2BF5` is present, but the brown `#A06C3A` banner clashes harshly and `Outfit ExtraBold` is missing from KPI figures and card titles.

**What works (keep it):**
- Clean 2×2 KPI grid layout on Phone (`375 px`) with zero horizontal overflow (`p1-accueil-phone-fr.png`, `p8-accueil-phone-ar.png`).
- Authentic Moroccan Arabic month names (`دجنبر`, `غشت`, `شتنبر`, `أكتوبر`, `نونبر`) on the sales chart (`p8-accueil-desktop-ar.png`).

| Severity | Lens | Screenshot | Problem | Concrete proposed fix |
|---|---|---|---|---|
| **Major** | Visual hierarchy / Owner 30s goal | `p1-accueil-desktop-fr.png`, `p1-accueil-phone-fr.png` | `Trésorerie` shows only `Caisse (0,00 DH)` and ignores `Banque` (`7 788,00 DH` Virement today); no *"Encaissé aujourd'hui"* or *"À relancer"* action card. | Make the top row 3 semantic hero cards: **Encaissé aujourd'hui** (emerald green bank+cash), **Impayés / À relancer** (amber/red with tap-to-call list), and **Trésorerie totale** (Caisse + Banque). |
| **Major** | Visual hierarchy / Brand | `p1-accueil-desktop-fr.png`, `critique/01-accueil-hierarchy-desktop-fr.png` | Oversized indigo gradient card (`2 vérifications en attente`) in the sidebar steals focus on every screen and pushes `Chantiers`, `Contacts`, `Employés` out of sight. | Replace the giant sidebar box with a compact red pill count (`2`) directly on the `Vérification` nav row — keeping all modules visible. |
| **Major** | Low literacy / Colour roles | `p1-accueil-phone-fr.png`, `p8-accueil-phone-ar.png` | All 4 KPI icons share monochrome dark blue/purple; `Trésorerie` uses an abstract 4-square icon instead of banknotes/wallet. | Assign semantic colours + concrete icons: green banknote (`Encaissé`), amber clock-invoice (`On vous doit`), red bell (`En retard`), purple box (`Stock bas`). |
| **Major** | Accessibility / Brand | `p1-accueil-desktop-fr.png` | Trial banner uses muddy brown `#A06C3A` (`4.47:1` WCAG AA fail) with a `14×14 px` dismiss `×` button. | Restyle as a soft indigo-tint bar (`#EEF2FF` bg, `#1E1B4B` text — `14:1` contrast) with a `44×44 px` dismiss tap area. |
| **Minor** | Consistency / Space | `p1-accueil-desktop-fr.png`, `p8-accueil-desktop-ar.png` | `Clair / Sombre` pill eats 180 px of the global header on desktop and a full circular button on phone. Profile card's decorative purple gradient banner wastes vertical space. | Move theme toggle (`Clair / Sombre`) into the user avatar menu and replace the profile banner with a compact horizontal greeting strip. |
| **Minor** | Arabic RTL | `p8-accueil-desktop-ar.png` | Chart title says `(درهم)` while every KPI figure uses Latin `DH`. | Standardize currency display in Arabic mode as `د.م.` with `dir="ltr"` numeric isolation (e.g., `7 788,00 د.م.`). |

---

### 4. Ventes (Devis List & Form, Facture Form, Payments — `/a/ventes/*`, `/a/comptabilite/factures`, `/a/comptabilite/paiements`)

*(See annotated plate `critique/02-ventes-arabic-rtl-desktop.png`)*

- **First impression (5s):** Desktop Devis/Facture forms (`p3-devis-1-confirmed-desktop-fr.png`, `p4-invoice-atlas-desktop-fr.png`) immediately feel familiar to ex-Odoo office admins: clean white paper sheet, breadcrumb + smart button at top, status ribbon on right, totals bottom-right. On Phone (`375 px`), however, lists collapse into unreadable fragments (`p1-compta-factures-phone-fr.png`).
- **Visual hierarchy:** On confirmed/draft forms, *"Confirmer"*, *"Aperçu"*, and *"Annuler"* sit together nicely on desktop (`p3-invoice-detail-phone-fr.png` makes `Confirmer` filled indigo), EXCEPT in Arabic (`p2-ventes-confirmed-phone-ar.png`) where `تأكيد`, `معاينة`, and `إلغاء` became three identical white text-only buttons with zero colour hierarchy. On `Devis` list, `Mes devis` filter is active by default — hiding the whole company's quotes from the Owner.
- **Consistency:** **Two different number formats sit 20 pixels apart on the same sheet!** `Montant hors taxes : 6 500,00 DH` and `TVA : 1 288,00 DH` have spaces, while `Total : 7788,00 DH` drops the space (`p3-devis-1-confirmed-desktop-fr.png`, `p4-invoice-atlas-desktop-fr.png`). Client ICE renders as `– 001234567000089` without an `ICE :` label.
- **Low literacy:** On quote creation (`/new`), Save (`☁↑`) and Discard (`↺`) are tiny unlabeled icons while *"Nouveau"* glows in `#3B2BF5`. Negative quantity shows a generic error (*"Une erreur est survenue"*) with no red highlight on the offending cell.
- **Phone (`375 px`):** Severe table failure. On `Factures clients` (`p1-compta-factures-phone-fr.png`) and `Devis` (`p2-ventes-list-phone-ar.png`), the **Client column disappears completely**, rows show `/` + total + a sliced badge (`Brouill...` / `Bon de com...`). On Arabic quote creation (`p2-ventes-filled-phone-ar.png`), the selected customer clips to `étal SARL` with an overlapping dropdown arrow, and the Description cell shrinks to ~40 px.
- **Arabic RTL:** Multiple defects visible in `p8-ventes-devis-dv0001-desktop-ar.png`: VAT chips stay French and flip `%` (`% TVA 20`, `% TVA 14`), the grand total label wraps as `:(TTC)`, and chatter timestamps stay French (`22 novembre 2026`, `il y a 0 seconde`).
- **Accessibility:** Desktop `Paiements` clips the green `Comptabilisé` pill to `Comptabilis` (`p4-compta-paiements-desktop-fr.png`). Line-item form inputs have no borders until focused, hurting low-vision users.
- **Brand:** Strong Odoo-sheet feel for French desktop admins, but lacks `Outfit ExtraBold` on document numbers (`DV-2026-0001`) and totals.

**What works (keep it):**
- Clean Odoo-inspired white document sheet (`DV-2026-0001`), status ribbon (`Devis > Envoyé > Bon de commande`), and smart buttons (`Bons de commande 1`) that ex-Odoo office admins immediately recognize (`p3-devis-1-confirmed-desktop-fr.png`).
- Exact multi-rate Moroccan VAT math (20% + 14%) and clear green confirmation toast (`C'est fait` / `تم التنفيذ`).

| Severity | Lens | Screenshot | Problem | Concrete proposed fix |
|---|---|---|---|---|
| **Major** | Phone layout | `p1-compta-factures-phone-fr.png`, `p3-devis-list-phone-fr.png` | Mobile lists hide the **Client** column completely and slice status pills (`Brouill...`, `Bon de com...`) off the right edge. | Below `768 px`, switch lists from `<table>` to stacked cards: Line 1 = **Client name** (bold) + **Total DH** (right); Line 2 = Ref/Date + full non-clipped Status pill. |
| **Major** | Arabic RTL / Consistency | `p8-ventes-devis-dv0001-desktop-ar.png`, `critique/02-ventes-arabic-rtl-desktop.png` | VAT chips stay French and reverse `%` (`% TVA 20`), total wraps as `:(TTC)`, and chatter dates stay French. | Translate VAT chips (`ض.ق.م 20%`) with `dir="ltr"` around `20%`, remove `(TTC)` parenthetical or wrap with `<bdi>`, and format chatter timestamps with `Intl.RelativeTimeFormat('ar-MA')`. |
| **Major** | Low literacy / Button hierarchy | `p2-ventes-filled-phone-ar.png`, `p3-devis-new-desktop-fr.png` | `Confirmer` / `Aperçu` / `Annuler` lack colour/icon differentiation in Arabic; Save is an unlabeled tiny cloud icon; order-line Description shrinks to 40 px on mobile. | Make `Confirmer` / `تأكيد` filled green (`#16A34A`) + `✓` icon, `Aperçu` secondary + eye icon, move `Annuler` into `⋯` menu; stack line-item inputs vertically on `< 640 px`. |
| **Major** | Consistency / Number format | `p3-devis-1-confirmed-desktop-fr.png`, `p4-invoice-atlas-desktop-fr.png` | Grand total prints `7788,00 DH` (missing thousands space) right underneath `6 500,00 DH` and `1 288,00 DH`. Multi-rate invoices omit per-rate VAT breakdown. | Pipe every monetary value through one shared `formatMAD()` formatter (`7 788,00 DH`) and display one TVA summary row per active rate (`TVA 20 %`, `TVA 14 %`). |
| **Minor** | Desktop clipping | `p4-compta-paiements-desktop-fr.png` | Even at `1440 px`, the `Statut` column clips `Comptabilisé` to `Comptabilis`. | Set `min-width: 120px; white-space: nowrap` on the `Statut` column and give status pills `flex-shrink: 0`. |

---

### 5. Achats (Supplier, Commande, Réception, Facture Fournisseur — `/a/achats/*`, `/a/inventaire/receptions`, `/a/comptabilite/factures-fournisseurs`)

*(See annotated plate `critique/03-achats-inverted-actions-desktop-fr.png`)*

- **First impression (5s):** Opening `Nouvelle demande de prix` (`p5-po-new-desktop-fr.png`) or `Nouvelle facture fournisseur` (`p5-facture-filled-desktop-fr.png`), the eye goes straight to a glowing `#3B2BF5` **`Nouveau`** button — even though you are ALREADY creating a new document! Meanwhile, half the fields (`Référence fournisseur`, `Total TTC (imprimé)`, `TVA (imprimée)`) look like blank white margins because they have zero borders.
- **Visual hierarchy:** Completely inverted on `/new` forms: `Nouveau` is the loudest element on screen, while the actual Save (`☁↑`) and Discard (`↺`) actions are tiny 16 px black icons tucked beside the breadcrumb. On Phone (`p5-po-new-phone-fr.png`), the word **`Nouveau`** repeats three times vertically (`[Nouveau]` button -> `Nouveau` breadcrumb -> `Nouveau` H1)!
- **Consistency:** Supplier form (`/a/achats/fournisseurs/new`, `p5-fournisseur-new-readonly-bug-desktop-fr.png`) renders every field as uneditable plain text for the `Achats` role while still displaying `Nouveau` and firing `Ce champ est obligatoire` on save.
- **Low literacy:** Cloud-upload icon (`☁↑`) means "upload to cloud", not "Save" — confusing even for office staff, impenetrable for workshop staff. Empty states say *"Aucun enregistrement trouvé"* (database jargon) with no illustration or guiding button.
- **Phone (`375 px`):** Severe clipping on `p5-po-new-phone-fr.png` and `p5-facture-new-phone-fr.png`: status ribbon chops `Bon de comman...`, `Fournisseur` placeholder clips `Nom, ICE ou vi▼`, and the 9-column line table cuts off after `Reçu` (`F...`).
- **Arabic RTL:** Audited on `p8-achats-demandes-desktop-ar.png` and `p8-achats-fournisseurs-desktop-ar.png` — RTL layout and Arabic headers mirror cleanly, though the same empty-state jargon (`لم يتم العثور على أي سجل`) repeats.
- **Accessibility:** Borderless inputs fail WCAG 1.4.11 (Non-text Contrast — form field boundaries must have `>= 3:1` contrast against background!).
- **Brand:** Feels like an unfinished Odoo wireframe rather than a polished Mosaid purchasing workflow.

**What works (keep it):**
- Clean, familiar 3-stage purchasing ribbon (`Demande de prix > Envoyé > Bon de commande`) and 2-stage reception ribbon (`Brouillon > Fait`) (`p5-po-new-desktop-fr.png`, `p5-reception-new-desktop-fr.png`).
- Helpful Moroccan-specific placeholder in the Supplier field: *"Nom, ICE ou ville"*.

| Severity | Lens | Screenshot | Problem | Concrete proposed fix |
|---|---|---|---|---|
| **Blocker** | Consistency / UX | `p5-fournisseur-new-readonly-bug-desktop-fr.png` | `Nouveau` button opens a read-only Supplier form with disabled radios and zero inputs for the `Achats` role, then throws `Ce champ est obligatoire` on save. | Either enable supplier editing for `Achats` or hide `Nouveau` and show a clear lock banner (*"Demandez à l'admin d'ajouter un fournisseur"*). |
| **Major** | Visual hierarchy / Low literacy | `p5-po-new-desktop-fr.png`, `critique/03-achats-inverted-actions-desktop-fr.png` | Glowing `#3B2BF5` `Nouveau` CTA stays loud on `/new` forms while Save (`☁↑`) and Discard (`↺`) are tiny unlabeled icons. | Hide `Nouveau` while editing `/new`; show one filled `#3B2BF5` **`Enregistrer`** (with check/disk icon) + outlined **`Annuler`** button in the action bar. |
| **Major** | Accessibility / Visual | `p5-po-new-desktop-fr.png`, `p5-facture-filled-desktop-fr.png` | Unfocused inputs (`Référence fournisseur`, `Total TTC (imprimé)`, table cells) have zero borders, underlines, or placeholders (fails WCAG 1.4.11 non-text contrast). | Give every editable input a visible `1px solid #CBD5E1` border (or `1.5px` bottom rule) and subtle `#F8FAFC` fill on hover/edit mode. |
| **Major** | Phone layout | `p5-po-new-phone-fr.png`, `p5-facture-new-phone-fr.png` | Status ribbon clips `Bon de comman...`, `Nouveau` repeats 3 times vertically, and the 9-column product table clips after column 4. | On `< 640 px`, show only the active stage badge + step counter (`Étape 1/3 : Demande de prix`), drop duplicate `Nouveau` breadcrumb, and render line items as stacked editable cards. |

---

### 6. Stock / Inventaire (`/a/inventaire/apercu`, `/a/inventaire/stock`)

*(See annotated plate `critique/04-stock-low-literacy-phone-ar.png`)*

- **First impression (5s):** `Aperçu du stock` (`dc-stock-apercu-desktop-fr.png`, `p8-inventaire-apercu-desktop-ar.png`, `p2-inventaire-phone-ar.png`) shows 3 or 4 nearly empty white cards, each dominated by a glowing neon-indigo primary button saying **`0 à traiter`** (`0 قيد المعالجة`). There are ZERO stock quantities, ZERO low-stock warnings, and ZERO icons!
- **Visual hierarchy:** Every card screams with an identical `#3B2BF5` button even when the count is `0`. Meanwhile, the primary task a shop-floor worker actually needs — **"+ Entrée de stock"** (green) and **"- Sortie de stock"** (orange/red) — doesn't even exist on the overview!
- **Consistency:** `Aperçu` card titles are blue links (`#3B2BF5`, `16px/500`), while `Derniers mouvements de stock` below is black bold (`#0E0E14`, `18px/700`). Empty `Stock` page (`dc-stock-stock-desktop-fr.png`, `p2-inv-stock-phone-ar.png`) repeats bare database text *"Aucun enregistrement trouvé"* / *"لم يتم العثور على أي سجل"*.
- **Low literacy:** **Fails completely.** On `p2-inventaire-phone-ar.png`, a worker who barely reads sees 3 visually identical white rectangles (`التحويلات الداخلية`, `التسليمات`, `المرتجعات`), each with an identical purple rectangle (`0 قيد المعالجة`). No box-in arrow, no truck-out icon, no colour coding.
- **Phone (`375 px`):** All buttons on `p2-inventaire-phone-ar.png` pass 44 px height (`0/19` undersized!) and cards stack cleanly with zero horizontal scroll — good responsive baseline, wasted on poor visual signifiers.
- **Arabic RTL:** Card mirroring and Arabic terminology (`الاستلامات`, `التحويلات الداخلية`, `التسليمات`, `المرتجعات`, `سجل الحركات`) are clean and well-translated!
- **Accessibility:** Good text contrast on cards (`#0E0E14` and `#3B2BF5` on white), zero unlabeled icons, clear focus rings.
- **Brand:** Feels like a bare-bones Odoo Inventory clone stripped of its operational usefulness.

**What works (keep it):**
- Clean, idiomatic Arabic translations for warehouse concepts (`الاستلامات`, `التسليمات`, `المرتجعات`, `سجل الحركات`) and zero horizontal overflow on `375 px` phone (`p2-inventaire-phone-ar.png`, `p8-inventaire-apercu-desktop-ar.png`).
- Good touch target sizing (`>= 44 px`) on Stock overview cards.

| Severity | Lens | Screenshot | Problem | Concrete proposed fix |
|---|---|---|---|---|
| **Blocker** | Low literacy / Visual hierarchy | `p2-inventaire-phone-ar.png`, `dc-stock-apercu-desktop-fr.png`, `critique/04-stock-low-literacy-phone-ar.png` | Stock operation cards have zero icons and zero colour coding, making Stock In, Stock Out, Transfer, and Return visually indistinguishable for low-literacy workers. | Add large `40×40 px` colour-coded directional icons to each card: **Green ↓ box** (`Réceptions / دخول`), **Red ↑ truck** (`Livraisons / خروج`), **Blue ⇄ arrows** (`Transferts / تحويل`), **Amber ↩ box** (`Retours / إرجاع`). |
| **Major** | Visual hierarchy | `dc-stock-apercu-desktop-fr.png`, `p8-inventaire-apercu-desktop-ar.png` | Four simultaneous glowing `#3B2BF5` primary buttons all say `0 à traiter`, competing for attention when nothing is pending. | Style `0 à traiter` as a muted neutral pill (`#F1F5F9` bg, `#475569` text) and reserve filled `#3B2BF5` ONLY when count `> 0`, plus add a clear `+ Mouvement` / `+ حركة مخزون` CTA. |
| **Minor** | Empty states | `dc-stock-stock-desktop-fr.png`, `p2-inv-stock-phone-ar.png` | `/a/inventaire/stock` shows sterile text *"Aucun enregistrement trouvé"* with no guidance on how stock gets populated. | Replace with a friendly box illustration + *"Votre stock est vide. Enregistrez une réception ou créez un produit pour commencer."* + 1 action button. |

---

### 7. Marchés Publics (Tender List, Avis publiés, Notice Detail, Follow, Bid — `/a/marches/*`)

*(See annotated plate `critique/05-marches-notice-grid-desktop-fr.png`)*

- **First impression (5s):** Two completely different worlds! `Avis publiés` (`dc-marches-avis-light-desktop-fr.png`) is **impressive** — 6,155 live Moroccan public tenders rendered as sharp, scannable cards with red `J-1` urgency pills, bold DH estimates, and clear `Caution / Dépôt / Lieu` rows. By contrast, `Appels d'offres` (`dc-marches-list-desktop-fr.png`) opens with a giant full-width indigo hero banner that exists nowhere else in Mosaid, and opening a tender notice (`dc-marches-notice-open-desktop-fr.png`) reveals a **catastrophically broken 8-column text grid**.
- **Visual hierarchy:** On `Notice detail`, the primary action **`Suivre cet appel d'offres`** is properly highlighted in filled `#3B2BF5` next to two white secondary actions (`Ouvrir sur le portail`, `Importer un extrait de PV`) — great button hierarchy! On `Appels d'offres`, however, the huge purple header banner + empty state + 4 empty Kanban columns with `0` counters create heavy visual clutter.
- **Consistency:**
  - Secondary nav bar packs **11 tabs** in one row, clipping `Configuration` to `C` at `1440 px` (`dc-marches-list-desktop-fr.png`).
  - `Coûts IA` (`/a/marches/couts-ia`, `dc-marches-couts-ia-desktop-fr.png`) displays **`24,00 USD` / `0,00 USD`** inside a Moroccan `DH` ERP!
  - `Ventes` role users (who typically prepare bids) cannot see `Marchés publics` at all — only `owner`/`admin` see it!
- **Low literacy:** `Avis publiés` filter bar (`Estimation min (DH)`, `Estimation max (DH)`, `Caution max (DH)`) uses invisible borderless ghost inputs (`dc-marches-avis-light-desktop-fr.png`). `Nouvel appel d'offres` modal (`dc-marches-appels-offres_new=1-desktop-fr.png`) also renders all unfocused fields as blank empty space.
- **Phone (`375 px`):** `Avis publiés` cards (`dc-marches-avis-phone-fr.png`) look great and stack cleanly! However, opening a Notice (`dc-marches-notice-open-phone-fr.png`) breaks the giant `251/P1/2026/SRMFM` title **outside the card border and off the right edge of the phone screen**.
- **Arabic RTL:** `dc-marches-list-desktop-ar.png` mirrors nicely (`الصفقات العمومية`, `مرصود`, `قيد الدراسة`, `قيد التحضير`, `مودع`), with crisp Arabic stage names and all 11 subnav items fitting slightly better in Arabic.
- **Accessibility:** Notice detail cards have good contrast, though the `J-1` pale-pink badge should stay above `4.5:1`. On `Avis publiés`, tapping `Appel d'offres ouvert` at the top of a card does nothing — only the reference text opens the notice, making the card's hit target misleading.
- **Brand:** `Avis publiés` and `Recommandés` (`dc-marches-recommandes-desktop-fr.png`) feel genuinely Moroccan and uniquely Mosaid (tailored to `marchespublics.gov.ma`, `Caution`, `Qualification`, `Décomptes`) — the strongest brand differentiator in the entire app, held back by grid and nav polish bugs.

**What works (keep it):**
- `Avis publiés` tender cards (`dc-marches-avis-light-desktop-fr.png`, `dc-marches-avis-phone-fr.png`): crisp `J-1` urgency badge, bold MAD estimation, structured `Caution / Qualification / Dépôt / Lieu` metadata.
- `Recommandés` 4-step search profile onboarding card (`dc-marches-recommandes-desktop-fr.png`) — plain French, realistic time estimate (*"environ cinq minutes"*), numbered indigo circles, single clear primary CTA (*"Régler mon profil"*).
- Clear 1-primary + 2-secondary button hierarchy on Notice detail (`Suivre cet appel d'offres`).

| Severity | Lens | Screenshot | Problem | Concrete proposed fix |
|---|---|---|---|---|
| **Blocker** | Desktop layout / Readability | `dc-marches-notice-open-desktop-fr.png`, `critique/05-marches-notice-grid-desktop-fr.png` | Tender Notice metadata uses an 8-column grid that breaks words mid-letter (`Fourniture / s`, `23/11/202 / 6`, `Acquisitio / n`, `REGIONA / LE`), making notices unreadable on `1440 px`. | Switch Notice metadata to a responsive 2-column key-value grid (`grid-template-columns: repeat(2, minmax(0, 1fr))` on desktop, 1 column on phone) with `word-break: normal; overflow-wrap: break-word`. |
| **Major** | Phone layout | `dc-marches-notice-open-phone-fr.png` | Reference heading `251/P1/2026/SRMFM` overflows outside the white card and clips off the right viewport edge on `375 px`. | Scale detail H1 down on mobile (`clamp(1.125rem, 5vw, 1.75rem)`) with `overflow-wrap: anywhere` inside the card container. |
| **Major** | Desktop navigation | `dc-marches-list-desktop-fr.png`, `dc-marches-avis-light-desktop-fr.png` | 11 subnav items overflow the `1440 px` bar, cutting `Configuration` down to `C`. | Group secondary links into 5 top-level tabs (`Appels d'offres`, `Avis & Recommandés`, `Suivi (Marchés / Cautions / Décomptes / Paiements)`, `Échéances & Pièces`, `Configuration`). |
| **Major** | Usability / Click target | `dc-marches-avis-light-desktop-fr.png`, `dc-marches-avis-phone-fr.png` | Filter inputs (`Estimation min/max`, `Caution max`) are invisible borderless text, and clicking the card body doesn't open the notice (only the reference text is clickable). | Make the entire tender card a clickable `<a href>` with subtle hover border `#3B2BF5`, and style the 3 numeric filters as bordered compact inputs with `DH` suffix. |
| **Minor** | Consistency / Localization | `dc-marches-couts-ia-desktop-fr.png` | `Coûts IA` displays `24,00 USD` / `0,00 USD` in a Moroccan MAD app. | Show AI budget in `DH` (or document credits like `0 / 300 documents IA`) to match `Paramètres > Formule Pro`. |

---

### 8. Comptabilité Dashboard (`/a/comptabilite/tableau-de-bord` + Tax/Aged Reports)

- **First impression (5s):** `p4-compta-dashboard-desktop-fr.png` feels starkly empty: 4 large white rectangles with lots of blank bottom space, tiny `14px` amounts floating far away on the right, and a completely **blank `Banque` box** even after a `7 788,00 DH` bank transfer was recorded today.
- **Visual hierarchy:** Weakest dashboard in the app. There are no large KPI totals, no visual distinction between *"2 Factures à valider (11 256,00 DH)"* and *"0 Facture en retard (0,00 DH)"*, and no primary action buttons (`+ Nouvelle facture`, `Exporter`).
- **Consistency:** Top two cards (`Factures clients`, `Factures fournisseurs`) have a `3px` purple left accent bar; bottom two cards (`Banque`, `Espèces`) have none. On Phone (`p1-compta-dashboard-phone-fr.png`), `Factures fournisseurs` has a blue *"Créer manuellement"* link that squeezes the 3 metric links into broken two-line wraps, while `Factures clients` has no action button at all.
- **Low literacy:** Accounting jargon (*"Rapprocher"*, *"Balance âgée"*, *"Notes de crédit"*, *"Portefeuille"*, *"Remises en banque"*) appears in text-only dropdowns with zero icons or plain-language subtitles.
- **Phone (`375 px`):** **11 of 21** interactive elements on `p1-compta-dashboard-phone-fr.png` fail the `44 px` touch target rule (every blue link is `21–24 px` tall!). On Tablet (`768 px`), `Configuration` collides with the verification badge (`✓ 2`).
- **Arabic RTL:** `p8-compta-dashboard-desktop-ar.png` mirrors nicely, though `Balance clients` (`p8-compta-rep-balance-clients-desktop-ar.png`) clips the leftmost column (`7 788,00 DH`) mid-character even at `1440 px`, and `8/19` phone links are `< 44 px` tall.
- **Accessibility:** Blue `#3B2BF5` links on white have strong contrast (`~6.2:1`), and focus rings work well. Touch target height (`21 px`) is a major mobile accessibility failure.
- **Brand:** Pure generic Odoo Accounting dashboard without Mosaid's warmth, KPI clarity, or `Outfit ExtraBold` numbers.

**What works (keep it):**
- Built-in Moroccan **Loi 69-21** (`Factures hors délai` 60/120 jours) and standard Moroccan VAT rates (`20/14/10/7/0 %`) are immediately recognizable to Moroccan accountants.
- Clean 2×2 card grid rhythm on desktop (`p4-compta-dashboard-desktop-fr.png`).

| Severity | Lens | Screenshot | Problem | Concrete proposed fix |
|---|---|---|---|---|
| **Major** | Visual hierarchy / Data trust | `p4-compta-dashboard-desktop-fr.png`, `p1-compta-dashboard-phone-fr.png` | `Banque` card is completely blank despite a `7 788,00 DH` Virement payment; zero hero figures; huge wasted white space inside all 4 cards. | Display a `28px Outfit ExtraBold` balance hero on `Banque` and `Espèces`, show `À encaisser` / `À payer` hero totals on invoice cards, and add consistent `3px` semantic left borders (indigo Sales, amber Purchases, emerald Bank, teal Cash). |
| **Major** | Phone touch targets & layout | `p1-compta-dashboard-phone-fr.png`, `p8-compta-dashboard-phone-ar.png` | 11/21 interactive links are `21–24 px` tall (`< 44 px`); *"Créer manuellement"* crushes metrics into awkward wraps on `Factures fournisseurs`. | Turn each metric row into a full-width `44 px`-tall tappable row (`justify-content: space-between`) and place card action buttons (`+ Nouvelle facture`) in a clean card footer. |
| **Major** | Desktop table clipping | `p4-compta-balance-clients-desktop-fr.png`, `p8-compta-rep-balance-clients-desktop-ar.png` | `Balance âgée des clients` slices off `Paiements non lettrés` (`7 788,00 DH` -> `7 `) and `Avoirs` at `1440 px` in both FR and AR. | Wrap wide financial tables in a scrollable container with sticky first column (Client), compact column headers (`Non lettrés`), and add a bold `Total` footer row + `Exporter CSV/Excel` button. |
| **Minor** | Low literacy / Wording | `p4-compta-rapprocher-desktop-fr.png` | Menu label *"Rapprocher"* is opaque accounting jargon with no icon. | Replace with a `✓`-bank icon + *"Vérifier la banque"* (with subtitle *"Rapprochement bancaire"* for accountants). |

---

### 9. Paramètres (General, Users, Roles, Mosaid IA — `/a/parametres/*`)

- **First impression (5s):** `Paramètres généraux` (`p3-parametres-general-desktop-fr.png`) is clean and structured with readable plain-French explanations (*"Pas d'invitation par e-mail..."*). However, clicking **`Assistants IA`** (`dc-parametres-connexions-ia-desktop-fr.png`) lands on a bleak empty rectangle (*"Aucun enregistrement trouvé"*) with zero explanation of what Mosaid IA does or how to connect it!
- **Visual hierarchy:** Clean section headers on `Paramètres généraux`, but `Rôles` detail (`dc-parametres-role-detail-light-desktop-fr.png`) floods the screen with a dense 3-column wall of checkboxes + raw developer permission codes (`sales.view`, `purchases.draft`, `supplier_payments.record`).
- **Consistency:**
  - All 3 inner left tabs (`Paramètres généraux`, `Ventes`, `Comptabilité`) reuse the **exact same 4-square grid icon** (`p3-parametres-general-desktop-fr.png`).
  - `Rôles` list (`dc-parametres-roles-desktop-fr.png`) mixes lowercase English developer keys (`admin`, `checker`, `driver`, `owner`, `rep`, `worker`) with capitalized French labels (`Achats`, `Chef de chantier`, `Finance`, `Magasin`, `Production`, `RH`, `Ventes`).
- **Low literacy:** Non-admin staff (`Ventes` worker) clicking `Paramètres` land directly on an empty `Mes connexions IA` screen (`p2-parametres-fr-phone.png`) — `Ma langue` is completely missing from their `Paramètres` and hidden inside the `Y` avatar popover!
- **Phone (`375 px`):** On `Utilisateurs` (`dc-parametres-utilisateurs-phone-fr.png`), the `Rôle` and `Téléphone` columns vanish while `Identifiants` clips off the right edge (`Identifi` / `● Ac`). On `Utilisateurs` and `Rôles`, `11/31` and `16/33` elements fail the `44 px` touch target rule due to `14×14 px` checkboxes.
- **Arabic RTL:** **Major bidi bug** on *(screenshot omitted — contained masked test-seat phone digits)*: masked phone numbers reverse visually to `XXXX •• •• ••` (last digits on the left instead of `•• •• •• XXXX`), role names stay English/French (`admin`, `owner`, `Achats`, `Finance`, `Ventes`), and `Paramètres généraux` spells Mosaid as `موصيد` while other screens say `مساعد` or `Mosaid`.
- **Accessibility:** On `Rôles` detail (`dc-parametres-role-detail-light-desktop-fr.png` & dark mode), disabled `Enregistrer les droits` uses low-contrast lavender (`~2.8:1` on light, barely visible on dark).
- **Brand:** `Paramètres généraux` has nice, human Mosaid copy (*"La langue dans laquelle l'application vous parle"*), but `Assistants IA` and `Rôles` expose unfinished developer scaffolding.

**What works (keep it):**
- Warm, plain-spoken microcopy in `Paramètres généraux` explaining QR/link onboarding and `Ma langue` (`p3-parametres-general-desktop-fr.png`).
- Clear `8 / 12 connexions utilisées` and `0 / 300 documents IA lus ce mois-ci` usage counters.

| Severity | Lens | Screenshot | Problem | Concrete proposed fix |
|---|---|---|---|---|
| **Major** | Empty state / Missing onboarding | `dc-parametres-connexions-ia-desktop-fr.png`, `dc-parametres-connexions-ia-phone-fr.png` | All 3 `Assistants IA` screens (`Mes connexions IA`, `Connexions IA`, `Journal IA`) show only *"Aucun enregistrement trouvé"* with no explanation or CTA. | Add a branded Mosaid IA empty state: sparkle icon + 2-line plain explanation of what Mosaid IA reads (factures, devis, marchés) + a primary `Connecter un assistant` CTA (or status badge if managed by Mosaid). |
| **Major** | Arabic RTL / Bidi | *(screenshot omitted — contained masked test-seat phone digits)* | Masked phone numbers flip backwards in RTL (`XXXX •• •• ••`) and all role names remain untranslated (`admin`, `owner`, `Ventes`, `Achats`). | Wrap phone cells in `<span dir="ltr">` so masked numbers always read `•• •• •• XXXX`, and localize every role display name (`مدير`, `مالك`, `المبيعات`, `المشتريات`, `المالية`). |
| **Major** | Consistency / Low literacy | `dc-parametres-roles-desktop-fr.png`, `dc-parametres-role-detail-light-desktop-fr.png` | Role names mix English slugs (`checker`, `driver`, `rep`, `worker`) with French titles, and role permissions expose raw code keys (`sales.manage`, `vat.view`). | Use human display names everywhere (`Contrôleur`, `Chauffeur`, `Commercial`, `Ouvrier`) and hide technical `code.keys` behind a tooltip or remove them from the UI. |
| **Minor** | Phone layout / Touch targets | `dc-parametres-utilisateurs-phone-fr.png` | `Utilisateurs` table hides `Rôle` and clips `Identifiants` (`● Ac`) on `375 px`; checkboxes are `14×14 px`. | Render users on mobile as avatar cards (Name + Role chip + Status dot) and expand checkbox tap containers to `44×44 px`. |
| **Polish** | Consistency / Icons | `p3-parametres-general-desktop-fr.png` | `Paramètres généraux`, `Ventes`, and `Comptabilité` sidebar tabs all share the same generic 4-squares icon. | Reuse each module's own sidebar icon (sliders for Général, price tag for Ventes, calculator for Comptabilité). |

---

### 10. CRM Kanban & Opportunity Detail (`/a/crm/pipeline`)

- **First impression (5s):** The Kanban board (`p6-crm-pipeline-populated-desktop-fr.png`, `p8-crm-pipeline-all-desktop-ar.png`) is clean and recognizable to ex-Odoo users. On the Opportunity detail page (`p6-crm-save-btn-overlap-bug-desktop-fr.png`), however, the eye immediately catches **two visual collisions**: the title chops off mid-letter (`Casal`) and the `Devis 0` smart button overlaps directly onto the gear/Save icon!
- **Visual hierarchy:** On Opportunity detail, **TWO bright filled `#3B2BF5` primary buttons sit side-by-side** (`Créer le client` + `Gagné`) next to `Perdu` — breaking the one-primary-CTA rule and painting "Won" indigo instead of emerald green.
- **Consistency:** `Revenu attendu` displays `450000,00` (no thousands space) while the chatter right below displays `450 000,00 DH` with untranslated `(expected_revenue)`. On Kanban cards, the `450 000,00 DH` amount is crisp and spaced.
- **Low literacy:** Stage headers lack colour strips; Kanban column `+` and `⚙` controls are tiny `28×28 px` grey icons; `Clôture prévue` has no date picker icon or `jj/mm/aaaa` placeholder until after you fail validation.
- **Phone (`375 px`):** `p6-crm-pipeline-phone-fr.png` shows the first column cleanly with a peek of `Qu...` to hint horizontal swipe (nice!). However, `11/27` touch targets are `< 44 px` (`+` and `⚙` are `28×28 px`), and on Opportunity detail (`p6-crm-opp-detail-phone-fr.png`), `Nouveau` overflows its border, `Gagné` clips off-screen, and phone numbers lose their last digit!
- **Arabic RTL:** `p8-crm-pipeline-all-desktop-ar.png` mirrors the Kanban flow right-to-left cleanly, but all 4 default stage titles remain untranslated French (`Nouveau`, `Qualifié`, `Proposition`, `Gagné`) and the 4th column clips off the left edge at `1440 px`.
- **Accessibility:** Crisp focus ring on `Notes internes` (`p6-crm-save-btn-overlap-bug-desktop-fr.png`), zero unlabeled icons, but `28×28 px` Kanban action buttons fail mobile touch target guidelines.
- **Brand:** Familiar Odoo CRM feel, degraded by overlapping header buttons and inconsistent formatting.

**What works (keep it):**
- Scannable Kanban cards (`p6-crm-pipeline-phone-fr.png`) with bold title, bold MAD amount (`450 000,00 DH`), client subtitle, and owner avatar chip — plus natural horizontal peek on mobile.

| Severity | Lens | Screenshot | Problem | Concrete proposed fix |
|---|---|---|---|---|
| **Major** | Visual / Bug | `p6-crm-save-btn-overlap-bug-desktop-fr.png`, `p6-crm-opp-detail-tablet-fr.png` | Long opportunity titles push the Save/gear icon underneath the `Devis 0` smart button (unclickable on `1440 px`, overlapping title on `768 px`), and the H1 input chops off `Casablanca` to `Casal`. | Use `flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis` on the breadcrumb, put smart buttons in a non-overlapping right flex group, and make the H1 title an auto-growing multi-line `<textarea>`. |
| **Major** | Button hierarchy / Colour | `p6-crm-save-btn-overlap-bug-desktop-fr.png` | Two filled `#3B2BF5` primary buttons (`Créer le client` and `Gagné`) compete side by side. | Make `Gagné` filled emerald green (`#16A34A`) with a trophy/check icon, `Créer le client` secondary outlined, and `Perdu` muted ghost/danger text. |
| **Major** | Arabic RTL / Translation | `p8-crm-pipeline-all-desktop-ar.png` | All 4 seeded Kanban stages remain French (`Nouveau`, `Qualifié`, `Proposition`, `Gagné`) in Arabic mode, and the 4th column clips at `1440 px`. | Translate default CRM stages (`جديد`, `مؤهل`, `عرض`, `فائز`) and reduce column `min-width` from `300 px` to `260 px` so 4 stages fit cleanly at `1440 px`. |
| **Minor** | Phone touch targets | `p6-crm-pipeline-phone-fr.png` | Kanban `+` and `⚙` column controls are `28×28 px` (`< 44 px`). | Enlarge `+` and `⚙` hit areas to `44×44 px` and add a native `<input type="date">` picker on `Clôture prévue`. |

---

### 11. Documents (`/a/documents/documents`)

- **First impression (5s):** Visual whiplash! On Desktop (`p6-documents-desktop-fr.png`, `p8-documents-desktop-ar.png`), the left two-thirds are bright lilac-white Mosaid, and the right third is a **heavy dark-charcoal `#333333` slab** that feels bolted on from a completely different app. On Phone (`p6-documents-phone-fr.png`), the entire folder sidebar stacks on top and pushes the uploaded PDF completely off-screen below `812 px`!
- **Visual hierarchy:** On `Tous`, the filled lavender `Charger` button looks clickable-yet-disabled with poor contrast, while *"Choisissez un espace de travail à gauche..."* sits far away in small grey text.
- **Consistency:** Only screen in the entire app with a permanent dark-grey inspector panel in Light Mode.
- **Low literacy:** File icon on uploaded PDF (`p8-documents-desktop-ar.png`) is a nice bold red PDF icon — easy to recognize! Folder list has zero folder icons (except one tiny blue icon on the section header and a trash icon on `Corbeille`).
- **Phone (`375 px`):** **13 of 32** interactive elements fail `44 px` height — every workspace folder (`Tous`, `Société`, `Ventes`, `Achats`, `Marchés publics`) is only **`22 px`** tall! And you must scroll past 420 px of filters before seeing a single file.
- **Arabic RTL:** `p8-documents-desktop-ar.png` leaves all 7 seeded folders untranslated in French (`Société`, `Ventes`, `Achats`, `RH`, `Projets`, `Marchés publics`, `Boîte de réception`), mixes French storage units (`303 o من أصل 1 Go`, flipped as `o 303` in the dark panel), and cuts the start of the filename (`..._2026_Lycee_Al_Qods.pdf`).
- **Accessibility:** Muted grey *"Aucun document sélectionné"* (`#9CA3AF`?) on dark charcoal `#333333` feels muddy and low-energy; `22 px` folder buttons fail touch accessibility.
- **Brand:** The dark charcoal inspector breaks Mosaid's light `#F4F4F9` / `#FFFFFF` / `#3B2BF5` design language completely.

**What works (keep it):**
- Clear red PDF thumbnail icon and storage progress bar (`303 o sur 1 Go`) (`p8-documents-desktop-ar.png`).
- Dedicated `Marchés publics` folder and Moroccan company-document types (`Attestation fiscale`, `CNSS`, `RC`).

| Severity | Lens | Screenshot | Problem | Concrete proposed fix |
|---|---|---|---|---|
| **Major** | Phone layout & Touch targets | `p6-documents-phone-fr.png` | Folder tree + filters stack full-height above files (pushing all documents below the `812 px` fold), and every folder row is only `22 px` tall (`< 44 px`). | On `< 768 px`, replace the stacked folder list with a horizontal scrollable chip strip (`44 px` tall pills: `Tous`, `Société`, `Ventes`, `Marchés publics`...) so files appear immediately above the fold. |
| **Major** | Arabic RTL / Translation | `p8-documents-desktop-ar.png` | All 7 default folders stay French (`Société`, `Ventes`, `Marchés publics`...) and byte size reverses to `o 303`. | Translate seeded workspaces (`الشركة`, `المبيعات`, `المشتريات`, `الموارد البشرية`, `المشاريع`, `الصفقات العمومية`, `صندوق الوارد`), localize size units (`بايت / ميغا / جيغا`), and wrap sizes in `dir="ltr"`. |
| **Major** | Brand / Consistency | `p6-documents-desktop-fr.png`, `p8-documents-desktop-ar.png` | Permanent dark `#333333` inspector slab clashes harshly with Light Mode and wastes 280 px when no file is selected. | Restyle the inspector as a crisp light `#FFFFFF` card with a `1px solid #E5E7EB` divider (matching every other screen) and hide/collapse it until a file is selected. |
| **Minor** | UX / Contrast | `p6-documents-desktop-fr.png` | Disabled `Charger` button on `Tous` uses low-contrast lavender without explaining why on hover/click. | Allow clicking `Charger` from `Tous` and include a `"Dossier"` dropdown inside the upload dialog instead of disabling the primary CTA. |

---

### 12. Mobile Navigation & Menu (`375×812` — Global Header, Submenu, App Switcher)

*(See annotated plate `critique/06-mobile-nav-and-tables-phone-fr.png`)*

- **First impression (5s):** Top of every mobile screen has **three stacked chrome bars** (`Essai gratuit` brown banner + Top icon bar + Secondary `Applications / ≡ / ✓` bar) consuming **155 px (nearly 20% of an 812 px phone screen)** before the page title even begins!
- **Visual hierarchy:** The top bar gives prime `44 px` circular buttons to **Dark Mode (moon)** and **Activities (clock)** while hiding core app switching behind a tiny `m Applications` text link and putting the module menu `≡` at the top edge.
- **Consistency:** Tapping `Applications` navigates to a full-page grid of 10–16 **identical dark-purple square tiles** (`p1-apps-phone-fr.png`, `p2-apps-phone-ar.png`), whereas tapping `≡` opens a floating un-scrimmed text dropdown (`dc-mobile-submenu-compta-phone-fr.png`, `p2-ventes-menu-phone-ar.png`). Two completely unrelated navigation paradigms!
- **Low literacy:** Zero icons in the `≡` submenu, and all tiles on `/apps` share the exact same purple square colour — forcing low-literacy workers to read every word.
- **Phone (`375 px`):**
  - **Zero thumb-zone navigation!** Every single nav control sits in the top 155 px (the hardest region to reach one-handed on a workshop floor).
  - The floating `≡` submenu has no dark backdrop scrim, bleeds over background cards, and slices off bottom items (`المنتجات` cut in half in `p2-ventes-menu-phone-ar.png`; 4 Comptabilité sections hidden off-bottom in `dc-mobile-submenu-compta-phone-fr.png`).
  - The `Alertes des comptes` bell popover clips off the left edge (`x = 0`) slicing every bell icon in half (`p1-notifications-phone-fr.png`).
  - On Tablet (`768 px`), `/apps` clips the entire 4th column by `66 px` (`p7-apps-tablet-fr.png`).
- **Arabic RTL:** Submenu opens cleanly on the left under `≡` (`p2-inventaire-menu-phone-ar.png`) and mirrors `<` to `>`, but suffers the exact same cut-off bottom item and lack of icons.
- **Accessibility:** Top circular buttons and `≡` are properly sized (`44×44 px`) and ARIA-labeled (`Menus de l'application`), which is good! However, the floating verification checkmark `✓` with a red badge (`4`) sits unanchored in the sub-bar with tiny visual bounds (`14×14 px` inner icon).
- **Brand:** The 5 circular neumorphic-shadow white buttons in the top bar feel bulky and crowded compared to the crisp flat Odoo-inspired content below.

**What works (keep it):**
- Top bar action circles (`Search`, `Activities`, `Bell`, `Avatar`) and `≡` all meet the `44×44 px` touch target size and carry proper French/Arabic `aria-label` attributes.
- Clean 2-column grid spacing on `/apps` Phone (`p1-apps-phone-fr.png`, `p2-apps-phone-ar.png`) — just needs distinct module colours!

| Severity | Lens | Screenshot | Problem | Concrete proposed fix |
|---|---|---|---|---|
| **Blocker** | Phone thumb reach / IA | `critique/06-mobile-nav-and-tables-phone-fr.png`, `p1-apps-phone-fr.png` | Zero bottom navigation on mobile; switching between daily modules (`Accueil`, `Ventes`, `Stock`, `Compta`) requires two top-of-screen taps via `/apps`. | Add a fixed `56 px` bottom tab bar on `< 768 px` with 4 role-relevant tabs (e.g., Owner: `Accueil`, `Ventes`, `Compta`, `Vérif`; Worker: `Accueil`, `Stock`, `Ventes`, `Plus`) + a `Plus / التطبيقات` tab for all other apps. |
| **Major** | Mobile submenu UX | `dc-mobile-submenu-compta-phone-fr.png`, `p2-ventes-menu-phone-ar.png` | Tapping `≡` opens a floating un-scrimmed text dropdown that slices off bottom items (`المنتجات`) with no icons and no scroll cue. | Replace the floating popover with a full-height slide-over sheet (`80%` width) with a `40%` dark scrim, `44 px`-tall rows, module icons, and a visible close `×` button. |
| **Major** | Phone popover bug | `p1-notifications-phone-fr.png` | Notifications bell popover clips off the left edge (`x = 0`), slicing icons in half. | On `< 640 px`, anchor all header popovers (`Notifications`, `Activités`, `Avatar`) to `left: 12px; right: 12px; width: auto` (or full-width bottom sheet). |
| **Major** | Low literacy / Brand | `p1-apps-phone-fr.png`, `p2-apps-phone-ar.png`, `p7-apps-tablet-fr.png` | Every `/apps` tile uses the same dark-purple square gradient; on Tablet `768 px`, the 4th column clips off-screen by `66 px`. | Assign a distinct semantic palette to each module icon tile (see Cross-Cutting Rule #3) and use `grid-template-columns: repeat(auto-fill, minmax(150px, 1fr))` so Tablet never clips. |
| **Minor** | Phone chrome bloat | `p1-compta-factures-phone-fr.png`, `p2-inventaire-phone-ar.png` | Dark Mode moon occupies a prime top-bar slot; 3 stacked header bars eat `155 px` of vertical space. | Move Dark Mode into the Avatar menu, collapse the secondary bar once a bottom tab bar exists, and keep mobile top chrome to a single `56 px` bar (`Title` + `Search` + `Bell` + `Avatar`). |

---

## Cross-Cutting Patterns & Developer Design Rules

These 9 patterns repeat across almost every screen. Applying these short, concrete rules globally will fix **~75% of all visual, UX, mobile, and RTL defects at once**.

### 1. Button Hierarchy Rule
- **Pattern seen:** Two filled `#3B2BF5` primary buttons side-by-side (`Créer le client` + `Gagné` in CRM), 4 glowing `#3B2BF5` `0 à traiter` buttons in Stock, glowing `Nouveau` still visible on `/new` forms while Save is a tiny unlabeled `☁↑` icon.
- **Developer rule:**
  - **Max ONE filled primary button per viewport.**
  - On `/new` or dirty forms: hide `Nouveau`; show **one** filled `#3B2BF5` **`Enregistrer`** / **`حفظ`** button (`✓` icon) + one secondary outlined **`Annuler`** / **`إلغاء`** button. Never use an icon-only cloud button for Save.
  - **Button tiers:**
    - `Primary` (1 per view): `#3B2BF5` fill, `#FFFFFF` text (or `#16A34A` green for confirm/pay/win). Remove heavy glowing `box-shadow` — use subtle `0 1px 2px rgba(14,14,20,0.08)`.
    - `Secondary`: `#FFFFFF` fill, `1px solid #D1D5DB` border, `#0E0E14` text.
    - `Danger / Destructive` (`Supprimer`, `Annuler`, `Perdu`): always tucked inside the `⋯` overflow menu or rendered as a red ghost button (`#DC2626` text), never styled identically to Confirm.
    - `Disabled`: `#E5E7EB` fill, `#6B7280` text (`4.8:1` WCAG AA — never white text on pale lavender!).

### 2. Form Inputs & Spacing Scale Rule
- **Pattern seen:** Unfocused inputs (`Référence fournisseur`, `Société`, `Marchés` filters & modal, `Relevé client`) have zero borders, zero underlines, and zero placeholders — looking like blank space. `Marchés` notice packs 8 columns into 1 row.
- **Developer rule:**
  - **Visible inputs always:** Every editable `<input>`, `<select>`, and `<textarea>` must have `border: 1px solid #CBD5E1; border-radius: 8px; min-height: 40px` (desktop) / `44px` (mobile) and `background: #FFFFFF`, with a `>= 3:1` border contrast (WCAG 1.4.11). Read-only views render plain text without fake Save buttons.
  - **Spacing scale:** Stick strictly to multiples of `4 px`: `8 px` (tight gap), `12 px` (form field gap), `16 px` (mobile card padding & page gutter), `24 px` (desktop card padding & section gap).
  - **Detail grids:** Max **2 columns** of label+value pairs on Desktop (`>= 1024 px`), **1 column** on `< 1024 px`. Never use `word-break: break-all` on prose or dates.

### 3. Semantic Colour Roles & WCAG Contrast Rule
- **Pattern seen:** Every app tile and Accueil KPI uses monochrome indigo/navy; trial banner uses clashing brown `#A06C3A` (`4.47:1` fail); Documents uses a random dark `#333333` panel in Light Mode.
- **Developer rule:**
  - **Brand & neutral surfaces:** Canvas `#F4F4F9`, Card `#FFFFFF`, Border `#E2E4EE`, Ink `#0E0E14`, Muted text `#52556A` (`7.1:1` on white — never lighter than `#64748B`).
  - **Semantic accents (use consistently across KPIs, status pills, Stock cards, and buttons):**
    - **Indigo `#3B2BF5`:** Primary navigation, active state, primary CTA, focus ring (`3px solid #3B2BF5`).
    - **Emerald `#15803D` (pill bg `#DCFCE7`):** Money in, Paid (`Comptabilisé`), Stock In (`Réceptions`), Won (`Gagné`), Completed (`Terminée`).
    - **Amber `#B45309` (pill bg `#FEF3C7`):** Draft (`Brouillon`), Pending (`À faire` / `À valider`), Returns (`Retours`).
    - **Red `#B91C1C` (pill bg `#FEE2E2`):** Overdue (`En retard`, `J-1`), Stock Out / Low Stock, Validation errors, Destructive actions.
  - **Distinct `/apps` module tile colours** (soft tinted square + matching icon, or distinct saturated badge) so low-literacy workers recognize apps without reading: `Accueil` Indigo, `Ventes` Orange, `Comptabilité` Emerald, `Achats` Teal, `Inventaire/Stock` Amber-Brown, `CRM` Violet, `Documents` Sky Blue, `Marchés publics` Royal Navy, `Paramètres` Slate.
  - **Contrast gate:** Every normal text pair must pass **`>= 4.5:1`** (WCAG AA) in both Light and Dark themes. Retire `#A06C3A` trial brown and `#333333` light-mode inspector.

### 4. Typography & Brand Identity Rule
- **Pattern seen:** Brand spec calls for **Outfit ExtraBold** for titles, but `Outfit` is not even loaded — the whole app renders in `Archivo` (`400–700`) and `IBM Plex Sans Arabic` (`400–600`, missing bold `700`).
- **Developer rule:**
  - Load **`Outfit` weight `800` (ExtraBold)** for Latin display titles and **`IBM Plex Sans Arabic` weight `700` (Bold)** for Arabic display titles.
  - Apply `font-family: 'Outfit', 'IBM Plex Sans Arabic', sans-serif; font-weight: 800` strictly to:
    1. Page titles (`24–28 px`)
    2. Hero KPI numbers (`24–32 px`, with `font-variant-numeric: tabular-nums`)
    3. Document numbers (`DV-2026-0001`, `251/P1/2026`) and grand totals.
  - Keep `Archivo` / `IBM Plex Sans Arabic` (`14 px`, weight `400/500`) for tables, forms, and dense office workflows so ex-Odoo users retain high information density.

### 5. Icon Set & Low-Literacy Visual Language Rule
- **Pattern seen:** Text-only Stock cards, text-only mobile submenus, identical 4-squares icon repeated in Settings, unlabeled tiny `☁↑` / `↺` icons, technical jargon (`enregistrement`, `Rapprocher`, `sales.view`).
- **Developer rule:**
  - **Icon + short label everywhere** for primary actions, module submenus, and Stock operations (one consistent 24 px stroke icon family, `1.75px` stroke, e.g., Lucide). Never reuse the same icon for two adjacent navigation tabs.
  - **Plain Moroccan business French & Arabic** — replace system jargon globally:
    - `Aucun enregistrement trouvé` -> `Aucun devis / aucune facture / aucun article` (object-specific)
    - `Rapprocher` -> `✓ Vérifier la banque`
    - `checker / driver / rep / worker` -> `Contrôleur / Chauffeur / Commercial / Ouvrier` (and Arabic equivalents)
    - Hide all `snake_case` / `dot.case` permission codes (`sales.manage`, `expected_revenue`) from end-user UI.

### 6. Empty States Rule
- **Pattern seen:** Almost every empty screen (`Stock`, `Devis`, `Achats`, `Connexions IA`, `Pièces de la société`) shows one centered bare sentence: *"Aucun enregistrement trouvé"*.
- **Developer rule:** Every empty state must follow a 3-part template:
  1. Soft `48×48 px` tinted icon (matching the module).
  2. One plain sentence naming the object (*"Aucun bon de commande pour le moment"* / *"لا توجد طلبات شراء حالياً"*).
  3. **One clear next step** — either a primary CTA button (`+ Créer un bon de commande`) or a brief reason if read-only (*"Les articles apparaîtront ici après la première réception."*).

### 7. Number, Currency, Date & Legal ID Format Rule
- **Pattern seen:** `7788,00 DH` (no space) sits directly below `6 500,00 DH` (with space); CRM shows `450000,00`; `Coûts IA` uses `USD`; Arabic charts say `(درهم)` while numbers say `DH`; client ICE appears as bare `– 001234567000089`.
- **Developer rule:**
  - Use ONE shared `formatAmount(value, lang)` helper everywhere (forms, tables, totals, KPIs, chatter): non-breaking thin space thousands separator + comma decimals + `tabular-nums`:
    - French: `7 788,00 DH`
    - Arabic: `7 788,00 د.م.` (wrapped in `<bdi dir="ltr">` so digits and currency never scramble).
  - Never show `USD` in Moroccan business screens.
  - Always prefix Moroccan tax IDs with explicit labels: `ICE : 001234567000089`, `IF : ...`, `RC : ...`.
  - Use native date inputs (`jj/mm/aaaa`) with a calendar icon and `dd/mm/yyyy` placeholder everywhere.

### 8. Arabic / RTL & Bidi Rules
- **Pattern seen:** Login/onboarding ignore `ar-MA`; masked phones reverse (`XXXX •• •• ••`); VAT chips reverse `%` (`% TVA 20`); `:(TTC)` wraps awkwardly; seeded CRM stages, Document folders, Pointage weekdays (`dim.`, `sam.`), Roles, and chatter timestamps remain in French; Mosaid is spelled 3 ways (`مساعد`, `موصيد`, `Mosaid`).
- **Developer rule:**
  - **Bidi isolation (`<bdi dir="ltr">`):** Mandatory on every phone number (including masked `•• •• •• XXXX`), ICE/RC code, email, reference number (`DV-2026-0001`), percentage (`20%`), file size (`303 B`), and currency amount.
  - **Zero hardcoded French seed data:** Translate all seeded records via i18n keys (CRM stages, Document workspaces, Activity types, Roles, VAT labels, Pointage weekdays via `Intl.DateTimeFormat('ar-MA', { weekday: 'short' })`, chatter via `Intl.RelativeTimeFormat('ar-MA')`).
  - **One Arabic brand spelling:** Pick ONE official Arabic spelling of Mosaid (recommend **مساعد** — natural Moroccan Arabic for "helper/assistant") and ban `موصيد` across all copy.
  - **Auth locale:** Respect `ar-MA` on `/` and expose a persistent `FR | العربية` switch on sign-in AND in every role's `Paramètres` page.

### 9. Mobile Navigation, Tables & Touch Targets Rule (`375 px` & `768 px`)
- **Pattern seen:** No bottom nav; 3 top chrome bars eat `155 px`; `Factures`/`Devis`/`Paiements`/`Utilisateurs` tables hide Client/Role and slice badges off-screen; `11–16` interactive elements per screen are `< 44 px` (`14×14 px` checkboxes, `21 px` links, `28×28 px` Kanban buttons); `Clair/Sombre` clutters top chrome; giant sidebar verification box hides 5 modules on Desktop.
- **Developer rule:**
  - **Global chrome diet:** Move `Clair / Sombre` into the Avatar menu on both Desktop and Phone. Replace the giant indigo `X vérifications en attente` sidebar card with an inline red pill count on the `Vérification` nav item.
  - **Mobile thumb-zone nav (`< 768 px`):** Single `56 px` top bar + fixed `56 px` bottom tab bar (4 daily role-based modules + `Plus`). Replace floating `≡` popovers with a scrimmed slide-over drawer.
  - **Responsive list cards (`< 768 px`):** Never cram 5+ columns into a `375 px` `<table>`. Render stacked cards showing Primary Name (Client/User) + Amount + Full Status pill (never clipped).
  - **44×44 px minimum tap target:** Enforce `min-height: 44px; min-width: 44px` (via padding if the visual icon/checkbox is smaller) on every mobile button, link row, folder item, checkbox, and modal close `×`.
  - **No clipped popovers or subnavs:** Clamp mobile popovers to `inset-inline: 12px`, and cap Desktop secondary nav bars at 6 top-level items (group extras into dropdowns so `Configuration` is never cut to `C` at `1440 px`).
