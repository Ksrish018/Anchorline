#!/usr/bin/env bash
# Final mastering pass: loudness-normalise audio, fast-start MP4, and print checks.
# Usage: bash master.sh demo-raw.mp4 demo.mp4
set -euo pipefail
IN="${1:?input mp4}"; OUT="${2:?output mp4}"

ffmpeg -hide_banner -loglevel error -y -i "$IN" -c:v copy \
  -af "loudnorm=I=-14:TP=-1.5:LRA=11" -c:a aac -b:a 192k -ar 48000 \
  -movflags +faststart "$OUT"

echo "== Video"
ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,r_frame_rate \
  -show_entries format=duration -of default=nw=1 "$OUT"

echo "== Loudness (target: I about -14 LUFS, true peak <= -1.5 dBTP)"
ffmpeg -hide_banner -nostats -i "$OUT" -af ebur128=peak=true -f null - 2>&1 \
  | awk '/Summary:/{s=1} s && (/I:/||/Peak:/){gsub(/^ +/,""); print}'
