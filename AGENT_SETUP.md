# Setting up Lingua Lab with a coding assistant

For Claude Code, Codex, Cursor, Antigravity, Windsurf, OpenCode, or any coding agent. Work from the Lingua Lab repository root. Carry out the setup, verify it, and give the learner links they can open.

## Golden rules for the agent

- Reply in the user's language throughout, including questions, errors and handoff. If they write in Chinese, respond in Chinese. Their study language may differ.
- **Never commit** `.env`, passwords, session cookies, setup tokens, API keys or runtime data. **Never echo secrets** into chat, logs or public files. Disable shell tracing. Use private prompts or let the user enter secrets in the browser.
- **Never copy copyrighted third-party transcripts into the repository.** Import only user-chosen materials into their running instance. Keep personal lessons private with `PUBLIC_READ=false` unless the user requests sharing.
- **Starter lessons work without AI.** Skip provider selection, CLI login checks, external imports and subscriptions for a starter-only request. Ask which provider and model to use when the learner wants to import their own material.
- Preserve existing settings, accounts, data directories and volumes. If a site already exists, inspect `GET /api/config` and resume at the first unfinished step.

## For the README prompt

Assume the learner has closed GitHub. Read the usage guide starting at the account section of the README in their language, including on existing installations. Walk them through it in chat as each step becomes relevant. Use the URLs, paths, language and launcher you verified on their machine. The README examples may differ. Give the instructions directly so they can follow along without opening another document.

## Step 1 — Confirm the learner’s choices

Ask for missing details in one message. The README prompt specifies a private local site with starter lessons. Ask about the study plan and include both subscription questions in the same message, in the learner’s language.

> Which YouTubers would you like to subscribe to? Send channel links or @handles, or skip this step. How often should I check each channel for new videos?

For that prompt, the location and initial materials are already settled. Use the local setup in Step 2 and defer provider choices until the learner wants an import or subscription. If they choose a local CLI for imports, check that CLI under the server's OS account.

1. **Study plan** — What language are you learning, what is your native language for explanations, what level are you at, and what should the site be called? Examples include Japanese N3–N2, German B1–B2, French B1, Spanish B1, English B2 or any custom language. Try 日本語ラボ (subtitle 精読・精聴ジャーナル), Français Lab or Lingua Lab.
2. **Location** — Local Mac/PC (Docker optional) or remote VPS/NAS (Docker Compose, optional Caddy HTTPS)?
3. **Analysis for imports only** — OpenAI-compatible API (`openai`: OpenAI, DeepSeek, OpenRouter, Groq, xAI, Ollama, etc.), native Anthropic Claude API (`anthropic`), native Google Gemini API (`gemini`), local `codex` (ChatGPT/Codex subscription), or local `claude` (Claude subscription)—plus which model they want to use?
4. **Materials & YouTubers (let the learner choose)** — Ask which path they want:
   - **A · Bring your own YouTubers & materials** — Name or paste favorite YouTube channels (`@handle`, channel URL, or `UC...` ID), specific videos, podcast RSS feeds, blog/news URLs, or text excerpts.
   - **B · Recommend by interests & level** — Tell the agent your hobbies/topics (e.g., daily vlogs, tech, society news, interviews); the agent proposes 3–5 YouTubers, podcasts, and reading sites so you can pick only the ones you like.
   - **C · Start with starter examples** — Seed built-in starter lessons first and add your own YouTubers/materials anytime in `/studio`.

## Step 2 — Exact setup commands

Choose one path. The examples use Japanese (`ja`), Chinese explanations (`zh-CN`) and `N3-N2`. Substitute the learner's choices. One site can hold multiple languages. First-owner setup requires an existing profile. For a new custom language, explain the temporary English selection, use `DEFAULT_TARGET_LANG=en` and leave starter lessons unchecked. Add the requested profile after sign-in.

### Path A — Local host (Mac, Linux or WSL)

Before starting a server, look for a running site, the previous launch command, `DATA_DIR`, `data/app.db`, older `.local-*-data/app.db` folders and Compose volumes. Reuse the original installation and its data. If several sites match, ask which one to open. If an existing site unexpectedly asks for setup, stop and verify the directory, port and volume before creating an account.

