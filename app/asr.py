"""Speech to text for automatic captions, with word timings when the engine gives them.

Engines (RCUT_ASR_PROVIDER): whisper (faster-whisper on CPU, free, default when installed), gemini (cloud,
better Urdu, needs GEMINI_API_KEY), mock (tests), none. Every engine returns
{"language": str, "engine": str, "segments": [{"start", "end", "text", "words": [{"start", "end", "text"}]?}]}.
"""
from __future__ import annotations

import base64
import json
import os
import threading
import urllib.request
import wave
from collections import OrderedDict
from pathlib import Path
from typing import Callable

Progress = Callable[[float], None]


class ASRError(Exception):
    pass


class WhisperASR:
    name = "whisper"

    def __init__(self, s):
        self.s = s
        self._models: OrderedDict = OrderedDict()
        self._lock = threading.Lock()

    def _model(self, size: str):
        with self._lock:
            if size in self._models:
                self._models.move_to_end(size)
                return self._models[size]
            from faster_whisper import WhisperModel  # heavy, optional

            m = WhisperModel(size, device="cpu", compute_type="int8", cpu_threads=self.s.asr_threads or (os.cpu_count() or 4),
                             download_root=str(self.s.data_dir / "models"))
            self._models[size] = m
            while len(self._models) > 2:
                self._models.popitem(last=False)
            return m

    def transcribe(self, wav: Path, language: str, duration: float, progress: Progress) -> dict:
        lang = None if language in ("", "auto") else language
        size = self.s.asr_model_urdu if lang == "ur" else self.s.asr_model
        model = self._model(size)
        if lang is None:
            try:
                from faster_whisper.audio import decode_audio

                det, _prob, _ = model.detect_language(decode_audio(str(wav), sampling_rate=16000)[: 16000 * 30])
                # Urdu speech is often detected as Hindi and then written in Devanagari; Radixyn users read Urdu script.
                if det == "hi" and os.environ.get("RCUT_HINDI_AS_URDU", "1") == "1":
                    det = "ur"
                if det == "ur" and self.s.asr_model_urdu != size:
                    size = self.s.asr_model_urdu
                    model = self._model(size)
                lang = det
            except Exception:  # noqa: BLE001 - let transcribe detect it
                lang = None
        kw = dict(language=lang, beam_size=self.s.asr_beam, vad_filter=True, word_timestamps=True,
                  condition_on_previous_text=False)
        if lang == "ur":
            kw["initial_prompt"] = "یہ اردو میں گفتگو ہے۔"
        segs_iter, info = model.transcribe(str(wav), **kw)
        segs = []
        for seg in segs_iter:
            text = seg.text.strip()
            if not text:
                continue
            words = [{"start": round(w.start, 3), "end": round(w.end, 3), "text": w.word.strip()}
                     for w in (seg.words or []) if w.word.strip()]
            segs.append({"start": round(seg.start, 3), "end": round(seg.end, 3), "text": text, "words": words})
            if duration:
                progress(min(0.99, seg.end / duration))
        return {"language": info.language or lang or "", "segments": segs, "engine": f"whisper-{size}"}


class GeminiASR:
    """Cloud speech to text with Gemini's audio input. No word timings (the editor spreads words evenly)."""
    name = "gemini"

    def __init__(self, s):
        self.s = s

    def transcribe(self, audio: Path, language: str, duration: float, progress: Progress) -> dict:
        if duration > 20 * 60:
            raise ASRError("Cloud captions take up to 20 minutes at a time; split the video or use Whisper")
        hint = {"ur": "Urdu (write it in Urdu script)", "en": "English"}.get(language, "the spoken language")
        prompt = ("Transcribe this audio in " + hint + ' for video captions. Return JSON: {"language": ISO code, '
                  '"segments": [{"start": seconds, "end": seconds, "text": ...}]} with segments of one sentence or '
                  "about 2 to 8 seconds. Write exactly what is said; do not summarize or translate.")
        body = {"contents": [{"role": "user", "parts": [
            {"inline_data": {"mime_type": "audio/wav", "data": base64.b64encode(audio.read_bytes()).decode()}},
            {"text": prompt}]}],
            "generationConfig": {"responseMimeType": "application/json", "temperature": 0, "maxOutputTokens": 65000}}
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{self.s.gemini_model}:generateContent"
        req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                     headers={"Content-Type": "application/json", "x-goog-api-key": self.s.gemini_key})
        progress(0.1)
        try:
            with urllib.request.urlopen(req, timeout=900) as r:
                data = json.loads(r.read())
            text = "".join(p.get("text", "") for p in data["candidates"][0]["content"]["parts"])
            out = json.loads(text.strip().removeprefix("```json").removesuffix("```"))
        except Exception as e:  # noqa: BLE001
            raise ASRError("Cloud speech to text failed; try again or use Whisper") from e
        if isinstance(out, list):
            out = {"segments": out}
        segs = [{"start": _secs(x.get("start")), "end": _secs(x.get("end", x.get("start"))), "text": str(x.get("text", "")).strip()}
                for x in out.get("segments", []) if str(x.get("text", "")).strip()]
        return {"language": out.get("language") or language, "segments": segs, "engine": f"gemini-{self.s.gemini_model}"}


def _secs(v) -> float:
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v or "0").strip()
    if ":" in s:
        n = 0.0
        for part in s.split(":"):
            n = n * 60 + float(part or 0)
        return n
    try:
        return float(s)
    except ValueError:
        return 0.0


class MockASR:
    """For tests and demos: one sentence every 3 seconds, with word timings."""
    name = "mock"

    def transcribe(self, wav: Path, language: str, duration: float, progress: Progress) -> dict:
        with wave.open(str(wav)) as w:
            secs = w.getnframes() / w.getframerate()
        urdu = language == "ur"
        segs, t, i = [], 0.0, 1
        while t < secs - 0.5:
            end = min(secs, t + 3)
            words = (["یہ", "جملہ", "نمبر", str(i), "ہے۔"] if urdu else ["This", "is", "sentence", f"number {i}."])
            step = (end - t) / len(words)
            ws = [{"start": round(t + k * step, 3), "end": round(t + (k + 1) * step, 3), "text": wd} for k, wd in enumerate(words)]
            segs.append({"start": round(t, 3), "end": round(end, 3), "text": " ".join(words), "words": ws})
            progress(end / secs)
            t, i = end, i + 1
        return {"language": "ur" if urdu else (language if language not in ("", "auto") else "en"), "segments": segs, "engine": "mock"}


def make_asr(s):
    p = s.asr_provider
    if p == "mock":
        return MockASR()
    if p == "none":
        return None
    if p == "gemini":
        return GeminiASR(s) if s.gemini_key else None
    try:
        import faster_whisper  # noqa: F401

        return WhisperASR(s)
    except ImportError:
        return GeminiASR(s) if (p == "auto" and s.gemini_key) else None
