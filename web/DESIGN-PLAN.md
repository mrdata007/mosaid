# Mosaid Web App — Redesign Plan (`web/`)

**Date:** 2026-11-21  
**Branch:** `gemini/app-design`  
**Scope:** Visual, navigation, and accessibility upgrade of the customer web app (`web/`, served at `app.mosaid.ma`). Layouts and ERP workflows stay intact (home app grid, control panel, lists, forms, kanban, settings, dialogs); this is a visual & navigation upgrade, not a rewrite.  
**Status:** **PLAN ONLY — waiting for approval from Ali and the lead before any code is written.**

---

## 1. Diagnosis: Why the App Feels "Too Bland" Today

Inspecting `web/src/styles/` (`brand-map.css`, `odoo-metrics.css`, `tokens.css`) and `web/src/shell/` against `landing/styles.css` shows why the app feels flat and disconnected from `mosaid.ma`:

1. **Generic system fonts instead of Mosaid's voice.** `odoo-metrics.css` sets `--o-font` to `-apple-system, Segoe UI, Roboto…`, ignoring the landing's **Archivo** (crisp geometric sans with expanded display headings) even though `archivo-latin-var.woff2` already ships in `landing/fonts/`.
2. **Clashing Odoo 17 teal (`#017e84`) vs Mosaid Indigo (`#3B2BF5`).** Only primary buttons were swapped to indigo; links, active tabs, statusbar steps, checkboxes, selection pills, and focus borders still use Odoo's `#017e84` teal and `#e6f2f3` wash.
3. **White-on-white top chrome.** The navbar is flat `#ffffff` with no bottom border, sitting directly above a white control panel, with a cold grey `#e7e9ed` home screen. There is none of the landing's warm indigo anchor (`#1C1466` deep band) or crisp cool-paper ground (`#EEEEF4` / `#F3F3F8`).
4. **Heavy shadows & dated 4 px corners.** Home tiles use a 6-layer grey drop shadow on `#e7e9ed`; buttons, inputs, cards, and dialogs all use tight `4px` corners instead of the landing's clean bordered surfaces (`1px solid #D9DAE6`) and generous radius scale (`8–18px`).
5. **Harsh solid badges with hidden status shapes.** Status pills use flat Bootstrap-style fills (`#28a745`, `#17a2b8`, `#e99d00`) while Mosaid's accessible colour+shape system (`Shape.tsx`) is hidden behind `data-mo-layer`.
6. **No obvious way back (Ali's #1 complaint).** Inside an app, the top-left button is just the current app's icon with no "Accueil" label and no visible Back button. On a phone, users inside a list or form have no clear back arrow to step out.
7. **No dark mode & cramped phone tables.** All colours are hardcoded light-only in `brand-map.css`, and wide list tables on phones rely on horizontal scrolling instead of readable stacked cards.

---

## 2. Design Inspiration (Layout & Feel Only — Zero Copying)

We reviewed 6 modern business apps for layout rhythm, clarity, and low-friction ergonomics:

| App | What works well for Mosaid | What we adapt (in Mosaid's own visual language) |
|---|---|---|
| **Pennylane** | Calm neutral canvas (`#F3F3F8`-like) framing crisp 1 px-bordered white documents; unmistakable primary CTA; tabular right-aligned amounts; clear invoice status pills. | Crisp bordered form sheets on `--mo-ground`, tabular `DH` figures, one dominant indigo action button per screen. |
| **Qonto** | Strong brand presence in the navigation chrome; calm, reassuring confirmation and security modals; scannable financial rows with clean stroke icons. | Deep Mosaid Indigo (`#1C1466`) top bar anchoring light work surfaces; calm, high-trust PIN step-up dialog with visual dots + clear reason. |
| **Linear** | Borders instead of heavy drop shadows; tight typographic hierarchy; fast breadcrumb + `Ctrl+K` search; disciplined dark mode where each surface steps cleanly in luminance. | Borders-first surfaces (`1px solid var(--mo-border)`), subtle hover borders, clean dark mode surface ladder (`#0E0E14` → `#161622` → `#1E1E2E`). |
| **Notion** | Effortless top-bar breadcrumbs showing exact location with 1-click jump to any parent; calm empty states with a single friendly action. | Persistent, clickable breadcrumb path + Back button on every screen; friendly empty states with icon + 1-line explanation + action button. |
| **Odoo 18** | Keeps the proven ERP muscle memory (home app grid, control panel, statusbar above document sheet, chatter) while modernising radii, spacing, and mobile back navigation. | Keep all Mosaid/Odoo layouts & flows intact; upgrade radii, borders, icons, and top-bar navigation so existing staff need zero retraining. |
| **Shopify Admin (Polaris)** | Built for busy merchants on desktop and phone: soft-tinted badges with icon + dark ink text (high contrast, never colour alone); mobile tables that stack into scannable cards. | Always-on status shape + tinted pill + word; phone list rows rendered as clean stacked cards with 44 px tap targets. |

---

## 3. Alignment With the Landing Site (`landing/styles.css`)

The app will feel like the natural continuation of `mosaid.ma` and `mosaid.ma/tarifs.html`:

- **Same typeface:** **Archivo** (variable `archivo-latin-var.woff2`, already in `landing/fonts/`) for Latin UI & expanded headings, paired with **IBM Plex Sans Arabic** (already shipped in `web/` via `@fontsource/ibm-plex-sans-arabic`) for Arabic. **Zero new npm packages, zero external font requests.**
- **Same brand palette:** Mosaid Indigo (`#3B2BF5`), Deep Indigo Band (`#1C1466`), Ink (`#0E0E14`), Ground (`#EEEEF4`), Paper (`#F3F3F8`), Border (`#D9DAE6`).
- **Same surface philosophy:** Crisp `1px` borders instead of drop shadows; shadows reserved strictly for floating layers (dropdowns, popovers, dialogs).
- **Same radius & stroke discipline:** Consistent radius scale (`6 / 8 / 14 / 18 / 999px`) and `1.8px` rounded-cap stroke icons.
- **Same Arabic & RTL discipline:** Logical CSS properties only (`inline-start` / `inline-end`), `letter-spacing: 0`, no uppercase, larger line-height (`1.65–1.75`), `<bdi dir="ltr">` / `.mo-money` for figures and `DH` amounts.

---

## 4. Design Tokens (`web/src/styles/`)

All visual values will live in `web/src/styles/tokens.css` (and mapped through `brand-map.css` / `odoo-metrics.css` so every existing component automatically inherits the upgrade without one-off styles).

### 4.1 Colours — Light & Dark Mode (WCAG AA Verified)

Theme switching: respects `prefers-color-scheme` by default or explicit user choice (`data-theme="light" | "dark"` stored in browser prefs, toggled from the User Menu / Profile).

#### Brand & Chrome
| Token | Light | Dark (`[data-theme="dark"]`) | Role & Contrast Check |
|---|---|---|---|
| `--mo-indigo` | `#3B2BF5` | `#6358FF` | Primary CTA, active accents. Light: `#FFF` on `#3B2BF5` = **7.37:1 (AA/AAA)**. Dark: `#FFF` on `#6358FF` = **5.05:1 (AA)**. |
| `--mo-indigo-hover` | `#2D1FD0` | `#7A70FF` | Primary button hover. |
| `--mo-indigo-press` | `#2217A3` | `#4E42E8` | Primary button active; text on `--mo-indigo-100` (Light: **9.91:1**). |
| `--mo-indigo-300` | `#A49DFB` | `#A49DFB` | Focus ring on dark chrome (**8.06:1** on `#0E0E14`, **7.15:1** on `#1C1466`). |
| `--mo-indigo-100` | `#E7E5FE` | `#26215C` | Selected row/tab tint, active badge wash, info pill bg. |
| `--mo-indigo-50` | `#F3F2FF` | `#1C1942` | Subtle hover wash, highlighted column/card tint. |
| `--mo-band` | `#1C1466` | `#130E45` | Deep Mosaid Indigo top bar & accent headers. `#FFF` on `#1C1466` = **13.8:1**. |
| `--mo-band-hover` | `#2B2187` | `#231B6B` | Hover state for items inside the deep indigo top bar. |
| `--mo-band-muted` | `#DCD9FF` | `#C7C3FA` | Secondary text/icons inside the top bar (**10.2:1** on `#1C1466`). |

#### Neutrals & Surfaces
| Token | Light | Dark | Role & Contrast Check |
|---|---|---|---|
| `--mo-ground` | `#EEEEF4` | `#0E0E14` | App canvas behind home grid, form sheets, settings panels. |
| `--mo-paper` | `#F3F3F8` | `#14141F` | Secondary canvas, inset table headers, sidebar backgrounds. |
| `--mo-surface` | `#FFFFFF` | `#1A1A28` | Primary cards, form sheets, table body, dialogs, control panel. |
| `--mo-surface-2` | `#F8F8FC` | `#222234` | Table hover row, grouped row header, search input fill. |
| `--mo-border` | `#D9DAE6` | `#2E2E45` | Structural 1 px borders on cards, sheets, tables, dividers. |
| `--mo-border-strong` | `#85879C` | `#636580` | Input borders, checkboxes, interactive outlines (**≥ 3.5:1** UI contrast). |
| `--mo-ink` | `#0E0E14` | `#F4F4FA` | Primary text & headings (**19.2:1** light / **16.5:1** dark). |
| `--mo-text-2` | `#3E4052` | `#C8CADB` | Body / secondary text (**10.3:1** light / **10.6:1** dark). |
| `--mo-muted` | `#5A5C70` | `#9A9DB5` | Meta labels, table headers, timestamps (**6.56:1** light / **6.2:1** dark). |
| `--mo-subtle` | `#6F7186` | `#8487A0` | Placeholders (**4.79:1** light / **4.7:1** dark). |
| `--mo-link` | `#2D1FD0` | `#A49DFB` | Links & clickable record refs (replaces Odoo teal `#017e84`; **8.9:1** light / **7.6:1** dark). |

#### Semantic Status (Colour + Shape + Word — Always Together)
| Status | Shape | Light (bg / ink / border) | Dark (bg / ink / border) | Contrast (ink on bg) |
|---|---|---|---|---|
| **Done / Paid / OK** | Circle `●` | `#DFF3E9` / `#075E39` / `#B7E3CE` | `#0D2E20` / `#7AE3B5` / `#19543B` | 6.79:1 / 9.8:1 |
| **Watch / Partial / Soon** | Triangle `▲` | `#FDEBD8` / `#7A4700` / `#F5CFA4` | `#362109` / `#FFC57A` / `#663E12` | 6.62:1 / 9.4:1 |
| **Late / Blocked / Error** | Square `■` | `#FDE6EA` / `#9E1029` / `#F5BCC6` | `#381018` / `#FF94A6` / `#6E1F2E` | 6.91:1 / 7.8:1 |
| **In Progress / Sent** | Loop `↻` | `#E7E5FE` / `#2217A3` / `#C7C2FD` | `#211B59` / `#C4BFFF` / `#3E349E` | 9.91:1 / 8.9:1 |
| **Draft (Brouillon)** | Two-tone doc | `#FFF4BF` / `#6B4400` / `1px dashed #6B4400` | `#332806` / `#FFE07D` / `1px dashed #D4A926` | 7.73:1 / 10.7:1 |
| **Neutral / Cancelled** | None / dot | `#ECECF2` / `#3E4052` / `#D9DAE6` | `#252536` / `#C8CADB` / `#3B3B54` | 8.66:1 / 9.2:1 |

### 4.2 Typography

- **Font families:**
  - `--mo-font-ui`: `"Archivo", "IBM Plex Sans Arabic", system-ui, -apple-system, sans-serif`
  - `--mo-font-display`: `"Archivo", "IBM Plex Sans Arabic", system-ui, sans-serif` (uses `font-stretch: 112%` on page/sheet titles and KPIs — subtler than landing's 125% hero so long French words like *Factures fournisseurs* never overflow).
  - **Bundling:** Copy `landing/fonts/archivo-latin-var.woff2` (90 kB) into `web/src/styles/fonts/` and declare `@font-face` in `fonts.css`, dropping unused `@fontsource/outfit` and `@fontsource/ibm-plex-sans` imports so total font weight actually *decreases* while keeping `@fontsource/ibm-plex-sans-arabic` (400, 600). Zero impact on the 250 kB JS first-load budget.
- **Type scale (Office desktop / Phone & coarse pointer):**
  - `--mo-text-xs`: `12px` / `13px` (badges, table headers, meta)
  - `--mo-text-sm`: `13px` / `14px` (secondary cells, hints, chatter timestamps)
  - `--mo-text-md`: `14px` / `15px` (body, table cells, inputs, buttons)
  - `--mo-text-lg`: `16px` / `17px` (breadcrumbs, dialog titles, app tile captions)
  - `--mo-text-xl`: `20px` / `20px` (section headings, KPI figures)
  - `--mo-text-2xl`: `26px` / `24px` (form record titles, e.g. `DV-2026-0211`)
- **Numbers & currency:** `font-variant-numeric: tabular-nums;` on all tables, totals, KPIs, and `.mo-money`.

### 4.3 Spacing, Radius, Borders, Elevation & Motion

- **Spacing (4 px grid):** `--mo-s-1: 2px`, `--mo-s-2: 4px`, `--mo-s-3: 8px`, `--mo-s-4: 12px`, `--mo-s-5: 16px`, `--mo-s-6: 20px`, `--mo-s-7: 24px`, `--mo-s-8: 32px`, `--mo-s-9: 40px`, `--mo-s-10: 48px`.
- **Radius scale (aligned with landing):**
  - `--mo-r-xs: 6px` (checkboxes, facets, small tags)
  - `--mo-r-s: 8px` (buttons, inputs, navbar items, dropdown items)
  - `--mo-r-m: 14px` (cards, form sheets, home app tiles, search panels)
  - `--mo-r-l: 18px` (dialogs, modals, phone menus)
  - `--mo-r-full: 999px` (status pills, avatars, counters)
- **Borders vs Shadows:**
  - Structural surfaces (cards, form sheets, table wrappers, home tiles, settings panes): `1px solid var(--mo-border)`, `box-shadow: none`.
  - Hover elevation on clickable cards/tiles: border shifts to `--mo-border-strong` or `--mo-indigo-300` (no heavy drop shadows).
  - Floating surfaces only (dropdowns, popovers, toasts): `0 8px 24px -4px rgba(14, 14, 20, .14), 0 0 0 1px var(--mo-border)`.
  - Dialogs: `0 24px 60px -12px rgba(14, 14, 20, .32), 0 0 0 1px var(--mo-border)`.
- **Focus rings:**
  - On light surfaces: `0 0 0 2px var(--mo-surface), 0 0 0 4px var(--mo-indigo)`.
  - On deep indigo top bar / dark surfaces: `0 0 0 2px var(--mo-band), 0 0 0 4px var(--mo-indigo-300)`.
- **Icon style:**
  - Uniform `1.8px` stroke, `stroke-linecap="round"`, `stroke-linejoin="round"`, `fill="none"`.
  - Optical sizes: `16px` inline/button, `20px` navbar/section, `24px` phone top bar & empty state headers.
  - Directional icons (back arrows, chevrons) carry `.mo-mirror` so `[dir="rtl"] .mo-mirror { transform: scaleX(-1); }`.
- **Tap targets & Motion:**
  - Desktop office controls: `36px` height (up from cramped `32px`).
  - Phone (`< 48em`) / `(pointer: coarse)`: **minimum `44px × 44px`** on every button, nav link, icon button, and back arrow.
  - `[data-density="touch"]` (shop floor / kiosk): `56px` minimum.
  - Transitions: `120ms` fast / `220ms` slow with `cubic-bezier(.2, .7, .2, 1)`, forced to `0ms` under `@media (prefers-reduced-motion: reduce)`.

---

## 5. Navigation Upgrade (Solving "No Way Back")

> **Ali:** *"there is no button to go back when you are in an app"*

Every single screen in the app — lists, forms, previews, settings, `/profil`, `/abonnement`, custom app screens, and error/no-access screens — will provide **three clear, predictable ways to navigate back**:

### 5.1 Always-Reachable Home (App Grid) Button
- **Where:** Inline-start of the deep-indigo top bar on every screen.
- **Look:** A crisp 3×3 app-grid icon (`⊞`) paired with the Mosaid mark on `/` or **"Accueil" / "الرئيسية"** label when inside an app (on desktop; on phone, a clear `44×44px` `⊞` button with `aria-label="Accueil"`).
- **Why:** Previously, the top-left button showed only the current app's icon with no affordance that clicking it returns to the app grid. Making the grid icon + "Accueil" explicit removes all guesswork for low-literacy users.

### 5.2 Visible Back Button + Breadcrumb Trail on Every Screen
- **Desktop (`≥ 48em`):**
  - **Top bar** shows: `[ ⊞ Accueil ]` `|` `[ App Icon + App Name ]` + app section menus (`Commandes`, `Facturation`, `Configuration`…) + right-aligned quick search button (`Rechercher` + `Ctrl+K`), systray (activities, alerts), theme/language & user menu.
  - **Control panel (on every app screen)** starts with a clear **`← Retour`** button (secondary bordered pill/button with a left arrow icon, `min-height: 36px`) right before the clickable **Breadcrumb trail**:
    - On a list screen (e.g. Ventes › Devis): `← Accueil` (goes to `/`) + breadcrumb `Ventes › Devis`.
    - On a form screen (e.g. Devis › DV-2026-0211): `← Devis` (returns to the exact list URL + filters/page stored in `location.state.from`, or `/a/:app/:action`) + breadcrumb `Ventes › Devis › DV-2026-0211`.
    - On a preview (`/apercu`) or sub-screen (import, settings, profile, subscription): `← Retour` steps back to the parent record or `/`.
  - **Never traps the user:** If opened via a deep link (no history), Back deterministically navigates to the logical parent (Record → List → Home Grid `/`), never to an external site.
- **Phone (`< 48em`):**
  - **Top bar** (`56px` height, deep indigo `#1C1466`) has a fixed, uncluttered 4-slot layout:
    1. **Back arrow button (`44×44px`)** at inline-start (`←` in FR, `→` in AR) — visible on *every* screen except `/` Home Grid. Tapping it goes to the parent screen (Record → List → Home Grid).
    2. **Current app/screen title** (truncated cleanly with ellipsis, high-contrast white).
    3. **App sections menu (`☰`)** (if inside an app with multiple sections) + **Home grid button (`⊞`, `44×44px`)** so the user can always jump straight to all apps in 1 tap from deep inside any form.
    4. **User avatar (`44×44px`)**.
  - On the **Home Grid (`/`)**, the Back arrow is replaced by the Mosaid mark + wordmark.

```
DESKTOP TOP BAR (#1C1466):
┌──────────────────────────────────────────────────────────────────────────────┐
│ [⊞ Accueil]  │  [Icon] Ventes   Commandes ▾   Produits ▾   Facturation ▾    │  [🔍 Rechercher]  [⏰] [🔔] [A] │
└──────────────────────────────────────────────────────────────────────────────┘
CONTROL PANEL (#FFFFFF, 1px bottom border):
┌──────────────────────────────────────────────────────────────────────────────┐
│ [← Retour]   Ventes › Devis › DV-2026-0211   [+ Nouveau]    [Search bar...]  │  1–20 / 48  [‹ ›]  [≡][⊞][📅] │
└──────────────────────────────────────────────────────────────────────────────┘

PHONE TOP BAR (< 48em, #1C1466, 56px):
┌──────────────────────────────────────────────┐
│ [←]  Devis                    [☰]  [⊞]  [A]  │
└──────────────────────────────────────────────┘
```

---

## 6. Component-by-Component Redesign

### 6.1 Home App Grid (`HomeGrid.tsx`, `shell.css`)
- **Canvas:** Warm cool-paper `--mo-ground` (`#EEEEF4` light / `#0E0E14` dark) instead of flat `#e7e9ed`.
- **Greeting / quick-jump header:** A clean centered header strip above the grid with the user's greeting (`Bonjour, Ali` / `مرحباً، علي`) and a prominent **"Rechercher une fiche…"** (`Ctrl+K`) pill input (styled like the landing's `.ask` bar) so staff can jump straight to a client, quote, or invoice without hunting through apps.
- **App tiles:**
  - White (`--mo-surface`) cards with `1px solid var(--mo-border)`, `border-radius: var(--mo-r-m)` (`14px`), **no 6-layer grey shadow**.
  - Larger, clearer icon container (`56px` inside a generous `132×124px` tile on desktop; 3-column grid on phone with `≥ 44px` comfortable touch area), soft tinted backing in the app's categorical hue (`10%` tint of `--mo-app-*`), crisp stroke/brand icon.
  - Caption in Archivo `500` `14px` `--mo-ink` (2-line clamp max so longer Arabic/French app names like *Marchés publics* or *الصفقات العمومية* don't get brutally truncated).
  - Hover/focus: border turns `--mo-indigo-300`, subtle `translateY(-2px)` lift, tinted background wash `--mo-indigo-50`.

### 6.2 Top Bar & Menus (`Navbar.tsx`, `Dropdown.tsx`, `shell.css`)
- **Top bar:** `52px` desktop / `56px` phone, deep Mosaid Indigo `--mo-band` (`#1C1466` light / `#130E45` dark), white text, subtle bottom hairline.
- **Section menus:** Pill-shaped hover (`--mo-band-hover`, radius `--mo-r-s`), clear chevron icon next to dropdown sections, active section underlined/highlighted with `--mo-indigo-300`.
- **Dropdown menus:** `--mo-surface`, `1px solid var(--mo-border)`, `--mo-r-m` (`14px`), subtle floating shadow, `38px` item height (`44px` on phone), clear section headers in `--mo-muted` `12px` semibold.
- **User menu:** Adds a clean **Theme toggle (Clair / Sombre)** and **Language switch (FR / AR)** directly in the menu alongside Profile, Quick Search, and Logout.

### 6.3 List Views (`ListView.tsx`, `ListTable.tsx`, `list.css`, `ControlPanel.tsx`)
- **Control panel:** White `--mo-surface` with `1px solid var(--mo-border)` bottom divider, comfortable `12px 20px` padding.
  - Primary **"Nouveau"** button gets a clear `+` icon (`+ Nouveau` / `+ جديد`), `36px` height (`44px` phone), solid `--mo-indigo`.
  - Search box: rounded `--mo-r-s` (`8px`), `--mo-surface-2` subtle fill, crisp `--mo-border-strong` focus ring in `--mo-indigo` (no more Odoo teal). Active filter/group facets use `--mo-indigo-100` background + `--mo-indigo-press` text.
  - View switcher & pager: grouped segmented control with `1px solid var(--mo-border)`, active view highlighted in `--mo-indigo-100` + `--mo-indigo-press`.
- **Data table (desktop):**
  - Sits inside a clean bordered container on `--mo-ground` (with `16px` outer margin on desktop, `border-radius: var(--mo-r-m)`, `1px solid var(--mo-border)`, `--mo-surface` background) — like Pennylane & Shopify Admin, giving the data room to breathe instead of edge-to-edge grey lines.
  - Sticky header row: `--mo-paper` background, `12px` semibold `--mo-muted`, subtle uppercase in FR (never in AR).
  - Body rows: `46px` height (up from cramped `41px`), `1px solid var(--mo-border)` dividers, `--mo-indigo-50` hover, `--mo-indigo-100` selected state with `3px` inline-start indigo accent bar.
  - Amounts: right-aligned (`text-align: end`), `.mo-money` (`tabular-nums`, `direction: ltr`), semibold `--mo-ink`.
  - Selection bar: floating or inline indigo-tinted bar (`--mo-indigo-50` + `1px solid --mo-indigo-300`) with clear icon+text buttons (`Imprimer`, `Exporter`, `Dupliquer`, `Supprimer`).

### 6.4 Forms (`FormView.tsx`, `Statusbar.tsx`, `LinesEditor.tsx`, `form.css`)
- **Canvas:** `--mo-ground` behind a centered white `--mo-sheet` (`max-width: 1180px`, `border-radius: var(--mo-r-m)`, `1px solid var(--mo-border)`, `24px 28px` padding).
- **Action & Statusbar:** Sticky bar above the sheet with:
  - Left: big, unmistakable **primary workflow button** (e.g. `✓ Confirmer`, `✓ Valider`, `💳 Enregistrer un paiement`) with an icon + clear label, followed by secondary bordered buttons (`Imprimer`, `Aperçu`, `Annuler`).
  - Right: modernized **Statusbar pipeline** — clean pill-segmented steps (`Brouillon` → `Envoyé` → `Confirmé` → `Facturé`) with current step in `--mo-indigo-100` + `--mo-indigo-press` text + `1px solid --mo-indigo-300` (replacing Odoo's fragile rotated-square teal arrows).
- **Form header & fields:**
  - Record title (`DV-2026-0211`) in Archivo `600`, `26px`, `font-stretch: 112%`.
  - Smart buttons (e.g. `Factures (2)`, `Livraisons (1)`): bordered `--mo-r-s` cards with icon in `--mo-indigo`, big tabular count, clear label.
  - Inputs: replace invisible hover-only underlines with subtle, clear field boxes (`background: var(--mo-surface-2)` when editable, `1px solid var(--mo-border)` resting, `1px solid var(--mo-indigo)` + soft ring on focus; read-only fields stay clean text without borders). Much easier for shop/site staff to see where to tap and type!
  - Tabs (`Lignes`, `Autres infos`, `Pièces`): clean underline indicator in `--mo-indigo` (`2px`), `40px` height (`44px` phone).
  - Lines table & Totals box: crisp bordered lines table with `+ Ajouter une ligne` button; right-aligned Totals card on `--mo-surface-2` with bold `Total TTC` in `20px` Archivo.
  - Dirty / Unsaved indicator: explicit floating or control-panel `Enregistrer` (primary indigo) + `Annuler` buttons with icons so staff never miss the tiny Odoo cloud-upload icon.

### 6.5 Buttons (`states.css`, `form.css`)
Low-literacy friendly: **clear icons next to key actions**, generous padding, crisp active press feedback (`translateY(1px)`).
- **Primary (`.o-btn--primary`):** `--mo-indigo` fill, `#FFFFFF` text, `min-height: 36px` (`44px` phone), `border-radius: var(--mo-r-s)`. One clear main action per screen/bar.
- **Secondary (`.o-btn--secondary`):** `--mo-surface` fill, `1px solid var(--mo-border-strong)`, `--mo-ink` text, hover `--mo-surface-2`.
- **Soft / Light Primary (`.o-btn--light-primary`):** `--mo-indigo-100` fill, `--mo-indigo-press` text, `1px solid --mo-indigo-300`.
- **Danger (`.o-btn--danger`):** `--mo-danger-bg` fill with `--mo-danger-ink` text + `1px solid --mo-danger` for destructive confirmations (solid `--mo-danger` + `#FFF` inside final confirm modal).
- **Ghost / Back button (`.o-btn--ghost`):** transparent fill, `--mo-text-2` text, hover `--mo-paper`.

### 6.6 Badges & Status Pills (`list.css`, `Shape.tsx`, `shape.css`)
- **Always colour + shape + word (never colour alone):** Remove the `[data-mo-layer]` hiding rule on `.o-badge .mo-shape` so every status badge displays its Mosaid shape (`●` OK, `▲` Watch, `■` Late/Danger, `↻` In Progress, two-tone doc Draft) alongside the label.
- **Soft tinted pills:** Replace harsh solid Bootstrap pills (`#28a745`, `#17a2b8`, `#e99d00`) with high-contrast soft-tinted pills (`--mo-ok-bg` / `--mo-ok-ink`, `--mo-warn-bg` / `--mo-warn-ink`, `--mo-danger-bg` / `--mo-danger-ink`, `--mo-info-bg` / `--mo-info-ink`, and `--mo-draft-bg` / `--mo-draft-ink` with `1px dashed` border).
- **Sizing:** `padding: 4px 10px`, `border-radius: 999px`, `font-size: 12px`, `font-weight: 600`, `1px` subtle matching border. Readable at a glance in both light and dark mode.

### 6.7 Dialogs — Including the PIN Step-Up Dialog (`Dialog.tsx`, `StepUpDialog.tsx`, `dialog.css`, `auth.css`)
- **Standard dialogs:** `border-radius: var(--mo-r-l)` (`18px`), `1px solid var(--mo-border)`, backdrop `rgba(14, 14, 20, .55)` with subtle `backdrop-filter: blur(2px)`. Header with Archivo `600` `18px` title and `36×36px` (`44px` phone) rounded close button (`×`). Footer with right-aligned secondary + primary action buttons.
- **PIN Step-Up Dialog (`StepUpDialog.tsx` + `PinField.tsx`):**
  - Mosaid's signature security moment (triggered before payments, invoice validation, user changes).
  - Top accent: deep indigo `#1C1466` or `--mo-indigo-50` header badge with a **Lock/Shield icon** (`24px` in `--mo-indigo`) so staff immediately recognise "code PIN requis" even without reading the whole sentence.
  - Clear, large 6-slot (or `PIN_LENGTH`) visual PIN display with big `52px` input target, high-contrast dots/digits, clear inline error banner (`--mo-danger-bg` + square icon + plain sentence).
  - Full-width `48px` primary **"Confirmer"** button (with check icon) and clear secondary **"Annuler"** button below.
  - Works seamlessly on phone keyboards (`inputMode="numeric"`, auto-focused, never obscured by the soft keyboard).

### 6.8 Empty States, Loading Skeletons & Toasts (`states.tsx`, `states.css`)
- **Empty states:** Centered card on `--mo-surface` (`max-width: 440px`, `1px solid var(--mo-border)`, `border-radius: var(--mo-r-m)`, `32px` padding) with a soft `--mo-indigo-50` `56px` icon disc, Archivo `600` `18px` title, 1-line helpful sentence in `--mo-text-2`, and a clear primary CTA button (`+ Créer un devis`, etc.) when creation is allowed.
- **Loading skeletons:** Smooth, subtle `--mo-paper` → `--mo-border` shimmer (`prefers-reduced-motion: reduce` disables animation).
- **Toasts:** Rounded `--mo-r-m` (`14px`), `1px solid var(--mo-border)` + `3px` inline-start status accent bar (green for saved, red for error, indigo for info), status shape icon, and `44px` close target on phone.

### 6.9 Tables on Phone (`< 640px` / `< 48em`)
Today, wide tables on a 390 px phone force horizontal scrolling and tiny tap targets.
- **Responsive card-list transformation (`@media (width < 40em)`):**
  - Table `<thead>` is hidden visually (kept accessible or replaced by a compact sort/select bar).
  - Each `<tr>` becomes a **clean bordered card** (`background: var(--mo-surface)`, `border: 1px solid var(--mo-border)`, `border-radius: var(--mo-r-m)`, `padding: 12px 14px`, `margin-block-end: 8px`).
  - **Card hierarchy (scannable in 1 second):**
    - **Top row:** Primary identifier (e.g. `DV-2026-0211` or Article name, bold `15px`) at inline-start + **Status badge** (colour + shape + word) at inline-end.
    - **Middle row:** Partner / secondary label (`--mo-text-2`, `14px`) + date (`--mo-muted`, `13px`).
    - **Bottom row:** Key figure (e.g. `Total TTC: 42 500,00 DH` in bold `.mo-money` `16px`) + subtle chevron `›` showing the whole card is tappable (`min-height: 72px`).
  - Optional checkbox sits cleanly in the top-start corner (`44×44px` hit area) only when selection is active or tapped.
  - Grouping rows render as full-width sticky section dividers (`--mo-paper`).

### 6.10 Arabic Right-to-Left (`dir="rtl"`, `lang="ar"`)
- **100% logical CSS properties** (already enforced by `stylelint` in `web/.stylelintrc.json`: no `left`, `right`, `margin-left`, etc.).
- **Typography rules (matching `landing/styles.css`):**
  - `:lang(ar)` sets `letter-spacing: 0 !important;` and `text-transform: none !important;` (Arabic letters join and must never be tracked or uppercased).
  - `html:lang(ar)` bumps body size `+1px` (`15px` desktop / `16px` phone) and line-height to `1.65` for comfortable Arabic reading.
  - `font-stretch: 100%` on Arabic headings (IBM Plex Sans Arabic is not variable-width).
- **Numbers & currency:** Every amount (`DH` / `درهم`), reference code (`DV-2026-0211`), date, phone number, and PIN input uses `direction: ltr; unicode-bidi: isolate;` (`.mo-money` / `<bdi dir="ltr">`).
- **Mirrored directional icons:** Back arrow (`←` → `→`), breadcrumb chevrons (`›` → `‹`), pager arrows, and sort/expand carets flip automatically via `[dir="rtl"] .mo-mirror { transform: scaleX(-1); }`. Non-directional icons (search magnifier, clock, bell, check, lock, home grid) do **not** mirror.
- **Navigation in RTL:** Home grid (`⊞`) and Back arrow (`→`) sit on the **right** (inline-start); user menu and systray sit on the **left** (inline-end).

---

## 7. Implementation & Verification Strategy (Step 2 — After Approval)

### 7.1 CSS & Test Architecture Notes
- **Token-first, zero one-off styles:** All colours, radii, borders, typography, and spacing live in `web/src/styles/tokens.css`, `brand-map.css`, and `odoo-metrics.css`. Component CSS files (`shell.css`, `list.css`, `form.css`, `dialog.css`, `states.css`, `auth.css`, `settings.css`) consume only `--mo-*` / `--o-*` variables and remain compliant with `stylelint`.
- **`styles.test.ts` & replica tests:** Today `web/src/styles/styles.test.ts` asserts the old Odoo 17 replica values (`#017e84` teal, system font stack, hidden status shapes, white navbar). In Step 2, we will update `styles.test.ts` to enforce the **new Mosaid design tokens** (Archivo + IBM Plex Sans Arabic, Mosaid indigo roles, light+dark tokens, visible status shapes, logical properties) while keeping `web/`-only changes (not touching `design/tokens.css` unless requested — or we update the test to check `web/src/styles/tokens.css` directly since the rule is `web/` only).
- **Bundle budget:** Copying `archivo-latin-var.woff2` into `web/src/styles/fonts/` and removing `@fontsource/outfit` + `@fontsource/ibm-plex-sans` keeps JS first-load well under the **250 kB gzip** budget (`npm run build` checks `tools/bundle-budget.mjs`).

### 7.2 Quality & Accessibility Gates
- `npm test` (full Vitest suite in `web/`)
- `npm run lint` (`oxlint` + `stylelint` logical-properties & token-only rules)
- `npm run typecheck` (`tsc --noEmit`)
- `npm run build` (must stay ≤ 250 kB gzip first load)
- Existing Playwright E2E suite (visual baselines updated only after inspecting every diff)
- Contrast AA audit across Light & Dark, FR & AR (automated check on all semantic token pairs + Playwright DOM check)
- Keyboard focus & `prefers-reduced-motion` check

### 7.3 Before / After Screenshot Matrix (Step 2)
Saved to `test-reports/app-design/` on the reports branch, documented in `READY-app-design.md`:

| # | Screen | Viewports | Languages |
|---|---|---|---|
| 1 | Home App Grid (`/`) | Desktop (1440×900) + Phone (390×844) | FR + AR (RTL) |
| 2 | List view (e.g. Ventes › Devis) | Desktop + Phone (stacked cards) | FR + AR |
| 3 | Quote Form (Devis form + statusbar + lines) | Desktop + Phone | FR + AR |
| 4 | Invoice Form (Facture + payment status) | Desktop + Phone | FR + AR |
| 5 | Stock / Inventaire | Desktop + Phone | FR + AR |
| 6 | Tenders / Marchés publics | Desktop + Phone | FR + AR |
| 7 | Settings (`Paramètres`) | Desktop + Phone | FR + AR |
| 8 | PIN Step-Up Dialog (`StepUpDialog`) | Desktop + Phone | FR + AR |

Plus Light & Dark mode captures for key screens.

---

## 8. Decisions for Ali & the Lead Before Building

Please confirm these 4 quick calls before Step 2 starts:

1. **Top bar colour:** **Deep Mosaid Indigo (`#1C1466`)** (recommended — matches the landing's signature dark bands and immediately gives the app warmth and Mosaid identity) vs **Crisp White (`#FFFFFF`)** with a `1px` bottom border and indigo accents?
2. **Dark mode default:** Respect the device's OS setting (`prefers-color-scheme`) with a manual toggle in the User Menu, OR default to **Light mode** with an opt-in toggle in the User Menu? (Recommended: **Light default + opt-in toggle**, so shared shop/office screens always look consistent until a user switches.)
3. **Home grid greeting bar:** Include the greeting + quick-search (`Rechercher une fiche…`) bar above the app tiles (recommended — makes home feel warm and immediately useful), OR keep only the app tiles on `--mo-ground`?
4. **Odoo replica gate (`e2e:replica` / `styles.test.ts`):** Confirm we retire the old Odoo-17 pixel-replica assertions in `web/src/styles/styles.test.ts` (keeping `web/`-only, never touching `design/tokens.css` or server files) and replace them with Mosaid design-system assertions.
