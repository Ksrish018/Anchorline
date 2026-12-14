#!/usr/bin/env bash
# Mix narration and background music into one mastered track.
# Usage: bash mix_audio.sh voice.wav music.mp3 mix.wav
#   MUSIC_GAIN=0.22   base music level before ducking (lower = quieter)
#   NO_VOICE=1 DURATION=95   music-only soundtrack of DURATION seconds (captions-only videos)
set -euo pipefail

VOICE="${1:?voice file (or '-' with NO_VOICE=1)}"
MUSIC="${2:?music file}"
OUT="${3:?output wav}"
GAIN="${MUSIC_GAIN:-0.22}"

if [[ "${NO_VOICE:-0}" == "1" ]]; then
  DUR="${DURATION:?set DURATION (seconds) when NO_VOICE=1}"
  FO=$(awk -v d="$DUR" 'BEGIN{print (d>4)?d-3:0}')
  ffmpeg -hide_banner -loglevel error -y -stream_loop -1 -i "$MUSIC" -filter_complex \
    "[0:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:${DUR},asetpts=PTS-STARTPTS,volume=${MUSIC_GAIN:-0.35},afade=t=in:st=0:d=2,afade=t=out:st=${FO}:d=3,loudnorm=I=-16:TP=-1.5:LRA=11[out]" \
    -map "[out]" -ar 48000 "$OUT"
  echo "Music-only track written: $OUT (${DUR}s)"
  exit 0
fi

DUR=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$VOICE")
FO=$(awk -v d="$DUR" 'BEGIN{print (d>4)?d-3:0}')

ffmpeg -hide_banner -loglevel error -y -i "$VOICE" -stream_loop -1 -i "$MUSIC" -filter_complex \
"[0:a]aformat=sample_rates=48000:channel_layouts=stereo,asplit=2[vsc][vmix];\
[1:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:${DUR},asetpts=PTS-STARTPTS,volume=${GAIN},afade=t=in:st=0:d=2,afade=t=out:st=${FO}:d=3[mus];\
[mus][vsc]sidechaincompress=threshold=0.015:ratio=8:attack=20:release=500[duck];\
[vmix][duck]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11[out]" \
  -map "[out]" -ar 48000 "$OUT"

echo "Mixed: $OUT ($(printf '%.1f' "$DUR")s, music gain ${GAIN}, ducked under voice)"
