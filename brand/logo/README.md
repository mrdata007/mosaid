# Mosaid — logo kit

Symbol: a lowercase **m** whose last stroke becomes a speech-bubble tail — you tell Mosaid, it gets done.

## Colours
| Name | Hex | Use |
|---|---|---|
| Indigo | `#3B2BF5` | Symbol, brand backgrounds |
| Ink | `#0E0E14` | Wordmark, dark backgrounds |
| White | `#FFFFFF` | Backgrounds, reversed logo |

## Typeface
Outfit ExtraBold (free, SIL Open Font License). The wordmark in these files is already outlined, so it does not need the font installed.

## Files (each as SVG + PNG)
- `mosaid_horizontal_color` — primary logo
- `mosaid_horizontal_white_on_indigo` — on brand colour
- `mosaid_horizontal_white_on_dark` — on dark
- `mosaid_horizontal_black`, `mosaid_horizontal_white` — one colour (print, stamps, fax)
- `mosaid_stacked_color` — symbol above wordmark
- `mosaid_symbol_color`, `mosaid_symbol_black` — symbol only
- `mosaid_app_icon`, `mosaid_app_icon_dark`, `mosaid_app_icon_light` — 1024 px app icons
- `mosaid_favicon.svg`, `favicon_16/32/48/180.png` — website icons (small sizes use a larger symbol)
- `Mosaid_logo_sheet.png` — overview of everything

## Rules
- Keep clear space around the logo of at least the width of one leg of the m.
- Don't stretch, rotate, recolour outside the palette, or add effects.
- Minimum width of the horizontal logo: 96 px on screen, 25 mm in print.

## Rebuilding
`source/build_logo.py` draws every file from exact geometry (needs Python with `cairosvg`, `fonttools`, `uharfbuzz`). Run it inside `source/`.

## To do before public release
- The font file `source/Outfit-ExtraBold.ttf` is under the SIL Open Font License, which asks that the licence text travel with the font. Add `source/OFL.txt` (from the Outfit project) or remove the font file from the repository (the logo files are already outlined and don't need it).
- Domain mosaid.ma: owned. Still check the name "Mosaid" for trademark (OMPIC) and app-store availability before launch.
