"""Voice Coach MCP App Server for Antigravity.

Provides:
- Inline bilingual American English voice cards (Edge TTS + subtitles + feedback)
- Side-pane / sidebar Voice Coach studio
- Zero-dependency local Windows microphone recording for sending raw audio replies
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import sys
import time
import uuid
from pathlib import Path
from typing import Any

from mcp import types
from mcp.server.mcpserver import MCPServer

SERVER_DIR = Path(__file__).resolve().parent
PLUGIN_ROOT = SERVER_DIR.parent
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

from recorder import WindowsMicRecorder  # noqa: E402
from tts_engine import (  # noqa: E402
    DEFAULT_US_VOICE,
    US_VOICES,
    normalize_rate,
    normalize_voice,
    synthesize_speech,
)

APP_URI = "ui://voice-coach/app.html"

INLINE_META: dict[str, Any] = {"ui": {"resourceUri": APP_URI}}
PANE_META: dict[str, Any] = {
    "ui": {"resourceUri": APP_URI},
    "com.google.antigravity/ui": {
        "entrypoints": [
            {"type": "aux_pane", "title": "Voice Coach"},
            {"type": "global", "title": "Voice Coach"},
        ]
    },
}
APP_ONLY_META: dict[str, Any] = {"ui": {"visibility": ["app"]}}

_SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{4,80}$")


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Voice Coach MCP App Server")
    parser.add_argument(
        "--data-dir",
        default=str(PLUGIN_ROOT / "data"),
        help="Persistent data directory for audio files and preferences",
    )
    args, _unknown = parser.parse_known_args()
    return args


ARGS = _parse_args()
DATA_DIR = Path(ARGS.data_dir).expanduser().absolute()
TTS_DIR = DATA_DIR / "tts"
RECORDINGS_DIR = DATA_DIR / "recordings"
PREFS_FILE = DATA_DIR / "prefs.json"
HISTORY_FILE = DATA_DIR / "history.json"

MAX_RETAINED = 20

DATA_DIR.mkdir(parents=True, exist_ok=True)
TTS_DIR.mkdir(parents=True, exist_ok=True)
RECORDINGS_DIR.mkdir(parents=True, exist_ok=True)

RECORDER = WindowsMicRecorder(RECORDINGS_DIR, max_retained=MAX_RETAINED)

mcp = MCPServer("voice-coach")


def _cache_stats() -> dict[str, int]:
    rec_count = sum(1 for _ in RECORDINGS_DIR.glob("rec_*.wav"))
    tts_count = sum(1 for _ in TTS_DIR.glob("tts_*.mp3"))
    return {
        "recordings": rec_count,
        "tts": tts_count,
        "max_retained": MAX_RETAINED,
    }


def _load_prefs() -> dict[str, str]:
    defaults = {"default_voice": DEFAULT_US_VOICE, "default_rate": "+0%"}
    if not PREFS_FILE.exists():
        return defaults
    try:
        raw = json.loads(PREFS_FILE.read_text(encoding="utf-8"))
        return {
            "default_voice": normalize_voice(raw.get("default_voice")),
            "default_rate": normalize_rate(raw.get("default_rate")),
        }
    except Exception:  # noqa: BLE001
        return defaults


def _save_prefs(prefs: dict[str, str]) -> dict[str, str]:
    normalized = {
        "default_voice": normalize_voice(prefs.get("default_voice")),
        "default_rate": normalize_rate(prefs.get("default_rate")),
    }
    PREFS_FILE.write_text(
        json.dumps(normalized, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return normalized


def _load_history() -> list[dict[str, Any]]:
    if not HISTORY_FILE.exists():
        return []
    try:
        data = json.loads(HISTORY_FILE.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return data[:MAX_RETAINED]
    except Exception:  # noqa: BLE001
        pass
    return []


def _save_history(items: list[dict[str, Any]]) -> None:
    HISTORY_FILE.write_text(
        json.dumps(items[:MAX_RETAINED], ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def _append_history(card: dict[str, Any]) -> None:
    items = _load_history()
    items.insert(0, card)
    _save_history(items[:MAX_RETAINED])


def _result(summary: str, payload: dict[str, Any], is_error: bool = False) -> types.CallToolResult:
    return types.CallToolResult(
        content=[types.TextContent(type="text", text=summary)],
        structured_content=payload,
        is_error=is_error,
    )


def _read_app_html() -> str:
    env_path = os.environ.get("VOICE_COACH_APP_HTML")
    html_path = Path(env_path) if env_path else (PLUGIN_ROOT / "ui" / "app.html")
    if html_path.exists():
        return html_path.read_text(encoding="utf-8")
    return (
        "<!doctype html><html><body style='font-family:sans-serif;padding:16px'>"
        "<h3>Voice Coach UI not built yet</h3>"
        "<p>Run <code>npm run build</code> inside ui-src.</p>"
        "</body></html>"
    )


@mcp.resource(
    APP_URI,
    name="Voice Coach UI",
    description="Interactive bilingual American English voice playback and recording UI.",
    mime_type="text/html;profile=mcp-app",
    meta={"ui": {"prefersBorder": False}},
)
def app_html() -> str:
    return _read_app_html()


@mcp.tool(
    title="Speak Bilingual (US English)",
    description=(
        "Synthesize natural American English audio via Edge TTS and render an interactive "
        "bilingual voice card inline in chat with audio playback, English text, Chinese subtitle, "
        "optional pronunciation/grammar feedback, key expressions, and a local mic reply button."
    ),
    meta=INLINE_META,
)
async def speak_bilingual(
    english_text: str,
    chinese_subtitle: str,
    feedback: str = "",
    key_expressions: list[dict[str, str]] | None = None,
    voice: str | None = None,
    rate: str | None = None,
) -> types.CallToolResult:
    prefs = _load_prefs()
    chosen_voice = normalize_voice(voice or prefs["default_voice"])
    chosen_rate = normalize_rate(rate or prefs["default_rate"])

    tts_res = await synthesize_speech(
        text=english_text,
        output_dir=TTS_DIR,
        voice=chosen_voice,
        rate=chosen_rate,
    )

    clean_exprs: list[dict[str, str]] = []
    if key_expressions:
        for item in key_expressions[:6]:
            if isinstance(item, dict) and item.get("en"):
                clean_exprs.append(
                    {
                        "en": str(item.get("en", "")).strip(),
                        "zh": str(item.get("zh", "")).strip(),
                    }
                )

    card = {
        "id": f"card_{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}",
        "audio_id": tts_res.get("audio_id", "") if tts_res.get("ok") else "",
        "has_audio": bool(tts_res.get("ok")),
        "tts_error": "" if tts_res.get("ok") else str(tts_res.get("error", "TTS failed")),
        "english_text": english_text.strip(),
        "chinese_subtitle": chinese_subtitle.strip(),
        "feedback": feedback.strip(),
        "key_expressions": clean_exprs,
        "voice": chosen_voice,
        "rate": chosen_rate,
        "created_at": int(time.time()),
    }
    _append_history(card)

    summary = (
        f"Rendered bilingual US English voice card ({chosen_voice}). "
        f"English: {card['english_text']}"
    )
    if not card["has_audio"]:
        summary += f" (Audio synthesis warning: {card['tts_error']})"

    return _result(
        summary,
        {
            "mode": "card",
            "card": card,
            "voices": US_VOICES,
            "prefs": prefs,
        },
    )


@mcp.tool(
    title="Get Latest Recording Path",
    description=(
        "Return the absolute local file path and metadata of the most recent voice message "
        "recorded by the user so the assistant can listen to it with read_file."
    ),
)
async def get_latest_recording() -> types.CallToolResult:
    latest_path = RECORDINGS_DIR / "latest.wav"
    if not latest_path.exists():
        return _result(
            "No voice recording found yet.",
            {"ok": False, "error": "No recording available."},
            is_error=True,
        )
    path_str = str(latest_path).replace("\\", "/")
    size_bytes = latest_path.stat().st_size
    return _result(
        f"Latest recording path: {path_str} ({size_bytes} bytes)",
        {
            "ok": True,
            "file_path": path_str,
            "size_bytes": size_bytes,
            "mime_type": "audio/wav",
        },
    )


@mcp.tool(
    title="Voice Coach",
    description=(
        "Open the Voice Coach studio panel to record and send raw voice replies, "
        "choose your default American English voice, and replay recent bilingual voice cards."
    ),
    meta=PANE_META,
)
async def open_voice_studio() -> types.CallToolResult:
    prefs = _load_prefs()
    history = _load_history()
    rec_status = RECORDER.status()
    return _result(
        "Opened the Voice Coach studio panel.",
        {
            "mode": "studio",
            "history": history[:MAX_RETAINED],
            "voices": US_VOICES,
            "prefs": prefs,
            "recorder": rec_status,
            "cache": _cache_stats(),
        },
    )


@mcp.tool(
    title="Get Audio Data",
    description="App-only tool to fetch base64-encoded MP3/WAV audio by audio_id.",
    meta=APP_ONLY_META,
)
async def get_audio(audio_id: str) -> types.CallToolResult:
    if not audio_id or not _SAFE_ID_RE.match(audio_id):
        return _result("Invalid audio_id", {"ok": False, "error": "Invalid audio_id"}, is_error=True)

    candidates = [
        (TTS_DIR / f"{audio_id}.mp3", "audio/mpeg"),
        (RECORDINGS_DIR / f"{audio_id}.wav", "audio/wav"),
    ]
    for path, mime in candidates:
        if path.exists():
            raw = path.read_bytes()
            b64 = base64.b64encode(raw).decode("ascii")
            return _result(
                f"Loaded audio {audio_id}",
                {
                    "ok": True,
                    "audio_id": audio_id,
                    "mime_type": mime,
                    "audio_base64": b64,
                    "size_bytes": len(raw),
                },
            )

    return _result(
        f"Audio not found: {audio_id}",
        {"ok": False, "error": f"Audio not found: {audio_id}"},
        is_error=True,
    )


@mcp.tool(
    title="Resynthesize Audio",
    description="App-only tool to regenerate a card's audio in a different US English voice or speed.",
    meta=APP_ONLY_META,
)
async def resynthesize_audio(
    english_text: str,
    voice: str,
    rate: str = "+0%",
    card_id: str = "",
) -> types.CallToolResult:
    chosen_voice = normalize_voice(voice)
    chosen_rate = normalize_rate(rate)
    tts_res = await synthesize_speech(
        text=english_text,
        output_dir=TTS_DIR,
        voice=chosen_voice,
        rate=chosen_rate,
    )
    if not tts_res.get("ok"):
        return _result(
            str(tts_res.get("error", "TTS failed")),
            {"ok": False, "error": str(tts_res.get("error", "TTS failed"))},
            is_error=True,
        )

    mp3_path = Path(tts_res["file_path"])
    b64 = base64.b64encode(mp3_path.read_bytes()).decode("ascii")

    if card_id:
        items = _load_history()
        changed = False
        for item in items:
            if item.get("id") == card_id:
                item["audio_id"] = tts_res["audio_id"]
                item["voice"] = chosen_voice
                item["rate"] = chosen_rate
                item["has_audio"] = True
                item["tts_error"] = ""
                changed = True
                break
        if changed:
            _save_history(items)

    return _result(
        f"Synthesized with {chosen_voice}",
        {
            "ok": True,
            "audio_id": tts_res["audio_id"],
            "voice": chosen_voice,
            "rate": chosen_rate,
            "mime_type": "audio/mpeg",
            "audio_base64": b64,
        },
    )


@mcp.tool(
    title="Start Microphone Recording",
    description="App-only tool to start recording from the local Windows microphone.",
    meta=APP_ONLY_META,
)
async def start_recording() -> types.CallToolResult:
    res = RECORDER.start()
    return _result(
        "Recording started" if res.get("ok") else str(res.get("error", "Start failed")),
        res,
        is_error=not res.get("ok"),
    )


@mcp.tool(
    title="Stop Microphone Recording",
    description="App-only tool to stop recording and save the WAV file locally.",
    meta=APP_ONLY_META,
)
async def stop_recording() -> types.CallToolResult:
    res = RECORDER.stop()
    if not res.get("ok"):
        return _result(str(res.get("error", "Stop failed")), res, is_error=True)

    wav_path = Path(res["file_path"])
    if wav_path.exists() and wav_path.stat().st_size <= 4 * 1024 * 1024:
        res["audio_base64"] = base64.b64encode(wav_path.read_bytes()).decode("ascii")

    return _result(f"Saved recording {res.get('audio_id')}", res)


@mcp.tool(
    title="Cancel Microphone Recording",
    description="App-only tool to cancel an active microphone recording.",
    meta=APP_ONLY_META,
)
async def cancel_recording() -> types.CallToolResult:
    res = RECORDER.cancel()
    return _result("Recording cancelled", res)


@mcp.tool(
    title="Set Preferences",
    description="App-only tool to persist default US English voice and speech rate.",
    meta=APP_ONLY_META,
)
async def set_preferences(
    default_voice: str | None = None,
    default_rate: str | None = None,
) -> types.CallToolResult:
    prefs = _load_prefs()
    if default_voice is not None:
        prefs["default_voice"] = default_voice
    if default_rate is not None:
        prefs["default_rate"] = default_rate
    updated = _save_prefs(prefs)
    return _result("Preferences updated", {"ok": True, "prefs": updated})


@mcp.tool(
    title="Get Studio State",
    description="App-only tool to refresh studio history, voices, preferences, and cache stats.",
    meta=APP_ONLY_META,
)
async def get_studio_state() -> types.CallToolResult:
    return _result(
        "Loaded studio state",
        {
            "ok": True,
            "history": _load_history()[:MAX_RETAINED],
            "voices": US_VOICES,
            "prefs": _load_prefs(),
            "recorder": RECORDER.status(),
            "cache": _cache_stats(),
        },
    )


@mcp.tool(
    title="Clear Audio Cache",
    description="App-only tool to delete all cached local recordings, TTS files, and card history.",
    meta=APP_ONLY_META,
)
async def clear_audio_cache() -> types.CallToolResult:
    deleted = 0
    for folder, pattern in ((RECORDINGS_DIR, "*.wav"), (TTS_DIR, "*.mp3")):
        for path in folder.glob(pattern):
            try:
                path.unlink()
                deleted += 1
            except OSError:
                pass
    _save_history([])
    return _result(
        f"Cleared {deleted} audio files",
        {
            "ok": True,
            "deleted": deleted,
            "history": [],
            "cache": _cache_stats(),
        },
    )


if __name__ == "__main__":
    mcp.run(transport="stdio")
