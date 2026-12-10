# Desktop overflow sweep, 2026-12-10

Why: the owner tested the live app on a real 1280 x 631 window (Windows 150 %, Chrome) and saw texts cut off and windows not fitted. The e2e desktop project already uses 1280 x 631, but its mock data was short. This sweep uses long data and walks every screen.

Spec: `web/e2e/overflow-sweep.spec.ts` (desktop project). Company name "Société Marocaine des Travaux Publics et du Bâtiment SARL" (57 characters), user "Propriétaire Abdelkarim Benali-Chraïbi El Idrissi". Only these two names are long; other names and amounts are what each screen's own mock data holds (9-digit amounts are covered by `list-fit.spec.ts`, not here).

## What is measured (FR and AR)

- page sideways overflow (html, body, the shell's scrolling content);
- elements past the right window edge (past the left edge in RTL) that are not inside a scrolling box;
- the page body taller than the window with nothing that scrolls (new check, found the installer page);
- dialogs (opened from each screen's first "Nouveau / Créer / Ajouter / Importer" buttons) outside the window, or taller than it without their own scroll;
- clipped texts (hidden overflow, no ellipsis): advice only, listed, not asserted.

Run: `SWEEP_ALL=1 SWEEP_WRITE=1 npx playwright test overflow-sweep --project=desktop` (159 screens x 2 languages, about 20 minutes; the table goes to `web/test-results/overflow-sweep.md`). The permanent test, without `SWEEP_ALL`, visits 29 key screens (one or two per app, plus the owner's three) in FR and AR, about 4 minutes. `SWEEP_ONLY=a/marches/appels-offres,installer` runs a few; `SWEEP_SHOTS=1` saves a picture of each.

## Result

Screens swept: 159 (all reachable from the rail and the section menus) plus /apps, /profil, /abonnement, /installer, /premiers-pas; x 2 languages.

| Type | Before the fixes | After the fixes |
|---|---|---|
| Element past the window edge | the user chip on every screen, FR and AR (right edge 1377 > 1280; left edge -86 in RTL), seen on the 3 screens probed first (Marchés, Carnets, Installer); the shared header is the same everywhere | 0 |
| Page body cut at the bottom, nothing scrolls | /installer (the phone picture and all steps under the tabs unreachable) | 0 |
| Page body cut at the bottom (small) | Achats > Demandes de prix: 26 px FR, 5 px AR | 26 px FR, 5 px AR (left, see below) |
| Dialog outside the window | 0 found (see Carnets note) | 0 |
| Clipped texts | 8, all screen-reader-only text (1 px boxes, on purpose) | 0 after the checker skips 1 px boxes |

The Marchés hero buttons ("Échéances", "Recommandés") were inside the window in the mock; only the top bar was. The module tab bar wrapping to 2 lines is the existing FW4 rule (MOS-UI-007: wrap rather than cut an entry), kept.

## Fixed

1. Top bar (`web/src/styles/customer.css`): the user name has an ellipsis and the user button, the right-hand group and the search box can shrink. At 1280 px and below the words "Clair / Sombre / Activités" next to the icons are hidden (the tooltip and the accessible name stay).
2. Installer page (`/installer`, `web/src/pwa/*`): see below.
3. Dialogs (`web/src/views/dialog/dialog.css`, `web/src/apps/comptabilite/money.css`): a dialog never grows wider than the window because of its content (min-inline-size 0, max-inline-size 100%, the body scrolls). Comptabilité money dialogs: selects and inputs never exceed their row.
4. Comptabilité > Carnets > "Nouveau carnet": with no bank account the dialog now says "Aucun compte bancaire. Ajoutez d'abord votre compte." (AR: "لا يوجد حساب بنكي. أضف حسابك أولاً.") with a link "Ouvrir Comptes bancaires" (shown only to people who may open it), and "Créer le carnet" is disabled. Unit test added.

### Installer page (owner finding)
- Default tab follows the detected device: a computer gets a new "Ordinateur" tab first; phones keep iPhone / Android / Samsung as before. (`installTabFor('desktop')` now returns `desktop`; the unit test that expected `android` was updated.)
- Computer text (FR + AR): "Cliquez sur le bouton Installer, ou sur l'icône d'installation dans la barre d'adresse de Chrome ou d'Edge, puis sur « Installer »." The title is "Installer Mosaid" on a computer and the browser-install button note no longer says "Touchez".
- Clipping: the page sat directly in the shell frame, which does not scroll it; at 631 px high only the top edge of the first phone picture showed and the rest was unreachable. The guide now scrolls inside itself. Checked by the sweep on all four tabs, FR and AR, and by a picture-ratio check on each phone drawing.

### Carnets dialog "cut on the left" (owner finding): not reproduced
With the mock data (no bank account) the "Nouveau carnet" dialog is 980 px wide, centred, fully inside 1280 px in French and Arabic. I could not reproduce the cut-off left side. The likely mechanism (a dialog that grows with a very wide row inside a centred flex box and overflows both sides) is closed by the dialog rule in fix 3, but this is not proven against the owner's real data. If it still happens on live: please send the bank account names (very long names are the next suspect).

## Date inputs (owner finding: "Reçu le" showed 12/10/2026 for 10 Dec 2026)
Native `<input type="date">` shows the date in the browser's language, not Mosaid's: an English Chrome shows month/day/year (12/10/2026 = 10 December), a French one shows day/month/year. There is no shared date input component (19 screens use the native input directly), so nothing was changed. Options for the owner: (a) accept it (the stored value is always correct, ISO), (b) one shared `DateInput` showing dd/mm/yyyy everywhere, which means replacing 19 inputs and writing our own picker. Not done here.

## Left, with severity

| Screen | Problem | Severity |
|---|---|---|
| Achats > Demandes de prix (`/a/achats/demandes`) | The page body is 26 px (FR) / 5 px (AR) taller than the window with nothing scrolling it; the last 26 px of the list header may be unreachable. Not traced to its element. Listed in the spec's `KNOWN` list so it does not block. | S3 |
| Selects that need a missing setup (other than Carnets) | Only Carnets got the plain "no bank account" message. Not swept for other empty selects. | S3 |
| Long data other than the company and user names | Customer names, product names and 9-digit amounts were not made long here (the screens' own fixtures were used). | S3 |
| Dialogs with no "Nouveau/Créer/Ajouter/Importer" opener | Not opened (e.g. dialogs behind row actions). | S3 |
| Screenshot baselines | Hiding the header words at 1280 px changes every desktop baseline that shows the top bar. Baselines must be made on the CI images (screenshots workflow); not made locally. | needs the CI baseline run |

## Table of findings of the full run (159 screens, FR + AR, after the fixes)

Raw output of the sweep run before the 1 px skip was added:

| Screen | Lang | Problem | Element | Detail |
|---|---|---|---|---|
| /a/accueil/accueil | fr, ar | clipped | `h1.o-sr-only` | screen-reader-only title (1 px box, on purpose) |
| /a/achats/demandes | fr | doc-overflow | `main` | page cut at the bottom: content 563 > window 537, no scroll |
| /a/achats/demandes | ar | doc-overflow | `main` | page cut at the bottom: content 542 > window 537, no scroll |
| /installer > tab iPhone / Android / Samsung | fr, ar | clipped | `span.mo-install__sr` | screen-reader-only step number (1 px box, on purpose) |

Every other screen: nothing found.
