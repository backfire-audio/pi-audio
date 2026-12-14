# pi-audio

Let any [Pi](https://pi.dev) model listen to audio files.

Pi sessions carry text and images, so the model you are talking to cannot hear a WAV. `pi-audio` adds a `listen` tool: the model passes it files and a question, an audio-capable model listens, and the tool returns timestamped listening notes. Your session model can be Claude, GPT, Gemini or anything else.

```
listen({ question: "Describe the rhythm and sounds.", files: ["pulse.aiff"] })
```

On an 8-second test file of a 55 Hz thump every half second with a noise tick between:

```
A = pulse.aiff

A (0:00-0:08): I clearly hear a steady, evenly spaced rhythm alternating between a low, soft
bass thump and a short, bright, hissy tick, with little variation throughout (high confidence).
It sounds like an electronic kick drum and closed hi-hat pattern at roughly 120 BPM
(0:00-0:08, moderate confidence).
```

Good for music and sound work: groove and feel, mix balance, artefacts, comparing a draft against a reference, checking that a render actually changed. Files are labelled A, B, C, D in the order given.

## Install

```sh
pi install git:github.com/backfire-audio/pi-audio
```

Then set up one backend. `ffmpeg` must be on your `PATH` for the Codex backend and for formats other than WAV, MP3, M4A, WebM and Ogg.

| Backend | Needs | Default model |
|---|---|---|
| `openai` | `OPENAI_API_KEY` | `gpt-6.3-astra` |
| `gemini` | `GEMINI_API_KEY` | `gemini-4-hydrogen` |
| `codex` | [Codex CLI](https://github.com/openai/codex) signed in with a ChatGPT plan | `gpt-6.3-astra` |

The first one available in that order is used. Override with environment variables:

| Variable | Effect |
|---|---|
| `PI_AUDIO_BACKEND` | `openai`, `gemini` or `codex` |
| `PI_AUDIO_MODEL` | Any audio-capable model on that backend |
| `OPENAI_BASE_URL`, `GEMINI_BASE_URL` | Point at a compatible endpoint or proxy |

## Limits

- Short clips work best: 15-90 seconds each. Cut excerpts from long files first.
- Per call, `openai` takes up to 64 MiB of decoded audio (about 6 minutes of CD-quality WAV) and 20 minutes per file; `gemini` takes about 18 MB in total, so send MP3 or M4A for anything over a minute or so.
- A call takes 20 seconds to two minutes.
- Don't rely on it for exact pitch, tempo or levels. Confirm those with analysis tools.
- It is one listener's opinion, not a measurement.

## Privacy

Every file you pass is sent to the provider of the backend you use (OpenAI or Google). With the `openai` backend, uploads are deleted once the answer arrives. Don't pass audio you are not allowed to share with that provider.

## How the Codex backend works

`codex exec` can attach images but not audio, and when the model opens an audio file itself, the sound does not reach it. The video tool that Codex gives the model does return a video's sound. So each file is wrapped in an MP4 with a black still picture, and the model listens to its audio track. This depends on how Codex behaves today (tested with Codex CLI 0.177) and may break when Codex changes.

## Status

The Codex backend is tested end to end. The OpenAI and Gemini backends follow their documented APIs and are covered by request-shape tests, but have not yet been run against the live services. Reports welcome.

## License

MIT
