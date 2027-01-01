#!/usr/bin/env bash
# WebM(raw) -> MP4(H.264+faststart, GitHub inline player) + GIF(palette, <=3MB).
# Both outputs use the same per-clip window (seek:len) so the MP4 does not
# carry the page-load head either — see SHOTLIST beats for the timings.
# Budgets: GIF <=3MB (800w desktop; MP4 carries fidelity), MP4 <=8MB.
# Static PNG finals are NOT produced here anymore — they are re-shot with
# pwbox (see docs/DEMO.md). gifsicle/pngquant are optional/no longer needed:
# ffmpeg's palette pipeline alone stays within budget for the flat Opus UI.
set -euo pipefail
RAW="$(dirname "$0")/../../docs/demo/raw"
OUT="$(dirname "$0")/../../docs/demo"
mkdir -p "$OUT"
FF="${FFMPEG:-ffmpeg}"
# Fedora's ffmpeg strips libx264 — fall back to libopenh264 (still H.264).
# (No grep -q on a live pipe: SIGPIPE + pipefail would false-negative.)
ENCODERS="$("$FF" -hide_banner -encoders 2>/dev/null)"
if grep -q "libx264 " <<<"$ENCODERS"; then
  VCODEC="libx264 -preset medium -crf 23"
else
  VCODEC="libopenh264 -b:v 2M"
  echo "note: libx264 missing, using libopenh264"
fi
HAVE_GIFSICLE=0
command -v gifsicle >/dev/null && HAVE_GIFSICLE=1

# clip:seek:len (seconds into the raw WebM; window covers the payoff beat).
# theme-switch starts at the settled ThemeManager (raw ~6.2s) so the GIF
# never dwells on the bare Settings page behind it.
clips="hero-dashboard:1:8.5 theme-switch:6.2:6.2 tickets-flow:1.5:6.5 cmdb-impact:1.5:6.5 mobile-nav:1:9"

for spec in $clips; do
  c="${spec%%:*}"; rest="${spec#*:}"; ss="${rest%%:*}"; len="${rest##*:}"
  src="$RAW/$c.webm"
  [ -f "$src" ] || { echo "SKIP $c (no $src)"; continue; }
  # MP4: native capture width (1440 desktop / 374 mobile), faststart.
  if [ "$c" = "mobile-nav" ]; then SCALE=374; GW=374; else SCALE=1440; GW=800; fi
  # shellcheck disable=SC2086
  "$FF" -y -loglevel error -ss "$ss" -t "$len" -i "$src" -vf "scale=${SCALE}:-2" -c:v $VCODEC -pix_fmt yuv420p -movflags +faststart -an "$OUT/$c.mp4"
  # GIF: 10fps, 800w desktop (mobile native), 128-color palette.
  PAL="$(mktemp /tmp/pal-XXXXXX.png)"
  "$FF" -y -loglevel error -ss "$ss" -t "$len" -i "$src" -vf "fps=10,scale=${GW}:-1:flags=lanczos,palettegen=max_colors=128" "$PAL"
  "$FF" -y -loglevel error -ss "$ss" -t "$len" -i "$src" -i "$PAL" -lavfi "fps=10,scale=${GW}:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4" "$OUT/$c.gif"
  rm -f "$PAL"
  if [ "$HAVE_GIFSICLE" = 1 ]; then
    gifsicle -O3 --lossy=60 --colors 128 -o "$OUT/$c.gif" "$OUT/$c.gif"
  fi
  echo "OK $c: $(stat -c%s "$OUT/$c.mp4")B mp4 / $(stat -c%s "$OUT/$c.gif")B gif"
done
ls -lh "$OUT"/*.gif "$OUT"/*.mp4
