#!/usr/bin/env bash
# Full pipeline: narration -> footage -> assembly. Run from the project's demo folder.
# Usage: bash build.sh scenes.json [--only scene-id]   (--only re-records one scene, then reassembles)
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
M="${1:?scenes.json}"; shift || true
python "$HERE/narrate.py" "$M"
node "$HERE/capture.mjs" "$M" "$@"
python "$HERE/assemble.py" "$M"
