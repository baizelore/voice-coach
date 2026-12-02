---
name: voice-coach
description: Interactive American English voice conversation coach using the voice-coach MCP App. Use when the user wants spoken American English replies with bilingual (English + Chinese) subtitles in chat, pronunciation feedback on their voice recordings, or to open the Voice Coach panel.
---

# Voice Coach (American English)

This plugin provides an interactive **Voice Coach** MCP App (`voice-coach_voice-coach`) for natural American English practice directly inside the chat window—without consuming real-time voice mode quotas.

## Available MCP Tools

- `speak_bilingual`: Synthesizes natural American English audio (via Edge TTS, default `en-US-AvaNeural`) and renders an interactive bilingual voice card inline in chat with audio playback, speed controls, voice switching, English text, Chinese subtitles, optional pronunciation/grammar feedback, key expressions, and an inline microphone recorder button.
- `get_latest_recording`: Returns the exact local path to the user's latest recorded voice message (`latest.wav`) so you can listen to it via `read_file`.
- `open_voice_studio`: Opens the persistent Voice Coach studio panel in the side pane (`aux_pane`) where the user can record voice messages, switch their default US English voice, manage the rolling 20-item audio cache, and replay recent voice cards.

## How to Run a Voice Practice Session

1. **Always reply with `speak_bilingual`** when the user is practicing English or asks for an English audio reply with Chinese subtitles:
   - Keep `english_text` natural, conversational American English (typically 2–4 sentences per turn).
   - Provide a natural, accurate `chinese_subtitle`.
   - Include brief, encouraging pronunciation/grammar tips in `feedback` and 1–3 handy phrases in `key_expressions` (`[{"en": "...", "zh": "..."}]`).
   - Do **not** repeat the full English/Chinese text verbatim outside the card—keep any outer message to one short line.
2. **When the user sends a voice message** (`🎤 语音消息（...）`):
   - Call `get_latest_recording` to locate `latest.wav`, then call `read_file` on that path to listen to their actual voice, and reply with `speak_bilingual`.
3. **Retention policy**:
   - The server automatically keeps only the latest 20 user recordings and latest 20 TTS audio files (plus `latest.wav`), pruning older files automatically.
