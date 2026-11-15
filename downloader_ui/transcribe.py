"""Local speech-to-text worker built on faster-whisper (OpenAI Whisper models).

Run as a child process so the interface can cancel it like a download:
    python -m downloader_ui.transcribe --input FILE --output FOLDER [--language auto] [--model small]

Writes FILE-NAME.srt and FILE-NAME.txt and reports to the interface on stdout:
    UI_TSTAGE:"text"                 current step
    UI_TPROGRESS:{"done":s,"total":s} seconds of audio processed
    UI_FILE:"path"                   each finished transcript
Errors are printed as "ERROR: ..." with a non-zero exit code.
"""
import argparse
import ctypes
import json
import os
from pathlib import Path
import sys

MODELS = {"base", "small", "large-v3-turbo"}
MEDIA_EXTENSIONS = {".mp3", ".m4a", ".aac", ".wav", ".flac", ".ogg", ".opus", ".wma", ".webm",
                    ".mp4", ".mkv", ".mov", ".avi", ".wmv", ".m4v", ".mpg", ".mpeg", ".ts", ".3gp"}


def emit(prefix, payload):
    print(f"{prefix}:{json.dumps(payload, ensure_ascii=False)}", flush=True)


def timestamp(seconds, separator=","):
    millis = max(0, round(seconds * 1000))
    hours, millis = divmod(millis, 3_600_000)
    minutes, millis = divmod(millis, 60_000)
    secs, millis = divmod(millis, 1000)
    return f"{hours:02}:{minutes:02}:{secs:02}{separator}{millis:03}"


def free_name(folder, stem, suffix):
    candidate = folder / f"{stem}{suffix}"
    number = 2
    while candidate.exists():
        candidate = folder / f"{stem} ({number}){suffix}"
        number += 1
    return candidate


def cuda_ready():
    """True only when an NVIDIA GPU and the CUDA 12 / cuDNN 9 libraries are loadable.

    Checked up front because CTranslate2 can abort the whole process mid-transcription
    when cuDNN is missing, which no exception handler can catch."""
    try:
        import ctranslate2
        if ctranslate2.get_cuda_device_count() < 1:
            return False
    except Exception:
        return False
    try:  # pip-installed NVIDIA wheels (nvidia-cublas-cu12, nvidia-cudnn-cu12) keep DLLs in site-packages.
        import nvidia
        for root in nvidia.__path__:
            for sub in ("cublas", "cudnn"):
                for folder in (Path(root) / sub / "bin", Path(root) / sub / "lib"):
                    if folder.is_dir():
                        os.environ["PATH"] = str(folder) + os.pathsep + os.environ.get("PATH", "")
                        if hasattr(os, "add_dll_directory"):
                            os.add_dll_directory(str(folder))
    except ImportError:
        pass
    names = ["cublas64_12.dll", "cudnn_ops64_9.dll"] if os.name == "nt" else ["libcublas.so.12", "libcudnn_ops.so.9"]
    try:
        for name in names:
            ctypes.CDLL(name)
        return True
    except OSError:
        return False


def load_model(name, models_dir):
    from faster_whisper import WhisperModel
    if cuda_ready():
        try:
            return WhisperModel(name, device="cuda", compute_type="float16", download_root=models_dir), "GPU"
        except Exception:
            pass
    return WhisperModel(name, device="cpu", compute_type="int8", download_root=models_dir), "CPU"


def transcribe(model, source, output, language):
    segments, info = model.transcribe(str(source), language=None if language == "auto" else language,
                                      vad_filter=True, beam_size=5)
    total = info.duration or 0
    emit("UI_TSTAGE", f"Transcribing speech · {info.language.upper()}" if language == "auto" else "Transcribing speech")
    output.mkdir(parents=True, exist_ok=True)
    srt_path = free_name(output, source.stem, ".srt")
    txt_path = free_name(output, source.stem, ".txt")
    srt_part, txt_part = srt_path.with_name(srt_path.name + ".part"), txt_path.with_name(txt_path.name + ".part")
    count = 0
    with srt_part.open("w", encoding="utf-8") as srt, txt_part.open("w", encoding="utf-8") as txt:
        for segment in segments:
            text = segment.text.strip()
            if text:
                count += 1
                srt.write(f"{count}\n{timestamp(segment.start)} --> {timestamp(segment.end)}\n{text}\n\n")
                txt.write(text + "\n")
            emit("UI_TPROGRESS", {"done": segment.end, "total": total})
    if not count:
        srt_part.unlink(missing_ok=True)
        txt_part.unlink(missing_ok=True)
        print("ERROR: No speech was detected in this file.", flush=True)
        return 3
    srt_part.replace(srt_path)
    txt_part.replace(txt_path)
    emit("UI_FILE", str(srt_path))
    emit("UI_FILE", str(txt_path))
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description="Transcribe speech in a video or audio file to SRT and TXT.")
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--language", default="auto")
    parser.add_argument("--model", default="small", choices=sorted(MODELS))
    parser.add_argument("--models-dir", default=None)
    args = parser.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass
    source = Path(args.input)
    if not source.is_file():
        print(f"ERROR: File not found: {source}", flush=True)
        return 2
    emit("UI_TSTAGE", "Loading speech model (the first use downloads it)")
    try:
        model, device = load_model(args.model, args.models_dir)
    except Exception as error:
        print(f"ERROR: Could not load the speech model: {error}", flush=True)
        return 4
    emit("UI_TSTAGE", f"Reading audio · {device}")
    try:
        return transcribe(model, source, Path(args.output), args.language)
    except Exception as error:
        print(f"ERROR: Transcription failed: {error}", flush=True)
        return 5


if __name__ == "__main__":
    sys.exit(main())
