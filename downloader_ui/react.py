"""Reaction-video compositor: puts a reaction clip on top of / beside a main clip with FFmpeg.

Run as a child process so the interface can cancel it like a download:
    python -m downloader_ui.react --main FILE --reaction FILE --output FOLDER
        [--layout pip|side|stack] [--position br|bl|tr|tl] [--size 30] [--offset 0] [--audio duck|mix|main|reaction]

Layouts
    pip    reaction in a corner over the main clip (main clip keeps its own size, max 1080p)
    side   main clip left, reaction right, 1920x1080
    stack  main clip on top, reaction below, 1080x1920 (Shorts / Reels / TikTok)
Audio
    duck      both, the main clip gets quieter whenever the reactor talks (default)
    mix       both at full level
    main      main clip only
    reaction  reaction only
The reaction starts --offset seconds into the main clip. The result is as long as the main clip.

Reports to the interface on stdout like the transcriber: UI_TSTAGE, UI_TPROGRESS, UI_FILE, "ERROR: ...".
"""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

LAYOUTS = {"pip", "side", "stack"}
POSITIONS = {"br", "bl", "tr", "tl"}
AUDIO = {"duck", "mix", "main", "reaction"}
NO_WINDOW = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0


def emit(prefix, payload):
    print(f"{prefix}:{json.dumps(payload, ensure_ascii=False)}", flush=True)


def free_name(folder, stem, suffix):
    candidate = folder / f"{stem}{suffix}"
    number = 2
    while candidate.exists():
        candidate = folder / f"{stem} ({number}){suffix}"
        number += 1
    return candidate


def probe(path):
    """Size, frame rate, duration and whether the file has sound."""
    result = subprocess.run(["ffprobe", "-v", "error", "-show_entries",
                             "stream=codec_type,width,height,avg_frame_rate,r_frame_rate:format=duration",
                             "-of", "json", str(path)], capture_output=True, text=True, encoding="utf-8",
                            errors="replace", timeout=60, creationflags=NO_WINDOW)
    data = json.loads(result.stdout or "{}")
    streams = data.get("streams") or []
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    if not video:
        raise ValueError(f"{Path(path).name} has no video picture.")
    fps = 30.0
    for key in ("avg_frame_rate", "r_frame_rate"):
        try:
            a, b = video.get(key, "0/0").split("/")
            if float(b) and 0 < float(a) / float(b) <= 240:
                fps = float(a) / float(b)
                break
        except (ValueError, ZeroDivisionError):
            pass
    duration = float((data.get("format") or {}).get("duration") or 0)
    return {"w": int(video["width"]), "h": int(video["height"]), "fps": fps, "duration": duration,
            "audio": any(s.get("codec_type") == "audio" for s in streams)}


def even(value):
    return max(2, int(round(value / 2)) * 2)


def fit(w, h, box_w, box_h):
    """Scale (w, h) to fit inside the box, keeping its shape."""
    scale = min(box_w / w, box_h / h)
    return even(w * scale), even(h * scale)


