# READY-arabic-app.md

- **Branch:** `gemini/arabic-app` (cut from `origin/main` @ `a6d20d7`)
- **Scope:** `web/` only (zero server, SQL, or migration changes; zero new npm packages; zero downloaded fonts — uses the already-bundled `@fontsource/ibm-plex-sans-arabic`)

---

## 1. What's Covered

1. **Full Arabic i18n Catalogues (`web/src/i18n/ar/*.json`):**
   - Mirrored all **24/24** French JSON catalogues in Modern Standard Arabic as used by Moroccan SMEs (matching `landing/ar.html` / `landing/ar-tarifs.html` tone and glossary: `ICE`, `RC`, `IF`, `CNSS`, `RIB`, `TVA` / `الضريبة على القيمة المضافة`, `شيك`, `كمبيالة`, `عرض أثمان`, `فاتورة`, `إشعار دائن`, `وصل التسليم`, `الصفقات العمومية`, `الكشف التفصيلي`, `الكفالة`, `الاقتطاع الضامن`, `الأوراش`, `الحضور`, `الصندوق`).
   - Preserved all `{{...}}` / `{...}` placeholders, all plural suffixes (`_one`, `_other`, `_zero`, etc.), Western digits (`0-9`), and `DH` / `درهم` currency formatting (zero literal ISO currency code, passing `no-mad.test.ts`).
2. **Lazy Arabic Loading, Persistence & `dir="rtl"` Switching:**
   - `web/tools/i18n-labels.mjs` & `web/src/i18n/labels.d.ts`: added `virtual:i18n-labels-ar` (dynamically imported only when Arabic is selected), keeping first-load FR bundle at **198.7 kB / 250.0 kB** (`no-admin-in-app` clean).
   - `web/src/i18n/direction.ts`: added `AppLanguage` (`'fr' | 'ar'`), `?lang=ar|fr` URL override, `ui.lang` persistence via centralized `web/src/lib/prefs.ts` (passes `no-token-storage.test.ts`), and `applyDirection()` setting both `dir="rtl"` and `lang="ar"` on `<html>`.
   - `web/src/i18n/index.ts` & `web/src/main.tsx`: added lazy `ar` loaders for core + all 19 app namespaces, `setLanguage()`, `react: { bindI18n: 'languageChanged loaded', bindI18nStore: 'added' }` (so synchronously mounted views re-render immediately when a lazy Arabic chunk finishes loading), and Arabic pre-mount loading when saved or requested via `?lang=ar`.
   - `web/src/styles/base.css`: added `html[lang="ar"] { font-family: "IBM Plex Sans Arabic", var(--o-font); }`. All CSS remains 100% logical properties (verified by `stylelint` and visual RTL inspection).
3. **UI Language Switchers (`web/src/i18n/LanguageSwitch.tsx`, `language-switch.css`):**
   - **Top-bar User Menu** (`web/src/shell/Navbar.tsx`): 1-click `العربية` / `Français` menu item on every screen.
   - **Paramètres généraux** (`web/src/apps/parametres/general.tsx`): dedicated Language section with `Français` / `العربية` toggle buttons.
   - **Mon profil** (`web/src/shell/ProfilePage.tsx`): Language card so non-admin users can also switch from `/profil`.

---

## 2. Key Counts (`fr/` vs `ar/` — 100% Parity)

| File | `fr/` Leaf Keys | `ar/` Leaf Keys | Missing | Extra | Placeholder Mismatches |
|---|---:|---:|---:|---:|---:|
| `accueil.json` | 68 | 68 | 0 | 0 | 0 |
| `achats.json` | 250 | 250 | 0 | 0 | 0 |
| `admin.json` | 337 | 337 | 0 | 0 | 0 |
| `auth.json` | 171 | 171 | 0 | 0 | 0 |
| `chantiers.json` | 232 | 232 | 0 | 0 | 0 |
| `common.json` | 21 | 21 | 0 | 0 | 0 |
| `compta.json` | 589 | 589 | 0 | 0 | 0 |
| `contacts.json` | 35 | 35 | 0 | 0 | 0 |
| `crm.json` | 186 | 186 | 0 | 0 | 0 |
| `documents.json` | 283 | 283 | 0 | 0 | 0 |
| `employes.json` | 117 | 117 | 0 | 0 | 0 |
| `fabrication.json` | 226 | 226 | 0 | 0 | 0 |
| `inbox.json` | 189 | 189 | 0 | 0 | 0 |
| `inventaire.json` | 318 | 318 | 0 | 0 | 0 |
| `marches.json` | 1,632 | 1,632 | 0 | 0 | 0 |
| `parametres.json` | 573 | 573 | 0 | 0 | 0 |
| `plan.json` | 23 | 23 | 0 | 0 | 0 |
| `pointage.json` | 210 | 210 | 0 | 0 | 0 |
| `poste.json` | 56 | 56 | 0 | 0 | 0 |
| `projet.json` | 296 | 296 | 0 | 0 | 0 |
| `shell.json` | 81 | 81 | 0 | 0 | 0 |
| `ventes.json` | 990 | 990 | 0 | 0 | 0 |
| `verification.json` | 181 | 181 | 0 | 0 | 0 |
| `views.json` | 453 | 453 | 0 | 0 | 0 |
| **TOTAL (24 files)** | **7,517** | **7,517** | **0** | **0** | **0** |

