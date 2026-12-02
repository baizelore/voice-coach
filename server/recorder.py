"""Zero-dependency Windows microphone recorder using winmm.dll MCI."""

from __future__ import annotations

import ctypes
import queue
import shutil
import sys
import threading
import time
import uuid
import wave
from pathlib import Path
from typing import Any


class WindowsMicRecorder:
    """Thread-safe microphone recorder running all MCI calls on one Win32 thread."""

    _ALIAS = "agy_voice_coach_rec"

    def __init__(self, recordings_dir: Path, max_retained: int = 20) -> None:
        self._recordings_dir = recordings_dir
        self._max_retained = max(1, max_retained)
        self._recordings_dir.mkdir(parents=True, exist_ok=True)
        self._cmd_queue: queue.Queue[tuple[str, dict[str, Any], queue.Queue[dict[str, Any]]]] = (
            queue.Queue()
        )
        self._thread = threading.Thread(
            target=self._worker_loop,
            name="voice-coach-mci-recorder",
            daemon=True,
        )
        self._thread.start()

    def prune_recordings(self) -> int:
        """Keep only the newest `max_retained` rec_*.wav files; return deleted count."""
        files = sorted(
            self._recordings_dir.glob("rec_*.wav"),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        deleted = 0
        for stale in files[self._max_retained :]:
            try:
                stale.unlink()
                deleted += 1
            except OSError:
                pass
        return deleted

    def _call(self, action: str, **kwargs: Any) -> dict[str, Any]:
        resp_q: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=1)
        self._cmd_queue.put((action, kwargs, resp_q))
        return resp_q.get(timeout=15)

    def start(self) -> dict[str, Any]:
        return self._call("start")

    def stop(self) -> dict[str, Any]:
        return self._call("stop")

    def cancel(self) -> dict[str, Any]:
        return self._call("cancel")

    def status(self) -> dict[str, Any]:
        return self._call("status")

    @staticmethod
    def _mci_send(winmm: Any, command: str) -> tuple[int, str]:
        buf = ctypes.create_unicode_buffer(512)
        err = winmm.mciSendStringW(command, buf, len(buf), 0)
        if err != 0:
            err_buf = ctypes.create_unicode_buffer(512)
            winmm.mciGetErrorStringW(err, err_buf, len(err_buf))
            return int(err), err_buf.value or f"MCI error {err}"
        return 0, buf.value

    def _worker_loop(self) -> None:
        is_windows = sys.platform == "win32"
        winmm = ctypes.windll.winmm if is_windows else None
        recording_active = False
        recording_id = ""
        started_at = 0.0

        while True:
            action, _kwargs, resp_q = self._cmd_queue.get()
            try:
                if not is_windows or winmm is None:
                    resp_q.put(
                        {
                            "ok": False,
                            "error": "Built-in microphone recorder currently supports Windows only.",
                        }
                    )
                    continue

                if action == "status":
                    elapsed = round(time.time() - started_at, 2) if recording_active else 0.0
                    resp_q.put(
                        {
                            "ok": True,
                            "recording": recording_active,
                            "recording_id": recording_id,
                            "elapsed_sec": elapsed,
                        }
                    )
                    continue

                if action == "start":
                    if recording_active:
                        self._mci_send(winmm, f"stop {self._ALIAS}")
                        self._mci_send(winmm, f"close {self._ALIAS}")
                        recording_active = False

                    self._mci_send(winmm, f"close {self._ALIAS}")
                    err, msg = self._mci_send(
                        winmm, f"open new Type waveaudio Alias {self._ALIAS}"
                    )
                    if err != 0:
                        resp_q.put({"ok": False, "error": f"Failed to open microphone: {msg}"})
                        continue

                    # Configure crisp 16kHz 16-bit mono WAV for speech (best-effort)
                    self._mci_send(
                        winmm,
                        (
                            f"set {self._ALIAS} time format ms "
                            "bitspersample 16 channels 1 samplespersec 16000 "
                            "bytespersec 32000 alignment 2"
                        ),
                    )
                    err, msg = self._mci_send(winmm, f"record {self._ALIAS}")
                    if err != 0:
                        self._mci_send(winmm, f"close {self._ALIAS}")
                        resp_q.put({"ok": False, "error": f"Failed to start recording: {msg}"})
                        continue

                    recording_id = f"rec_{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}"
                    started_at = time.time()
                    recording_active = True
                    resp_q.put(
                        {
                            "ok": True,
                            "recording": True,
                            "recording_id": recording_id,
                        }
                    )
                    continue

                if action == "cancel":
                    if recording_active:
                        self._mci_send(winmm, f"stop {self._ALIAS}")
                        self._mci_send(winmm, f"close {self._ALIAS}")
                        recording_active = False
                        recording_id = ""
                    resp_q.put({"ok": True, "recording": False})
                    continue

                if action == "stop":
                    if not recording_active:
                        resp_q.put({"ok": False, "error": "No active recording."})
                        continue

                    self._recordings_dir.mkdir(parents=True, exist_ok=True)
                    wav_path = self._recordings_dir / f"{recording_id}.wav"
                    self._mci_send(winmm, f"stop {self._ALIAS}")
                    err, msg = self._mci_send(winmm, f'save {self._ALIAS} "{wav_path}"')
                    self._mci_send(winmm, f"close {self._ALIAS}")
                    elapsed = max(0.1, round(time.time() - started_at, 2))
                    finished_id = recording_id
                    recording_active = False
                    recording_id = ""

                    if err != 0 or not wav_path.exists():
                        resp_q.put(
                            {
                                "ok": False,
                                "error": f"Failed to save recording: {msg}",
                            }
                        )
                        continue

                    duration_sec = elapsed
                    try:
                        with wave.open(str(wav_path), "rb") as wf:
                            frames = wf.getnframes()
                            rate = wf.getframerate()
                            if rate > 0:
                                duration_sec = round(frames / float(rate), 2)
                    except Exception:  # noqa: BLE001
                        pass

                    size_bytes = wav_path.stat().st_size
                    latest_path = self._recordings_dir / "latest.wav"
                    try:
                        shutil.copy2(wav_path, latest_path)
                    except OSError:
                        pass
                    self.prune_recordings()

                    resp_q.put(
                        {
                            "ok": True,
                            "recording": False,
                            "audio_id": finished_id,
                            "file_path": str(wav_path).replace("\\", "/"),
                            "latest_path": str(latest_path).replace("\\", "/"),
                            "duration_sec": duration_sec,
                            "size_bytes": size_bytes,
                            "mime_type": "audio/wav",
                        }
                    )
                    continue

                resp_q.put({"ok": False, "error": f"Unknown recorder action: {action}"})
            except Exception as exc:  # noqa: BLE001
                recording_active = False
                resp_q.put({"ok": False, "error": str(exc)})
