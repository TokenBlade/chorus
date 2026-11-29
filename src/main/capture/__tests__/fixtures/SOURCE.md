# Capture fixtures — provenance

These fixtures are **synthetically constructed** on 2026-11-29 from the documented
ChatGPT/Claude streaming shapes (SSE frames, message ids, content parts). They are
deliberately small and contain no user data.

Design §15.1 asks for fixtures from sanitized real captures. Before treating the
parsers as production-proven, capture one real stream per provider with DevTools
(design 附录 B), remove personal data, and replace/append these files. Keep the
`expected.json` in sync and note the capture date/source here.

- `chatgpt/simple.sse.txt` — user + assistant full-message frames, repeated
  assistant frame with longer `parts`, `[DONE]`.
- `chatgpt/error.sse.txt` — error frame only (no messages).
- `claude/simple.sse.txt` — message_start / content_block_delta / message_stop.
- `claude/thinking.sse.txt` — thinking deltas followed by answer text.
- `deepseek/simple.sse.txt` — `{"v": ...}` deltas + FINISHED status frame.
- `kimi/simple.sse.txt` — `cmpl` chunks + `all_done`.
- `zai/simple.sse.txt` — OpenAI-compatible `choices[].delta.content` chunks.

DeepSeek/Kimi/Z.AI endpoint shapes are **best-effort** (design §7.2 marks them as
"needs DevTools confirmation"). Replace with sanitized real captures before
claiming production parser coverage.
