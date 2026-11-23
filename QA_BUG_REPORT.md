# Mosaid QA bug report

Local PGlite and loopback web/API run on `fix/qa-automated-fixes`, base `c050b80a`. The [master checklist](QA_MASTER_CHECKLIST.md) records the screen actions and the [UI progress table](UI_POLISH_CHECKLIST.md) records remaining work.

3102 passed · 160 failed · 1792 blocked · 0 pending.

Bug dispositions: 0 open · 15 fixed · 29 blocked.

Last recorded checklist item: 156.010.

<a id="bug-001"></a>

## [FIXED] BUG-001: A background checks request returns 401 during the sign-out round trip

**Screen** Applications / Menu utilisateur

**Steps to reproduce**

1. Sign in as the freshly enrolled local owner and open Applications.
2. Open Menu utilisateur and choose Se déconnecter.
3. Enter the same local PIN, select Se connecter, then reload the application. Observe responses throughout the round trip.

**Expected** The sign-out and sign-in complete without a background request failing or a browser console error.

**Actual** The user regains access, but a checks.waiting request returns HTTP 401 during the transition.

**Network and console** `POST /v1/op/checks.waiting` → 401. Chromium reported “Failed to load resource: the server responded with a status of 401 (Unauthorized)”.

Fix Summary:
Unmount the signed-in application after the logout response, before clearing its query cache and refreshing the session.
The regression failed before the change. All 60 auth and welcome tests, typechecks, lint and web build passed. Two local sign-out, PIN sign-in and reload cycles produced zero HTTP or console errors.

<a id="bug-002"></a>

## [BLOCKED] BUG-002: POST /v1/op/customers.list 401 on Clients

**Screen** Ventes / Clients (/a/ventes/clients)

**Steps to reproduce**

1. Sign in to the local demo company as the test owner.
2. Open /a/ventes/clients.
3. Toggle Particuliers and verify the results and active facet.

**Expected** The requested control produces the expected UI result with zero browser errors and no HTTP 4xx or 5xx.

**Actual** The browser observed an error during the interaction. POST /v1/op/customers.list 401

**Network and console** POST /v1/op/customers.list 401 | Failed to load resource: the server responded with a status of 401 (Unauthorized)

Blocked Notes: The signed-in owner selected Particuliers, reloaded, confirmed the saved facet and restored the original list. customers.list returned 200 with no console errors. The baseline 401 did not recur with an active session.

<a id="bug-003"></a>

## [FIXED] BUG-003: Negative quote quantity reaches the API instead of field validation

**Screen** Ventes / Devis / Nouveau

**Steps to reproduce**

1. Select Client 1 on a new quote, add Planche bois and choose the 20% VAT rate.
2. Enter MAD 100 as the unit price and −1 as the quantity.
3. Click Enregistrer manuellement and inspect the form and network panel.

**Expected** The quantity field identifies the invalid value before any save request.

**Actual** The browser submits the quote and the server rejects it. The UI says “Une erreur est survenue. Réessayez.”.

**Network and console** POST /v1/op/quotes.create 400 | Failed to load resource: the server responded with a status of 400 (Bad Request)

Fix Summary:
Validate that each quote line has a positive quantity before submitting, and show the quantity error in French or Arabic.
Both new regression cases failed before the change. All 100 relevant tests, typechecks, lint and the build passed. The browser rejected −1 locally and saved two units at MAD 100, still MAD 240 including VAT after reload, with no HTTP or console errors.

<a id="bug-004"></a>

## [BLOCKED] BUG-004: Arabic phone welcome shows Skip in the reduced-motion test

**Screen** First sign-in welcome / Arabic production role

**Steps to reproduce**

1. Open a fresh local production-user enrolment in Arabic with a 320 × 740 viewport and reduced motion enabled.
2. Set the local PIN and wait for the first-sign-in welcome dialog.
3. Check its action label and initial keyboard focus.

**Expected** The still welcome focuses متابعة (Continue) and remains available until dismissed.

**Actual** The local real-API browser test found the dialog مرحباً، أمين, with a تخطّي (Skip) button. Its assertion for a focused متابعة button timed out.

**Network and console** POST /v1/web/pin, /v1/web/login and /v1/op/onboarding.welcome_once returned 200. The browser observer recorded zero console errors in this test. Assertion at web/e2e/real-api/onboarding.spec.ts:324.

Blocked Notes: A fresh local production user enrolled in Arabic at 320 × 740 with reduced motion. Playwright observed the focused متابعة button, zero running animations and a dismissed welcome after reload. The earlier Skip label reproduced only in the instrumented suite.

<a id="bug-005"></a>

## [FIXED] BUG-005: Staff AI usage regression expects a USD 10 budget for a company showing USD 24

**Screen** Staff console / IA / IA Gamma E2E

**Steps to reproduce**

1. Start the real local staff test fixture and sign in as its staff administrator.
2. Open IA in Menu de l’administration and locate IA Gamma E2E.
3. Read the monthly budget after verifying two calls, 3,600 tokens and USD 5 in accrued cost.

**Expected** The usage screen and regression test agree on the effective local plan budget.

