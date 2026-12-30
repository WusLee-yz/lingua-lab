# Contributing to Lingua Lab

Thank you for contributing to **Lingua Lab**! Whether you are adding a new Language Profile, improving importers, fixing a dictation edge case, or polishing UI accessibility, this guide walks you through everything you need.

---

## 1. Repository Layout

```text
.
├── profiles/                  # Built-in Language Profile JSON files (de, en, ja, fr, es)
├── public/                    # Static icons & PWA web manifest
├── seed/                      # Legacy MoEngine German starter example seed data
├── src/
│   ├── components/            # Svelte 5 interactive workspaces & Studio UI
│   ├── layouts/               # Astro layout shell & typography
│   ├── lib/                   # Schema compat, FSRS, diff engine, language helpers, adapters
│   ├── pages/                 # Astro routes (/, /reading, /listening, /vocabulary, /grammar, /archive, /login, /studio)
│   └── styles/                # Editorial design tokens & Tailwind CSS v4 styles
├── tests/                     # Vitest frontend unit & compatibility tests
├── server/                    # Self-hosted Python 3.13 FastAPI + SQLite + Worker backend
│   ├── src/lingualab_server/  # API routes, auth, KV, importers, ASR, LLM analyzer, processor, worker
│   └── tests/                 # pytest backend test suite
├── pipeline/                  # Compatible macOS local MoEngine German pipeline (dvl-pipeline)
├── Dockerfile                 # Multi-stage production container (linux/amd64 & linux/arm64)
├── docker-compose.yml         # Self-hosted Compose stack + optional Caddy HTTPS profile
└── SCHEMA.md                  # Schema v2 & v1 KV data specification
```

---

## 2. Adding a New Language Profile

Lingua Lab is language-agnostic by design. Every target language is defined by a JSON **Language Profile** validated strictly by `LanguageProfile` in [server/src/lingualab_server/profiles.py](server/src/lingualab_server/profiles.py) and typed in [src/lib/types.ts](src/lib/types.ts).

### Profile Field Reference

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `code` | `string` | Yes | Lowercase BCP-47 tag matching `^[a-z]{2,8}(-[a-z0-9]{2,8})?$` (e.g., `ko`, `it`, `pt-br`, `ar`) |
| `name` | `string` | Yes | English display name (e.g., `"Korean"`) |
| `nativeName` | `string` | Yes | Native script name (e.g., `"한국어"`) |
| `direction` | `"ltr" \| "rtl"` | Yes | Text direction (`"rtl"` for Arabic, Hebrew, Persian, Urdu, etc.) |
| `wordSegmentation` | `"whitespace" \| "segmenter"` | Yes | Use `"whitespace"` for space-delimited scripts (Latin, Cyrillic, Korean, etc.); use `"segmenter"` for non-spaced scripts like Japanese (`ja`), Chinese (`zh`), or Thai (`th`) so dictation diff & caption chunking use `Intl.Segmenter` / character-aware segmentation |
| `caseSensitiveDictation` | `boolean` | Yes | `true` when capitalization carries grammatical meaning (e.g., German nouns); `false` otherwise |
| `specialChars` | `{ lower: string[], upper: string[] }` | Yes | Quick-insert characters rendered beneath dictation & cloze inputs (use empty arrays if none are needed) |
| `fontFamily` | `"serif-latin" \| "serif-cjk" \| "serif-rtl"` | Yes | Typographic font stack matched to the script |
| `defaultLevel` | `string` | Yes | Default proficiency level — **must appear in `levels`** |
| `levels` | `string[]` | Yes | Non-empty ordered proficiency levels (CEFR, JLPT, TOPIK, HSK, etc.) |
| `captionLangs` | `string[]` | Yes | Non-empty ordered YouTube caption language codes (`^[A-Za-z0-9-]+$`), e.g. `["ko", "ko-KR"]` |
| `whisperLang` | `string` | Yes | Language code passed to Whisper ASR (e.g., `"ko"`, `"it"`, `"pt"`) |
| `stripArticlePattern` | `string` | Yes | Regex string stripped from the beginning of lemmas when sorting/matching (e.g., `"^(il\|lo\|la\|i\|gli\|le\|l['’])\\s*"`), or `""` if the language has no leading articles |
| `grammarCategories` | `Array<{ id, label }>` | Yes | Non-empty list with unique `id`s; `label` maps UI locale (`zh`, `en`) to human-readable category names |
| `promptHints` | `string` | Yes | Pedagogical instructions injected into the LLM prompt (lemma conventions, readings/morphology, and high-value grammar points to explain) |
| `readingAid` | `{ display: "none" \| "ruby", label?: { zh, en } }` | No | Optional inline reading annotation aid (e.g., Japanese furigana `<ruby>`, toggleable via `G`) |
| `dictionaries` | `Array<{ id, label, urlTemplate }>` | No | External dictionary & native-audio lookup links (`https://...{q}`, such as DWDS, Duden, Jisho, Forvo) |
| `diacriticHint` | `boolean` | No | When `true`, dictation treats accent-only mismatches (e.g., French/Spanish) as accepted with visual accent hints unless strict mode is enabled |
| `articleGender` | `{ rules: Array<...> }` | No | Optional noun-article gender badge (`M`/`F`/`N`) and FSRS article quiz (`M`) rules |

### Example: `profiles/it.json` (Italian)

