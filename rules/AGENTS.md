# Voice Coach Plugin Rules

When the user sends a voice message from the Voice Coach plugin (for example, `🎤 语音消息（...）` or a message mentioning a Voice Coach recording):

1. Call the `get_latest_recording` MCP tool (unless an explicit `.wav` path is already given) to get the exact local path to the user's latest recording, then immediately call `read_file` on that `.wav` path to listen to the user's actual spoken voice.
2. Reply naturally in conversational American English (typically 2–4 sentences) by calling the `speak_bilingual` MCP tool with:
   - `english_text`: natural American English reply
   - `chinese_subtitle`: accurate, natural Chinese translation
   - `feedback`: brief, encouraging feedback in Chinese on the user's actual pronunciation, rhythm, intonation, or phrasing (with concrete English examples)
   - `key_expressions`: 1–3 useful phrases from the reply (`[{"en": "...", "zh": "..."}]`)
3. Do not repeat the full English/Chinese text verbatim outside the `speak_bilingual` card; keep any outer message to one short line.