**Actual** The budget column showed 24,00 $US. The assertion in web/e2e/admin/4-ai.spec.ts expects 10,00 and the test stopped before editing the budget.

**Network and console** The table rendered a budget cell containing 24,00 $US. The budget assertion timed out after 5 seconds.

Fix Summary:
Describe the default AI budget as the plan allowance plus monthly packs in French and Arabic. Update the staff regression to expect the seeded Marchés limit of USD 24 and select the monetary field by its full label.
The real-API staff scenario, 23 unit tests, all typechecks, lint and the staff build passed. In the browser, USD 5 of usage moved from 20.8% to 20% under a USD 25 override and back to 20.8% after restoring the plan and reloading, with no HTTP or console errors.

<a id="bug-006"></a>

## [BLOCKED] BUG-006: Invoice activation with unverified legal mentions returns HTTP 409

**Screen** Comptabilité / Configuration / Paramètres

**Steps to reproduce**

1. Use the local owner of a freshly migrated demo company with its initial invoice mention rules.
2. Check Facturation en service.
3. Click Enregistrer and inspect the response.

**Expected** The acceptance check calls for zero HTTP failures. The application requires verified invoice mentions before activation.

**Actual** The setting remained off and a message explained that a required company mention was unverified.

**Network and console** POST /v1/op/company.set_invoicing_live → 409. The visible alert reads « La facturation ne peut pas être mise en service : une mention obligatoire de la société n’est pas encore vérifiée. »

Blocked Notes: The local owner reproduced the 409. The settings page identified the unverified statutory mention and invoicing stayed off after reload. The server enforces this prerequisite, and the settings response exposes no authoritative readiness flag for suppressing the attempted save.

<a id="bug-007"></a>

## [BLOCKED] BUG-007: An HTTP error was observed during invoice posting

**Screen** ventes/factures

**Steps to reproduce**

1. Use the local owner account, Client 1, Fournisseur 1 and Planche bois.
2. Use “Confirmer” from draft and verify the resulting record, download or destination after reload.

**Expected** The local transaction is validated on screen and completes without HTTP or browser errors.

**Actual** locator.waitFor: Timeout 8000ms exceeded.

**Network and console** POST /v1/op/invoices.post 409 | Failed to load resource: the server responded with a status of 409 (Conflict)

Blocked Notes: Reproduced on a saved MAD 120 draft for a second local customer. Posting returned 409 and offered Demander la vérification. The draft remained intact after reload. The positive, Checker-approved MAD 240 invoice is recorded in cross-module check 162.003. Removing the refusal would bypass required identity review.

<a id="bug-008"></a>

## [FIXED] BUG-008: POST /v1/op/customers.credit_hold 404 when saving Fournisseurs

**Screen** Comptabilité / Fournisseurs

**Steps to reproduce**

1. Open /a/comptabilite/fournisseurs as the local owner.
2. Create a local QA record and fill the visible editable fields, including Type, Nom, Adresse, Ville, ICE.
3. Save the record and inspect the browser response.

**Expected** Field errors identify invalid data before submission. Valid input persists after reload.

**Actual** A request failed while submitting the form.

**Network and console** POST /v1/op/customers.credit_hold 404 | Failed to load resource: the server responded with a status of 404 (Not Found)

Fix Summary:
Keep customer credit holds, sales settings and mail preferences on customer records. Supplier forms now load the supplier API without sending a supplier ID to customer endpoints.
The regression failed before the change. All 48 relevant tests, typechecks, lint and the build passed. Supplier city edits survived reload in Accounting, Purchasing and Contacts, and the customer credit lookup still returned 200. All four browser runs were clean.

<a id="bug-009"></a>

## [FIXED] BUG-009: Opening a new import requests a nonexistent job and receives HTTP 404

**Screen** Import wizard on customer, supplier, article, stock and employee lists

**Steps to reproduce**

1. Sign in as an owner with data.import and open the Customers list.
2. Select the import gear and Importer des enregistrements.
3. Inspect the request before choosing any file.

**Expected** A new import opens the file picker without issuing a request for a job that has not been uploaded.

**Actual** The file picker opens. The app first fetches a fresh UUID from imports.get and treats its 404 as a new job.

**Network and console** POST /v1/op/imports.get 404 | Failed to load resource: the server responded with a status of 404 (Not Found)

Fix Summary:
Reserved import URLs now skip the resume lookup until a file is submitted. Existing uploaded jobs still reopen by ID.
A local CSV with one Fès customer survived reloads before upload, after upload and after validation. The same ID was retained, the dry run found one valid row, and the browser recorded zero errors.

<a id="bug-010"></a>

## [FIXED] BUG-010: POST /v1/op/locations.save 400 when saving Entrepôts

**Screen** Inventaire / Entrepôts

**Steps to reproduce**

1. Open /a/inventaire/entrepots as the local owner.
2. Open a seeded record and fill the visible editable fields, including Lieu, Type d'emplacement, Dépôt par défaut, Actif.
3. Save the record and inspect the browser response.

**Expected** Field errors identify invalid data before submission. Valid input persists after reload.

**Actual** The specialized form did not issue a successful save.

**Network and console** POST /v1/op/locations.save 400 | Failed to load resource: the server responded with a status of 400 (Bad Request)