```json
{
  "code": "it",
  "name": "Italian",
  "nativeName": "Italiano",
  "direction": "ltr",
  "wordSegmentation": "whitespace",
  "caseSensitiveDictation": false,
  "specialChars": {
    "lower": ["à", "è", "é", "ì", "ò", "ù"],
    "upper": ["À", "È", "É", "Ì", "Ò", "Ù"]
  },
  "fontFamily": "serif-latin",
  "defaultLevel": "B1-B2",
  "levels": ["A2", "B1", "B1-B2", "B2", "C1"],
  "captionLangs": ["it", "it-IT"],
  "whisperLang": "it",
  "stripArticlePattern": "^((il|lo|la|i|gli|le)\\s+|l['’]\\s*)",
  "grammarCategories": [
    { "id": "verbs_tenses", "label": { "zh": "动词与时态", "en": "Verbs & Tenses" } },
    { "id": "pronouns_clitics", "label": { "zh": "代词与附着代词", "en": "Pronouns & Clitics" } },
    { "id": "subjunctive_mood", "label": { "zh": "虚拟式与语气", "en": "Subjunctive & Mood" } },
    { "id": "prepositions_articles", "label": { "zh": "介词与冠词", "en": "Prepositions & Articles" } },
    { "id": "idioms_syntax", "label": { "zh": "惯用语与句法", "en": "Idioms & Syntax" } }
  ],
  "promptHints": "Give nouns with their definite article and note gender and irregular plurals. Use infinitives for verbs and include pronominal -si where relevant. Explain articulated prepositions, clitic pronouns and congiuntivo triggers in context."
}
```

### Testing a Custom Profile vs. Contributing a Built-In Profile

- **Test locally without code changes**: Upload your JSON via `/studio` (calls `POST /api/studio/profiles`), or drop `<code>.json` into `<DATA_DIR>/profiles/` and restart `lingualab-server`.
- **Contribute a new built-in language via PR**:
  1. Add `profiles/<code>.json` (use [profiles/de.json](profiles/de.json) and [profiles/ja.json](profiles/ja.json) as references).
  2. Register `"<code>"` in [profiles/index.json](profiles/index.json).
  3. Import and add it to `BUILTIN_LANGUAGE_PROFILES` in [src/lib/languages.ts](src/lib/languages.ts) (if the language requires `Intl.Segmenter`, also verify `usesWordSegmenter()`).
  4. Add the matching fallback entry to `DEFAULTS` in [server/src/lingualab_server/profiles.py](server/src/lingualab_server/profiles.py) so standalone Python installs work offline.
  5. *(Optional)* Add an original, copyright-free starter reading lesson in [server/src/lingualab_server/examples.py](server/src/lingualab_server/examples.py).
  6. Run all frontend and server tests to verify validation and rendering.

---

## 3. Local Development Setup

### Prerequisites
- **Node.js 24+** and `npm`
- **Python 3.13+** and [`uv`](https://docs.astral.sh/uv/)
- **`ffmpeg`** (for audio duration inspection / audio extraction in `yt-dlp`)

### Running the Frontend

```bash
npm ci
npm run dev
```

This launches the Astro dev server (default `http://localhost:4321`) for fast UI iteration.

### Running the Self-Hosted Backend

Build the frontend once (or after frontend changes) so FastAPI can serve static assets and API routes from a single origin on `http://localhost:8080`:

```bash
npm run build

cd server
uv sync
HOST=127.0.0.1 PUBLIC_READ=false DATA_DIR=./data STATIC_DIR=../dist PROFILES_DIR=../profiles uv run lingualab-server
```

You can also create a `.env` file or export `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`, etc. before running `uv run lingualab-server`.

### Running the MoEngine Local Pipeline (Optional)

```bash
cd pipeline
uv sync
uv run dvl-pipeline --help
```

See [pipeline/README.md](pipeline/README.md) for MoEngine pipeline usage.

For the self-hosted server, manage starter lessons in **Studio → Jobs**. For legacy MoEngine demos, use Node 24 and a disposable test account. Preview with `scripts/seed-example.sh --app APP --user USER` or `scripts/clear-example.sh --app APP --user USER`. Both commands refuse to change any collection that differs from the bundled sample. Pause other writers before adding `--apply`. The scripts print the path to a private temporary backup. The CLI cannot update multiple keys atomically.

---

## 4. Running Tests & Checks

CI runs all four checks below on every push and pull request (see [.github/workflows/ci.yml](.github/workflows/ci.yml)). Please run them locally before opening a PR:

```bash
# 1. Frontend typecheck, unit tests, and production build
npm run check && npm test && npm run build

# 2. Self-hosted Python server test suite
(cd server && uv sync --frozen && uv run pytest -v)

# 3. MoEngine local pipeline test suite (verifies backward compatibility)
(cd pipeline && uv sync --frozen && uv run pytest -v)

# 4. Production Docker image build (optional but recommended when changing build/server files)
docker build -t lingualab:dev .
```

---

## 5. Pull Request Guidelines

To check staged changes for secrets, run `pre-commit install` from the repository root after installing [pre-commit](https://pre-commit.com/). This enables the pinned Gitleaks hook in your local checkout. With the Gitleaks binary installed, run `gitleaks git --pre-commit --redact --staged` for a one-time check.

- **Keep changes focused**: Prefer small, self-contained PRs with a clear description of the problem and solution.
- **Preserve Schema v1 compatibility**: Never break reading legacy MoEngine German KV records (`textDe`, `translationZh`, `meaningZh`, `youtubeId` without `media`, omitted `targetLang`/`nativeLang`). Refer to [SCHEMA.md](SCHEMA.md).
- **Add tests**: Cover new API routes, importer edge cases, language rules, or schema normalizers with `pytest` or `vitest` tests.
- **No secrets or copyrighted fixtures**: Never commit `.env`, `cookies.txt`, SQLite databases, API keys, or copyrighted third-party transcripts/articles. Use short original sample texts in tests and examples.
- **License**: All contributions are licensed under the project's [MIT License](LICENSE).
