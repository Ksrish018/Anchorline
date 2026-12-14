#!/usr/bin/env python3
"""Assemble footage + narration + music into the final demo video.

Usage: python3 assemble.py scenes.json

Reads   footage/<id>.webm (from capture.mjs), audio/<id>.* and audio/durations.json (from narrate.py),
        the music file named in scenes.json (optional)
Writes  out/demo.mp4, out/demo.srt, out/thumbnail.png, build/timeline.json

Timing rule (shared with capture.mjs): each scene lasts max(minSeconds, voice + 1.0 s);
voice starts 0.3 s into its scene. App footage longer than that is sped up to at most
maxSpeed (default 1.5x), then the scene is lengthened rather than cutting the action.
"""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

LEAD, AIR = 0.3, 0.7
HERE = Path(__file__).resolve().parent


def run(cmd, cwd=None):
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"Command failed: {' '.join(map(str, cmd))[:300]}\n{r.stderr[-1500:]}")
    return r.stdout


def seconds(path):
    return float(run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)]).strip())


def ass_colour(hex_rgb, alpha=0):
    h = hex_rgb.lstrip("#")
    r, g, b = h[0:2], h[2:4], h[4:6]
    return f"&H{alpha:02X}{b}{g}{r}".upper()


def ts_srt(t):
    ms = int(round(t * 1000)); h, ms = divmod(ms, 3600000); m, ms = divmod(ms, 60000); s, ms = divmod(ms, 1000)
    return f"{h:02}:{m:02}:{s:02},{ms:03}"


def ts_ass(t):
    cs = int(round(t * 100)); h, cs = divmod(cs, 360000); m, cs = divmod(cs, 6000); s, cs = divmod(cs, 100)
    return f"{h}:{m:02}:{s:02}.{cs:02}"