Fix Summary:
The location form now explains that only a warehouse can serve as the default depot and keeps an incompatible draft editable.
Reproduced HTTP 400 on an existing depot. After the fix, Playwright saw the field message, saved the corrected warehouse, and matched its new name and kind after reload with zero browser errors.

<a id="bug-011"></a>

## [FIXED] BUG-011: POST /v1/op/locations.save 400 when saving Emplacements

**Screen** Inventaire / Emplacements

**Steps to reproduce**

1. Open /a/inventaire/config-emplacements as the local owner.
2. Create a local QA record and fill the visible editable fields, including Lieu, Type d'emplacement, Dépôt par défaut, Actif.
3. Save the record and inspect the browser response.

**Expected** Field errors identify invalid data before submission. Valid input persists after reload.

**Actual** Une erreur est survenue. Réessayez.

**Network and console** POST /v1/op/locations.save 400 | Failed to load resource: the server responded with a status of 400 (Bad Request)

Fix Summary:
The create screen uses the warehouse-only default validation introduced for BUG-010 in 6b83af0b. The original create attempt also returned HTTP 400.
Independently repeated the invalid combination from Emplacements, corrected it, created a Meknès vehicle location, and matched its name and type after reload. The browser recorded zero errors.

<a id="bug-012"></a>

## [FIXED] BUG-012: POST /v1/op/customers.credit_hold 404 on Fournisseurs

**Screen** Comptabilité / Fournisseurs (/a/comptabilite/fournisseurs)

**Steps to reproduce**

1. Sign in to the local demo company as the test owner.
2. Open /a/comptabilite/fournisseurs.
3. Open a persisted table row, verify its identity in the detail view and reopen it after a reload.

**Expected** The requested control produces the expected UI result with zero browser errors and no HTTP 4xx or 5xx.

**Actual** Opened the row and verified its address and detail title after reloading. POST /v1/op/customers.credit_hold 404

**Network and console** POST /v1/op/customers.credit_hold 404 | Failed to load resource: the server responded with a status of 404 (Not Found)

Fix Summary:
The supplier identity handling from BUG-008 (52987582) also fixes reopening an existing accounting supplier.
Reopened the same supplier twice, edited its city and verified it after reload. The supplier update returned 200 and the browser recorded zero errors or customer credit requests.

<a id="bug-013"></a>

## [BLOCKED] BUG-013: POST /v1/imports 409 importing suppliers

**Screen** Comptabilité / Fournisseurs

**Steps to reproduce**

1. Open /a/comptabilite/fournisseurs as the local owner and select the import action.
2. Import suppliers. Choose a valid file and inspect the parsed header and row count.

**Expected** The local preview or import responds without HTTP or console errors.

**Actual** locator.waitFor: Timeout 12000ms exceeded.

**Network and console** POST /v1/imports 409 | Failed to load resource: the server responded with a status of 409 (Conflict)

Blocked Notes: The suppliers upload returned 200 on the paced local retest. Its filename and parsed header survived reload, and the test job was cancelled through recent imports. The original 409 could not be reproduced with quota available.

<a id="bug-014"></a>

## [BLOCKED] BUG-014: POST /v1/imports 409 importing items

**Screen** Achats / Produits

**Steps to reproduce**

1. Open /a/achats/produits as the local owner and select the import action.
2. Import items. Choose a valid file and inspect the parsed header and row count.

**Expected** The local preview or import responds without HTTP or console errors.

**Actual** locator.waitFor: Timeout 12000ms exceeded.

**Network and console** POST /v1/imports 409 | Failed to load resource: the server responded with a status of 409 (Conflict)

Blocked Notes: The items upload returned 200 on the paced local retest. Its filename and parsed header survived reload, and the test job was cancelled through recent imports. The original 409 could not be reproduced with quota available.

<a id="bug-015"></a>

## [BLOCKED] BUG-015: POST /v1/imports 409 importing stock_opening

**Screen** Inventaire / Stock

**Steps to reproduce**

1. Open /a/inventaire/stock as the local owner and select the import action.
2. Import stock_opening. Choose a valid file and inspect the parsed header and row count.

**Expected** The local preview or import responds without HTTP or console errors.

**Actual** locator.waitFor: Timeout 12000ms exceeded.

**Network and console** POST /v1/imports 409 | Failed to load resource: the server responded with a status of 409 (Conflict)

Blocked Notes: The stock_opening upload returned 200 on the paced local retest. Its filename and parsed header survived reload, and the test job was cancelled through recent imports. The original 409 could not be reproduced with quota available.

<a id="bug-016"></a>

## [BLOCKED] BUG-016: Owner recovery returns 401 after requesting a replacement email code

**Screen** Session / Owner account recovery

**Steps to reproduce**

1. Use the local owner with a verified email and enable the fixture email sender.
2. From PIN login, choose owner recovery, enter the verified address and request a code.
3. Choose Recevoir un autre code, submit the same address and enter the latest six-digit code from the local sender.

**Expected** The latest successfully delivered code should open PIN setup in the requesting browser.

**Actual** The second start showed code entry. Submitting the most recently captured mail value returned 401, and the PIN setup did not open.

