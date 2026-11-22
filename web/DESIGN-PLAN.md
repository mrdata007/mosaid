# Mosaid customer app · design proposal

## Approved follow-up for the whole ERP

Each live app uses its own recognisable symbol on the same indigo gradient as the Accueil hero. The app grid and the navigation rail share that symbol and label. Lists, forms, boards, settings, field tools and dialogs retain their existing routes, permissions and actions.

In the customer ERP, neighboring cards share a row and stretch to the height of the tallest card in that row. On a narrow screen the next row starts when a card would become hard to read. Short lists show available sibling destinations from the same menu. Empty searches offer to clear the filters, and an empty board lane names its state. Dashboard content follows the member’s actual access and records.

On desktop, the second dashboard reference places the profile gradient at the top of the trailing column. The signed-in member’s profile and upcoming activities occupy that panel. A separate Mosaid IA card below it opens the existing owner voice experience. On phones, Mosaid IA follows the hero, before the figures. Arabic mirrors the columns and gradient accents.

The review gallery covers every action registered in the ERP and the additional catalogue-only products. Hidden modules and unbuilt products have standalone, bilingual design mockups with sample records. The reports edition includes an actual French desktop capture of each live action. The implementation and gallery source belong on `codex/app-design`. The screenshots stay on the local `codex/app-design-reports` branch.