def build_filter(main, reaction, layout, position, size, offset, audio_mode):
    """Returns (filter_complex, canvas size, which audio label to map or None)."""
    if layout == "pip":
        cw, ch = fit(main["w"], main["h"], 1920, 1080) if main["h"] > 1080 or main["w"] > 1920 else (even(main["w"]), even(main["h"]))
        mw, mh, mx, my = cw, ch, 0, 0
        rw = even(cw * size / 100)
        rw, rh = fit(reaction["w"], reaction["h"], rw, ch * 0.9)
        margin, border = even(min(cw, ch) * 0.03), max(2, even(min(cw, ch) * 0.004))
        rx = margin if position in ("bl", "tl") else cw - rw - margin - 2 * border
        ry = margin if position in ("tl", "tr") else ch - rh - margin - 2 * border
        react_chain = f"scale={rw}:{rh}:flags=lanczos,setsar=1,pad={rw + 2 * border}:{rh + 2 * border}:{border}:{border}:white"
    elif layout == "side":
        cw, ch = 1920, 1080
        mw, mh = fit(main["w"], main["h"], 960, 1080)
        mx, my = (960 - mw) // 2, (1080 - mh) // 2
        react_chain = "scale=960:1080:force_original_aspect_ratio=increase:flags=lanczos,crop=960:1080,setsar=1"
        rx, ry = 960, 0
    else:  # stack
        cw, ch = 1080, 1920
        mw, mh = fit(main["w"], main["h"], 1080, 960)
        mx, my = (1080 - mw) // 2, (960 - mh) // 2
        react_chain = "scale=1080:960:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:960,setsar=1"
        rx, ry = 0, 960
    fps = min(60.0, main["fps"])
    parts = [
        f"color=c=black:s={cw}x{ch}:r={fps:.3f}[bg]",
        f"[0:v]scale={mw}:{mh}:flags=lanczos,setsar=1,fps={fps:.3f},setpts=PTS-STARTPTS[mv]",
        f"[1:v]{react_chain},fps={fps:.3f},setpts=PTS-STARTPTS+{offset:.3f}/TB[rv]",
        f"[bg][mv]overlay={mx}:{my}:shortest=1[base]",
        f"[base][rv]overlay={rx}:{ry}:eof_action=pass,format=yuv420p[v]",
    ]
    has_main, has_react = main["audio"], reaction["audio"]
    if audio_mode == "main" or not has_react:
        audio_mode = "main" if has_main else None
    elif audio_mode == "reaction" or not has_main:
        audio_mode = "reaction" if has_react else None
    delay = int(round(offset * 1000))
    react_audio = f"[1:a]aresample=48000,asetpts=PTS-STARTPTS,adelay={delay}:all=1,apad"
    label = None
    if audio_mode == "main":
        parts.append("[0:a]aresample=48000,asetpts=PTS-STARTPTS[a]"); label = "[a]"
    elif audio_mode == "reaction":
        parts.append(react_audio + "[a]"); label = "[a]"
    elif audio_mode == "mix":
        parts.append("[0:a]aresample=48000,asetpts=PTS-STARTPTS[ma]")
        parts.append(react_audio + "[ra]")
        parts.append("[ma][ra]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[a]"); label = "[a]"
    elif audio_mode == "duck":
        parts.append("[0:a]aresample=48000,asetpts=PTS-STARTPTS[ma]")
        parts.append(react_audio + ",asplit=2[rk][rm]")
        parts.append("[ma][rk]sidechaincompress=threshold=0.02:ratio=10:attack=15:release=450:makeup=1[md]")
        parts.append("[md][rm]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[a]"); label = "[a]"
    return ";".join(parts), (cw, ch), label


def layer_chain(info, layer, fps, delay=0.0, hold=0.0, reverse=False):
    """Filter chain that turns one source into its box on the canvas. Returns (chain, x, y).
    `hold` freezes the last frame for that many extra seconds (a clip extended past its end)."""
    bw, bh = even(layer["w"]), even(layer["h"])
    x, y = int(round(layer["x"])), int(round(layer["y"]))
    if layer.get("fit", "cover") == "cover":
        scale = max(bw / info["w"], bh / info["h"])
        sw, sh = max(bw, even(info["w"] * scale + 1)), max(bh, even(info["h"] * scale + 1))
        cx = int(round((sw - bw) * min(1, max(0, layer.get("px", 0.5)))))
        cy = int(round((sh - bh) * min(1, max(0, layer.get("py", 0.5)))))
        chain = f"scale={sw}:{sh}:flags=lanczos,crop={bw}:{bh}:{cx}:{cy}"
    else:
        sw, sh = fit(info["w"], info["h"], bw, bh)
        chain = f"scale={sw}:{sh}:flags=lanczos"
        x, y = x + (bw - sw) // 2, y + (bh - sh) // 2
        bw, bh = sw, sh
    border = int(layer.get("border", 0) or 0)
    if border > 0:
        chain += f",pad={bw + 2 * border}:{bh + 2 * border}:{border}:{border}:white"
        x, y = x - border, y - border
    chain += f",setsar=1,fps={fps:.3f}"
    if hold > 0.01:
        chain += f",tpad=stop_mode=clone:stop_duration={hold:.3f}"
    if reverse:   # after scaling, so only box-sized frames are buffered
        chain += ",reverse"
    chain += ",setpts=PTS-STARTPTS" + (f"+{delay:.3f}/TB" if delay > 0 else "")
    return chain, x, y


