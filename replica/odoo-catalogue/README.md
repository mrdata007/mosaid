# Odoo catalogue — how it is made

Goal: a screen-by-screen record of Odoo (Ali's own account `mon-atelier1.odoo.com`, **Odoo 17.0 Enterprise**,
French) precise enough to copy every screen pixel by pixel in Mosaid (everything except Odoo's logo and name;
French labels are kept exactly). Master checklist: `SCOPE.md`.

## Files

| File | What |
|---|---|
| `SCOPE.md` | master checklist (journeys, global chrome, 32 apps) |
| `00-global.md` | shared chrome and anatomy, measured once (navbar, systray, control panel, search, pager, view switcher, list/kanban/calendar/pivot/graph/activity, form, chatter, dialogs, colours, type) |
| `ventes.md` | Ventes (pilot): checklist table at top, then one section per screen / state |
| `<app>.md` | one file per further app, same format |

Screenshots: `replica/screens/<app>/<ID>-<slug>.jpg` (git-ignored — they show company data). Notes never
contain customer names, amounts, phones or addresses.

## Method (per app)

1. New Chrome tab (Claude in Chrome), never touch other tabs. Read only: nothing saved, sent, confirmed,
   archived or deleted. "Nouveau" forms are looked at and discarded; dialogs are closed with X / Annuler.
2. For each menu entry: open it, then every view type, the search dropdown (Filtres / Regrouper par /
   Favoris), the gear menu, optional columns, selection bar + Actions/Imprimer, a grouping, the footer.
3. Open one existing record per state seen (statusbar), every notebook tab, smart buttons, chatter.
4. Measure the **rendered** page with short `javascript_tool` calls: `getBoundingClientRect` +
   `getComputedStyle` (position, size, font size/weight/line-height, colour, background, padding, margin,
   border, radius, shadow, gap). Labels are read from the visible DOM text. No Odoo source, no network capture.
5. Write notes after every few screens (so a stop loses little).

Measurement shorthand used in the notes:
`x,y WxH | font-size/weight/line-height | text colour | bg… | p padding | m margin | b borders | r radius | sh shadow`
(all CSS px; `b all#d8dadd` = 1 device-px border on all sides in that colour; `b B…` = bottom only).

## Window size (important)

Ali's screen runs Windows at **150 % scaling** (devicePixelRatio 1.5). The tab was set to 1440×900 window
pixels, which gives a **CSS viewport of 1280 × 631** (575 when Chrome's info bar shows). All measurements
and screenshots are in that 1280-wide CSS frame. A "1440×900 CSS" viewport is not reachable on this screen;
to compare, build Mosaid at **1280 CSS px wide** (or rescale).
Phone width (390): **not captured** — the Chrome window is maximised on a 1280×800-CSS screen and
`resize_window` had no effect (viewport stayed 1280×575 for 1440×900, 2160×1440 and 390×900 requests).

Screenshot format: the Claude-in-Chrome screenshot tool returns **JPEG at the CSS-viewport size
(1280×575 / 1280×631)**, not PNG, and cannot produce a true 1440×900 viewport on this screen. The Fable
format change (PNG at 1440×900, plan W-D5) therefore could not be met; JPEGs were kept. To get it: run on
a screen ≥ 1440×900 CSS (100 % scaling, or a 2160×1350 physical display at 150 %), or use Chrome DevTools
device emulation 1440×900 + "Capture screenshot" (PNG), signed in to the same account.
Metrics JSON next to the screenshots: `<ID>.metrics.json` (element boxes, font size/weight/line-height,
colours, padding, radius, border colour; no company data). Format: see any file; fields
`x y w h font_size font_weight line_height color bg padding radius border_color`.

## ID scheme

- `G-xx` global chrome (home grid, navbar, systray, user menu…), shared by all apps.
- `V-xx` Ventes screens; `V-xx-<state>` a state of that screen (e.g. `V-01-list`, `V-01-kanban`).
  `V-00` = the app's top menus. Other apps: first letter(s) of the app (`C-` Comptabilité, `A-` Achats,
  `I-` Inventaire, `F-` Fabrication, … — pick and record in the app file).
