"""Edge TTS engine configured for natural American English voices."""

from __future__ import annotations

import re
import time
import uuid
from pathlib import Path
from typing import Any

import edge_tts

DEFAULT_US_VOICE = "en-US-AvaNeural"

US_VOICES: list[dict[str, str]] = [
    {
        "id": "en-US-AvaNeural",
        "label": "Ava (US Female · Natural)",
        "short": "Ava",
        "gender": "Female",
    },
    {
        "id": "en-US-AndrewNeural",
        "label": "Andrew (US Male · Clear)",
        "short": "Andrew",
        "gender": "Male",
    },
    {
        "id": "en-US-EmmaNeural",
        "label": "Emma (US Female · Warm)",
        "short": "Emma",
        "gender": "Female",
    },
    {
        "id": "en-US-BrianNeural",
        "label": "Brian (US Male · Podcast)",
        "short": "Brian",
        "gender": "Male",
    },
    {
        "id": "en-US-JennyNeural",
        "label": "Jenny (US Female · Classic)",
        "short": "Jenny",
        "gender": "Female",
    },
]

_RATE_RE = re.compile(r"^[+-]\d{1,2}%$")


def normalize_voice(voice: str | None) -> str:
    if not voice:
        return DEFAULT_US_VOICE
    cleaned = voice.strip()
    if cleaned.startswith("en-US-") and cleaned.endswith("Neural"):
        return cleaned
    for item in US_VOICES:
        if cleaned.lower() in (item["id"].lower(), item["short"].lower()):
            return item["id"]
    return DEFAULT_US_VOICE


def normalize_rate(rate: str | None) -> str:
    if not rate:
        return "+0%"
    cleaned = rate.strip()
    if _RATE_RE.match(cleaned):
        return cleaned
    return "+0%"


async def synthesize_speech(
    text: str,
    output_dir: Path,
    voice: str | None = None,
    rate: str | None = None,
    max_retained: int = 20,
) -> dict[str, Any]:
    """Synthesize English speech to an MP3 file using Edge TTS."""
    clean_text = text.strip()
    if not clean_text:
        return {"ok": False, "error": "English text is empty."}

    chosen_voice = normalize_voice(voice)
    chosen_rate = normalize_rate(rate)

    output_dir.mkdir(parents=True, exist_ok=True)
    audio_id = f"tts_{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}"
    mp3_path = output_dir / f"{audio_id}.mp3"

    try:
        communicate = edge_tts.Communicate(
            text=clean_text,
            voice=chosen_voice,
            rate=chosen_rate,
        )
        await communicate.save(str(mp3_path))
    except Exception as exc:  # noqa: BLE001
        if mp3_path.exists():
            try:
                mp3_path.unlink()
            except OSError:
                pass
        return {
            "ok": False,
            "error": f"Edge TTS synthesis failed: {exc}",
            "voice": chosen_voice,
            "rate": chosen_rate,
        }

    size_bytes = mp3_path.stat().st_size if mp3_path.exists() else 0
    if size_bytes == 0:
        return {
            "ok": False,
            "error": "Edge TTS produced an empty audio file.",
            "voice": chosen_voice,
            "rate": chosen_rate,
        }

    # Rolling retention: keep only the newest `max_retained` TTS audio files
    files = sorted(
        output_dir.glob("tts_*.mp3"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    for stale in files[max(1, max_retained) :]:
        try:
            stale.unlink()
        except OSError:
            pass

    return {
        "ok": True,
        "audio_id": audio_id,
        "file_path": str(mp3_path),
        "mime_type": "audio/mpeg",
        "voice": chosen_voice,
        "rate": chosen_rate,
        "size_bytes": size_bytes,
    }