def legacy_clips(spec, target, influencer):
    """Clips for an older single-clip spec (trim + offset), so retries from history still work."""
    start = min(max(0.0, float(spec.get("trim_start") or 0)), max(0.0, target["duration"] - 0.5))
    end = min(target["duration"], max(start + 0.5, float(spec.get("trim_end") or target["duration"])))
    inf_in = max(0.0, float(spec.get("inf_in") or 0))
    inf_out = float(spec.get("inf_out") or influencer["duration"] or 0)
    at = float(spec.get("offset", 0)) - start        # where the reaction lands on the new timeline
    if at < 0:
        inf_in, at = inf_in - at, 0.0
    inf_out = min(inf_out, inf_in + (end - start) - at)   # older renders stopped where the target cut ended
    reaction = [{"in": inf_in, "out": inf_out, "start": at}] if inf_out - inf_in > 0.04 else []
    return {"target": [{"in": start, "out": end, "start": 0.0}], "influencer": reaction}


def normalize_clips(clips, duration):
    """Clean clip list: inside the source (out may run past the end = hold), no negative start, sorted."""
    result = []
    for clip in clips or []:
        c_in, c_out, at = max(0.0, float(clip["in"])), float(clip["out"]), float(clip["start"])
        rev = bool(clip.get("rev"))
        if at < 0:   # the part before 0 is dropped: that is the clip's beginning (its end, when reversed)
            if rev:
                c_out += at
            else:
                c_in -= at
            at = 0.0
        if duration > 0:
            c_in = min(c_in, max(0.0, duration - 0.04))
        if c_out - c_in >= 0.04:
            result.append({"in": c_in, "out": c_out, "start": at, "rev": rev})
    return sorted(result, key=lambda c: c["start"])


