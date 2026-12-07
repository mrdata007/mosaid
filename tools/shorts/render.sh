#!/usr/bin/env bash
# Renders a 1080x1920, 20 s YouTube Short for Mosaid.
# Inputs (env, never interpolated into a command): TITLE, FEATURE, LANG_CODE (fr only for now)
# Output: $OUT (default tools/shorts/out/short.mp4)
# Optional: FONT = path to a bold .ttf (default DejaVu Sans Bold)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TITLE="${TITLE:-}"
FEATURE="${FEATURE:-}"
LANG_CODE="${LANG_CODE:-fr}"
OUT="${OUT:-$ROOT/tools/shorts/out/short.mp4}"
FONT="${FONT:-/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf}"
DUR=20
FPS=25

# ---- validate inputs ----
[ -n "$TITLE" ] || { echo "TITLE is required" >&2; exit 2; }
if [ "$(printf '%s' "$TITLE" | wc -m)" -gt 95 ]; then echo "TITLE too long (max 95)" >&2; exit 2; fi
case "$LANG_CODE" in fr) ;; *) echo "LANG_CODE must be fr" >&2; exit 2;; esac
case "$FEATURE" in
  tva|marches|stock|pointage) SHOT="feat-$FEATURE-$LANG_CODE.webp" ;;
  tresorerie) SHOT="hero-$LANG_CODE.webp" ;;
  mobile) SHOT="hero-phone-$LANG_CODE.webp" ;;
  *) echo "FEATURE must be one of tva|marches|stock|pointage|tresorerie|mobile" >&2; exit 2 ;;
esac
SHOT_PATH="$ROOT/landing/img/shots/$SHOT"
LOGO_PATH="$ROOT/brand/logo/mosaid_horizontal_white.png"
[ -f "$SHOT_PATH" ] || { echo "missing $SHOT_PATH" >&2; exit 2; }
[ -f "$LOGO_PATH" ] || { echo "missing $LOGO_PATH" >&2; exit 2; }
[ -f "$FONT" ] || { echo "font not found: $FONT" >&2; exit 2; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
cp "$FONT" "$WORK/font.ttf"
cp "$SHOT_PATH" "$WORK/shot.webp"
cp "$LOGO_PATH" "$WORK/logo.png"
mkdir -p "$(dirname "$OUT")"
OUT="$(cd "$(dirname "$OUT")" && pwd)/$(basename "$OUT")"

# ---- wrap title: max 4 lines, never end a line on a small word ----
wrap() { # $1 = max chars per line
  awk -v W="$1" '
    function small(w,  l) { l = tolower(w); gsub(/[.,;:!?]+$/, "", l);
      return (length(l) <= 3 || l == "leur" || l == "leurs" || l == "dans" || l == "pour" || l == "avec" || l == "sans" || l == "chez") }
    { cnt = 0
      n = split($0, w, /[ \t]+/)
      for (i = 1; i <= n; i++) { if (w[i] != "") words[++cnt] = w[i] }
      nl = 0; line = ""
      for (i = 1; i <= cnt; i++) {
        cand = (line == "") ? words[i] : line " " words[i]
        if (length(cand) > W && line != "") { lines[++nl] = line; line = words[i] } else line = cand
      }
      if (line != "") lines[++nl] = line
      for (k = 1; k < nl; k++) {
        m = split(lines[k], t, " ")
        while (m > 1 && small(t[m])) {
          lines[k + 1] = t[m] " " lines[k + 1]; m--
          s = t[1]; for (j = 2; j <= m; j++) s = s " " t[j]
          lines[k] = s
        }
      }
      for (k = 1; k <= nl; k++) print lines[k]
    }' "$WORK/title.txt"
}
NBSP="$(printf '\xc2\xa0')"
# French typography: keep ": ; ! ?" glued to the previous word (no-break space)
printf '%s' "$TITLE" | tr '\r\n' '  ' | sed "s/ \([:;!?]\)/${NBSP}\1/g" > "$WORK/title.txt"
FS=68
for cfg in "17 68" "20 60" "23 52" "26 46"; do
  set -- $cfg
  wrap "$1" > "$WORK/lines.txt"
  FS="$2"
  [ "$(wc -l < "$WORK/lines.txt")" -le 4 ] && break
done
NL="$(wc -l < "$WORK/lines.txt")"
if [ "$NL" -gt 4 ]; then echo "title cannot fit in 4 lines" >&2; exit 2; fi
printf 'Essai gratuit 30 jours · mosaid.ma' > "$WORK/cta.txt"

# one drawtext per line (centred); text is read from files only
DRAW=""
i=0
while IFS= read -r line || [ -n "$line" ]; do
  i=$((i + 1))
  printf '%s' "$line" > "$WORK/l$i.txt"
  Y=$((140 + (i - 1) * (FS + 22)))
  DRAW="$DRAW,drawtext=fontfile=font.ttf:textfile=l$i.txt:expansion=none:fontcolor=white:fontsize=$FS:x=(w-text_w)/2:y=$Y"
done < "$WORK/lines.txt"

# ---- screenshot box (fits 920x1000), even dims ----
IW="$(ffprobe -v error -select_streams v:0 -show_entries stream=width -of csv=p=0 "$WORK/shot.webp")"
IH="$(ffprobe -v error -select_streams v:0 -show_entries stream=height -of csv=p=0 "$WORK/shot.webp")"
BW=920; BH=1000
if [ $((IW * BH)) -gt $((IH * BW)) ]; then SW=$BW; SH=$((IH * BW / IW)); else SH=$BH; SW=$((IW * BH / IH)); fi
SW=$((SW / 2 * 2)); SH=$((SH / 2 * 2))
FR=$((DUR * FPS))
SX=$(((1080 - SW) / 2)); SY=$((520 + (BH - SH) / 2))
CTA_FROM=$((DUR - 3))

cd "$WORK"
ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "color=c=0x3B2BF5:s=1080x1920:r=$FPS:d=$DUR" \
  -loop 1 -framerate $FPS -t $DUR -i shot.webp \
  -loop 1 -framerate $FPS -t $DUR -i logo.png \
  -filter_complex "
    [1:v]scale=$((SW * 2)):$((SH * 2)),format=rgba,zoompan=z='1+0.06*on/$FR':x='(iw-iw/zoom)/2':y='(ih-ih/zoom)/2':d=1:s=${SW}x${SH}:fps=$FPS[shot];
    [2:v]scale=520:-1[logo];
    [0:v][shot]overlay=$SX:$SY[a];
    [a][logo]overlay=(W-w)/2:H-h-110[b];
    [b]null$DRAW,drawbox=x=0:y=1545:w=1080:h=130:color=0x1E1590@0.92:t=fill:enable='gte(t,$CTA_FROM)',drawtext=fontfile=font.ttf:textfile=cta.txt:expansion=none:fontcolor=white:fontsize=50:x=(w-text_w)/2:y=1585:enable='gte(t,$CTA_FROM)'[v]" \
  -map "[v]" -t $DUR -r $FPS -c:v libx264 -preset medium -crf 20 -pix_fmt yuv420p -movflags +faststart -an "$OUT"
echo "rendered $OUT"
