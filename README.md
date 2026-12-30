# Lingua Lab

**An open-source, self-hosted intensive listening & reading journal for any language.**

[English](README.md) | [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Self-Hosted](https://img.shields.io/badge/Self--Hosted-Docker%20%7C%20Host-111111)
![Stack](https://img.shields.io/badge/Stack-Astro%20%C2%B7%20Svelte%205%20%C2%B7%20FastAPI%20%C2%B7%20SQLite-555555)

Lingua Lab pairs broadsheet editorial typography (*Zeitung*-inspired serif reading layout) with deliberate language-training mechanics: **4-mode intensive listening**, **proofreading dictation diffs**, **FSRS spaced-repetition vocabulary**, and **contextual grammar cloze drills**. Import the YouTube videos, podcasts, web articles, audio files, or texts you actually care about—and run everything on your own laptop, VPS, or NAS.

![Lingua Lab — Broadsheet Front Page](docs/images/today.png)

---

## ⚡ Lazy Mode: Let Your AI Agent Set It Up (3 Minutes)

Open this repository in **Claude Code, Codex, Cursor, Antigravity, Windsurf, or OpenCode** and paste either prompt to run the guided [AGENT_SETUP.md](AGENT_SETUP.md) workflow.

### Option 1 · Universal copy-paste prompt

```text
Read AGENT_SETUP.md and set up Lingua Lab for me in my language.
Detect my local AI tools and ask the four setup questions in one message—letting me choose my own AI provider/model and my own YouTubers, podcasts, or reading materials (or recommend candidates for me to pick from).
Start the site, seed starter lessons, import or subscribe only to the creators and materials I approve, then verify and send me the site and Studio links.
```

### Option 2 · Japanese N3–N2 in one sentence

```text
Follow AGENT_SETUP.md to build me a local Japanese N3–N2 site called 日本語ラボ with the subtitle 精読・精聴ジャーナル and English explanations, let me pick my AI engine/model, and let me choose which Japanese YouTubers, videos, or blog posts to subscribe to and import.
```

> **No provider or material is forced on you.** You choose your language, deployment target, AI provider/model, and exact creators/sources. Starter lessons work with zero AI configuration.

---

## Key Features

| Intensive Reading (`<ruby>` Furigana & Dictionary Links) | Listening Studio (Proofreading Dictation Diff) |
| :---: | :---: |
| ![Intensive Reading Workspace](docs/images/reading.png) | ![Listening Studio Dictation Diff](docs/images/listening.png) |

### Editorial Interface & Multi-Language Design
- **6 UI languages, dynamic masthead** — Switch interface chrome between Chinese (`zh`), English (`en`), Japanese (`ja`), French (`fr`), Spanish (`es`), and German (`de`). Default masthead and subtitle follow your target language, while navigation and controls stay in your native language (e.g., Chinese/English menus while reading **日本語ラボ**, **Deutsch Lab**, **Français Lab**, **Español Lab**, or **English Lab**).
- **Unified serif typography** — Broadsheet editorial typography with matched serif stacks across Latin and CJK scripts.
- **5 built-in languages + extensible profiles** — Ships ready for **German (`de`)**, **English (`en`)**, **Japanese (`ja`)**, **French (`fr`)**, and **Spanish (`es`)**. Add any other language via `profiles/<code>.json` or **Studio → Site settings → Language profiles** ([guide](SELF_HOSTING.md#language-profiles-and-study-aids)).

### 4-Mode Intensive Listening Studio
- **`LISTEN`** — Segment-by-segment playback, speed control, fine seek, A-B looping, and sentence bookmarks (`★`).
- **`DICTATE`** — Proofreading word/character diff with language-aware segmentation (`Intl.Segmenter` for CJK/non-spaced scripts), optional case sensitivity (e.g., German nouns), built-in diacritic quick-insert bar (`ä ö ü ß`, `é è ç œ`, `ñ ¿ ¡`), and French/Spanish accent hints (with strict spelling toggle).
- **`SHADOW`** — Adjustable playback speed with automatic segment looping.
- **`RETELL`** — Active recall guided only by curated segment skeleton keywords.

### Intensive Reading Workspace
- **Distraction-free broadsheet layout** with a toggleable dotted translation mask.
- **Inline vocabulary & grammar notes** — Instant lookup for morphology, meaning, collocations, and one-click capture into your personal FSRS deck; grammar annotations link directly to the rule catalog.
- **Japanese `<ruby>` furigana toggle (`G`)** — Places readings cleanly above kanji while keeping okurigana in line; toggling it off also hides readings on FSRS review fronts.
- **Authentic audio & real dictionaries** — No noisy IPA clutter or robotic browser TTS; jump straight to external dictionaries (e.g., DWDS, Duden, Jisho) and native-speaker pronunciations on Forvo.

### FSRS Vocabulary & Grammar Cloze Drills
- **Per-user FSRS spaced repetition** (`Again / Hard / Good / Easy`) preserving source sentence, translation, matched form, reading, collocations, and editable notes.
- **Gender badges & article drills** — German, French, and Spanish nouns get `M`/`F`/`N` badges; press `M` in review to hide articles (`___ Treffpunkt` → `der Treffpunkt`).
- **Anki `.tsv` export** for any filtered vocabulary slice.
- **Grammar catalog** with language-specific categories, 3-state mastery (`unmastered` / `watch` / `mastered`), dictation-error linkage, and contextual cloze exercises.

### 5 Material Sources + Background Subscriptions
1. **YouTube** — Manual/auto captions, pasted SRT/VTT, or Whisper ASR fallback. Uses `json3` word-level timings so playback stops cleanly at speech pauses, strips sound cues (`[Music]`, `[音楽]`), and lets you inspect duration & captions before running an import.
2. **Web Articles** — Clean main-text extraction powered by `trafilatura`.
3. **Raw Text / Markdown** — Paste essays, news excerpts, transcripts, or textbook passages directly.
4. **Audio Uploads** — MP3, M4A, WAV, OGG, OPUS, WebM, or FLAC (streamed via HTTP `Range`) paired with Whisper ASR or SRT/VTT.
5. **Podcast RSS & Subscriptions** — Import single episodes or subscribe to YouTube channels (`@handle` / URL), RSS reading feeds, and Podcast RSS checked automatically by the background worker.

### Web `/studio` Console & Multi-User Isolation
- Inspect YouTube videos, monitor import jobs, open finished lessons directly, retry failed jobs in one click, manage subscriptions, upload `cookies.txt`, and configure providers—all from `/studio`.
- Built-in `scrypt` authentication with HTTP-only session cookies, `ALLOW_REGISTRATION=false` by default, and owner-issued limited-use/expiring **invite codes** for study groups. Members share lessons while keeping `progress`, `vocab`, and `grammar` strictly isolated per account. Toggle `PUBLIC_READ=true` for a public read-only journal or `false` for private use.

![Lingua Lab — Self-Hosted Studio Console](docs/images/studio.png)

---

## Bring Your Own AI (Universal Support, Zero Default Models)

Lingua Lab works with every major LLM API and local coding CLI, and **never hardcodes a default model**—`LLM_MODEL` and `ASR_MODEL` start blank so you always specify the exact model you want. URL presets in `/studio` fill only the Base URL and never overwrite your model input.

| Engine | `LLM_PROVIDER` | Docker | Local Host | Notes |
| --- | --- | :---: | :---: | --- |
| **OpenAI-compatible API** | `openai` | Yes | Yes | Works with OpenAI, DeepSeek, OpenRouter, Groq, xAI, Ollama, vLLM, and any `/v1/chat/completions` endpoint |
| **Anthropic Claude API** | `anthropic` | Yes | Yes | Native Claude Messages API (`/v1/messages`, `x-api-key`) |
| **Google Gemini API** | `gemini` | Yes | Yes | Native Gemini API (`/models/{model}:generateContent`, `x-goog-api-key`) |
| **Local Codex CLI** | `codex` | — | Yes | Runs `codex exec` with your signed-in ChatGPT/Codex subscription (`$0` extra API cost; optional model) |
| **Local Claude Code CLI** | `claude` | — | Yes | Runs `claude -p` with your signed-in Claude subscription (`$0` extra API cost; optional model) |

> Speech-to-text (ASR) is optional: caption-only mode (`none`) works out of the box, or configure an OpenAI-compatible Whisper API (OpenAI, Groq, self-hosted Speaches) or local `faster-whisper`. See [SELF_HOSTING.md](SELF_HOSTING.md#6-asr-speech-to-text-recipes).

---

## 3-Minute Quick Start (Docker Compose)

### Prerequisites
- Docker & Docker Compose v2.24+ (`docker compose`)
- Starter lessons work immediately with no AI key. Configure your chosen AI provider in `/studio` whenever you are ready to import your own materials.

### 1. Clone and configure

> Upgrading from an older `./data` host bind mount? [Migrate your existing data](SELF_HOSTING.md#migrating-from-a-host-directory) first.

```bash
git clone https://github.com/WusLee-yz/lingua-lab.git
cd lingua-lab
cp .env.example .env
chmod 600 .env
```

Leave `ADMIN_USERNAME` and `ADMIN_PASSWORD` blank to use the browser setup wizard (set `SETUP_TOKEN` to a random secret, or leave it blank for an auto-generated one-time token). To skip the wizard, set **both** `ADMIN_USERNAME` and `ADMIN_PASSWORD` (8+ characters) before first boot.

> **Check who can read your lessons.** New sites require sign-in to read shared lessons and play audio. For personal use, set `PUBLIC_READ=false` in `.env` before starting. On an existing site, turn off **Studio → Site settings → Allow public access** and save. Saved settings override environment defaults.

### 2. Start the container

```bash
docker compose up -d
```

By default, HTTP binds only to localhost (`BIND_HOST=127.0.0.1`, `PORT=8080`). For public HTTPS access on a VPS, keep loopback binding, copy `Caddyfile.example` to `Caddyfile`, set `SITE_DOMAIN` and `COOKIE_SECURE=true` in `.env`, and run:

```bash
docker compose --profile https up -d
```

See the [Caddy HTTPS guide](SELF_HOSTING.md#3-automatic-https-with-caddy-recommended) for DNS, firewall, and Nginx instructions.

### 3. Complete first-run setup

1. Open `http://127.0.0.1:8080/login?mode=setup` (or `/login?mode=setup` on your HTTPS domain).
2. Choose your **target language** and **native language** first, review the masthead, and keep **Add example lessons automatically** checked for instant starter lessons.
3. Enter your `SETUP_TOKEN` (if auto-generated, inspect `docker compose exec -T lingualab cat /data/.setup_token` privately) and create your owner account.
4. Open `/studio → Settings` to pick your AI provider & model, then import your own videos, articles, podcasts, or texts under **Import** and **Subscriptions**.

<details>
<summary>Backup & restore the Docker data volume</summary>

Run from the repository root. A full backup briefly stops the app. Keep archives and a separate copy of `.env` private.

```bash
(
  set -e
  umask 077
  mkdir -p "$HOME/lingualab-backups"
  archive="$HOME/lingualab-backups/$(date +%Y%m%d-%H%M%S).tar.gz"
  docker compose stop lingualab
  trap 'docker compose start lingualab' EXIT
  docker run --rm -v lingualab_data:/data:ro alpine:3 \
    sh -ec 'test -s /data/app.db && tar -czf - -C /data .' > "$archive"
  tar -tzf "$archive" >/dev/null
  echo "$archive"
)
```

Restore only to a fresh host with no existing `lingualab_data` volume (replace `YYYYMMDD-HHMMSS.tar.gz`):

```bash
(
  set -e
  docker compose create --build --no-recreate lingualab
  (
    cd "$HOME/lingualab-backups"
    docker run --rm -v lingualab_data:/data -v "$PWD":/backup:ro alpine:3 \
      sh -ec 'test ! -e /data/app.db
              tar -xzf /backup/YYYYMMDD-HHMMSS.tar.gz -C /data
              test -s /data/app.db'
  )
  docker compose run --rm --no-deps --user root --entrypoint chown lingualab -R lingualab:lingualab /data
  docker compose up -d
)
```

See [Backup & Restore](SELF_HOSTING.md#9-backup--restore) for online SQLite snapshots and migration steps.

</details>

---

## Architecture Overview

```text
+-----------------------------------------------------------------------+
|                    Static Frontend (Astro + Svelte 5)                 |
|  Today · Reading · Listening · Vocabulary (FSRS) · Grammar · Archive  |
|                  /login (Auth/Setup) · /studio (Admin)                |
+-----------------------------------+-----------------------------------+
                                    |  REST API (/api/*)
                                    v
+-----------------------------------------------------------------------+
|                Self-Hosted Backend (FastAPI + Uvicorn)                |
|  - SQLite WAL (/data/app.db): users, sessions, invites, lessons,      |
|    per-user study state, subscriptions, jobs, encrypted/local config  |
|  - HTTP Range media streaming (/api/media/<id>)                       |
|  - Async Worker: yt-dlp, trafilatura, RSS/Podcast, Whisper ASR,       |
|    Universal LLM Adapters (OpenAI / Anthropic / Gemini / Codex / CC)  |
+-----------------------------------------------------------------------+
```

- **Persistent storage** — Docker mounts the named volume `lingualab_data` at `/data` for SQLite, uploaded audio, custom profiles, and optional YouTube cookies.
- **Multi-arch Docker image** — Builds cleanly for `linux/amd64` and `linux/arm64` (x86 VPS, ARM cloud, Raspberry Pi, NAS).
- **Backward compatibility** — Auto-detects `GET /api/config` at runtime and maintains Schema v1 / MoEngine static-host compatibility (details in [SCHEMA.md](SCHEMA.md)).

---

## Local Development

```bash
# 1. Frontend (Node.js 24+)
npm ci
npm run check && npm test
npm run build        # compiles static site to dist/

# 2. Self-hosted backend (Python 3.13+ & uv)
cd server
uv sync
uv run pytest -v
HOST=127.0.0.1 PUBLIC_READ=false DATA_DIR=./data STATIC_DIR=../dist PROFILES_DIR=../profiles uv run lingualab-server
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for live frontend dev (`npm run dev`), adding language profiles, and full test commands.

---

## Documentation

| Document | Contents |
| --- | --- |
| [AGENT_SETUP.md](AGENT_SETUP.md) | Step-by-step playbook for AI coding agents to set up Lingua Lab interactively |
| [SELF_HOSTING.md](SELF_HOSTING.md) | VPS/NAS sizing, Docker Compose, Caddy & Nginx HTTPS, LLM & ASR recipes, YouTube `cookies.txt` & proxy, multi-user invites, backup/restore |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Adding Language Profiles (`profiles/<code>.json`), local dev workflow, test suites, PR checklist |
| [SCHEMA.md](SCHEMA.md) | Schema v2 multi-language specification and Schema v1 backward-compatibility rules |

---

## Copyright & Fair Use Notice

Lingua Lab is an open-source, self-hosted personal language-study tool.

- The starter lessons are original examples. The English listening lesson includes a 19-second AI-generated narration with sentence timings. New examples use the configured native language for explanations (Chinese, English, German, Japanese, French or Spanish, with English as the fallback). Existing lessons keep their original explanations.
- Lingua Lab does **not** redistribute third-party videos, podcasts, or articles. When importing external URLs, audio files, or texts into your private instance, you are responsible for complying with applicable copyright laws and the terms of service of your chosen sources.

---

## License

Released under the [MIT License](LICENSE).
