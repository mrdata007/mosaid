"""Mosaid v5 — chunky 'm' with a speech-bubble tail, drawn as exact geometry."""
import os, math, sys
import cairosvg, uharfbuzz as hb
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen

INDIGO, INDIGO_LT, INK, WHITE = "#3B2BF5", "#7C74FF", "#0E0E14", "#FFFFFF"
OUT = "kit_v5"; os.makedirs(OUT, exist_ok=True)

# ---------------- symbol ----------------
# Units: stroke T, leg pitch D = 2T (so counters are exactly one stroke wide).
T = 20.0
D = 2 * T
R = D / 2                       # arch radius on the centreline
CY = T / 2 + R                  # arch centre y (top of outer arch at y=0)
BOT = CY + 1.1 * T             # bottom of straight leg (before round cap)
X = [T / 2, T / 2 + D, T / 2 + 2 * D]   # leg centre-lines
W = X[2] + T / 2                # total width
H = BOT + T / 2                 # total height (round cap bottom)

def symbol_path():
    """One closed outline (no strokes) so there are no seams."""
    Ro, Ri, rc = R + T / 2, R - T / 2, T / 2
    c1, c2 = (X[0] + X[1]) / 2, (X[1] + X[2]) / 2
    # where the two outer arches meet (the valley between the humps)
    vx = X[1]; vy = CY - math.sqrt(Ro ** 2 - (vx - c1) ** 2)
    xo, xi = X[2] + T / 2, X[2] - T / 2
    y3 = CY + 0.05 * T
    tip = (X[2] - 1.05 * T, H + 0.45 * T)
    L = X[0] - T / 2
    d = [f"M{L},{BOT}", f"L{L},{CY}",
         f"A{Ro},{Ro} 0 0 1 {vx:.4f},{vy:.4f}",
         f"A{Ro},{Ro} 0 0 1 {xo},{CY}",
         f"L{xo},{y3}",
         f"C{xo},{y3 + 1.7 * T} {tip[0] + 1.15 * T},{tip[1] - 0.08 * T} {tip[0]},{tip[1]}",
         f"C{tip[0] + 0.45 * T},{tip[1] - 0.38 * T} {xi},{BOT + 0.35 * T} {xi},{BOT - 0.1 * T}",
         f"L{xi},{CY}",
         f"A{Ri},{Ri} 0 0 0 {c2 - Ri},{CY}",
         f"L{X[1] + T / 2},{BOT}",
         f"A{rc},{rc} 0 0 1 {X[1] - T / 2},{BOT}",
         f"L{X[1] - T / 2},{CY}",
         f"A{Ri},{Ri} 0 0 0 {c1 - Ri},{CY}",
         f"L{X[0] + T / 2},{BOT}",
         f"A{rc},{rc} 0 0 1 {L},{BOT}", "Z"]
    return " ".join(d)

def symbol_svg(fill):
    return f'<path d="{symbol_path()}" fill="{fill}"/>'

SYM_W, SYM_H = W, H + 0.45 * T   # include tail tip

# ---------------- wordmark ----------------
FONT = sys.argv[1] if len(sys.argv) > 1 else "Outfit-ExtraBold.ttf"
TRACK = float(sys.argv[2]) if len(sys.argv) > 2 else -0.01
f = TTFont(FONT); gs = f.getGlyphSet(); order = f.getGlyphOrder()
UPM = f["head"].unitsPerEm; XH = f["OS/2"].sxHeight
def wordmark(text="mosaid"):
    buf = hb.Buffer(); buf.add_str(text); buf.guess_segment_properties()
    hb.shape(hb.Font(hb.Face(hb.Blob.from_file_path(FONT))), buf, {"kern": True})
    x, paths, xmin, xmax = 0, [], None, 0
    for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
        g = gs[order[info.codepoint]]
        pen = SVGPathPen(gs); g.draw(TransformPen(pen, (1, 0, 0, -1, x, 0))); paths.append(pen.getCommands())
        bp = BoundsPen(gs); g.draw(bp)
        if bp.bounds:
            xmin = bp.bounds[0] + x if xmin is None else xmin; xmax = bp.bounds[2] + x
        x += pos.x_advance + TRACK * UPM
    return " ".join(paths), xmin, xmax