**Network and console** POST /v1/web/recovery/start 200. POST /v1/web/recovery/finish 401. Chromium recorded Failed to load resource: 401.

Blocked Notes: The local sender delivered a distinct replacement code. Submitting it returned 200, and PIN setup survived a reload with zero browser errors. The original 401 could not be reproduced with a confirmed new delivery.

<a id="bug-017"></a>

## [BLOCKED] BUG-017: Submitting first connection from a stale second tab returns an HTTP error

**Screen** Session / First connection

**Steps to reproduce**

1. Open the same pending first connection in two tabs in the disposable finance fixture.
2. Fill matching email and password on each. Finish setup and reach PIN selection in the first tab.
3. Submit the second tab and use Revenir à la connexion if offered.

**Expected** The second tab returns to the next valid step without an HTTP error.

**Actual** The stale tab offered a working return to sign-in.

**Network and console** POST /v1/web/setup 401 | Failed to load resource: the server responded with a status of 401 (Unauthorized)

Blocked Notes: Two ordinary tabs shared a pending first connection. The first completed setup. The stale submit returned 401 and its restart button returned to sign-in. Setup is single-use, and the zero-HTTP-error acceptance condition conflicts with the expected refusal.

<a id="bug-018"></a>

## [BLOCKED] BUG-018: POST /v1/op/chatter.thread 429 on Réceptions

**Screen** Inventaire / Réceptions

**Steps to reproduce**

1. Sign in as the disposable owner and open /a/inventaire/receptions.
2. Edit the line’s Quantité, save, reload and compare its value.

**Expected** The visible control completes its requested result with no browser errors.

**Actual** POST /v1/op/chatter.thread 429

**Network and console** POST /v1/op/chatter.thread 429 | POST /v1/op/chatter.summary 429 | Failed to load resource: the server responded with a status of 429 (Too Many Requests)

Blocked Notes: The paced list, search and reload completed successfully. The specified record action remained unverified (locator.click: Timeout 3600ms exceeded.). The original 429 did not recur at normal interaction speed. No rate-limit change was justified.

<a id="bug-019"></a>

## [BLOCKED] BUG-019: POST /v1/op/notices.mine 429 on Livraisons

**Screen** Inventaire / Livraisons (/a/inventaire/livraisons)

**Steps to reproduce**

1. Sign in to the local demo company as the test owner.
2. Open /a/inventaire/livraisons.
3. Apply the saved favourite and check its facets.

**Expected** The requested control produces the expected UI result with zero browser errors and no HTTP 4xx or 5xx.

**Actual** The browser observed an error during the interaction. POST /v1/op/notices.mine 429

**Network and console** POST /v1/op/notices.mine 429 | POST /v1/op/notices.owner_admins 429 | POST /v1/op/notices.owner_not_activated 429 | POST /v1/op/checks.waiting 429 | POST /v1/op/deliveries.list 429 | Failed to load resource: the server responded with a status of 429 (Too Many Requests)

Blocked Notes: Saved a favourite, reapplied its search facet after reload, and removed the test favourite. The original 429 did not recur at normal interaction speed. No rate-limit change was justified.

<a id="bug-020"></a>

## [BLOCKED] BUG-020: POST /v1/op/me.permissions 429 on Livraisons

**Screen** Inventaire / Livraisons

**Steps to reproduce**

1. Sign in as the disposable owner and open /a/inventaire/livraisons.
2. Change “Reason” in Cancel Delivery Dialog and verify the displayed value and its validation.

**Expected** The visible control completes its requested result with no browser errors.

**Actual** locator.waitFor: Timeout 8500ms exceeded.

**Network and console** POST /v1/op/me.permissions 429 | Failed to load resource: the server responded with a status of 429 (Too Many Requests)

Blocked Notes: Opened the delivery cancellation dialog and checked the reason field without cancelling the delivery. The original 429 did not recur at normal interaction speed. No rate-limit change was justified.

<a id="bug-021"></a>

## [BLOCKED] BUG-021: POST /v1/op/plan.status 429 on Réceptions

**Screen** Inventaire / Réceptions

**Steps to reproduce**

1. Sign in as the disposable owner and open /a/inventaire/receptions.
2. Edit the line’s Lot, save, reload and compare its value.

**Expected** The visible control completes its requested result with no browser errors.

**Actual** locator.waitFor: Timeout 8500ms exceeded.

**Network and console** POST /v1/op/plan.status 429 | POST /v1/op/me.permissions 429 | Failed to load resource: the server responded with a status of 429 (Too Many Requests)

Blocked Notes: The optional Lot field was unavailable on the selected receipt. The original 429 did not recur at normal interaction speed. No rate-limit change was justified.

<a id="bug-022"></a>

## [BLOCKED] BUG-022: POST /v1/op/plan.status 429 on Ordres de mise au rebut

**Screen** Inventaire / Ordres de mise au rebut (/a/inventaire/rebut)

**Steps to reproduce**

1. Sign in to the local demo company as the test owner.
2. Open /a/inventaire/rebut.
3. Submit empty required inputs and inspect each validation message.

**Expected** The requested control produces the expected UI result with zero browser errors and no HTTP 4xx or 5xx.

**Actual** The browser observed an error during the interaction. POST /v1/op/plan.status 429