For a fresh local site, use the same `data/` directory as the README. Run from the repository root with Node.js 24+, npm, Python 3.13+ and uv. Check for FFmpeg before processing audio. Keep the terminal running.

```bash
npm ci && npm run build
umask 077
HOST=127.0.0.1 PORT=8080 PUBLIC_READ=false ALLOW_REGISTRATION=false \
SITE_TITLE="日本語ラボ" DEFAULT_TARGET_LANG=ja DEFAULT_NATIVE_LANG=zh-CN \
DEFAULT_LEVEL=N3-N2 \
  uv run --project server --frozen lingualab-server
```

Use a free port. Pass user-supplied values as literal environment variables, never as shell code. After setup the site remembers the title and language choices. For the default installation, restart from the same directory with `uv run --project server --frozen lingualab-server`. Include any nondefault port, data path and other launch options in the restart instructions for that installation. If a learner wants imports, configure their chosen provider in Studio.

- **Claude Code / Codex CLI** run `claude -p` (`LLM_PROVIDER=claude`) or `codex exec` (`LLM_PROVIDER=codex`) using the host login. Leave `LLM_MODEL` empty for your CLI's default, or enter a model explicitly.
- **API providers** support `LLM_PROVIDER=openai` (OpenAI / DeepSeek / OpenRouter / Groq / xAI / etc.), `LLM_PROVIDER=anthropic` (native Claude API), and `LLM_PROVIDER=gemini` (native Gemini API). Enter the model name, base URL, and key privately under **Studio → Settings**. See [LLM providers](SELF_HOSTING.md#5-llm-providers).
- **Ollama** uses `LLM_PROVIDER=openai LLM_BASE_URL=http://127.0.0.1:11434/v1` with a model from `ollama list` and no key.

### Path B — Remote VPS or NAS (Docker Compose)

On the Docker host, use a fresh checkout or preserve the existing `.env`. The stock container needs an API endpoint or a reachable Ollama server. For CLI login on a bare-metal VPS, use Path A.

```bash
umask 077
test -f .env || cp .env.example .env
chmod 600 .env
```

Edit the corresponding entries in `.env` privately. Configure `LLM_BASE_URL`, `LLM_MODEL` and `LLM_API_KEY` there or leave the key blank for `/studio`. Leave both `ADMIN_*` fields blank for the setup wizard. To skip it, set both `ADMIN_USERNAME` and `ADMIN_PASSWORD` (at least eight characters) before first boot.

```dotenv
SITE_TITLE=日本語ラボ
SITE_SUBTITLE=精読・精聴ジャーナル
DEFAULT_TARGET_LANG=ja
DEFAULT_NATIVE_LANG=zh-CN
DEFAULT_LEVEL=N3-N2
PUBLIC_READ=false
# Set LLM_PROVIDER when the learner chooses a provider for imports.
LLM_API_KEY=
LLM_MODEL=
BIND_HOST=127.0.0.1
```

- **Private HTTP** — Run `docker compose up -d`. From the learner's computer, use `ssh -N -L 8080:127.0.0.1:8080 user@your-server` for access.
- **Caddy HTTPS** — [Configure DNS and ports](SELF_HOSTING.md#3-automatic-https-with-caddy-recommended), set `SITE_DOMAIN` and `COOKIE_SECURE=true` in `.env`, then run `cp Caddyfile.example Caddyfile && docker compose --profile https up -d` on a fresh installation. Preserve any existing Caddyfile.

### Wait for either path

In a second Bash terminal, use the actual base URL, including the HTTPS domain for secure cookies. The API examples use curl and jq. For browser setup, you can also check the responses with Python if jq is unavailable. Wait for HTTP 200 and `ok: true`. If the check fails, diagnose before continuing.

```bash
BASE=http://127.0.0.1:8080
curl -fsS --retry 30 --retry-delay 2 --retry-connrefused "$BASE/api/health" | jq -e '.ok == true'
curl -fsS "$BASE/api/config" | jq '{needsSetup,siteTitle,publicRead,allowRegistration,defaultTargetLang,defaultNativeLang,defaultLevel}'
```

## Step 3 — Initialize the owner and seed starter lessons

**For the README prompt, use the browser.** Check `needsSetup` first.

- **New site.** Send the actual `/login?mode=setup` link. Explain how to view the one-time token privately in the configured `<DATA_DIR>/.setup_token`, via `docker compose exec -T lingualab cat /data/.setup_token` in the Compose directory, or in the configured `SETUP_TOKEN` location. Give only the method for this installation. Show how to confirm the study language, explanation language and site title, keep starter lessons checked when available for their chosen language, and enter the token, username and password (at least eight characters) in the browser. Wait for the learner to finish. They only need to tell you they are done.
- **Existing site.** Send the actual `/login` link. Skip owner setup and preserve the library.

For a new local site that uses a token file, tell the learner how to open a second terminal on their system. Give a single copyable command that works from any directory, using the actual shell-quoted absolute path. For example, on a Mac, press ⌘ Space, open Terminal and run `cat '/absolute/path/to/lingua-lab/data/.setup_token' && echo`. The final newline keeps the shell prompt separate from the token. Have them paste only the token into the browser. Never request its value or a screenshot.

**After sign-in, teach one short exercise in chat.** Verify which lessons are available. For English, use the **Dictation** link under **Ten Quiet Minutes** on **Today** so they can listen before seeing the transcript. Starter material is fixed even if the learner selected a beginner level. Have them listen, type the words they can catch and check the result. Accept a few words on a first attempt. Mention replay, shadowing and retelling. For reading, open an article in their study language, select an underlined word, save it and show where to review vocabulary and grammar. If examples are missing, explain **Studio → Jobs → Example lessons**. Only English has a listening demo. For a language with no examples, explain how to create the first lesson in Step 4. Never claim to have opened an unverified lesson.

**Alternative API setup for users who request it.** Use a private interactive Bash session. Keep the same shell for Steps 3–5. Every write needs `X-LinguaLab-Request: 1`. Setup and login set the `lingualab_session` cookie. Store it only in a temporary file outside the repository.

```bash
set +x
umask 077
JAR=$(mktemp)
trap 'rm -f "$JAR"' EXIT
api() {
  local method=$1 path=$2
  shift 2
  curl -fsS -b "$JAR" -H 'X-LinguaLab-Request: 1' \
    -H 'Content-Type: application/json' -X "$method" "$BASE$path" "$@"
}
```

For first setup only, set `TOKEN` on the server host. If configured explicitly, use `read -rs -p 'Setup token: ' TOKEN`. Otherwise choose the command for your path.

```bash
# Path A, from the project root. Use the server’s actual data directory.
TOKEN=$(<"${DATA_DIR:-./data}/.setup_token")
```

```bash
# Path B
TOKEN=$(docker compose exec -T lingualab cat /data/.setup_token)
```

Have the user enter credentials privately. The setup request inherits site and language defaults from Step 2. On success, check for `user.role == "owner"` before proceeding.

```bash
read -rp 'Owner username: ' OWNER
IFS= read -rsp 'Owner password (8+ characters): ' PASS
printf '\n'
if [[ $(api GET /api/config | jq -r '.needsSetup') == true ]]; then
  printf '%s\n' "$PASS" "$TOKEN" | jq -Rn --arg u "$OWNER" '{username:$u,password:input,setupToken:input}' |
    api POST /api/auth/setup -c "$JAR" --data-binary @-
else
  printf '%s\n' "$PASS" | jq -Rn --arg u "$OWNER" '{username:$u,password:input}' |
    api POST /api/auth/login -c "$JAR" --data-binary @-
fi
unset PASS TOKEN
```

Before importing personal material, check the effective access settings. Saved values take precedence over environment defaults. If an existing site allows guests or open registration, make sure that audience is intended before adding personal content. Keep existing access choices unless the owner requests a change.

```bash
api GET /api/studio/settings | jq '.settings | {publicRead,allowRegistration}'
```

If setup returns a seedWarning, the owner account is active. Retry adding the missing lessons from Studio → Jobs.

### Custom language only

For targets outside `de`, `en`, `ja`, `fr`, `es`, check `GET /api/profiles` first. If absent, guide the signed-in owner through adding it in Studio. Use the following API example only for an authorized API session. Use a lowercase code, include the chosen level in `levels`, and adapt the script, segmentation, captions, speech language and grammar hints.

```bash
api POST /api/studio/profiles --data-binary @- <<'JSON'
{
  "code": "it", "name": "Italian", "nativeName": "Italiano",
  "direction": "ltr", "wordSegmentation": "whitespace", "caseSensitiveDictation": false,
  "specialChars": {"lower":["à","è","é","ì","ò","ù"],"upper":["À","È","É","Ì","Ò","Ù"]},
  "fontFamily": "serif-latin", "defaultLevel": "B1", "levels": ["A1","A2","B1","B2","C1","C2"],
  "captionLangs": ["it","it-IT"], "whisperLang": "it", "stripArticlePattern": "",
  "grammarCategories": [{"id":"verbs","label":{"en":"Verbs","zh":"动词"}}],
  "promptHints": "Give infinitives and explain tense and agreement in context."
}
JSON
```

### Set the requested level and seed

Owner setup keeps a valid configured level, falling back to the profile default. If the target or level differs from the user's choice, update both after profile creation. Replace `ja` and `N3-N2` below (for example, `it` and `B1`). On HTTP 409, refresh settings and check the changes before retrying.

```bash
api GET /api/studio/settings |
  jq '{expectedVersion:.settings.settingsVersion,defaultTargetLang:"ja",defaultLevel:"N3-N2"}' |
  api PUT /api/studio/settings --data-binary @- | jq '.settings | {defaultTargetLang,defaultLevel}'
```

For built-ins, send `{"languages":["<lang>"]}`. Add `"en"` for the English reading lesson and WAV listening demo, e.g. `["ja","en"]`. Custom languages have no bundled lessons. Use Step 4 for their first lesson.

```bash
api POST /api/studio/examples/seed -d '{"languages":["ja"]}'
```

## Step 4 — Pick YouTubers & import real materials

Give a brief explanation even if the learner starts with examples only. A coding assistant can install the site without configuring a model for lessons. Explain where to configure AI, paste a text or URL, add audio or a podcast and check **Studio → Jobs**. Mention **Studio → Sources** for automatic YouTube lessons. Describe what a cloud provider receives and any potential costs before using one. Keep keys out of chat.

Only import material or enable subscriptions the learner chose.
- **If they chose Option A (bring their own):** accept their YouTuber `@handle`s (e.g. `@creator`), channel URLs, video URLs, podcast RSS feeds, article URLs, or raw text. Confirm which ones should be one-off imports vs recurring subscriptions.
- **If they chose Option B (discover together):** recommend 3–5 YouTubers, podcasts, and reading sites matched to their language, level, and hobbies, explaining the fit in one line each. Prefer 2–6 minute YouTube clips with accurate native-language captions, clearly spoken podcasts with RSS, and clean blog or news articles. **Wait for the learner to pick which ones they want** before importing or subscribing.
- **If they chose Option C:** keep the starter examples and show them **Studio → Import** and **Studio → Sources** (`@handle` or URL) for adding their own later.

Check `hasLlmConfigured` in `/api/config` before importing or enabling subscriptions. Podcasts and videos without usable captions need [speech recognition](SELF_HOSTING.md#6-asr-speech-to-text-recipes). Use **Studio → Import** or **Studio → Sources**, or run only the relevant calls below. Replace placeholders with approved values and JSON-encode user input.

```bash
api POST /api/studio/import/youtube -d '{"url":"<video-url>","targetLang":"ja","nativeLang":"zh-CN","level":"N3-N2","includeListening":true,"includeReading":true}'
api POST /api/studio/import/web -d '{"url":"<article-url>","targetLang":"ja","nativeLang":"zh-CN","level":"N3-N2"}'
api POST /api/studio/import/text -d '{"text":"<user-approved-text>","targetLang":"ja","nativeLang":"zh-CN","level":"N3-N2"}'
api POST /api/studio/import/podcast -d '{"feedUrl":"<rss-url>","episodeGuid":"<episode-guid>","targetLang":"ja","nativeLang":"zh-CN","level":"N3-N2"}'
api POST /api/studio/sources -d '{"kind":"rss_reading","name":"<feed-name>","url":"<rss-url>","targetLang":"ja","nativeLang":"zh-CN","level":"N3-N2","checkIntervalHours":24,"enabled":true}'
```

Other source kinds are `youtube_channel` and `podcast_rss`. For each HTTP 202 import, poll `api GET /api/studio/jobs/<job-id>` with the returned `job.id` until `job.status` is `succeeded` or `failed`. Open a resulting lesson from **Studio → Jobs** or report the specific failure. Check subscriptions with `GET /api/studio/sources`.

### Turn new YouTube videos into listening lessons

Skip this step if the learner declined subscriptions. For each requested channel, confirm the link or @handle and its check interval in hours. Ask only for missing details. Explain that the first check can import recent uploads and that cloud analysis or transcription may incur charges. Get the learner’s agreement on the provider and automatic imports before enabling them.

Check `GET /api/studio/sources` for existing subscriptions. Compare the normalized channel URLs and study language to avoid duplicates. Preserve existing settings unless the learner asks for a change. For a new channel, set `CHANNEL_NAME`, `CHANNEL_URL` and `CHECK_INTERVAL_HOURS` to that channel’s agreed values. Adapt the language, level and duration limit to the learner’s preferences.

```bash
jq -n --arg name "$CHANNEL_NAME" --arg url "$CHANNEL_URL" \
  --argjson hours "$CHECK_INTERVAL_HOURS" \
  '{kind:"youtube_channel",name:$name,url:$url,targetLang:"ja",nativeLang:"zh-CN",
    level:"N3-N2",maxDurationSec:900,checkIntervalHours:$hours,enabled:true}' |
  api POST /api/studio/sources --data-binary @- |
  jq '.source | {name,url,checkIntervalHours,enabled}'
```

Verify the saved interval and enabled status for each channel. Show the learner **Studio → Sources** to pause a channel and **Studio → Jobs** to see the results. The server must stay running for scheduled checks.

## Step 5 — Final verification and handoff

```bash
curl -fsS "$BASE/api/health" | jq -e '.ok and .db == "ok" and .worker == "ok"'
curl -fsS "$BASE/api/config" | jq '{mode,needsSetup,siteTitle,publicRead,allowRegistration,defaultTargetLang,defaultNativeLang,defaultLevel,hasLlmConfigured}'
```

Confirm `mode: "selfhost"`, `needsSetup: false` and the requested defaults. For API setup, run `api POST /api/auth/logout` and remove the temporary cookie jar with `rm -f "$JAR"`. Remove bootstrap secrets from `.env` after setup and reapply Compose with the same profile.

Finish with a short, reusable guide in the learner’s language, directly in chat. Include the working home and `/studio` links, how to repeat the first exercise, import material, check jobs and pause subscriptions, and anything still pending. Include invitations and where to get help.

Give the working directory, exact stop and restart steps for this installation, and the data directory or volume to back up. Omit secrets from commands. Distinguish closing a browser, closing the assistant or terminal, and stopping the site. If the process depends on this session, say so and give a way to start it independently. Local checks pause during sleep or shutdown. A separate, running server can continue. Tailor the following details to the actual setup.

- **Friends** — In **Studio → Settings → Invite Codes & Members**, choose max uses and expiry, create an invite, and share `/login#invite=<code>` privately. Friends need a reachable site URL.
- **Local** — Explain how to stop the actual process. Give a single restart command starting with `cd` and the quoted absolute project path. To back up, stop the site and copy the entire data directory to a private location outside the repository. On restart, confirm the same `instanceId` and `needsSetup: false` before resuming.
- **Docker** — Use `docker compose stop` and `docker compose up -d`. With Caddy use `docker compose --profile https stop` and `docker compose --profile https up -d`. Keep the data volume.