---

## 3. Tests & Verification

- **`web/src/i18n/arabic.test.tsx`** (27/27 passed): checks file parity, exact 1-to-1 leaf key parity (both directions), non-empty strings, exact placeholder parity across all 24 JSON files, `setLanguage('ar')` setting `dir="rtl"` + `lang="ar"` + `ui.lang` persistence, and `LanguageButtons` click behavior.
- **Full `web` vitest suite:** 1,945+ tests passed (`no-token-storage.test.ts` 2/2, `consent.test.tsx` 28/28, `i18n.test.tsx` 14/14, `lazy-ns.test.ts`, `no-mad.test.ts`, `styles.test.ts` all pass; only 4 pre-existing unrelated Casablanca Nov-2026 ICU tzdata tests fail on this Linux VM's Node 24 ICU bundle: `admin/__tests__/demo.test.tsx:178`, `comptabilite/__tests__/rapports.test.tsx:84`, `pointage/__tests__/logic.test.ts:41`, `views/chatter/__tests__/chatter.test.tsx:39`).
- **`npm run typecheck`:** PASS (0 errors).
- **`npm run lint` (`oxlint --deny-warnings` + `stylelint`):** PASS (0 warnings, 0 errors).
- **`npm run build`:** PASS (`first load total: 198.7 kB / 250.0 kB`, `no-admin-in-app` clean).
- **Playwright E2E (`web/e2e/arabic.spec.ts`):** 14/14 passed (desktop `1280×631` + phone `390×844`).

---

## 4. Screenshots (on branch `gemini/reports-round-2`, `test-reports/arabic/`)

- `01-home-desktop.png` / `01-home-phone.png` — Home app grid in Arabic RTL
- `02-quote-desktop.png` / `02-quote-phone.png` — Quote form (`DV-2026-1042`) in Arabic RTL
- `03-invoice-desktop.png` / `03-invoice-phone.png` — Customer invoice form (`FA-2026-0009`) in Arabic RTL
- `04-stock-desktop.png` / `04-stock-phone.png` — Stock on hand list in Arabic RTL
- `05-tenders-desktop.png` / `05-tenders-phone.png` — Public tenders Kanban (`الصفقات العمومية`) in Arabic RTL
- `06-settings-desktop.png` / `06-settings-phone.png` — General Settings with the Arabic language switcher in Arabic RTL

---

## 5. Anything Left in French & Why

- **Server/customer data & fixture content** (e.g. `Atelier Atlas`, `Table en noyer`, `Tapis Ourika`, `Commune Démo`, `Unité`, `kg`, `Secteur A, classe 4`, `DV-2026-1042`): intentionally never translated (comes from the database / customer data).
- **Legal/tax acronyms & brand/format names** (`ICE`, `RC`, `IF`, `CNSS`, `RIB`, `TVA` in compact headers, `DH`, `HT`/`TTC` parenthetical hints, `PIN`, `QR`, `PDF`, `Excel`, `CSV`, `Mosaid`, `Said`, `Claude`, `ChatGPT`, `Odoo`): kept as universally used by Moroccan accountants and SMEs.
- **Chatter/calendar long month names (`16 novembre 2026`)**: formatted via `Intl.DateTimeFormat(LOCALE)` where `LOCALE = 'fr-MA'` to guarantee Western digits (`0-9`) and Casablanca time (`Africa/Casablanca`). Short numeric dates (`16/11/2026`) and amounts (`17 040,00 DH`) render in Western digits with Moroccan spacing.
- **Back-office admin site (`web/src/admin/i18n.ts`)**: `web/src/i18n/ar/admin.json` is fully translated (337/337 keys), while the internal Mosaid staff admin portal (`admin.html`) remains French-default until staff language switching is requested.