**Network and console** POST /v1/op/plan.status 429 | POST /v1/op/me.permissions 429 | Failed to load resource: the server responded with a status of 429 (Too Many Requests)

Blocked Notes: Opened the scrap form and checked its empty-input validation. The original 429 did not recur at normal interaction speed. No rate-limit change was justified.

<a id="bug-023"></a>

## [BLOCKED] BUG-023: POST /v1/op/plan.status 429 on Livraisons

**Screen** Inventaire / Livraisons (/a/inventaire/livraisons)

**Steps to reproduce**

1. Sign in to the local demo company as the test owner.
2. Open /a/inventaire/livraisons.
3. Open Opérations › Transferts › Livraisons in Inventaire and confirm the action and breadcrumb.

**Expected** The requested control produces the expected UI result with zero browser errors and no HTTP 4xx or 5xx.

**Actual** The browser observed an error during the interaction. POST /v1/op/plan.status 429

**Network and console** POST /v1/op/plan.status 429 | POST /v1/op/me.permissions 429 | Failed to load resource: the server responded with a status of 429 (Too Many Requests)

Blocked Notes: Navigated through the inventory menu to Deliveries and reopened the list after reload. The original 429 did not recur at normal interaction speed. No rate-limit change was justified.

<a id="bug-024"></a>

## [BLOCKED] BUG-024: POST /v1/op/plan.status 429 on Réassort

**Screen** Inventaire / Réassort (/a/inventaire/reassort)

**Steps to reproduce**

1. Sign in to the local demo company as the test owner.
2. Open /a/inventaire/reassort.
3. Post a note with accents and punctuation and find it after reload.

**Expected** The requested control produces the expected UI result with zero browser errors and no HTTP 4xx or 5xx.

**Actual** The browser observed an error during the interaction. POST /v1/op/plan.status 429

**Network and console** POST /v1/op/plan.status 429 | POST /v1/op/me.permissions 429 | Failed to load resource: the server responded with a status of 429 (Too Many Requests)

Blocked Notes: The replenishment list contained no testable records. The original 429 did not recur at normal interaction speed. No rate-limit change was justified.

<a id="bug-025"></a>

## [BLOCKED] BUG-025: A deliberately invalid shared-workstation PIN returns HTTP 401

**Screen** Session / Shared workstation

**Steps to reproduce**

1. On the disposable shared workstation, choose the synthetic employee Samira Exemple.
2. Submit the same deliberately invalid PIN until the lock message appears.

**Expected** Access remains blocked and the worker receives the lockout guidance. The strict network acceptance rule also requires zero 4xx responses.

**Actual** The shared-login endpoint rejected the invalid PIN. The interface displayed the lockout guidance.

**Network and console** GET /v1/shared-faces/:id 404 | POST /v1/web/shared/login 401 | Failed to load resource: the server responded with a status of 404 (Not Found) | Failed to load resource: the server responded with a status of 401 (Unauthorized)

Blocked Notes: A freshly enrolled local shared device returned 401 for a single wrong employee PIN, displayed Code PIN incorrect and kept the worker signed out. The initial run also displayed the lockout guidance. A successful HTTP response would conflict with the login contract.

<a id="bug-026"></a>

## [FIXED] BUG-026: The shared face picker requests missing employee photos

**Screen** Session / Shared workstation

**Steps to reproduce**

1. Open the enrolled disposable shared workstation.
2. Choose an employee, then use Ce n’est pas moi to return to the list.

**Expected** The two employee tiles render their photos or their initials with zero failed image requests.

**Actual** Initials appeared after the photo requests returned 404.

**Network and console** GET /v1/shared-faces/:id 404 on three requests. Chromium reported three failed resource loads.

Fix Summary:
The real-API fixture now stores the neutral silhouette PNG and matching metadata for both synthetic workers. Its onboarding test checks that both images decode.
The original picker returned 404 and rendered initials. On a fresh shared device both images decoded at 96 pixels, including after switching back and reloading. The live check, 16 API tests and the real-API onboarding test passed.

<a id="bug-027"></a>

## [BLOCKED] BUG-027: Opening the sensitive-action PIN dialog returns HTTP 401

**Screen** Session / Confirm a sensitive action

**Steps to reproduce**

1. Let the test finance owner’s PIN freshness window expire.
2. Save a new synthetic email on Mon profil and inspect the request before the PIN dialog.

**Expected** The PIN dialog protects the pending change. Strict network acceptance also requires zero HTTP errors.

**Actual** The server requested the PIN with HTTP 401 and the dialog correctly appeared.

**Network and console** POST /v1/web/account/email 401 | Failed to load resource: the server responded with a status of 401 (Unauthorized)

Blocked Notes: A stale PIN session returned the documented 401 challenge when editing a synthetic profile email. After confirmation with the owner PIN the save succeeded and the address survived reload. The initial challenge is required by the sensitive-action contract.

<a id="bug-028"></a>

## [BLOCKED] BUG-028: POST /v1/op/delivery_returns.post 409 during delivery return

**Screen** Inventaire / Livraisons / Retourner

**Steps to reproduce**