def compose_plan(spec, target, influencer):
    """ffmpeg inputs, filter graph and audio label for the editor's timeline: any number of clips per track."""
    W, H = even(spec["canvas"]["w"]), even(spec["canvas"]["h"])
    infos = {"target": target, "influencer": influencer}
    raw = spec.get("clips") or legacy_clips(spec, target, influencer)
    clips = {k: normalize_clips(raw.get(k), infos[k]["duration"]) for k in infos}
    duration = max([c["start"] + c["out"] - c["in"] for k in clips for c in clips[k]] + [0.5])
    fps = min(60.0, target["fps"])
    layers = spec["layers"]
    inputs, chains, audio, n = [], [], {"target": [], "influencer": []}, 0
    for kind in ("target", "influencer"):
        info, path = infos[kind], spec[kind]
        for clip in clips[kind]:
            length = clip["out"] - clip["in"]
            play = max(0.04, min(length, info["duration"] - clip["in"])) if info["duration"] > 0 else length
            hold = max(0.0, length - play)
            inputs += (["-ss", f"{clip['in']:.3f}"] if clip["in"] > 0 else []) + ["-t", f"{play:.3f}", "-i", path]
            if not layers[kind].get("hidden"):
                chain, x, y = layer_chain(info, layers[kind], fps, clip["start"], hold, clip["rev"])
                chains.append((kind, f"[{n}:v]{chain}[c{n}]", x, y, f"c{n}"))
            if info["audio"]:   # a reversed clip's held frames come first, so its sound starts after them
                audio[kind].append((n, clip["start"] + (hold if clip["rev"] else 0), clip["rev"]))
            n += 1
    parts = [f"color=c=black:s={W}x{H}:r={fps:.3f}:d={duration:.3f}[bg]"]
    ordered = [c for kind in (spec.get("order") or ["target", "influencer"]) for c in chains if c[0] == kind]
    last = "bg"
    for index, (_, chain, x, y, label) in enumerate(ordered):
        parts.append(chain)
        out = "v" if index == len(ordered) - 1 else f"l{index}"
        parts.append(f"[{last}][{label}]overlay={x}:{y}:eof_action=pass" + (",format=yuv420p" if out == "v" else "") + f"[{out}]")
        last = out
    if not ordered:
        parts.append("[bg]format=yuv420p[v]")
    volumes = {"target": max(0.0, float(spec.get("vol_target", 1))), "influencer": max(0.0, float(spec.get("vol_influencer", 1)))}
    mixed = {}
    for kind, short in (("target", "t"), ("influencer", "i")):
        pieces = audio[kind] if volumes[kind] > 0 else []
        if not pieces:
            continue
        for index, (input_no, at, rev) in enumerate(pieces):
            parts.append(f"[{input_no}:a]aresample=48000,asetpts=PTS-STARTPTS{',areverse' if rev else ''},"
                         f"adelay={int(round(at * 1000))}:all=1[{short}{index}]")
        joined = "".join(f"[{short}{index}]" for index in range(len(pieces)))
        mix = f"amix=inputs={len(pieces)}:duration=longest:normalize=0," if len(pieces) > 1 else ""
        parts.append(f"{joined}{mix}apad,volume={volumes[kind]:.2f}[{short}a]")
        mixed[kind] = f"[{short}a]"
    label = "[a]"
    if len(mixed) == 2 and spec.get("duck", True):
        parts += ["[ia]asplit=2[ik][im]", "[ta][ik]sidechaincompress=threshold=0.02:ratio=10:attack=15:release=450:makeup=1[td]",
                  "[td][im]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.95[a]"]
    elif len(mixed) == 2:
        parts.append("[ta][ia]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.95[a]")
    elif mixed:
        parts.append(f"{next(iter(mixed.values()))}anull[a]")
    else:
        label = None
    return inputs, ";".join(parts), label, (W, H), duration


def run_ffmpeg(command, total, target, part):
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8",
                               errors="replace", creationflags=NO_WINDOW)
    for line in process.stdout:
        if line.startswith("out_time_us="):
            try:
                emit("UI_TPROGRESS", {"done": min(total, max(0, int(line.split("=", 1)[1])) / 1e6), "total": total})
            except ValueError:
                pass
    errors = process.stderr.read()
    code = process.wait()
    if code != 0 or not part.is_file():
        part.unlink(missing_ok=True)
        detail = (errors.strip().splitlines() or ["unknown FFmpeg error"])[-1]
        print(f"ERROR: Combining failed: {detail[:300]}", flush=True)
        return 4
    part.replace(target)
    emit("UI_FILE", str(target))
    return 0


def run_spec(path):
    spec = json.loads(Path(path).read_text(encoding="utf-8"))
    for key in ("target", "influencer"):
        if not Path(spec[key]).is_file():
            print(f"ERROR: File not found: {spec[key]}", flush=True)
            return 2
    emit("UI_TSTAGE", "Reading both clips")
    try:
        target, influencer = probe(spec["target"]), probe(spec["influencer"])
    except (ValueError, KeyError, OSError, subprocess.SubprocessError) as error:
        print(f"ERROR: Could not read a clip: {error}", flush=True)
        return 3
    if target["duration"] <= 0:
        print("ERROR: Could not tell how long the target clip is.", flush=True)
        return 3
    inputs, graph, audio_label, (W, H), duration = compose_plan(spec, target, influencer)
    codec, device = encoder_args()
    output = Path(spec["output"])
    output.mkdir(parents=True, exist_ok=True)
    stem = re.sub(r"\s*\[[A-Za-z0-9_-]{11}\]$", "", Path(spec["target"]).stem)[:150] or "video"
    target_file = free_name(output, f"{stem} - reaction", ".mp4")
    part = target_file.with_name(target_file.stem + ".part.mp4")
    command = ["ffmpeg", "-hide_banner", "-v", "error", "-y", "-nostats", "-progress", "pipe:1", *inputs,
               "-filter_complex", graph, "-map", "[v]"]
    if audio_label:
        command += ["-map", audio_label, "-c:a", "aac", "-b:a", "192k"]
    command += [*codec, "-t", f"{duration:.3f}", "-movflags", "+faststart", str(part)]
    emit("UI_TSTAGE", f"Rendering · {W}×{H} · {device}")
    return run_ffmpeg(command, duration, target_file, part)


