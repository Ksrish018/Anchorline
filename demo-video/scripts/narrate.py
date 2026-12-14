#!/usr/bin/env python3
"""Make one narration audio file per scene and record each duration.

Usage: python3 narrate.py scenes.json

voice.engine in scenes.json:
  "edge-tts"  free neural voices (pip install edge-tts; needs internet)
  "files"     the user's own recordings at audio/<scene-id>.wav|mp3|m4a
  "none"      captions-only video; durations come from minSeconds or word count

Writes audio/<scene-id>.mp3 (edge-tts) and audio/durations.json.
"""
import json
import shutil
import subprocess
import sys
from pathlib import Path


def probe_seconds(path: Path) -> float:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
        capture_output=True, text=True, check=True,
    ).stdout.strip()
    return float(out)


def main() -> None:
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    manifest = Path(sys.argv[1]).resolve()
    root = manifest.parent
    cfg = json.loads(manifest.read_text())
    voice = cfg.get("voice", {"engine": "edge-tts", "name": "en-US-AndrewNeural"})
    engine = voice.get("engine", "edge-tts")
    audio_dir = root / "audio"
    audio_dir.mkdir(exist_ok=True)
    (root / "narration").mkdir(exist_ok=True)

    if engine == "edge-tts" and not shutil.which("edge-tts"):
        sys.exit("edge-tts not found. Ask the user, then: pip install edge-tts")

    durations = {}
    for scene in cfg["scenes"]:
        sid, text = scene["id"], scene.get("narration", "").strip()
        (root / "narration" / f"{sid}.txt").write_text(text + "\n")
        if not text or engine == "none":
            # Captions-only pacing: about 2.6 words per second of reading time.
            durations[sid] = round(max(scene.get("minSeconds", 3), len(text.split()) / 2.6), 2) if text else 0.0
            continue
        if engine == "edge-tts":
            out = audio_dir / f"{sid}.mp3"
            cmd = ["edge-tts", "--voice", voice.get("name", "en-US-AndrewNeural"),
                   f"--rate={voice.get('rate', '+0%')}", f"--pitch={voice.get('pitch', '+0Hz')}",
                   "--file", str(root / "narration" / f"{sid}.txt"), "--write-media", str(out)]
            subprocess.run(cmd, check=True)
        elif engine == "files":
            found = [p for ext in ("wav", "mp3", "m4a") if (p := audio_dir / f"{sid}.{ext}").exists()]
            if not found:
                sys.exit(f"Missing recording for scene {sid}: put it at audio/{sid}.wav (or .mp3/.m4a)")
            out = found[0]
        else:
            sys.exit(f"Unknown voice.engine: {engine}")
        durations[sid] = round(probe_seconds(out), 3)
        print(f"  {sid}: {durations[sid]:.2f}s")

    (audio_dir / "durations.json").write_text(json.dumps(durations, indent=2))
    print(f"Narration ready: {len(durations)} scenes, {sum(durations.values()):.1f}s of voice")


if __name__ == "__main__":
    main()