1. Open the posted two-piece delivery for the disposable finance customer with one credited unit.
2. Choose Retourner, enter one piece with destination Stock, and submit the related return.

**Expected** A return within the remaining quantity can be saved and posted with no HTTP or browser errors.

**Actual** locator.waitFor: Timeout 3000ms exceeded.

**Network and console** POST /v1/op/delivery_returns.post 409 | Failed to load resource: the server responded with a status of 409 (Conflict)

Blocked Notes: The saved return on the invoiced delivery was refused with 409 (return_invoiced) and remained a draft after reload. A separate pre-invoice delivery return increased WOOD stock from zero to one and produced a posted movement. No evidence justified changing stock or ledger posting rules.

<a id="bug-029"></a>

## [FIXED] BUG-029: POST /v1/op/items.save 400 when saving Produits

**Screen** Ventes / Produits

**Steps to reproduce**

1. Open /a/ventes/produits as the local owner.
2. Open a seeded record and fill the visible editable fields, including Nom du produit, Politique de facturation, Unité de mesure, Référence interne, Stock minimum.
3. Save the record and inspect the browser response.

**Expected** Field errors identify invalid data before submission. Valid input persists after reload.

**Actual** Une erreur est survenue. Réessayez.

**Network and console** POST /v1/op/items.save 400 | Failed to load resource: the server responded with a status of 400 (Bad Request)

Fix Summary:
Product detail now uses the stock detail for its exact ID. Its base unit is read-only when the visible stock balance or movement history establishes that it has been used. Unused items retain the unit picker.
Changing WOOD from piece to box previously returned 400. The repaired form explained the locked unit, saved a product-name edit and retained it after reload. The local browser recorded zero errors and 100 relevant tests passed.

<a id="bug-030"></a>

## [FIXED] BUG-030: POST /v1/op/items.save 400 when saving Variantes de produit

**Screen** Ventes / Variantes de produit

**Steps to reproduce**

1. Open /a/ventes/variantes as the local owner.
2. Open a seeded record and fill the visible editable fields, including Nom du produit, Politique de facturation, Unité de mesure, Référence interne, Stock minimum.
3. Save the record and inspect the browser response.

**Expected** Field errors identify invalid data before submission. Valid input persists after reload.

**Actual** Une erreur est survenue. Réessayez.

**Network and console** POST /v1/op/items.save 400 | Failed to load resource: the server responded with a status of 400 (Bad Request)

Fix Summary:
The shared product form change in BUG-029 also applies to product variants. The original submission from this screen returned 400.
On this entry point the used unit was read-only, a product name change saved successfully, and the reloaded record matched with zero browser errors.

<a id="bug-031"></a>

## [FIXED] BUG-031: POST /v1/op/items.save 400 when saving Stock

**Screen** Inventaire / Stock

**Steps to reproduce**

1. Open /a/inventaire/stock as the local owner.
2. Open a seeded record and fill the visible editable fields, including Nom du produit, Politique de facturation, Unité de mesure, Référence interne, Stock minimum.
3. Save the record and inspect the browser response.

**Expected** Field errors identify invalid data before submission. Valid input persists after reload.

**Actual** Une erreur est survenue. Réessayez.

**Network and console** POST /v1/op/items.save 400 | Failed to load resource: the server responded with a status of 400 (Bad Request)

Fix Summary:
The shared product form change in BUG-029 also applies to inventory stock. The original submission from this screen returned 400.
On this entry point the used unit was read-only, a product name change saved successfully, and the reloaded record matched with zero browser errors.

<a id="bug-032"></a>

## [BLOCKED] BUG-032: Connector consent rejects an HTTP loopback callback accepted by the local OAuth server

**Screen** Session / Connector consent

**Steps to reproduce**

1. Run an opt-in local connector with the documented development loopback setting.
2. Register a test client with a loopback callback and open its consent request.
3. Choose Refuser, or Autoriser and verify the owner PIN.

**Expected** The development callback accepted by the local authorization server receives the consent result.

**Actual** The server completed the action and the browser kept the consent card open with its invalid-return-address message.

**Network and console** POST /v1/connectors/deny 200 | ["L'adresse de retour vers l'assistant n'est pas sûre. Rien n'a été ouvert. Recommencez depuis Claude / ChatGPT."]

Blocked Notes: The baseline opt-in company completed its local authorization decision, then the browser rejected the HTTP callback. A fresh registered local client reached the current company’s connectors-off response (409) before a decision. The owner opt-in control is disabled pending consent text, and the existing browser contract requires HTTPS. An end-to-end change to this authorization flow could not be verified.

<a id="bug-033"></a>

## [BLOCKED] BUG-033: A restricted connector request returns an HTTP error on the consent page

**Screen** Session / Connector consent

**Steps to reproduce**

1. Open the normal consent link in the restricted synthetic company or role.
2. Reload the visible restriction and inspect the response.

**Expected** The connector remains unavailable and the local UI states the reason. The strict network acceptance also requires zero HTTP errors.

**Actual** Votre compte ne peut pas relier un assistant IA depuis ce navigateur. Il faut un navigateur personnel enregistré et le droit de relier un assistant, donné par le propriétaire.

**Network and console** POST /v1/connectors/request 403 | Failed to load resource: the server responded with a status of 403 (Forbidden)