- Screenshot file = `<ID>-<slug>.jpg`.

## Legend (checklist status)

- `documented` — opened, measured, labels recorded.
- `partial` — opened, labels recorded, not all measured.
- `not opened (why)` — skipped on purpose (would change data, needs a module not installed, etc.).

## How to resume

Open the app file, look at the checklist table at the top: continue with the first line that is not
`documented`. Keep the same tab size (1440×900 window → 1280 CSS) and the same measurement shorthand.
The JS helper used for measuring is kept in this file (paste once per page load):

```js
window.__h=c=>{const m=c.match(/[\d.]+/g);if(!m)return c;const h='#'+m.slice(0,3).map(x=>(+x).toString(16).padStart(2,'0')).join('');return m[3]!==undefined?h+'/'+(+m[3]).toFixed(2):h};
window.__m=(sel,i)=>{const e=document.querySelectorAll(sel)[i||0];if(!e)return sel+':none';const r=e.getBoundingClientRect(),s=getComputedStyle(e);const o=[Math.round(r.x)+','+Math.round(r.y)+' '+Math.round(r.width)+'x'+Math.round(r.height),s.fontSize.replace('px','')+'/'+s.fontWeight+'/'+s.lineHeight.replace('px',''),__h(s.color)];if(s.backgroundColor!=='rgba(0, 0, 0, 0)')o.push('bg'+__h(s.backgroundColor));if(s.padding!=='0px')o.push('p '+s.padding);if(s.margin!=='0px')o.push('m '+s.margin);const bs=['Top','Right','Bottom','Left'].map(k=>s['border'+k+'Width']!=='0px'?k[0]+__h(s['border'+k+'Color']):'').filter(Boolean);if(bs.length)o.push('b '+(bs.length==4&&new Set(bs.map(x=>x.slice(1))).size==1?'all'+bs[0].slice(1):bs.join(' ')));if(s.borderRadius!=='0px')o.push('r '+s.borderRadius);if(s.boxShadow!=='none')o.push('sh '+s.boxShadow);if(s.gap&&s.gap!=='normal')o.push('gap '+s.gap);return sel.slice(-28)+(i?'['+i+']':'')+'|'+o.join('|');};
window.__M=a=>a.map(x=>Array.isArray(x)?__m(x[0],x[1]):__m(x)).join('\n');
// open dropdown items:
window.__dd=()=>[...document.querySelectorAll('.dropdown-menu, .o-dropdown--menu')].filter(x=>x.getClientRects().length).map(x=>[...x.querySelectorAll('.dropdown-item, .dropdown-header')].map(c=>(c.classList.contains('dropdown-header')?'#':'')+c.textContent.trim()).join(' / ')).join('\n');
```

Tool tips: the JS tool truncates output at ~1 000 characters — ask for 6–8 selectors per call. Dropdowns
render after a short delay: start the call with `await new Promise(r=>setTimeout(r,500));`. A second click
on an open navbar menu closes it; Escape does not always.

## Views that write by themselves (never open in the real account)
Found during the catalogue runs (2026-11-18). Opening these makes Odoo write on its own:
- **Inventaire › Opérations › Réassort**: saves a "manual" replenishment suggestion (no order, no stock change).
- **Any map view (Contacts › Carte, and any other "Carte" view)**: geocodes addresses and stores latitude/longitude on the contacts shown (16 real contacts touched once).
- **E-mail / PRO FORMA composers**: store a temporary PDF attachment.
Treat any view that geocodes, recomputes or "prepares" data the same way: trial only.
- **Screens with the rich-text editor, opened for the first time** (seen around Connaissances / Rendez-vous): Odoo may store new asset files (`ir.attachment` on `ir.ui.view`). Not business data; observed once (2 files).
