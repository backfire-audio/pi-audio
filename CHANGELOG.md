# pi-audio

## 1.0.0

- First stable release. The `listen` tool, its parameters and the `PI_AUDIO_*` settings are unchanged from 0.1.0 and now follow semantic versioning.
- Releases are published from GitHub Actions with npm trusted publishing.
- The README installs from npm.

## 0.1.0

- Adds the `listen` tool: pass 1-4 audio files and a question, get timestamped listening notes from an audio-capable model.
- Backends: OpenAI Responses API (`OPENAI_API_KEY`), Gemini API (`GEMINI_API_KEY`), and the Codex CLI with a ChatGPT plan. Choose with `PI_AUDIO_BACKEND`, change the model with `PI_AUDIO_MODEL`.
- Converts AIFF, FLAC and other formats to WAV with ffmpeg before sending.