Blocked Notes: The original restricted role saw an authorization refusal. The independent signed-in test company with connectors disabled returned 409, displayed the same restriction after reload and offered no approval action. The worker’s original session was unavailable. No evidence supported changing either access rule.

<a id="bug-034"></a>

## [BLOCKED] BUG-034: POST /v1/op/tasks.list 429 on Toutes les tâches

**Screen** Projet / Toutes les tâches (/a/projet/taches)

**Steps to reproduce**

1. Sign in to the local demo company as the test owner.
2. Open /a/projet/taches.
3. Toggle Prioritaires and verify the results and active facet.

**Expected** The requested control produces the expected UI result with zero browser errors and no HTTP 4xx or 5xx.

**Actual** Toggled Prioritaires and restored it. The address and checked facet reflected both states. POST /v1/op/tasks.list 429

**Network and console** POST /v1/op/tasks.list 429 | Failed to load resource: the server responded with a status of 429 (Too Many Requests)

Blocked Notes: Selected Prioritaires on Toutes les tâches and found the active facet after reload. The original 429 did not recur. A rate-limit change was not justified.

<a id="bug-035"></a>

## [BLOCKED] BUG-035: POST /v1/op/items.get 429 on Produits

**Screen** Fabrication / Produits (/a/fabrication/produits)

**Steps to reproduce**

1. Sign in to the local demo company as the test owner.
2. Open /a/fabrication/produits.
3. Schedule an activity, reopen the record and verify due date and assignee.

**Expected** The requested control produces the expected UI result with zero browser errors and no HTTP 4xx or 5xx.

**Actual** The browser observed an error during the interaction. POST /v1/op/items.get 429

**Network and console** POST /v1/op/items.get 429 | POST /v1/op/stock.items 429 | POST /v1/op/plan.status 429 | POST /v1/op/me.permissions 429 | Failed to load resource: the server responded with a status of 429 (Too Many Requests)

Blocked Notes: Scheduled a dated activity on the saved product and found it after reload. The original 429 did not recur. A rate-limit change was not justified.

<a id="bug-036"></a>

## [BLOCKED] BUG-036: POST /v1/op/plan.status 429 on Mes tâches

**Screen** Projet / Mes tâches (/a/projet/mes-taches)

**Steps to reproduce**

1. Sign in to the local demo company as the test owner.
2. Open /a/projet/mes-taches.
3. Follow this record and confirm follower state after reload.

**Expected** The requested control produces the expected UI result with zero browser errors and no HTTP 4xx or 5xx.

**Actual** The browser observed an error during the interaction. POST /v1/op/plan.status 429

**Network and console** POST /v1/op/plan.status 429 | POST /v1/op/me.permissions 429 | Failed to load resource: the server responded with a status of 429 (Too Many Requests)

Blocked Notes: A paced attempt opened the local list. The list did not yield a record with the required chatter controls. The original 429 did not recur. A rate-limit change was not justified.

<a id="bug-037"></a>

## [FIXED] BUG-037: Packaging removal has a zero-size pointer target on the product sales tab

**Screen** Ventes / Produits / Vente / Conditionnements

**Steps to reproduce**

1. Open a saved product in the disposable company and select its Vente tab.
2. Create a named packaging for six base units, save and reload the product.
3. Hover the packaging tag, then try to click the Retirer button beside it.

**Expected** The removal control has a visible pointer target. Clicking removes only that conversion and the removal persists through reload.

**Actual** The enabled button has a zero-width and zero-height bounding rectangle. Chromium cannot click it, including after hovering the parent.

**Network and console** Playwright locator.click timed out waiting for the visible target. getBoundingClientRect() = 0 × 0. No removal request was sent.

Fix Summary:
The packaging removal button has a 24 × 24 pixel pointer target and a 14-pixel close icon.
The original target measured 0 × 0. On 1,440 px and 390 px viewports, an ordinary pointer click removed a saved six-piece packaging, and a reload confirmed removal with zero browser errors.

<a id="bug-038"></a>

## [BLOCKED] BUG-038: GET /v1/web/session 502 on Accueil

**Screen** accueil/accueil

**Steps to reproduce**

1. Use the loopback demo company and open /a/accueil/accueil
2. Follow “/profil” and verify its destination and return path.

**Expected** The action is verified through the local application with zero browser or HTTP errors.

**Actual** locator.waitFor: Timeout 3600ms exceeded.

**Network and console** GET /v1/web/session 502 | Failed to load resource: the server responded with a status of 502 (Bad Gateway)

Blocked Notes: The user menu opened Mon profil, its account fields loaded after refresh, and Back returned to the signed-in app. The session endpoint returned 200 with no browser errors. The earlier 502 from the local fixture could not be reproduced.

<a id="bug-039"></a>

## [BLOCKED] BUG-039: A manually entered quote discount disappears on reload

**Screen** Ventes / Devis / order lines

**Steps to reproduce**

1. Start a quote for Client 1 with two pieces of Planche bois.
2. Set the unit price to MAD 100, the line discount to 5%, and VAT to 20%.
3. Save the quote, reload it and compare the unit price, discount and totals.

