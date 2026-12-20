"""Optional offline transcription through faster-whisper (Whisper models run locally on the CPU).

Reel Desk never installs this by itself. It becomes available after the user runs
Enable-Transcription (which installs the `faster-whisper` Python package). The speech model
is downloaded once, only when the user presses the download button, from the model's public
host (Hugging Face), into workspace/models. After that, transcription works offline.
"""
from pathlib import Path

MODELS = {  # name: (approximate download size, note)
    "tiny": ("75 MB", "fastest, rough"),
    "base": ("145 MB", "fast, good for clear speech"),
    "small": ("465 MB", "slower, more accurate"),
}
LANGUAGES = ["auto", "en", "es", "fr", "de", "it", "pt", "nl", "hi", "ur", "ar", "tr", "ru", "ja", "ko", "zh"]


def available():
    try:
        import faster_whisper  # noqa: F401
        return True
    except Exception:  # ImportError, or a broken native dependency
        return False


def _repo(name):
    return f"Systran/faster-whisper-{name}"


def model_ready(name, root):
    if name not in MODELS or not available():
        return False
    try:
        from faster_whisper.utils import download_model
        download_model(name, local_files_only=True, cache_dir=str(Path(root)))
        return True
    except Exception:
        return False


def status(root):
    ok = available()
    return {"available": ok, "models": {n: {"size": s, "note": t, "ready": ok and model_ready(n, root)}
                                        for n, (s, t) in MODELS.items()}, "languages": LANGUAGES}


def download(name, root, on_progress=None, cancel=None):
    if name not in MODELS:
        raise ValueError("Unknown model.")
    if not available():
        raise RuntimeError("Transcription is not enabled. Run Enable-Transcription first (see README).")
    from faster_whisper.utils import download_model
    if on_progress:
        on_progress(.05)
    try:
        download_model(name, cache_dir=str(Path(root)))
    except Exception as exc:
        raise RuntimeError(f"The {name} model could not be downloaded. Check your internet connection and try again. ({exc})") from exc
    if on_progress:
        on_progress(1.0)
    return {"model": name}


def run(source, duration, name, language, root, on_progress=None, cancel=None):
    """Transcribe a source file. Returns cues in source seconds."""
    import engine
    if not model_ready(name, root):
        raise RuntimeError(f"Download the {name} model first.")
    from faster_whisper import WhisperModel
    from faster_whisper.utils import download_model
    path = download_model(name, local_files_only=True, cache_dir=str(Path(root)))
    model = WhisperModel(path, device="cpu", compute_type="int8")
    segments, info = model.transcribe(str(source), language=None if language in (None, "", "auto") else language,
                                      vad_filter=True, beam_size=1)
    cues = []
    for seg in segments:
        if cancel is not None and cancel.is_set():
            raise engine.Cancelled()
        text = " ".join(seg.text.split())
        if text:
            cues.append({"start": round(seg.start, 3), "end": round(max(seg.end, seg.start + .2), 3), "text": text})
        if on_progress and duration:
            on_progress(min(.99, seg.end / duration))
    return {"cues": cues, "language": info.language, "model": name}