def encoder_args():
    """NVIDIA hardware encoding when available (much faster), otherwise x264."""
    try:
        test = subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=256x256:d=0.1", "-c:v", "h264_nvenc",
                               "-f", "null", "-"], capture_output=True, timeout=20, creationflags=NO_WINDOW)
        if test.returncode == 0:
            return ["-c:v", "h264_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", "21", "-b:v", "0"], "GPU"
    except (OSError, subprocess.SubprocessError):
        pass
    return ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"], "CPU"


def main(argv=None):
    parser = argparse.ArgumentParser(description="Combine a main clip and a reaction clip into one video.")
    parser.add_argument("--spec", help="JSON layout made in the reaction editor (replaces the other options)")
    parser.add_argument("--main")
    parser.add_argument("--reaction")
    parser.add_argument("--output")
    parser.add_argument("--layout", default="pip", choices=sorted(LAYOUTS))
    parser.add_argument("--position", default="br", choices=sorted(POSITIONS))
    parser.add_argument("--size", type=float, default=30)
    parser.add_argument("--offset", type=float, default=0)
    parser.add_argument("--audio", default="duck", choices=sorted(AUDIO))
    args = parser.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        print("ERROR: FFmpeg is unavailable. Install it on PATH (or re-download YTDownloader).", flush=True)
        return 2
    if args.spec:
        return run_spec(args.spec)
    if not (args.main and args.reaction and args.output):
        parser.error("--main, --reaction and --output are required without --spec")
    main_path, react_path = Path(args.main), Path(args.reaction)
    for path in (main_path, react_path):
        if not path.is_file():
            print(f"ERROR: File not found: {path}", flush=True)
            return 2
    emit("UI_TSTAGE", "Reading both clips")
    try:
        main_info, react_info = probe(main_path), probe(react_path)
    except (ValueError, KeyError, OSError, subprocess.SubprocessError) as error:
        print(f"ERROR: Could not read a clip: {error}", flush=True)
        return 3
    if main_info["duration"] <= 0:
        print("ERROR: Could not tell how long the main clip is.", flush=True)
        return 3
    size = min(60.0, max(15.0, args.size))
    offset = min(max(0.0, args.offset), max(0.0, main_info["duration"] - 0.5))
    graph, (cw, ch), audio_label = build_filter(main_info, react_info, args.layout, args.position, size, offset, args.audio)
    codec, device = encoder_args()
    output = Path(args.output)
    output.mkdir(parents=True, exist_ok=True)
    stem = re.sub(r"\s*\[[A-Za-z0-9_-]{11}\]$", "", main_path.stem)[:150] or "video"
    target = free_name(output, f"{stem} - reaction", ".mp4")
    part = target.with_name(target.stem + ".part.mp4")
    command = ["ffmpeg", "-hide_banner", "-v", "error", "-y", "-nostats", "-progress", "pipe:1",
               "-i", str(main_path), "-i", str(react_path), "-filter_complex", graph, "-map", "[v]"]
    if audio_label:
        command += ["-map", audio_label, "-c:a", "aac", "-b:a", "192k"]
    command += [*codec, "-t", f"{main_info['duration']:.3f}", "-movflags", "+faststart", str(part)]
    emit("UI_TSTAGE", f"Combining clips · {cw}×{ch} · {device}")
    return run_ffmpeg(command, main_info["duration"], target, part)


if __name__ == "__main__":
    sys.exit(main())