**Expected** The saved line shows a MAD 100 price and a 5% discount alongside its MAD 95 net unit price.

**Actual** The Rem.% input is empty after reload and the unit price is MAD 95. The calculated MAD 190 net, MAD 38 VAT and MAD 228 total are correct.

**Network and console** The save completed without an HTTP or console error. Playwright read “95,00” in Prix unitaire 1 and an empty string in Rem.% 1 after reloading the same UUID.

Blocked Notes: Reproduced in both VAT modes. The form sent MAD 100, 5% and MAD 95 net. The server retained MAD 95 and cleared the display fields under its documented price-proposal rule. The exclusive quote reloaded at MAD 190 before tax, MAD 38 VAT and MAD 228 total. Preserving an unmatched manual reference price requires a pricing-contract decision.

<a id="bug-040"></a>

## [BLOCKED] BUG-040: POST /v1/imports 409 importing customers

**Screen** Contacts / Contacts

**Steps to reproduce**

1. Open /a/contacts/contacts as the local owner and select the import action.
2. Import customers. Submit the same file again and check duplicate handling.

**Expected** The local preview or import responds without HTTP or console errors.

**Actual** locator.waitFor: Timeout 12000ms exceeded.

**Network and console** POST /v1/imports 409 | Failed to load resource: the server responded with a status of 409 (Conflict)

Blocked Notes: The customers upload returned 200 on the paced local retest. Its filename and parsed header survived reload, and the test job was cancelled through recent imports. The original 409 could not be reproduced with quota available.

<a id="bug-041"></a>

## [BLOCKED] BUG-041: POST /v1/imports 409 importing employees

**Screen** Employés / Employés

**Steps to reproduce**

1. Open /a/employes/employes as the local owner and select the import action.
2. Import employees. Choose a valid file and inspect the parsed header and row count.

**Expected** The local preview or import responds without HTTP or console errors.

**Actual** locator.waitFor: Timeout 12000ms exceeded.

**Network and console** POST /v1/imports 409 | Failed to load resource: the server responded with a status of 409 (Conflict)

Blocked Notes: The employees upload returned 200 on the paced local retest. Its filename and parsed header survived reload, and the test job was cancelled through recent imports. The original 409 could not be reproduced with quota available.

<a id="bug-042"></a>

## [FIXED] BUG-042: A neighboring table cell intercepts clicks on the demo request conversion button

**Screen** Staff console / Demandes de démo

**Steps to reproduce**

1. Sign in to the local staff console as an administrator and open Demandes de démo.
2. Use a 1280 px wide desktop viewport.
3. Click the center of Créer l’entreprise on a synthetic request that has not been converted.

**Expected** A pointer click opens the company conversion dialog.

**Actual** Playwright scrolled the enabled button into view, then reported an overlapping table cell intercepting the pointer click at 805, 1,280 and 1,440 px. Focusing the same action and pressing Enter opened the expected dialog.

**Network and console** Playwright repeatedly reported “<td>…</td> intercepts pointer events”. The button measured 135 px wide. The pointer action made no conversion request and Chromium reported no JavaScript error.

Fix Summary:
The demo-request table now sizes columns to their contents, including the staff actions.
Pointer clicks opened the conversion form at 805, 1,280 and 1,440 px. A 1,280 px click converted a synthetic request, and its company and installer appeared after reload with zero browser errors.

<a id="bug-043"></a>

## [BLOCKED] BUG-043: POST /v1/op/chantiers.get 403 on Chantiers

**Screen** chantiers/chantiers

**Steps to reproduce**

1. Use the loopback demo company and open /a/chantiers/chantiers
2. Activate “Avancement” in Lots Panel and verify the resulting state.

**Expected** The action is verified through the local application with zero browser or HTTP errors.

**Actual** locator.waitFor: Timeout 3600ms exceeded.

**Network and console** POST /v1/op/chantiers.get 403 | Failed to load resource: the server responded with a status of 403 (Forbidden)

Blocked Notes: An entitled local owner created a new Fès chantier with a carpentry lot, set its progress to 45%, and matched the value after reload. The browser recorded zero errors. The original 403 did not recur in this company and role.

<a id="bug-044"></a>

## [FIXED] BUG-044: Supplier smart buttons overlap the save button on a long record name

**Screen** Comptabilité / Fournisseurs / fiche

**Steps to reproduce**

1. Open a saved supplier with a long name, such as QA comptabilite-fournisseurs Érable & Fils, in a 1,280 px wide viewport.
2. Edit the Ville field and click the center of Enregistrer manuellement.

**Expected** A pointer click saves the edited city and the new value is visible on reload.

**Actual** The save button is enabled and measures 26 px wide, but the middle section of the control panel covers its center. The save click does not reach the button.

**Network and console** Playwright timed out: an SVG with class o-smart__icon in .o-cp__middle intercepted pointer events. Browser hit testing confirmed the overlap at 1,280 px.

Fix Summary:
Long record names now truncate within the form header. The full name remains available on hover, and the save and discard buttons retain their space.
The long accounting supplier’s save button was covered at 1,280 px. Its center now receives pointer clicks at 390, 1,280 and 1,680 px. A city edit survived reload at each width with zero browser errors.