WM, WM_X0, WM_X1 = wordmark()

def svg(w, h, body, bg=None):
    r = f'<rect width="{w:.2f}" height="{h:.2f}" fill="{bg}"/>' if bg else ""
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w:.2f} {h:.2f}" width="{w:.0f}" height="{h:.0f}">{r}{body}</svg>'
def save(name, s, w=None):
    open(f"{OUT}/{name}.svg", "w").write(s)
    cairosvg.svg2png(bytestring=s.encode(), write_to=f"{OUT}/{name}.png", output_width=w)

def horizontal(sym=INDIGO, text=INK, bg=None, pad=None):
    # x-height of the word = height of the m body (top of arch to leg bottom) * 0.72
    body_h = H
    sc = body_h * 0.64 / XH
    pad = pad if pad is not None else H * 0.45
    gap = T * 0.95
    base = pad + H                              # word baseline = bottom of the m legs
    tx = pad + W + gap - WM_X0 * sc
    w = tx + WM_X1 * sc + pad
    h = pad * 2 + SYM_H
    body = (f'<g transform="translate({pad},{pad})">{symbol_svg(sym)}</g>'
            f'<g transform="translate({tx:.3f},{base:.3f}) scale({sc:.6f})"><path d="{WM}" fill="{text}"/></g>')
    return svg(w, h, body, bg)

def stacked(sym=INDIGO, text=INK, bg=None):
    sc = H * 0.46 / XH; pad = H * 0.45
    ww = (WM_X1 - WM_X0) * sc; w = max(W, ww) + 2 * pad
    gap = T * 1.4
    h = pad * 2 + SYM_H + gap + XH * sc * 1.25
    base = pad + SYM_H + gap + XH * sc * 1.25 * 0.9
    body = (f'<g transform="translate({(w - W) / 2:.3f},{pad})">{symbol_svg(sym)}</g>'
            f'<g transform="translate({(w - ww) / 2 - WM_X0 * sc:.3f},{base:.3f}) scale({sc:.6f})"><path d="{WM}" fill="{text}"/></g>')
    return svg(w, h, body, bg)

def icon(size=512, bg=INDIGO, sym=WHITE, frac=0.60, radius=0.23):
    s = size * frac / W
    ox = (size - W * s) / 2; oy = (size - SYM_H * s) / 2 - size * 0.01
    body = (f'<rect width="{size}" height="{size}" rx="{size * radius:.2f}" fill="{bg}"/>'
            f'<g transform="translate({ox:.2f},{oy:.2f}) scale({s:.5f})">{symbol_svg(sym)}</g>')
    return svg(size, size, body)

if __name__ == "__main__":
    save("mosaid_horizontal_color", horizontal(), 2000)
    save("mosaid_horizontal_white_on_dark", horizontal(WHITE, WHITE, INK), 2000)
    save("mosaid_horizontal_white_on_indigo", horizontal(WHITE, WHITE, INDIGO), 2000)
    save("mosaid_horizontal_black", horizontal("#000", "#000"), 2000)
    save("mosaid_horizontal_white", horizontal(WHITE, WHITE), 2000)
    save("mosaid_stacked_color", stacked(), 1200)
    save("mosaid_symbol_color", svg(W, SYM_H, symbol_svg(INDIGO)), 1024)
    save("mosaid_symbol_black", svg(W, SYM_H, symbol_svg("#000")), 1024)
    save("mosaid_app_icon", icon(), 1024)
    save("mosaid_app_icon_dark", icon(bg=INK, sym=WHITE), 1024)
    save("mosaid_app_icon_light", icon(bg=WHITE, sym=INDIGO), 1024)
    save("mosaid_favicon", icon(frac=0.74, radius=0.2), 512)
    for n in (16, 32, 48, 180):
        k = dict(frac=0.74, radius=0.2) if n <= 48 else {}
        cairosvg.svg2png(bytestring=icon(**k).encode(), write_to=f"{OUT}/favicon_{n}.png", output_width=n)
    print("done", FONT)