def chunks(text, max_words=9):
    """Split narration into caption lines of up to max_words, preferring punctuation breaks."""
    out = []
    for sentence in re.split(r"(?<=[.!?])\s+", text.strip()):
        words = sentence.split()
        while words:
            if len(words) <= max_words:
                out.append(" ".join(words)); break
            cut = max_words
            for i in range(max_words, 3, -1):
                if words[i - 1].endswith((",", ";", ":", "—")):
                    cut = i; break
            out.append(" ".join(words[:cut])); words = words[cut:]
    return out


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    manifest = Path(sys.argv[1]).resolve()
    root = manifest.parent
    cfg = json.loads(manifest.read_text())
    build, out = root / "build", root / "out"
    build.mkdir(exist_ok=True); out.mkdir(exist_ok=True)
    fps = cfg.get("fps", 30)
    T = cfg.get("transition", 0.4)
    bg = cfg.get("background", "#0d0e12")
    cap = {"burn": True, "font": "Inter", "size": 44, "text": "#FFFFFF", "box": "#000000", **cfg.get("captions", {})}
    engine = cfg.get("voice", {}).get("engine", "edge-tts")
    dur_file = root / "audio" / "durations.json"
    voice_len = json.loads(dur_file.read_text()) if dur_file.exists() else {}

    # 1. Per-scene timing and clip preparation
    plan = []
    for i, sc in enumerate(cfg["scenes"]):
        sid = sc["id"]
        src = next((p for p in (root / "footage" / f"{sid}.mp4", root / "footage" / f"{sid}.webm") if p.exists()),
                   root / "footage" / f"{sid}.webm")
        if not src.exists():
            sys.exit(f"Missing footage for {sid}: run capture.mjs first ({src})")
        v = float(voice_len.get(sid, 0))
        d = max(sc.get("minSeconds", 3), v + LEAD + AIR)
        meta = root / "footage" / f"{sid}.json"
        auto = json.loads(meta.read_text()).get("contentStart", 0) if meta.exists() else 0.0
        trim = sc.get("trimStart", max(0.0, auto - 0.3) if src.suffix == ".webm" else 0.0)  # skip blank pre-load frames
        f = max(0.1, seconds(src) - trim)
        speed = 1.0
        if sc.get("source", "app") == "app" and f > d:
            speed = min(f / d, sc.get("maxSpeed", 1.5))
            d = max(d, f / speed)
        if i < len(cfg["scenes"]) - 1:
            d = max(d, T + 0.5)
        chain = []
        if speed != 1.0:
            chain.append(f"setpts=PTS/{speed:.4f}")
        chain.append(f"fps={fps}")
        inner = (1728, 972) if sc.get("frame") else (1920, 1080)
        chain.append(f"scale={inner[0]}:{inner[1]}:force_original_aspect_ratio=decrease")
        chain.append(f"pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color={bg}")
        if sc.get("zoom"):
            zx, zy = sc["zoom"].get("x", 0.5), sc["zoom"].get("y", 0.5)
            chain.append(
                "zoompan=z='min(zoom+0.0007,1.08)':d=1"
                f":x='max(0,min(iw-iw/zoom,iw*{zx}-iw/zoom/2))':y='max(0,min(ih-ih/zoom,ih*{zy}-ih/zoom/2))'"
                f":s=1920x1080:fps={fps}")
        chain += [f"tpad=stop_mode=clone:stop_duration={d:.3f}", f"trim=duration={d:.3f}",
                  "setpts=PTS-STARTPTS", "format=yuv420p"]
        prep = build / f"{i:02}_{sid}.mp4"
        run(["ffmpeg", "-y", "-loglevel", "error", "-ss", f"{trim}", "-i", str(src), "-vf", ",".join(chain),
             "-an", "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-r", str(fps), str(prep)])
        plan.append({"id": sid, "seconds": round(d, 3), "voice": v, "speed": round(speed, 3), "clip": prep,
                     "narration": sc.get("narration", "")})

    # 2. Start times with crossfades
    t = 0.0
    for p in plan:
        p["start"] = round(t, 3); t += p["seconds"] - T
    total = round(plan[-1]["start"] + plan[-1]["seconds"], 3)

    # 3. Join clips with crossfades
    joined = build / "joined.mp4"
    if len(plan) == 1:
        run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(plan[0]["clip"]), "-c", "copy", str(joined)])
    else:
        cmd = ["ffmpeg", "-y", "-loglevel", "error"]
        for p in plan:
            cmd += ["-i", str(p["clip"])]
        parts, last = [], "0:v"
        for k in range(1, len(plan)):
            tag = f"x{k}"
            parts.append(f"[{last}][{k}:v]xfade=transition=fade:duration={T}:offset={plan[k]['start']:.3f}[{tag}]")
            last = tag
        cmd += ["-filter_complex", ";".join(parts), "-map", f"[{last}]", "-c:v", "libx264", "-crf", "18",
                "-preset", "medium", "-pix_fmt", "yuv420p", str(joined)]
        run(cmd)

    # 4. Captions (SRT deliverable + ASS for burning at exact 1080p sizes)
    cues = []
    for p in plan:
        lines = chunks(p["narration"]) if p["narration"] else []
        if not lines:
            continue
        span = p["voice"] if p["voice"] > 0 else p["seconds"] - LEAD - AIR
        words = sum(len(x.split()) for x in lines)
        c = p["start"] + LEAD
        for line in lines:
            dt = span * len(line.split()) / words
            cues.append((c, c + dt - 0.05, line)); c += dt
    srt = "\n".join(f"{n}\n{ts_srt(a)} --> {ts_srt(b)}\n{txt}\n" for n, (a, b, txt) in enumerate(cues, 1))
    (out / "demo.srt").write_text(srt)
    ass = [
        "[Script Info]", "ScriptType: v4.00+", "PlayResX: 1920", "PlayResY: 1080", "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, "
        "Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        f"Style: Cap,{cap['font']},{cap['size']},{ass_colour(cap['text'])},{ass_colour(cap['text'])},"
        f"{ass_colour(cap['box'], 0x40)},{ass_colour(cap['box'], 0x40)},0,0,0,0,100,100,0,0,3,14,0,2,160,160,64,1",
        "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ] + [f"Dialogue: 0,{ts_ass(a)},{ts_ass(b)},Cap,,0,0,0,,{txt}" for a, b, txt in cues]
    (build / "captions.ass").write_text("\n".join(ass) + "\n")
    video = joined
    if cap["burn"] and cues:
        video = build / "captioned.mp4"
        fonts = root / "fonts"
        vf = "ass=captions.ass" + (f":fontsdir={fonts}" if fonts.exists() else "")
        run(["ffmpeg", "-y", "-loglevel", "error", "-i", joined.name, "-vf", vf, "-c:v", "libx264", "-crf", "18",
             "-preset", "medium", "-pix_fmt", "yuv420p", video.name], cwd=build)

    # 5. Voice track placed on the timeline
    voice_wav = build / "voice.wav"
    sources = []
    for p in plan:
        for ext in ("mp3", "wav", "m4a"):
            a = root / "audio" / f"{p['id']}.{ext}"
            if a.exists() and engine != "none" and p["voice"] > 0:
                sources.append((a, p["start"] + LEAD)); break
    if sources:
        cmd = ["ffmpeg", "-y", "-loglevel", "error"]
        for a, _ in sources:
            cmd += ["-i", str(a)]
        parts = [f"[{k}:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay={int(at*1000)}:all=1[a{k}]"
                 for k, (_, at) in enumerate(sources)]
        parts.append("".join(f"[a{k}]" for k in range(len(sources))) +
                     f"amix=inputs={len(sources)}:normalize=0:duration=longest,apad=whole_dur={total},atrim=0:{total}[v]")
        run(cmd + ["-filter_complex", ";".join(parts), "-map", "[v]", "-ar", "48000", str(voice_wav)])

    # 6. Music under the voice (ducked), or music alone, or voice alone
    mix = build / "mix.wav"
    music = cfg.get("music")
    music_path = (root / music) if music else None
    env = {**os.environ, "MUSIC_GAIN": str(cfg.get("musicGain", 0.22))}
    if music_path and not music_path.exists():
        sys.exit(f"Music file not found: {music_path}")
    if sources and music_path:
        r = subprocess.run(["bash", str(HERE / "mix_audio.sh"), str(voice_wav), str(music_path), str(mix)], env=env)
        if r.returncode: sys.exit("mix_audio.sh failed")
    elif music_path:
        env.update({"NO_VOICE": "1", "DURATION": str(total), "MUSIC_GAIN": str(cfg.get("musicGain", 0.35))})
        r = subprocess.run(["bash", str(HERE / "mix_audio.sh"), "-", str(music_path), str(mix)], env=env)
        if r.returncode: sys.exit("mix_audio.sh failed")
    elif sources:
        run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(voice_wav), "-af", "loudnorm=I=-14:TP=-1.5:LRA=11",
             "-ar", "48000", str(mix)])
    else:
        run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", str(total), str(mix)])

    # 7. Mux, master, thumbnail
    raw = build / "demo-raw.mp4"
    run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(video), "-i", str(mix), "-map", "0:v", "-map", "1:a",
         "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", str(raw)])
    final = out / "demo.mp4"
    subprocess.run(["bash", str(HERE / "master.sh"), str(raw), str(final)], check=True)
    thumb_at = min(1.5, plan[0]["seconds"] - 0.2)
    run(["ffmpeg", "-y", "-loglevel", "error", "-ss", f"{thumb_at}", "-i", str(final), "-frames:v", "1", str(out / "thumbnail.png")])

    timeline = [{k: p[k] for k in ("id", "start", "seconds", "voice", "speed")} for p in plan]
    (build / "timeline.json").write_text(json.dumps({"total": total, "scenes": timeline}, indent=2))
    print(f"\nDone: {final}  ({total:.1f}s, {len(plan)} scenes, {len(cues)} captions)")
    for p in timeline:
        flag = f"  sped up {p['speed']}x" if p["speed"] != 1 else ""
        print(f"  {p['start']:6.1f}s  {p['id']:<22} {p['seconds']:5.1f}s{flag}")


if __name__ == "__main__":
    main()
