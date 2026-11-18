# Odoo 17.0 Community source reference (read-only facts for Mosaid)

Fetched 2026-11-18 from https://github.com/odoo/odoo (branch `17.0`, head commit dated 2026-11-12). Licence: Odoo Community is LGPL-3. We read facts and values only; no code is copied into Mosaid. Links are to the branch (`blob/17.0`), so line numbers drift: functions are named so they can be found again. Short quotes only.

**Read this first.** The source is Community (CE). The Odoo Enterprise web client (`web_enterprise`) is not public. Mosaid's catalogue was measured on Ali's Enterprise account, so a CE-vs-Mosaid difference is often an Enterprise override, not a Mosaid mistake. Examples: CE navbar is purple (ours is white), CE grey scale is Bootstrap's (ours is a Tailwind-like scale). Only differences that CE source can confirm are listed as "check".

Base URLs used below:
- WEB = https://github.com/odoo/odoo/blob/17.0/addons/web/static/src
- MAIL = https://github.com/odoo/odoo/blob/17.0/addons/mail/static/src

---

## 1. UI tokens (CE source) and comparison with Mosaid

### 1.1 Source files

| Topic | File |
|---|---|
| Palette, fonts, radii, spacing, buttons map | [WEB/scss/primary_variables.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/scss/primary_variables.scss) |
| Derived variables (statusbar height, list colours) | [WEB/scss/secondary_variables.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/scss/secondary_variables.scss) |
| Bootstrap overrides (font sizes, table, dropdown, modal, badge, input) | [WEB/scss/bootstrap_overridden.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/scss/bootstrap_overridden.scss) |
| Navbar | [navbar.variables.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/webclient/navbar/navbar.variables.scss), [navbar.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/webclient/navbar/navbar.scss) |
| Control panel | [control_panel.variables.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/search/control_panel/control_panel.variables.scss), [control_panel.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/search/control_panel/control_panel.scss) |
| List | [list_renderer.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/views/list/list_renderer.scss) |
| Form (sheet, labels, title, statusbar) | [form.variables.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/views/form/form.variables.scss), [form_controller.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/views/form/form_controller.scss) |
| Statusbar arrows | [statusbar_field.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/views/fields/statusbar/statusbar_field.scss), [statusbar_field.variables.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/views/fields/statusbar/statusbar_field.variables.scss) |
| Stat (smart) buttons | [button_box.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/views/form/button_box/button_box.scss) |
| Kanban | [kanban.variables.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/views/kanban/kanban.variables.scss), [kanban_controller.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/views/kanban/kanban_controller.scss) (holds the `.o_kanban_renderer` / `.o_kanban_record` rules in 17.0) |
| Badges / tags | [badge_field.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/views/fields/badge/badge_field.scss), [tags_list.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/core/tags_list/tags_list.scss) |
| Dropdown, notebook, dialog | [dropdown.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/core/dropdown/dropdown.scss), [notebook.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/core/notebook/notebook.scss), [dialog.scss](https://github.com/odoo/odoo/blob/17.0/addons/web/static/src/core/dialog/dialog.scss) |
| Chatter / messages | [chatter.scss](https://github.com/odoo/odoo/blob/17.0/addons/mail/static/src/core/web/chatter.scss), [message.scss](https://github.com/odoo/odoo/blob/17.0/addons/mail/static/src/core/common/message.scss), [mail primary_variables.scss](https://github.com/odoo/odoo/blob/17.0/addons/mail/static/src/core/common/primary_variables.scss) |

Not found: there is no `list_renderer.variables.scss`, `form_controller.variables.scss`, `kanban_renderer.scss` or `kanban_record.scss` in 17.0 (the first two are folded into the `.scss` files and `form.variables.scss`; kanban rules sit in `kanban_controller.scss`). `dialog.scss` holds only the `o_technical_modal` rules; the modal box values come from Bootstrap (`$modal-*` in bootstrap_overridden.scss) and the XML.

### 1.2 CE values (the ones Mosaid cares about)

| Token | CE 17.0 value | File |
|---|---|---|
| Base font | 14px (`$o-font-size-base`), small 13px, smaller 12px, line-height 1.5 | primary_variables |
| Font stack | system: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, ... (headings add "SF Pro Display") | primary_variables |
| Weights | normal 400, medium 500; Bootstrap `bold` is remapped to 500 (`$font-weight-bold: $o-font-weight-medium`) | bootstrap_overridden |
| Heading sizes | h1 2.0 x 14 = 28px, h2 21px, h3 18.2px, h4 16.8px, h5 15.4px; `.oe_title > h1` min-height 55px | bootstrap_overridden, form_controller |
| Grey scale | 100 #f8f9fa, 200 #e9ecef, 300 #dee2e6, 400 #ced4da, 500 #adb5bd, 600 #6c757d, 700 #495057, 800 #343a40, 900 #212529 | primary_variables |
| Brand | CE purple #71639e (`$o-community-color`); Enterprise purple #714B67 and Enterprise action teal #017e84 are named in the same file | primary_variables |
| Status colours | success #28a745, info #17a2b8, warning #ffac00, danger #dc3545; text variants: success #008818, info #0180a5, warning #9a6b01, danger #d23f3a | primary_variables |
| Main text / bg | text #495057, headings #212529, main bg #f0eeee, webclient bg gray-100 (#f8f9fa), view bg white, favourite star #f3cc00 | primary_variables |
| Border colour | gray-300 #dee2e6 | primary_variables |
| Radii | 4px (`$o-border-radius`), sm 3px, lg 6px | primary_variables |
| Spacer | 16px; form spacing unit 5px; horizontal padding 16px | primary_variables |
| Input padding | `$o-input-padding-y: 2px`, `-x: 4px`; hover border gray-300 | primary_variables |
| Buttons | padding 5px 10px (`$input-btn-padding-y/x`), weight 500; derived height = 5+5+21+2 border = 33px; secondary bg gray-300, light bg white | bootstrap_overridden, primary_variables |
| Navbar | height 46px, bg = brand, border-bottom 1px darker, entry padding-x .63em (8.82px at 14px), entry colour rgba(white,.9), hover bg rgba(black,.08), brand font 1.2em | navbar.variables |
| Control panel | bg white, border-bottom 1px gray-300; breadcrumb height 30px | control_panel.variables, primary_variables |
| List | cell padding-y 8px (`.5rem`), padding-x 4.8px (`.3rem`); first/last cell padding 16px; selector column 40px; group-header cell padding 5px 0; footer font-weight `bold` (700), footer bg transparent; thead bg gray-100 | list_renderer.scss, bootstrap_overridden, primary_variables |
| Form sheet | sheet padding 16px (24px from lg up); sheet_bg padding-top 8px, sides 16px; sheet min width 990px, max width 1534px | form_controller, form.variables, primary_variables |
| Statusbar | height 33px; arrow width 1em; buttons weight 500; current step = secondary active colours | secondary_variables, statusbar_field |
| Stat button | height = 5+5+21+2 = 33px; value/label 12px | button_box.scss |
| Kanban | default record width 320px, small 300px, image width 64px, image fill width 95px, inside gutter 8px, record margin 8px, colour border 3px | kanban.variables |
| Dropdown | item padding 3px 20px, menu padding .5rem (8px), min-width 10rem (160px), max-height 70vh, margin-top 4px (`spacers 1`), hover bg rgba(black,.08) | primary_variables, bootstrap_overridden, dropdown.scss |
| Notebook tab | Bootstrap nav-link padding .5rem 1rem (8px 16px), border 1px; active border gray-300, bottom border = view bg | notebook.scss |
| Badge | field badge 12px / 500, bg gray-300, black text; Bootstrap badge padding .25em .82em | badge_field, bootstrap_overridden |
| Tag | font-size small (13px); colours = palette `$o-colors` lightened 25% / darkened 40% | tags_list.scss |
| Modal | md 650px, lg 980px, padding 16px, radius 4px, footer gap 1px | primary_variables, bootstrap_overridden |
| Avatars (mail) | 36px, small 24px; message sidebar 42px; chatter min-width 530px | mail primary_variables |
| Popover / toast | toast max-width 320px; tooltip max 400px | bootstrap_overridden |

### 1.3 Comparison: Odoo CE vs Mosaid (`odoo-metrics.css`, `brand-map.css`)

"Check" = CE source disagrees with our measured value; the Enterprise client may explain it. "Same" = matches. The purple swap (#714b67 to #3B2BF5 indigo) is deliberate and not listed.

| Item | Odoo CE 17.0 | Mosaid | Difference | Verdict |
|---|---|---|---|---|
| Base font / line-height | 14px / 1.5 | `--o-font-size` 14px / 1.5 | 0 | Same |
| Small / smaller font | 13px / 12px | tag 13px, menu header 13px, badge 12px, smart 12px | 0 | Same |
| Radii | 4 / 3 / 6px | btn 4, facet 4, home tile 6, composer 6, week cell 3 | 0 | Same |
| Navbar height | 46px | `--o-navbar-h` 46px | 0 | Same |
| Navbar colour | purple bg + 1px darker border | white, no border | look differs | Enterprise look (not CE); keep ours |
| Navbar entry padding-x | .63em = 8.82px | 10.74px (`--o-navbar-item-pad-inline`, own note says "notes say 8.82") | +1.92px | Check (ours measured wider; keep measured, the Enterprise entry is probably wider) |
| Navbar brand font | 1.2em = 16.8px | 16.8px | 0 | Same |
| Breadcrumb height | 30px (`$o-cp-breadcrumb-height`) | line 25.2px, form cp 59px | not comparable (padding differs) | Info |
| Button height | 33px derived (5+21+5+2) | `--o-btn-h` 32px | -1px | Check (1px; CE padding 5/10 is the same as ours) |
| Button padding / weight | 5px 10px / 500 | 5px 10px / 500 | 0 | Same |
| Input / field padding | 2px 4px, derived height about 26px | field h 24px, pad-block 1px | -2px | Check (CE form field is taller; ours measured on Enterprise) |
| List cell padding | 8px 4.8px | 8px 4.8px | 0 | Same |
| List selector column | 40px | 41px | +1px | Check (probably a border pixel) |
| List footer weight | `bold` = 700 | `--o-list-sum-font-weight` 500 | 200 | Check (CE uses the keyword bold, not the remapped 500) |
| List group row padding | 5px | 5px | 0 | Same |
| Statusbar height | 33px | `--o-statusbar-h` 32px | -1px | Check |
| Statusbar arrow | 1em (about 14px of the 14px font) | `--o-status-arrow` 10px | -4px | Check |
| Stat button height | 33px | `--o-smart-h` 33px | 0 | Same (the 44px `$o-statbutton-height` variable is legacy, unused) |
| Form sheet padding | 16px (24px from lg) | `--o-sheet-pad` 24px | 0 at lg | Same |
| Sheet bg padding | 8px top, 16px sides | 8px / 16px | 0 | Same |
| Sheet max width | 1534px cap | `--o-sheet-max` 1233px (measured at a 1280 viewport) | not a cap | Check (set the cap to 1534; 1233 is only the width at 1280) |
| Form title size | h1 = 28px (Bootstrap h1 2.0em), min-height 55px | 33.6px / 40.32 line, h 55px | +5.6px | Check (height 55 same; the size may come from a view class, not verified) |
| Kanban gutter / margin | 8px / 8px | 8px / 8px | 0 | Same |
| Kanban image widths | 64px, fill 95px | 64px product, 95px partner | 0 | Same |
| Kanban record min width | 320px default, 300px small | `--o-kanban-card-min` 300px | -20px vs default | Same as "small" variant |
| Kanban colour border | 3px | `--o-form-banner-edge` 3px, `--o-jcard-accent` 3px | 0 | Same |
| Dropdown item padding | 3px 20px | 3px 20px | 0 | Same |
| Dropdown menu padding / min width | 8px / 160px | 8px / 160px | 0 | Same |
| Dropdown margin-top | 4px | `--o-dropdown-gap` 4px | 0 | Same |
| Notebook tab padding | 8px 16px (+1px borders = 39px) | pad 8/16, `--o-tab-h` 38px | -1px | Check (1px) |
| Badge font / padding | 12px, .25em .82em = 3px 9.84px | 12px, 3px 9.84px | 0 | Same |
| Tag font | 13px | 13px | 0 | Same |
| Modal width | lg 980px, md 650px, padding 16px | 980px, pad 16px | 0 | Same |
| Avatar (message) | 36px | `--o-chatter-avatar` 36px | 0 | Same |
| Avatar small | 24px | `--o-chatter-avatar-sm` 26px | +2px | Check |
| Chatter width | min-width 530px (flex, side mode) | `--o-chatter-w` 400px | -130px | Check (not verified which rule applies at 1280; Enterprise may differ) |
| Toast width | 320px | 320px | 0 | Same |
| Text colour | #495057 (gray-700) | #374151 | differs | Enterprise grey scale (not CE) |
| Page / surface greys | gray-100 #f8f9fa, border #dee2e6 | page #f9fafb, border #d8dadd | differs | Enterprise grey scale |
| Warning colour | #ffac00 | badge warning #e99d00 | differs | Enterprise / measured |
| Danger colour | #dc3545 | counter #dc3545 (same), badge danger #d44c59 | badge differs | Check (the badge `bg-danger` in CE is #dc3545) |
| Success / info | #28a745 / #17a2b8 | #28a745 / #17a2b8 | 0 | Same |
| Action teal | `$o-enterprise-action-color` #017e84 | #017e84 | 0 | Same (confirms the Enterprise teal) |
| Favourite star | #f3cc00 | not in brand-map | missing | Gap (add if the star is drawn) |
| Selected row bg | `lighten(saturate(adjust-hue(info,15),1.8),50)` (computed in Sass, not read here) | #d1ecf1 | not computed | Unchecked |

Provisional entries in `odoo-metrics.css` (marked "provisional") that CE can partly settle:
- `--o-kanban-badge-radius: 2px` is provisional; CE Bootstrap badge radius is `$border-radius` 4px (pill only with `rounded-pill`). Check.
- `--o-lock-badge-*` (provisional): CE secondary badge = bg gray-300 (#dee2e6) with dark text; ours uses #e7e9ed. Same role, Enterprise grey.
- `--o-list-blank-row-h: 38px` (provisional): CE blank padding rows follow the normal row height (8+21+8 = 37 plus border = 38), so 38 is consistent.
- Dialog close sizes (provisional): no value in CE scss (comes from Bootstrap `.btn-close`). Not settled.

---

## 2. Moroccan localisation (`addons/l10n_ma`)

Module: [`l10n_ma`](https://github.com/odoo/odoo/tree/17.0/addons/l10n_ma), name "Morocco - Accounting", author Odoo SA (built with Caudigef), LGPL-3, depends on `base`, `account`. [`__manifest__.py`](https://github.com/odoo/odoo/blob/17.0/addons/l10n_ma/__manifest__.py) has no `version` key (17.0 localisations carry none). Last commit on the 17.0 branch touching the folder: 2026-07-04 ("fetch latest Weblate translations", translation only). The chart template is written in the new 17.0 CSV/Python style, not the old XML.

Files: [`models/template_ma.py`](https://github.com/odoo/odoo/blob/17.0/addons/l10n_ma/models/template_ma.py), [`data/template/account.account-ma.csv`](https://github.com/odoo/odoo/blob/17.0/addons/l10n_ma/data/template/account.account-ma.csv), [`account.group-ma.csv`](https://github.com/odoo/odoo/blob/17.0/addons/l10n_ma/data/template/account.group-ma.csv), [`account.tax-ma.csv`](https://github.com/odoo/odoo/blob/17.0/addons/l10n_ma/data/template/account.tax-ma.csv), [`account.tax.group-ma.csv`](https://github.com/odoo/odoo/blob/17.0/addons/l10n_ma/data/template/account.tax.group-ma.csv), [`account.fiscal.position-ma.csv`](https://github.com/odoo/odoo/blob/17.0/addons/l10n_ma/data/template/account.fiscal.position-ma.csv), [`data/account_tax_report_data.xml`](https://github.com/odoo/odoo/blob/17.0/addons/l10n_ma/data/account_tax_report_data.xml), [`models/res_partner.py`](https://github.com/odoo/odoo/blob/17.0/addons/l10n_ma/models/res_partner.py).

### 2.1 Chart of accounts (634 accounts, 147 groups, code digits = 6)

Plan comptable marocain (CGNC). Classes (account counts from the CSV; groups are in `account.group-ma.csv`):

| Class | Group name (EN / FR) | Accounts |
|---|---|---|
| 1 | Permanent Funding / Financement permanent | 51 |
| 2 | Non-Current Assets / Actif immobilisé | 107 |
| 3 | Current Assets Excluding Cash / Actif circulant hors trésorerie | 93 |
| 4 | Current Liabilities Excluding Cash / Passif circulant hors trésorerie | 53 |
| 5 | Cash Accounts / Trésorerie | 19 |
| 6 | Expense Accounts / Comptes de charges | 193 |
| 7 | Income Accounts / Comptes de produits | 118 |

Defaults set in `_get_ma_template_data` and `_get_ma_res_company` (template_ma.py):

| Setting | Account (code) |
|---|---|
| Receivable | `pcg_34211` = 34211 Customers - Category A |
| Payable | `pcg_44111` = 44111 Suppliers - Category A |
| Income category default | `pcg_7111` = 7111 Sales of Goods in Morocco |
| Expense category default | `pcg_6111` = 6111 Purchases of Goods (Group A) |
| POS receivable | `pcg_34218` |
| FX gain / loss | 7331 / 6331 |
| Suspense | 3497 |
| Bank prefix / cash prefix / transfer prefix | 5141 / 51611 / 5115 |
| Cash difference income / expense | 73861 / 63861 |
| Early-pay discount gain / loss | 73862 / 63862 |
| Default sale tax / purchase tax | `vat_out_20_80` / `vat_in_20_146` |
| Tax exigibility | on (cash basis, "on payment") |
| Invoice amount in words | on (`display_invoice_amount_total_words: True`) |

### 2.2 VAT (TVA): rates, groups and account mapping

Tax groups ([`account.tax.group-ma.csv`](https://github.com/odoo/odoo/blob/17.0/addons/l10n_ma/data/template/account.tax.group-ma.csv)): five groups TVA 20%, 14%, 10%, 7%, 0%. All five use receivable account `pcg_3456` (3456 Government - VAT Credit) and payable account `pcg_4456` (4456 Government - VAT Due).

Taxes: 77 templates, all `amount_type = percent`, all with `tax_exigibility = on_payment` except the four 0% sale taxes. Only 10 are active by default; the rest are installed inactive and switched on per company.

| Rate | Sale taxes (count) | Purchase taxes (count) | Active by default |
|---|---|---|---|
| 20% | 10 (codes 80 to 129 incl. "20% EX 129") | 11 | `20% 80` Production and distribution, `20% 81` Services, `20% 102` Other, `20% EX 129` non-resident (sale); `20% 146` domestic purchases, `20% S 140` Services, `20% EX 145` imports (purchase) |
| 14% | 6 | 4 | `14% 148` (purchase) |
| 10% | 21 | 7 | `10% 150` (purchase) |
| 7% | 11 | 3 | `7% 152` (purchase) |
| 0% | 4 (codes 20 / 30 / 40 / 50: out of scope, exempt without right, exempt with right, suspension) | 0 | none |

The numeric suffix in a tax name (80, 81, 146...) is the line number of the Moroccan VAT return form (the tax report in `account_tax_report_data.xml` has the matching tags `+80B` / `+80T`, base and tax, for invoice and refund).

Account mapping on the tax repartition lines (tax part, invoice side):

| Tax type | Account used |
|---|---|
| Sale taxes (48 with an account) | `pcg_4455` 4455 Government - VAT Invoiced; the cash-basis transition account is `pcg_44551` 44551 VAT Invoiced (Transient) |
| Purchase taxes, ordinary (16 lines) | `pcg_34552` 34552 Government - Recoverable VAT on Expenses |
| Purchase taxes on fixed assets "IG" (9 lines) | `pcg_34551` (recoverable VAT on fixed assets) |
| Purchase taxes with a -100% line (5 lines; reading: reverse charge / self-assessment, not checked against the report) | `pcg_4455` |

Fiscal positions ([`account.fiscal.position-ma.csv`](https://github.com/odoo/odoo/blob/17.0/addons/l10n_ma/data/template/account.fiscal.position-ma.csv)): only two, both auto-apply. "Morocco" (country MA, no mappings). "Import/Export" (no country): swaps taxes domestic to export-style (for example `vat_out_20_80` to `vat_out_20_129`) and income accounts (7111 to 7113, 71211 to 71221, 71212 to 71222, 71242 to 71252, 71243 to 71253, 71294 to 71295).

Report and partner specifics: one tax report (`account_tax_report_data.xml`) with base/tax tags per VAT return line. `res_partner.py`: constraint on `company_registry` for Moroccan partners: ICE must be exactly 15 digits ("ICE number should have exactly 15 digits"). No IF / RC / CNSS / patente fields are added by this module.

---

## 3. Business rules Mosaid copies

All paths under https://github.com/odoo/odoo/blob/17.0/addons/ ; line numbers are as fetched on 2026-11-18.

### 3.1 Sales

| Rule | Where | What it does |
|---|---|---|
| Line `qty_to_invoice` | [sale/models/sale_order_line.py](https://github.com/odoo/odoo/blob/17.0/addons/sale/models/sale_order_line.py) `_compute_qty_to_invoice` (about line 792) | If `state == 'sale'` and not a section/note line: policy `order` gives `product_uom_qty - qty_invoiced`; any other policy (delivery) gives `qty_delivered - qty_invoiced`; else 0. Depends on `qty_invoiced, qty_delivered, product_uom_qty, state` and deliberately not on the product policy, so changing the policy later does not rewrite old orders. |
| Line `qty_invoiced` | same file, `_compute_qty_invoiced` (about 764) | Sum of `out_invoice` line quantities minus `out_refund` quantities, converted to the line UoM; cancelled invoices ignored. A refund only reduces it when created from the order (stated in the docstring). |
| Line `invoice_status` | same file, `_compute_invoice_status` (about 807) | `no` unless state is `sale`; down payment with nothing left = `invoiced`; `qty_to_invoice` not zero (precision "Product Unit of Measure") = `to invoice`; policy `order` and delivered > ordered = `upselling`; `qty_invoiced >= product_uom_qty` = `invoiced`; else `no`. |
| Order `invoice_status` | [sale/models/sale_order.py](https://github.com/odoo/odoo/blob/17.0/addons/sale/models/sale_order.py) `_compute_invoice_status` (about 540) | Not `sale` = `no`. Any line `to invoice` = `to invoice`, except when the only invoiceable lines are discount / delivery lines (`_can_be_invoiced_alone` false), then `no`. All lines `invoiced` = `invoiced`. All lines `invoiced` or `upselling` = `upselling`. Else `no`. Down-payment and section/note lines are excluded. |
| Lock | same file, field `locked` (line 74, "Locked orders cannot be modified."), `action_lock` / `action_unlock` (about 1060), `_should_be_locked` (about 984) | In 17.0 there is no `done` state any more; `locked` is a boolean on a confirmed order. Confirming auto-locks only if the creator is in group `sale.group_auto_done_setting`. `action_cancel` refuses with "You cannot cancel a locked order. Please unlock it first." |
| Quote expiry | same file, `_compute_validity_date` (about 330), `_compute_is_expired` (about 630) | `validity_date = today + company.quotation_validity_days` (default 30; 0 = no expiry; CHECK >= 0 in [sale/models/res_company.py](https://github.com/odoo/odoo/blob/17.0/addons/sale/models/res_company.py)). `is_expired` = state in (`draft`, `sent`) and a date set and date < today. Expiry is a flag; nothing cancels the quote automatically. |
| Credit limit warning | same file, `_compute_partner_credit_warning` (about 666) calling `account.move._build_credit_warning_message` in [account/models/account_move.py](https://github.com/odoo/odoo/blob/17.0/addons/account/models/account_move.py) (about 1549) | Shown only while state is `draft`/`sent` and `company.account_use_credit_limit` is on. Total = partner `credit` + `credit_to_invoice` + this order amount, on the commercial partner. If the partner has a `credit_limit` (company-dependent field in [account/models/partner.py](https://github.com/odoo/odoo/blob/17.0/addons/account/models/partner.py), about 545) and the total exceeds it, a text "X has reached its credit limit of: Y" (with the total) appears in a banner. It only warns; nothing in the confirm path blocks on credit. |
| Blocking is separate | [sale/models/res_partner.py](https://github.com/odoo/odoo/blob/17.0/addons/sale/models/res_partner.py) `sale_warn` (values no-message / warning / block) and `onchange_partner_id_warning` in sale_order.py (about 780) | The only hard stop is the partner "Sales Warnings" = block: choosing that partner on the order clears the partner and shows the message. A parent's block applies to its contacts. |
| Packaging | sale_order_line.py `_compute_product_packaging_id` (about 653), `_compute_product_packaging_qty` (about 665), `_onchange_product_packaging_id` (about 973) | Suggests the biggest packaging that divides the quantity. If the quantity is not a multiple, the onchange only returns a warning ("This product is packaged by ... You should sell N ..."), computed by rounding UP; it does not change the quantity. |

### 3.2 Purchases

| Rule | Where | What it does |
|---|---|---|
| Line `qty_to_invoice` | [purchase/models/purchase_order_line.py](https://github.com/odoo/odoo/blob/17.0/addons/purchase/models/purchase_order_line.py) `_compute_qty_invoiced` (about 143) | Computes `qty_invoiced` (in_invoice minus in_refund, UoM converted, cancelled ignored) and `qty_to_invoice` together. Only when the order state is `purchase` or `done`: product `purchase_method == 'purchase'` (bill on ordered qty) gives `product_qty - qty_invoiced`; otherwise (bill on received qty) `qty_received - qty_invoiced`. Else 0. |
| Order billing status | [purchase/models/purchase_order.py](https://github.com/odoo/odoo/blob/17.0/addons/purchase/models/purchase_order.py) `_get_invoiced` (about 47); selection near line 111 | Labels: `no` Nothing to Bill, `to invoice` Waiting Bills, `invoiced` Fully Billed. State not `purchase`/`done` = `no`. Any non-section line with non-zero `qty_to_invoice` = `to invoice`. All zero AND the order has at least one bill = `invoiced`. Else `no`. |
| Order receipt status | [purchase_stock/models/purchase_order.py](https://github.com/odoo/odoo/blob/17.0/addons/purchase_stock/models/purchase_order.py) `_compute_receipt_status` (about 61) | No pickings, or all cancelled = empty. All pickings done or cancelled = `full`. Some done = `partial`. Else `pending` (labels Not Received / Partially Received / Fully Received). This lives in `purchase_stock`, not `purchase`. |
| States and lock | purchase_order.py state selection (line 96 to 103), `button_done` / `button_unlock` (about 527), [purchase/models/res_company.py](https://github.com/odoo/odoo/blob/17.0/addons/purchase/models/res_company.py) `po_lock`, `po_double_validation` | Purchase keeps the old states: draft (RFQ), sent, to approve, purchase, done ("Locked"), cancel. Company `po_lock = 'lock'` moves confirmed orders straight to `done`; `button_unlock` returns to `purchase`. Two-step approval over `po_double_validation_amount` (default 5000). |

### 3.3 Stock return wizard

[stock/wizard/stock_picking_return.py](https://github.com/odoo/odoo/blob/17.0/addons/stock/wizard/stock_picking_return.py)

| Behaviour | Method | Fact |
|---|---|---|
| Only done pickings | `_compute_moves_locations` | `UserError`: "You may only return Done pickings." One picking at a time (`default_get`: "You may only return one picking at a time."). |
| Lines offered | `_compute_moves_locations`, `_prepare_stock_return_picking_line_vals_from_move` | One line per non-cancelled, non-scrapped move. Default quantity = move done quantity (in the product UoM) minus quantities already returned by moves whose `origin_returned_move_id` is this move. If nothing is left: "No products to return (only lines in Done state and not fully returned yet can be returned)." |
| Return location | `_compute_moves_locations` | Defaults to the picking type's `default_location_return_id`, else the original source location (or the return picking type's destination if that is a return location). User may change it among return locations. |
| Quantity cap | `ReturnPickingLine.quantity` | The line is `Float`, required, digits "Product Unit of Measure". The code read has no check that the quantity is at most the remaining quantity: the cap is only the default value. Mosaid should enforce the cap itself. |
| Creating the return | `_create_returns` | Zero-quantity lines are skipped (`float_is_zero` with the line UoM rounding). All zero = `UserError` "Please specify at least one non-zero quantity." Hand-added lines (no `move_id`) = "You have manually created product lines, please delete them to proceed." The new picking uses the `return_picking_type_id` of the original type (else the same type), `origin` = "Return of <name>", `return_id` = original picking, location_id = original destination, state draft then `action_confirm()` and `action_assign()`. Each new move is a copy of the original with `origin_returned_move_id` set, source = original destination, destination = chosen location. For outgoing return types the partner is copied. |

### 3.4 Packaging and UoM rounding

| Rule | Where | Fact |
|---|---|---|
| Packaging model | [product/models/product_packaging.py](https://github.com/odoo/odoo/blob/17.0/addons/product/models/product_packaging.py) | Fields: name, sequence (first = default), product, `qty` (contained quantity, default 1), barcode, company. SQL checks: `qty > 0`, barcode unique; Python check that no product already uses the barcode. |
| Multiple check | `_check_qty` | Rounds `qty / packaging_qty` to an integer with the method asked (UP / HALF-UP / DOWN) and multiplies back; deliberately avoids the modulo operator because of float error (examples in the comment: 8 % 1.6, 5.4 % 1.8). Returns the rounded quantity, or the original if it is already a multiple within the product UoM rounding. |
| Pick a packaging | `_find_suitable_product_packaging` | Sorts by `qty` descending, returns the first where `_check_qty` leaves the quantity unchanged (the biggest packaging that divides it), else none. |
| Packaging count | `_compute_qty` | `float_round(qty / self.qty, precision_rounding = UoM rounding)`; fractional packagings allowed. |
| UoM fields | [uom/models/uom_uom.py](https://github.com/odoo/odoo/blob/17.0/addons/uom/models/uom_uom.py) | `factor`, `factor_inv`, `uom_type` (reference / bigger / smaller), `rounding` default 0.01 ("The computed quantity will be a multiple of this value. Use 1.0 for a Unit of Measure that cannot be further split"). Checks: factor not 0, rounding > 0, a reference unit has factor 1; each category needs a reference unit. |
| Conversion | `_compute_quantity(qty, to_unit, round=True, rounding_method='UP')` (about 211) | Converts through the reference unit; rounds to the target UoM `rounding` with method **UP** by default; raises a `UserError` if the two units are in different categories (unless `raise_if_failure=False`). |
| Quantity precision | [product/data/product_data.xml](https://github.com/odoo/odoo/blob/17.0/addons/product/data/product_data.xml) | Decimal precision "Product Unit of Measure" = 2 digits; used by all quantity comparisons above (`float_compare` / `float_is_zero`). |

---

## 4. Not found or not settled

- No `kanban_renderer.scss`, `kanban_record.scss`, `list_renderer.variables.scss`, `form_controller.variables.scss` in 17.0 (rules are in the files listed in 1.1).
- Enterprise web client values (navbar white look, Tailwind-style grey scale, 400px chatter, 32px buttons): Enterprise is private, so not checkable here. The CE side only tells us where ours differ.
- `$o-list-group-active-bg` (selected row) is a Sass colour function; its final hex was not computed.
- Form title 33.6px: not traced to a class in the view XML (CE h1 is 28px).
- Line numbers in section 3 are as of 2026-11-18 and drift with the branch.