**Selected design.** Match UIX Maruf Hossen’s Student Management Dashboard on the desktop Accueil screen. Use its composition, proportions, card shapes, control placement and illustration treatment with Mosaid’s identity and real business data. The same shell frames the Applications grid, lists and forms. Staff can always see **Retour** and **Applications**. [Selected shot](https://dribbble.com/shots/27615859-Student-Management-Dashboard-UI-UX-Education-Admin-Panel-Design) · [Full dashboard preview](https://cdn.dribbble.com/userupload/48594081/file/11855582d17aaf484e1f2f1af28faafc.png)

**Review scenario.** On a phone, open Ventes, find a devis, open it, return to the same filtered list, then go straight to Inventaire via Applications. Repeat in Arabic. Someone who recognises the grid, arrow and app drawings should be able to do this without opening a menu or reading a help message.

## Desktop reference and Mosaid equivalents

Measurements below are approximate image pixels in the author’s full preview scaled to 1300 × 940. Use its inner app frame for comparison. The cream-to-green area around the smaller cover image belongs to the presentation canvas. In the app, the workspace fills the browser and scrolls naturally on a shorter display.

| Reference region | Geometry at 1300 px | Mosaid content and treatment |
|---|---|---|
| Navigation rail | From x≈22 to 249, inset 22 px from top and bottom. Rounded white panel, wordmark and collapse control, icon-and-word links, tinted current row. A small gradient tile sits above the bottom utilities. | Mosaid mark and wordmark at the reading start. Use the existing permitted app destinations, then Settings and Sign out where available. Use the gradient tile for an actionable existing notice when one is present. |
| Utility header | Content starts near x=272. Title and date at the start, pill search and round microphone centrally, theme controls, notifications and a profile capsule at the end. A fine divider runs below the row at y≈92. | Use the translated current title and local date, Mosaid global search, available voice action, light/dark controls, notices and signed-in profile. Integrate the small Back and Applications controls into the title/breadcrumb area. Keep an icon and a visible label for the grid. |
| Feature banner | At x≈272, y≈115, width≈1006, height≈168. A small context label, two-line title and light CTA are aligned to its start. A compact isometric drawing of bars and gears occupies the opposite fifth. | Use the current workspace or company name, a concise heading about the user’s work and a permitted destination such as “Voir les devis”. Render the bars, plinth and gears in Mosaid indigo, lavender and white. The illustration is decorative. |
| Four headline metrics | Four equal white cards, approximately 238 × 152 with 18–20 px gaps. A coloured circle sits at top-start, a small pill at top-end, then a short label and a bold value underneath. | Use the first four granted headline figures from Accueil in existing order, for example receivables, payables, cash and checks awaiting review. The corner chip represents a known state or period. Use additional granted figures below. Fewer available figures reflow across the row. |
| Analysis row | Two panels at y≈480, approximately 700 and 285 px wide with a 22 px gap. The wide panel has a heading, a compact range selector, a faint upper wash and a chart. The narrow panel has a headline value and horizontal comparison tracks. | Reuse the existing monthly Ventes analysis for authorised users, with its actual series, available periods, units and an accessible text equivalent. Only draw comparison tracks for commensurable figures with a defined scale. If only counts or deadlines are available, display those rows in the same panel. The role’s first useful operational panel fills the area when sales analysis is unavailable. |
| Records table | A full-width white panel begins at y≈815. Its heading and small action pill sit above a lightly tinted header row and fine row dividers. | Show the existing authorised deadline list, for example Référence, Acheteur, Échéance and État, linked to the corresponding tender. Keep the same heading, cell alignment and corner treatment for record lists throughout Mosaid. |

The desktop reference has a light presentation. Dark mode uses the same geometry and swaps surfaces, text and borders through the tokens below. In Arabic, the rail moves to the right, the banner art moves to the left and breadcrumb direction follows reading order. On a phone, collapse the rail into a labelled drawer. Keep Back and Applications outside it, stack the banner, show metrics two across when their labels fit, then stack chart, summary and records. At larger text sizes let cards grow or collapse to one column.

## What to carry over from mosaid.ma

The home page uses bright indigo for its facts band and deep indigo for Mosaid IA. Tarifs pairs white outlined cards with a quiet grey-lilac ground, then switches to a deep band for the trial section. Archivo’s wider headings and the round-ended line drawings are especially recognisable. Use those cues where staff orient themselves. Reserve most of a list or form for the work. Use the two indigos as the gradient stops in the dashboard banner and contextual rail tile. Keep the launcher title in the utility header.

The pricing plan specifies 1 px card edges, 8–11 px control corners, 16–22 px card corners and much more space around whole sections than between related details. Scale the section spacing down for a working screen. The polish review also flags sticky bars merging into white content, menu headers covering the first item, unequal field heights and Arabic line breaks. Give the app bar an opaque surface and an edge, let field labels wrap and check both scripts at the narrowest width. [Landing home](../landing/index.html) · [Tarifs](../landing/tarifs.html) · [Landing tokens](../landing/styles.css) · [Polish review](../landing/PLAN-polish.md) · [Pricing design](../landing/PLAN-tarifs.md)

On the current desktop launcher, five small illustrated squares float on a large grey field in the shell fixture. The phone grid already has recognisable pictures. Inside Ventes, the app picture silently becomes the home link. The list breadcrumb can be a single unlinked title, and form breadcrumbs sit in the control panel. The posted invoice has an identifiable reference, status ribbon and total worth preserving. These details are visible in the [shell baselines](e2e/__screenshots__/shell.spec.ts), [devis list](e2e/__screenshots__/list.spec.ts), [form](e2e/__screenshots__/form.spec.ts) and [invoice](e2e/__screenshots__/ventes-factures.spec.ts).

## Six product references

The selected Dribbble dashboard governs visual composition. These six earlier references inform the behaviour of Mosaid’s existing workflows.

| Product | Observation | Decision for Mosaid |
|---|---|---|
| Pennylane | The invoice list exposes sorting in column headings and lets column visibility respond to available width. | Give reference, amount and status priority on a phone. Keep access to the other fields. [Invoice lists](https://help.pennylane.com/fr/articles/197853-chercher-et-filtrer-des-factures) |
| Qonto | A transaction’s accounting section groups the amount, rate and tax together, with a labelled verification state beside the heading. | Keep invoice amounts together and place the payment state beside the record it describes. [Transaction detail](https://support-fr.qonto.com/hc/fr/articles/23947724242321-Comment-compl%C3%A9ter-ou-ajouter-la-TVA-manquante) |
| Linear | The Display menu groups related view choices within a single compact panel. | Keep the view switcher with the list tools. Give its current option a visible selected state even when closed. [Display options](https://linear.app/docs/display-options) |
| Notion | Its view chooser pairs a short name with a distinct pictogram and marks the active view. | Use that recognition principle for app tiles and section menus. Keep text beside the icon. [View chooser](https://www.notion.com/help/views-filters-and-sorts) |
| Odoo 18 | Applied search facets stay visible above the records, with filters and grouping in the adjacent menu. | Preserve the existing Mosaid control panel and its search state when staff return from a record. [Record search](https://www.odoo.com/documentation/18.0/applications/essentials/search.html) |
| Shopify admin | The order-return example keeps item, amount and status close together and gives approval one prominent button. | On an invoice, let staff recognise the document and its state before they act. Give the next permitted action one clear label. [Order management](https://www.shopify.com/orders) |

## Colour and surface tokens

Apply a customer theme under `web/src/styles`. The following are proposed semantic values. Use the existing brand primitives where the values match. Use the device’s `prefers-color-scheme` initially. The light/dark control in the utility header can override it using a browser preference. Native controls use the corresponding `color-scheme`.

| Role | Light | Dark | Use |
|---|---|---|---|
| Page / sheet / inset | `#F3F3F8` / `#FFFFFF` / `#F8F8FC` | `#121119` / `#1D1C29` / `#27263A` | Ground, working surface, table head or grouped fields |
| Ink / secondary / muted | `#0E0E14` / `#3E4052` / `#5A5C70` | `#F6F5FB` / `#DEDEE9` / `#C6C5D3` | Titles, body, help and placeholders |
| Divider / control outline | `#D9DAE6` / `#85879C` | `#494858` / `#9392A9` | Decorative hairline / identifying edge on an input, checkbox or secondary button |
| Header / rail | Page / sheet | Page / sheet | Neutral utility header and separate rounded rail. Use selected ink and fill for the current rail item. |
| Banner gradient / ink | `#3B2BF5 → #1C1466` / `#FFFFFF` | `#30295E → #1C1466` / `#FFFFFF` | Dashboard banner and contextual rail tile. Use a white CTA with dark ink. |
| Primary fill / hover / pressed | `#3B2BF5` / `#2D1FD0` / `#2217A3` | `#A49DFB` / `#BCB6FF` / `#928AF6` | White label in light, ink `#0E0E14` in dark |
| Link / selected ink / selected fill | `#2D1FD0` / `#2217A3` / `#E7E5FE` | `#C5BFFF` / `#D7D3FF` / `#30295E` | Links gain an underline in body text. Selected rows also show a check or leading bar. |
| Focus on field / on band | `#3B2BF5` / `#FFFFFF` | `#C5BFFF` / `#FFFFFF` | 3 px solid outline with 2 px offset. Keep a contrasting gap on filled buttons. |

Every pill has a short translated word. Reuse Mosaid’s existing status shapes. Preserve distinct domain labels even where they share a colour, for example invoice posting and payment. A categorical app hue belongs to the app icon well.

| Meaning and cue | Light text / fill | Dark text / fill |
|---|---|---|
| Draft · outlined document, dashed edge | `#6B4400 / #FFF4BF` | `#FFDC85 / #41351C` |
| In progress · loop | `#2217A3 / #E7E5FE` | `#D7D3FF / #30295E` |
| Complete · circle | `#075E39 / #DFF3E9` | `#9DE7BA / #17382D` |
| Attention · triangle | `#7A4700 / #FDEBD8` | `#FFD28F / #42301E` |
| Late or blocked · square | `#9E1029 / #FDE6EA` | `#FFB4C0 / #482432` |
| Neutral · word and outline | `#3E4052 / #ECECF2` | `#DDDCE7 / #323141` |

Calculated WCAG contrast for these solid colours is 7.37:1 for white on primary indigo, 8.06:1 for dark ink on lavender and 15.66:1 for white on the deep band. The weakest badge text pair is 6.62:1. Control edges measure 3.19:1 on light paper and 4.86:1 on the dark inset. Check rendered combinations separately, including hover, selected, error, ribbons, chart legends and overlapping controls.

## Type, spacing and drawing

| Token family | Proposed values and application |
|---|---|
| Family | Bundle the landing’s existing local `archivo-latin-var.woff2` with its OFL licence under `web/`. Use Archivo for Latin text and numbers, and the app’s bundled IBM Plex Sans Arabic for Arabic. Use font-display swap, script-specific subsets and system fallbacks. |
| Type scale | Size/line height in px at default zoom, implemented in rem. Metadata 13/18, table cells and pills 14/20, body, field and button labels 16/24, section headings 20/26, record title 28/34, banner heading 22/27. Use 400 for body and banner title, 600 for panel headings and 700 for headline figures. Use normal Archivo width for the compact reference header. Touch-density body 18/28, main actions at least 18. |
| Rhythm | 4, 8, 12, 16, 20, 24, 32, 48 px. Use 8 between icon and word, 12 between related fields, 24 between form groups, 16 phone gutters and 24 desktop gutters. |
| Edges | 4 px corner for small controls such as checkboxes, 8 for inputs/buttons, 12 for menus, 16 for sheets/dialogs, 16–22 for launcher tiles, full radius for status pills, header search and profile capsules. Use a 36 px circular icon well on a metric card. Use 1 px borders, 2 px active edges. Flat cards, menus with a visible perimeter, dialogs with a scrim. Panels use borders. Buttons use an inset highlight and a 2 px lower edge to give their faces depth. |
| Icons | Reuse app drawings from `shell/icons`, `AppIcon`, the shared action glyphs and `mosaid/Shape`. For a missing action glyph use an original 24-unit outline, 1.8–2 stroke, rounded joins. Render 20–24 px for actions and 40–48 px for app art. A black-and-white print should still distinguish the app drawings and statuses. |
| Touch and motion | At least 44 × 44 CSS px for every phone target, including back, home, row tools, checkboxes via their labels and pill removal. Main action 48 px, shop-floor controls 56 px. Allow 120 ms colour transitions. Reduced motion removes transitions, shimmer, smooth scrolling and movement. Keep a static loading label. |

## Navigation contract

Use one persistent utility header beside the desktop rail. At its reading start show the back arrow and Applications grid link with the current app and linked ancestors. Keep app sections in the rail under the active app. Place search and account controls in their reference positions. For example, a record reached from Ventes shows **Applications › Ventes › Devis › DV-…**. Show the document’s human reference as soon as it loads. Keep only one breadcrumb landmark. The existing control panel below owns business actions, search, selection and paging.

On phones the first row keeps the directional arrow and **Applications / التطبيقات** visible. The current title can wrap onto a second row. Collapse intermediate ancestors and secondary menus first. Give the arrow a translated accessible destination, such as “Retour aux devis”. The app’s own icon continues to mean the app. Menus open below the bar, align to inline-start or inline-end, scroll within the viewport, support keyboard operation and return focus to their trigger on close.

| Current location | Destination of the visible back control |
|---|---|
| App landing, list, dashboard, Accueil, profile or standalone subscription page | Applications grid. If a subpage has a distinct accessible app parent, link that parent in the breadcrumb as well. |
| Record or new form | Return to the originating list including search, facets, sort, view and page from the existing router state. Restore the row focus where possible. For a direct URL or missing state, use the authorised action’s canonical list. |
| Preview, drill-down or import | First return to its record or source view. Carry its return destination forward so a second Back reaches the list. For a missing or inaccessible origin, fall back to the nearest permitted parent, then the grid. |
| Grid | Mark Applications as the current location. On phone keep the arrow in place. Return to a known previous in-app screen if available, otherwise show the arrow disabled with its accessible state at this root. |
| Open modal or PIN prompt | Contain focus in the topmost dialog. The phone back affordance and Cancel close that layer to its opener. Once dismissed, Applications is in the same place. Signing in, consent, and blocked-plan flows use their own permitted return or cancel destination. Enforce their existing access gates. |

Use a dedicated grid destination inside the signed-in shell (proposed `/apps` rendering the existing `HomeGrid`). The current `/` can hand off to the person’s preferred Accueil on first load. Keep that sign-in preference and use the explicit grid destination for Applications, including after a refresh or deep link. Build the trail from the shared registry, route match and existing `ActionPage` return state. Check origin paths against internal, accessible destinations. Keep normal browser Back/Forward and form dirty-state handling. A user who cancels leaving a dirty quote stays on that quote with their changes.

## Working screens

| Surface | What staff will see and do |
|---|---|
| App grid | Open Applications in the same rail and header shell. Follow the geometry of the reference’s four-card row, with an existing app drawing in the circular well and its full name below. Use two columns on a narrow phone and grow columns with space. Let long app names occupy two lines or expand further at zoom. Give icon and name one shared hit area. Retain permission-based order, entry action and focus prefetch. |
| Lists | Start with the title and one permitted create action, such as a plus with “Nouveau devis”. Keep search, active facets, view switcher, bulk selection and pager in their established order. Use tinted headers, light horizontal rules, tabular amounts and a strong active-row marker. Keep table headings associated with cells and expose sort direction. |
| Tables on a phone | Show each common record’s reference/name, status and amount or operational quantity first. For example, a devis shows customer and reference on one side, total and labelled state alongside or below. Make secondary fields available in the existing record or an accessible row disclosure for rows without a form. Keep selection and row actions individually reachable. For truly comparative grids such as invoice lines and pivots, scroll the labelled table region horizontally with the identity column sticky at inline-start. Keep page, toolbar and totals within viewport. |
| Quote and invoice forms | Keep the back path, actions, workflow stages, sheet, tabs, lines and chatter. Put document reference and status together, group customer and dates, align amounts by the decimal column and emphasise the final total. Keep posting and payment states individually labelled. Align field labels above inputs on small screens. Preserve read-only, required, dirty, validation, save/discard and permission states. |
| Buttons | Give the next allowed action one filled button with a familiar icon and a specific verb, for example “Enregistrer” on a dirty form. Primary buttons use an indigo gradient, secondary buttons a light or dark surface gradient. Both have a lit top edge and a raised lower edge that changes on press. Reduced motion keeps the pressed treatment stationary. Destructive confirmation names the action, shows a danger cue and retains Cancel. While submitting, keep the button width and expose the busy state. |
| Stock, tenders and settings | On the stock overview, use the existing operation drawing or glyph, operation name, quantity and work action in the same place on each card. In Marchés, keep buyer, tender reference, deadline and stage close together. In Paramètres, give the selected section a leading marker and each group a heading, with the label beside its toggle. |
| Dialogs and PIN | Give shared dialogs a bordered surface, a short title, a visible close or Cancel and one primary action. Keep the footer reachable when the phone keyboard opens. In `auth/StepUpDialog.tsx`, pair a lock with the translated title, focus the existing single masked six-digit field and keep Confirm disabled until complete. Announce an incorrect PIN near the field, clear it and focus it again. Trap Tab/Shift+Tab even over a parent dialog. Escape or Cancel restores the opener and cancels the pending operation. |
| Empty, filtered, loading and error states | Empty devis list: a document drawing, “Aucun devis”, and the create action if permitted. Filtered to zero: show the active filters and offer to clear them. A failed load offers Retry. For an inaccessible action offer a path back to Applications. Each state has one clear next step and an announced text label. |

**Arabic and keyboard use.** Use the actual French and Arabic namespaces under `src/i18n` and the existing language/direction mechanism. For example, “Retour” becomes “رجوع” and “Enregistrer” becomes “حفظ” for review in context. Allow Arabic body line height of 1.6, natural letter spacing and wrapping at 200% zoom. Use logical positioning and retain logical DOM/tab order. Mirror the back arrow, breadcrumb separators, paging arrows and drawer origin. Preserve the logo, trade drawings, numerals and PIN field orientation. Isolate mixed-script references, phone numbers, dates and money, and keep existing Moroccan formats through `Money` and the app formatters. Test a long Arabic customer name beside a Latin invoice reference and DH amount.

## Implementation and sign-off after approval

1. **Capture the starting point first.** Use the existing mock fixtures, fixed data and matching Chrome settings. For each row below capture desktop 1280 × 631 at DPR 1.5 and phone 390 × 844 at DPR 2, in real FR and AR. Use the language switch or `?lang=ar` and assert the translated title and `html[lang=ar][dir=rtl]`. The old `?rtl=1` layout baselines can still display French.
2. **Apply shared tokens in the customer entry.** Keep the byte-identical `styles/tokens.css` foundation and measured replica maps. Load a customer theme after the two maps via `main.tsx`, aliasing shared `--o-*` and `--mo-*` roles for existing consumers. Scope it to the customer app, including its portals and auth prompts. Retain the reference measurements in replica mode and the separate admin entry. The customer default must draw status shapes independently of the optional `VITE_MO_LAYER` extras. Audit hard-coded colours, inline chart fills and legacy shadows that would escape the theme.
3. **Implement through shared components.** Start with `shell/Navbar`, `HomeGrid`, `apps/accueil/page.tsx`, `ActionPage` and the router, then the list, form, status, dialog and empty primitives under `views/`. Exercise custom app pages and the dedicated auth PIN dialog as well. Register translated action labels in both languages. Reuse local fonts and icons with zero new packages or remote font requests.
4. **Review each pair before accepting pixels.** Capture the same eight states after the change. Store before/after proofs on the reports branch under `test-reports/app-design/{before,after}/{fr,ar}/{desktop,phone}/<screen>.png` (32 before and 32 after). Use the same light setting for those pairs. Review all eight again in dark, across languages and sizes, and identify dark evidence with its theme. Check focus, menus, disabled/busy/error/selected states, zoom and the phone keyboard. Inspect every changed Playwright snapshot before selectively accepting baselines and rerunning with updates off.

| Screenshot stem | Reproducible state |
|---|---|
| home | Applications grid with the shell fixture’s granted apps |
| list | Ventes, Devis list with seeded rows (`list.spec.ts`) |
| quote | Open draft from `form.spec.ts`, showing the client and lines |
| invoice | Posted invoice from `ventes-factures.spec.ts` |
| stock | Inventaire, Aperçu du stock from `inventaire.spec.ts` |
| tenders | Marchés, Appels d’offres in list view from `marches.spec.ts` |
| settings | Paramètres généraux as the fixture owner from `parametres.spec.ts` |
| pin | That owner changes the construction-pack setting. Capture the resulting step-up dialog with the field empty, before any confirmation. |

**Reference check.** In addition to the eight before/after pairs, capture Accueil with the owner fixture at 1300 × 940, French, light. Compare it beside the linked full preview at equal width. Check the rail edges, header divider, banner and illustration, all four card edges, analysis split and table start against the coordinates above (target within 8 px on this fixture). Settle differences in spacing and alignment before updating baselines. Record justified changes for accessible type, translated copy, permissions and real data. Repeat with a limited-role user to check the page still works with fewer panels.

**Acceptance.** Walk every granted app from grid to its opening view and back on phone and desktop. Test preview → quote → filtered list, direct record entry on a fresh page with Accueil preferred, permission loss, the dirty-form guard, modal cancellation and native history. Verify visible keyboard focus and focus return. Check at 320 CSS px for clipping, at 200% zoom, with reduced motion, and with a screen reader in both directions. Measure rendered text at 4.5:1 (3:1 for large text), informative graphics and control boundaries at 3:1, and all phone targets at 44 px minimum on both axes.

From `web/`, run the full Vitest suite (`npm test`), `npm run lint`, `npm run build` and the existing Playwright suites (`npm run e2e`, `e2e:api`, `e2e:replica`, `e2e:admin` and the imports/recommendations configs). Record unique results and overlapping runs separately. The build measures the entry JS plus all transitive static imports, gzipped. Keep first load below 250 kB and record the measured value. Write `web/READY-app-design.md` with base and result commits, the screenshot index, review findings, pass/fail/skip counts per suite and the bundle figure.

The lead and Ali approved implementation in the task thread. The follow-up also approved the profile and Mosaid IA cards, role-specific app symbols and the demo-only mockups.
