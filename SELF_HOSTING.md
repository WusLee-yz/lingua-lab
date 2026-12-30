# Self-Hosting Guide

This guide covers deploying **Lingua Lab** in production on a VPS, home server, or NAS with Docker Compose, automatic HTTPS, LLM/ASR provider presets, YouTube anti-bot workarounds, invite-only multi-user sharing, and SQLite backup/restore.

---

## 1. Hardware & VPS Sizing

Lingua Lab is designed to be lightweight and run without external database containers.

| Deployment Profile | CPU | RAM | Disk | Notes |
| --- | --- | --- | --- | --- |
| **Minimum (API LLM + Captions / API ASR)** | 1 vCPU | 1 GB | 5–10 GB | Ideal for personal use or a small study group |
| **Recommended (Audio uploads + Podcasts)** | 1–2 vCPU | 2 GB | 20+ GB SSD | Room for uploaded MP3/M4A files and Docker layers |
| **Optional local `faster-whisper` ASR** | 2–4 vCPU | 4+ GB | 20+ GB SSD | Only needed if running speech recognition locally inside the container |

- **Architecture**: The multi-stage [Dockerfile](Dockerfile) builds cleanly on both `linux/amd64` (x86_64 VPS/NAS) and `linux/arm64` (Oracle Cloud ARM, Hetzner CAX, Raspberry Pi 4/5, Apple Silicon).
- **Persistent storage** — Compose mounts the Docker volume `lingualab_data` at `/data`. On first use, Docker [copies the image's data directories](https://docs.docker.com/engine/storage/volumes/#mounting-a-volume-over-existing-data) with the ownership needed by the non-root `lingualab` user.

---

## 2. Docker Compose Deployment

> **Requirement:** Docker Compose **v2.24.0+** (`docker-compose.yml` uses `env_file.required: false` so `.env` is optional).

### Local HTTP Setup

**Upgrading from a `./data` bind mount?** [Migrate your data](#migrating-from-a-host-directory) before starting the new version. An empty volume starts a new site.

```bash
git clone https://github.com/WusLee-yz/lingua-lab.git
cd lingua-lab
cp .env.example .env
chmod 600 .env
# Review the owner setup options below before starting.
docker compose up -d
```

By default, `BIND_HOST=127.0.0.1` and `PORT=8080` publish HTTP on the Docker host's loopback interface. Changing `PORT` affects only the host port. Inside Docker, the app always listens on `0.0.0.0:8080` for Caddy and health checks.

Check readiness from the Docker host. Docker and Compose use `GET /api/health` to check SQLite and the background job worker. The endpoint returns HTTP 503 if SQLite is unavailable or the worker stops unexpectedly.

```bash
docker compose ps
curl -fsS http://127.0.0.1:8080/api/health
```

For remote access, use [Caddy over HTTPS](#3-automatic-https-with-caddy-recommended) or forward the loopback port over SSH from your computer with `ssh -N -L 8080:127.0.0.1:8080 user@your-server`. Keep the SSH session open while using the local URL.

Use `BIND_HOST=0.0.0.0` **only for direct access on a trusted LAN without a reverse proxy**, with a firewall restricting the published port to trusted clients. Set `FORWARDED_ALLOW_IPS=127.0.0.1` in that case. Check [Docker's port publishing guidance](https://docs.docker.com/engine/network/port-publishing/#publishing-ports) before exposing a port. Docker versions older than 28 can expose loopback ports to other hosts on the same network segment.

### First-Run Owner Setup

Choose one method while the database has no users.

- **Interactive setup** — Leave `ADMIN_USERNAME` and `ADMIN_PASSWORD` blank. Set `SETUP_TOKEN` in `.env` to a long random secret before startup, or leave it blank and read the generated one-time token with `docker compose exec -T lingualab cat /data/.setup_token`. Keep the token private until setup finishes. Open [the setup form](http://127.0.0.1:8080/login?mode=setup) locally or visit `/login?mode=setup` on your HTTPS domain.
  1. Select the target and native languages first.
  2. Review the publication title and fixed subtitle. For a built-in target, leave **Add example lessons automatically** checked to start with that language's lessons, or clear it to start with an empty library.
  3. Enter the token, owner username, and a password of at least 8 characters.
- **Automatic setup** — Set both `ADMIN_USERNAME` and `ADMIN_PASSWORD` (at least 8 characters) in `.env` before first boot. The server creates the owner automatically. Sign in at `/login`.

For scripted setup, include `"seedExamples": true` in `POST /api/auth/setup` to request starter lessons. The API defaults to `false`. The owner can also add or clear examples in **Studio → Jobs** without an AI provider.

After setup, remove any bootstrap secrets from `.env` and recreate the app with `docker compose up -d`. Site and provider settings saved in **Studio → Site settings** take precedence over their environment defaults.

### Language Profiles and Study Aids

The native language sets the initial interface language when supported (`zh`, `en`, `ja`, `fr`, `es`, `de`). The default masthead and fixed subtitle follow the target language. Reading and listening pages use the lesson’s language even when the homepage is filtered to another language. A custom title applies across editions.

| Target | Default masthead | Fixed subtitle |
| --- | --- | --- |
| Japanese | 日本語ラボ | 日本語精読・精聴ジャーナル |
| German | Deutsch Lab | SPRACHJOURNAL |
| French | Français Lab | JOURNAL DE LANGUE |
| Spanish | Español Lab | DIARIO DE IDIOMAS |
| English | English Lab | LANGUAGE JOURNAL |

Edit built-in profiles in [`profiles/<lang>.json`](profiles/) and rebuild the Docker image to apply changes. To add a language without rebuilding, use **Studio → Site settings → Language profiles → Add Custom Profile**. Studio saves custom profiles in `/data/profiles/` on the persistent volume.

- **Readings** — Press `G` to toggle Japanese furigana. `<ruby>` places readings above kanji and leaves okurigana in line. Switching it off also hides readings on FSRS card fronts. For custom profiles, choose **None** or **Ruby** in Studio. Ruby sets `readingAid.display` to `"ruby"` and accepts custom Chinese and English labels. For example, a Chinese profile can show Pinyin when the vocabulary includes readings.
- **Dictionaries** — `dictionaries` provides external links for each language. The built-in profiles include Forvo for native-speaker recordings. Enter one per line, such as `Wiktionary | https://en.wiktionary.org/wiki/{q}`. Optionally prefix the line with `id |`. Use HTTPS with no whitespace. Lingua Lab replaces `{q}` with the URL-encoded term.
- **Dictation** — `diacriticHint` enables accent hints for French and Spanish. Accent-only differences count as correct and show the expected spelling. Learners can switch to strict scoring.
- **Articles** — `articleGender` rules in JSON identify German, French, and Spanish noun genders (`M`, `F`, `N`, or `M/F` for French `l’`). Press `M` during FSRS review to toggle the article quiz. The card front shows `___ Treffpunkt`. Flip it to reveal `der Treffpunkt` and the gender badge.

In **Vocabulary**, export the filtered list as an Anki-ready `.tsv`. Map the seven columns to lemma, reading, part of speech, meaning, example sentence, translation, and tags.

### Updating to a New Version

```bash
git pull
docker compose up -d --build
```

Rebuilds preserve `lingualab_data`. Avoid `docker compose down -v`, which removes the project volumes.

---

## 3. Automatic HTTPS with Caddy (Recommended)

`docker-compose.yml` ships with an optional `caddy` service under the `https` Compose profile that provisions and renews Let's Encrypt TLS certificates automatically.

1. Point your domain's DNS `A` (and/or `AAAA`) record to your server's public IP, and ensure TCP ports **80** and **443** (plus UDP **443** for HTTP/3) are open in your firewall.
2. Copy the Caddyfile template:
   ```bash
   cp Caddyfile.example Caddyfile
   ```
3. Update `.env`:
   ```dotenv
   SITE_DOMAIN=lang.example.com
   COOKIE_SECURE=true
   BIND_HOST=127.0.0.1
   ```
4. Start both Lingua Lab and Caddy:
   ```bash
   docker compose --profile https up -d
   ```

Visit `https://lang.example.com/login?mode=setup` for interactive setup. Keep the raw HTTP port closed to the internet. Caddy connects to `lingualab:8080` over the Compose network and receives only `SITE_DOMAIN` from the deployment configuration. The app uses `COOKIE_SECURE=true` to mark the session cookie as secure.

---

## 4. Nginx Reverse Proxy Alternative

If you already run Nginx on the host, configure an HTTPS virtual host pointing to `127.0.0.1:8080`. Make sure to raise `client_max_body_size` for audio uploads and pass `X-Forwarded-Proto`:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name lang.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name lang.example.com;

    ssl_certificate     /etc/letsencrypt/live/lang.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/lang.example.com/privkey.pem;

    # Match or slightly exceed MAX_UPLOAD_BYTES in .env (default 200 MiB)
    client_max_body_size 256M;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;

        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Keep HTTP Range audio streaming responsive and avoid timeouts during uploads
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
```

Remember to set `COOKIE_SECURE=true` in `.env` and restart Lingua Lab (`docker compose up -d`).

---

## 5. LLM Providers

[Agent Setup](AGENT_SETUP.md) asks you to choose an AI provider explicitly. For manual setup, configure the provider, endpoint, and model in `.env` or **Studio → Site settings**. Lingua Lab never forces a default model — enter the exact model ID you want to use.

**Local CLI providers** work when Lingua Lab runs directly on your computer or a bare-metal VPS. Run the server as the user who signed in to the CLI, with the executable on `PATH`. Set `LLM_PROVIDER=claude` for `claude -p` or `LLM_PROVIDER=codex` for `codex exec`. Both use your existing subscription without a separate API key; leave `LLM_MODEL` blank to use your CLI's own default. The Docker container cannot use the host's CLI login. See [local setup commands](AGENT_SETUP.md#path-a--local-host-mac-linux-or-wsl).

| Provider | `LLM_PROVIDER` | Default `LLM_BASE_URL` | `LLM_MODEL` | API Key Required? |
| --- | --- | --- | --- | --- |
| **OpenAI-Compatible API** (OpenAI, DeepSeek, OpenRouter, Groq, xAI, Qwen, etc.) | `openai` | `https://api.openai.com/v1` (or provider URL) | User-supplied model ID | Yes |
| **Anthropic Claude API (Native)** | `anthropic` | `https://api.anthropic.com` | User-supplied model ID | Yes |
| **Google Gemini API (Native)** | `gemini` | `https://generativelanguage.googleapis.com/v1beta` | User-supplied model ID | Yes |
| **Ollama / vLLM / LM Studio (Local)** | `openai` | `http://host.docker.internal:11434/v1` | User-supplied local model | No (leave blank) |
| **Claude Code CLI (Local)** | `claude` | *(ignored)* | Optional (blank = CLI default) | Uses local `claude` login (non-Docker) |
| **Codex CLI (Local)** | `codex` | *(ignored)* | Optional (blank = CLI default) | Uses local `codex` login (non-Docker) |

> **Ollama on Linux Docker**: Add `extra_hosts: ["host.docker.internal:host-gateway"]` to the `lingualab` service in `docker-compose.yml`, or put Ollama and Lingua Lab on the same Docker network and use `http://ollama:11434/v1`.

---

## 6. ASR (Speech-to-Text) Recipes

In **Studio → Import**, select the target language, paste a YouTube URL, and click **Inspect YouTube video**. The owner endpoint `POST /api/studio/import/youtube/inspect` accepts `url` and `targetLang`. It reports duration when available, caption languages, and a recommended source without starting an LLM or ASR job.

When importing a YouTube video, Lingua Lab tries caption sources in this order:
1. Manual SRT/VTT pasted in the Studio import form
2. YouTube manual captions (`youtube-transcript-api`)
3. Word-timed JSON3 captions (`yt-dlp`)
4. YouTube auto-generated captions (`youtube-transcript-api`)
5. Audio download + configured ASR provider (also used for Podcast RSS episodes and uploaded audio files without an SRT/VTT file)

For word-timed YouTube `json3` captions, the importer estimates the end of speech from word offsets and trims segments at pauses. It strips sound cues such as `[音楽]` and `[Music]` automatically.

Completed jobs link directly to the new lessons. After fixing an import error, click **Retry job** on the failed job. `POST /api/studio/jobs/{id}/retry` queues a new job using the saved inputs. If the server reports `audio_file_expired`, upload the file again.

### Option A: Zero-Cost Captions-Only Mode (Default)

```dotenv
ASR_PROVIDER=none
```

Works seamlessly for YouTube videos that have captions and for uploaded audio files accompanied by an `.srt` or `.vtt` subtitle.

### Option B: Groq Whisper (Fast & Low-Cost API)

```dotenv
ASR_PROVIDER=openai_whisper
ASR_BASE_URL=https://api.groq.com/openai/v1
ASR_API_KEY=gsk_...
ASR_MODEL=whisper-large-v3-turbo
```

### Option C: OpenAI Whisper API

```dotenv
ASR_PROVIDER=openai_whisper
ASR_BASE_URL=https://api.openai.com/v1
ASR_API_KEY=sk-...
ASR_MODEL=whisper-1
```

### Option D: Self-Hosted Whisper API (e.g., Speaches / Faster-Whisper-Server)

Any self-hosted service implementing `POST /v1/audio/transcriptions` with `response_format=verbose_json`:

```dotenv
ASR_PROVIDER=openai_whisper
ASR_BASE_URL=http://whisper:8000/v1
ASR_API_KEY=
ASR_MODEL=Systran/faster-whisper-small
```

### Option E: In-Process `faster-whisper` (Local CPU/GPU)

Set `ASR_PROVIDER=faster_whisper` and `ASR_MODEL=small` (or `base`, `medium`). Requires installing the optional Python extra `local-asr` (`uv sync --extra local-asr`), which is omitted from the default slim Docker image to keep image size small.

---

## 7. VPS YouTube Anti-Bot & Cookies Guide

The Docker image includes `ffmpeg`, `yt-dlp`, `yt-dlp-ejs`, and Node.js 24 for YouTube extraction and JavaScript challenges. No host installation is required.

Datacenter IP ranges (AWS, DigitalOcean, Hetzner, Oracle, etc.) frequently receive YouTube anti-bot challenges such as:
- `Sign in to confirm you're not a bot`
- HTTP `429 Too Many Requests`

You have three reliable ways to handle this on a VPS:

### Solution 1: Upload `cookies.txt` in `/studio` (Most Common)

Use a dedicated browser profile for YouTube. Keep the export outside the repository. The [yt-dlp FAQ](https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp) explains that exporting browser cookies with the CLI can include every site in that profile, even when a single video URL is specified.

1. Use a local export tool that lets you select only YouTube cookies in Netscape format. If you cannot limit the export to YouTube, skip this option.
2. Check the domain column locally, including any `#HttpOnly_` entries. Do not upload a file containing unrelated domains.
3. On your own trusted instance, use localhost or HTTPS to open **Studio → Site settings → YouTube Cookies**. Paste only the scoped export. The server stores it in `/data/cookies.txt` with permissions `0600`. Backups of this volume can include the file.
4. Delete the temporary export after use. Remove the saved cookies from Studio when you no longer need them.

### Solution 2: Route `yt-dlp` Through a Proxy (`YTDLP_PROXY`)

If you have a residential/home SOCKS5 or HTTP proxy (e.g., over Tailscale or WireGuard to a home machine):

- Set `YTDLP_PROXY=socks5://100.64.0.10:1080` (or `http://user:pass@proxy.example.com:8080`) in `.env` or `/studio` -> **Settings**.
- `YTDLP_PROXY` is passed exclusively to `yt-dlp` subprocesses and does not affect general web traffic.

### Solution 3: Manual SRT/VTT or Local Audio Upload Fallback

If YouTube blocks your VPS completely:
- Paste an `.srt` or `.vtt` transcript directly into the **Manual Subtitle** field of the YouTube importer in `/studio` (YouTube IFrame playback in the learner's browser still works normally because playback runs client-side).
- Or extract the audio locally and upload it via `/studio`'s **Audio Upload** tab with Whisper ASR or a subtitle file.

---

## 8. Multi-User & Small-Circle Invite Workflow

Lingua Lab supports both solo use and private study circles:

- **Shared Content (`kv_app`)**: Lessons (`content/index`, `content/lesson/*`) and the grammar catalog (`content/grammar-rules`) are curated by the `owner` in `/studio`.
- **Isolated Learning State (`kv_user`)**: Every authenticated account (`owner` and `member`) has strictly isolated `state/progress`, `state/vocab`, and `state/grammar`.

### Recommended Access Modes

| Use Case | `PUBLIC_READ` | `ALLOW_REGISTRATION` | Behavior |
| --- | --- | --- | --- |
| **Personal public journal** | `true` | `false` | Anyone can read lessons; only the owner (or invited friends) can log in and sync progress |
| **Private study group** | `false` | `false` | Login required for everything; owner invites members via invite codes |
| **Private solo instance** | `false` | `false` | Only the owner has an account; no invite codes created |

### Inviting Study Partners

1. Log in as the `owner` and open `/studio` -> **Settings** -> **Invite Codes & Members**.
2. Create an invite code with optional **Max Uses** (e.g., `1` for one friend or `10` for a class), **Expiration (hours)**, and a **Note**.
3. Share the `/login#invite=<code>` link privately. Your friend can register a `member` account with their own FSRS vocabulary deck, progress tracker and grammar mastery state.
4. Revoke unused or leaked invite codes at any time in `/studio` (revoking an invite code does not affect already-registered members).

---

## 9. Backup & Restore

The `lingualab_data` volume contains the SQLite database (`/data/app.db` and its WAL files), uploaded audio, custom profiles and optional YouTube cookies. Store backups privately and keep a separate secure copy of `.env` and your proxy configuration.

Compose uses the [explicit volume name](https://docs.docker.com/reference/compose-file/volumes/#name) `lingualab_data` so standalone Docker commands reach the same data. If you run multiple instances on one Docker host, give each a unique `volumes.lingualab_data.name` in Compose and use that name in the commands below.

### Migrating from a Host Directory

If your old deployment mounted `./data`, stop it before upgrading. Keep the old directory as a fallback. From the project root, archive its contents, then follow [Restore to a fresh volume](#restore-to-a-fresh-volume) with the new Compose file.

```bash
(
  set -e
  umask 077
  mkdir -p "$HOME/lingualab-backups"
  docker compose stop lingualab
  docker run --rm -v "$PWD/data":/data:ro alpine:3 \
    sh -ec 'test -s /data/app.db && tar -czf - -C /data .' \
    > "$HOME/lingualab-backups/$(date +%Y%m%d-%H%M%S).tar.gz"
)
```

### Full Backup

Run this from the project root. The brief stop keeps SQLite and the media files consistent. The app restarts even if archiving fails.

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

### Online Database Snapshot

For a database-only snapshot while the app is running, use SQLite's backup API. Back up media, custom profiles and cookies separately or use the full backup above.

```bash
(
  set -e
  umask 077
  mkdir -p "$HOME/lingualab-backups"
  docker compose exec -T lingualab python -c '
import shutil, sqlite3, sys, tempfile
with tempfile.TemporaryDirectory() as tmp:
    db = tmp + "/app.db"
    src = sqlite3.connect("file:/data/app.db?mode=ro", uri=True)
    dst = sqlite3.connect(db)
    src.backup(dst)
    dst.close()
    with open(db, "rb") as snapshot:
        shutil.copyfileobj(snapshot, sys.stdout.buffer)
' > "$HOME/lingualab-backups/$(date +%Y%m%d-%H%M%S).db"
)
```

### Restore to a Fresh Volume

Use a fresh destination with no existing `lingualab_data` volume. Leave the source volume intact until you verify the restored site. Copy a trusted full archive to `$HOME/lingualab-backups`, prepare `.env`, and replace `YYYYMMDD-HHMMSS.tar.gz` below with its filename. Run from the project root.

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

The temporary ownership repair handles changes in the image's numeric user ID. The app runs as `lingualab`. For Caddy, use `docker compose --profile https up -d` in the last step. Once `/api/health` returns HTTP 200, log in and verify your lessons and audio before retiring the original data.

The web UI can export `FullBackupExport` JSON with course content and, for signed-in learners, personal study data. Keep it private. The current web UI has no JSON restore action. Use the full volume backup above to recover a site including its media.

---

## 10. Troubleshooting & Security Notes

- **Proxy trust** — [Uvicorn](https://uvicorn.dev/settings/#http) uses `FORWARDED_ALLOW_IPS` to decide whose forwarded headers to accept. The default covers loopback and private IPv4 networks. Narrow it to trusted proxy addresses when possible. Never set it to `*`.
- **CSRF protection** — Clients must send `X-LinguaLab-Request: 1` on `POST`, `PUT`, `PATCH` and `DELETE` requests to `/api/*`. If present, `Origin` (or `Referer` when `Origin` is absent) must match the request scheme and host. For `403 csrf_check_failed`, check the header and make sure the proxy preserves `Host` and sets `X-Forwarded-Proto` correctly.
- **Invite links** — The `#invite=` fragment stays out of the initial HTTP request and proxy access logs. Treat the full link as a secret. Revoke leaked codes in Studio.
- **Provider API keys** — Stored LLM and ASR keys are tied to the provider's origin (scheme, host and port). When changing origins in Studio, enter a new key or explicitly clear the old one. A blank field preserves the key. Clearing it also disables the environment fallback.
- **View logs**: `docker compose logs -f lingualab`
- **Check health**: `curl -fsS http://127.0.0.1:8080/api/health`
- **Upload returns `413 Request Entity Too Large`**: Check both `MAX_UPLOAD_BYTES` in `.env` (default `209715200` = 200 MiB) and your reverse proxy limit (`request_body { max_size ... }` in Caddy or `client_max_body_size` in Nginx).
- **SSRF Protection (`ALLOW_PRIVATE_URLS`)**: By default, `ALLOW_PRIVATE_URLS=false` blocks Web/RSS/Podcast importers from fetching `localhost`, link-local, metadata endpoints, or RFC1918 private IPs. Only set `ALLOW_PRIVATE_URLS=true` if you intentionally import feeds hosted on a trusted private LAN.
- **Session cookies not persisting on HTTPS**: Verify `COOKIE_SECURE=true` in `.env` and confirm your reverse proxy forwards HTTPS properly; conversely, on plain `http://localhost:8080` or `http://<lan-ip>:8080`, keep `COOKIE_SECURE=false` or browsers will refuse to send the cookie over plain HTTP.
