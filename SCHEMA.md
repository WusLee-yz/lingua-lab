# Lingua Lab — KV JSON Schema Specification (`SCHEMA.md`)

This document defines the exact JSON schemas for all **6 KV key groups** shared between the frontend, the **Self-Hosted Server** (Schema v2, multi-language), and **MoEngine** (Schema v1 legacy German stores & dual-compatible deployments).

---

## 1. Storage Scopes & Backend Compatibility

Lingua Lab uses the same 6 logical KV keys across both supported backends:

| Mode | Shared Content (`app` scope) | Personal State (`user` scope) | Transport |
| --- | --- | --- | --- |
| **Self-Hosted (`mode: "selfhost"`)** | SQLite `kv_app` table (`content/*`) | SQLite `kv_user` table (`state/*`, isolated per `user_id`) | `GET/PUT/DELETE /api/kv/{scope}/{key}` with optimistic locking (`ifVersion` / `If-Match` -> `412 version_conflict`) |
| **MoEngine (`mode: "moengine"`)** | `kv('app')` (`access: public`, `kv.app_write: members`, `≤ 1 MiB` per key) | `kv('user')` (isolated per MoEngine account) | MoEngine JS SDK & `moe kv` CLI |

### Six KV Key Groups

| KV Key | Scope | Maintained By | Purpose |
| --- | --- | --- | --- |
| `content/index` | `app` | Studio / Pipeline | Lightweight catalog of all lessons and optional `currentIssue` metadata (used by `Today` and `Archive`) |
| `content/lesson/<id>` | `app` | Studio / Pipeline | Full payload for one lesson (`R-NNN` for reading, `EP-NN` for listening) |
| `content/grammar-rules` | `app` | Studio / Pipeline | Grammar catalog: formulas, explanations, corpus occurrences, and optional custom `drills[]` |
| `state/progress` | `user` | Frontend sync | Reading completion, listening `lastSegmentIndex`, completed & bookmarked (`★`) segments, dictation results, daily `R/L/V` study log |
| `state/vocab` | `user` | Frontend sync | Personal vocabulary deck, FSRS scheduling parameters, source sentence provenance, personal notes, and deletion tombstones |
| `state/grammar` | `user` | Frontend sync | Per-rule 3-state mastery (`unmastered` / `watch` / `mastered`) and dictation error references |

---

## 2. Schema v2 vs. Schema v1 (MoEngine Backward Compatibility)

Schema v2 generalizes the original German-only MoEngine Schema v1 into a **language-agnostic, multi-media** specification while keeping **100% read compatibility** with existing v1 KV stores.

### Key Additions in Schema v2

1. **`schemaVersion: 2`** (v1 payloads have `schemaVersion: 1`; both are valid).
2. **Explicit language pair** on lessons, summaries, grammar rules, and vocab entries:
   - `targetLang` (BCP-47 / Language Profile code, e.g., `"de"`, `"en"`, `"ja"`, `"fr"`, `"es"`). Defaults to `"de"` when omitted in v1.
   - `nativeLang` (learner explanation language, e.g., `"zh-CN"`, `"en"`). Defaults to `"zh-CN"` when omitted in v1.
3. **Expanded `sourcePlatform` enum**:
   - v1: `"X" | "YouTube"`
   - v2: `"X" | "YouTube" | "Web" | "RSS" | "Text" | "Podcast" | "Audio"`
4. **Unified `media` object (`MediaSource`)** on `ListeningLesson` (plus `mediaKind?: "youtube" | "audio"` on `LessonSummary`):
   - YouTube: `{ "kind": "youtube", "youtubeId": "oOk01r2eoc0" }`
   - Uploaded / Podcast Audio: `{ "kind": "audio", "audioUrl": "/api/media/<media_id>", "mimeType": "audio/mpeg" }`
   - `ListeningLesson.youtubeId` is still mirrored when `media.kind === "youtube"` and set to `""` when `media.kind === "audio"`.
5. **Optional `reading` field** on vocab items (e.g., kana furigana for Japanese, pinyin, or IPA) and optional `title` on `ReadingLesson`.
6. **Open `GrammarRule.category`**: Accepts any category `id` defined in the target language's Language Profile (`profiles/<code>.json`), rather than being restricted to the 5 German categories.

### Canonical v2 Fields ↔ Legacy v1 Aliases

Both `server/src/lingualab_server/models.py` (Python/Pydantic) and `src/lib/schema-compat.ts` (TypeScript) normalize incoming v1 and v2 documents identically:

| Object | Schema v2 Canonical Field | Legacy v1 Alias (MoEngine) | Default When Omitted |
| --- | --- | --- | --- |
| `LessonSummary`, `ReadingLesson`, `ListeningLesson`, `GrammarRule`, `VocabEntry` | `targetLang` | *(omitted)* | `"de"` |
| `LessonSummary`, `ReadingLesson`, `ListeningLesson`, `GrammarRule`, `VocabEntry` | `nativeLang` | *(omitted)* | `"zh-CN"` |
| `ReadingLesson`, `ListeningSegment` | `text` | `textDe` | — |
| `ReadingLesson`, `ListeningSegment`, `GrammarOccurrence`, `GrammarCustomDrill`, `VocabSourceRef` | `translation` | `translationZh` | — |
| `ListeningLesson` | `media` | `youtubeId` | `{ "kind": "youtube", "youtubeId": "<id>" }` when `youtubeId` is non-empty |
| `LessonVocabItem`, `VocabEntry` | `meaning` | `meaningZh` | — |
| `Collocation` | `target`, `native` | `de`, `zh` | — |
| `LessonGrammarNote` | `explanation`, `clozeHint` | `explanationZh`, `clozeHintZh` | — |
| `GrammarRule` | `summary`, `points`, `pitfalls` | `summaryZh`, `pointsZh`, `pitfallsZh` | — |
| `GrammarOccurrence` | `sentence`, `clozeHint` | `sentenceDe`, `clozeHintZh` | — |
| `GrammarCustomDrill` | `answer`, `hint` | `answerDe`, `hintZh` | — |
| `VocabSourceRef`, `DictationGrammarErrorRef` | `sentence` | `sentenceDe` | — |
| `DictationGrammarErrorRef` | `targetLang` | *(omitted)* | `"de"` |

**Precedence & Serialization Rules**:
- Canonical v2 fields always win over v1 aliases if both are present (including intentional empty strings or empty lists).
- The self-hosted server validates both v1 and v2 inputs and always serializes clean canonical v2 JSON (`exclude_none=True`).
- The frontend normalizer (`normalizeContentIndex`, `normalizeLessonContent`, `normalizeGrammarRulesStore`, `normalizeVocabState`, `normalizeGrammarUserState`) populates in-memory aliases so existing MoEngine deployments work with zero data migration.

---

## 3. Exact Schema v2 JSON Reference

### 3.1 `content/index`

```json
{
  "schemaVersion": 2,
  "updatedAt": "2026-12-16T08:00:00.000Z",
  "currentIssue": {
    "number": 42,
    "date": "2026-12-16",
    "readingId": "R-042",
    "listeningId": "EP-14"
  },
  "lessons": [
    {
      "id": "R-042",
      "type": "reading",
      "date": "2026-12-16",
      "targetLang": "ja",
      "nativeLang": "zh-CN",
      "title": "地域の小さな図書館が再び集いの場に",
      "leadText": "地域の小さな図書館が、世代を超えて交流できる静かな居場所として見直されている。",
      "searchText": "地域の小さな図書館が、世代を超えて交流できる静かな居場所として見直されている。",
      "topic": "地域社会",
      "sourceName": "LinguaLab Web",
      "sourcePlatform": "Web",
      "wordCount": 54,
      "keywordCount": 4,
      "isExample": false
    },
    {
      "id": "EP-14",
      "type": "listening",
      "date": "2026-12-16",
      "targetLang": "de",
      "nativeLang": "zh-CN",
      "title": "Energiepreise, Mittelstand und politischer Reformbedarf",
      "leadText": "Viele Bürger fragen sich, wie bezahlbare Energie in Zukunft gesichert werden soll.",
      "searchText": "Viele Bürger fragen sich, wie bezahlbare Energie in Zukunft gesichert werden soll.",
      "topic": "Energie",
      "sourceName": "Beispielkanal",
      "sourcePlatform": "YouTube",
      "mediaKind": "youtube",
      "segmentCount": 18,
      "durationSec": 420,
      "isExample": false
    },
    {
      "id": "EP-15",
      "type": "listening",
      "date": "2026-12-16",
      "targetLang": "en",
      "nativeLang": "zh-CN",
      "title": "Morning Reading Habits in Modern Cities",
      "leadText": "Even ten minutes of focused reading before checking messages can steady your attention.",
      "searchText": "Even ten minutes of focused reading before checking messages can steady your attention.",
      "topic": "Daily Habits",
      "sourceName": "City Audio Journal",
      "sourcePlatform": "Podcast",
      "mediaKind": "audio",
      "segmentCount": 6,
      "durationSec": 185.4,
      "isExample": false
    }
  ]
}
```

- `currentIssue` (optional): When omitted, `Today` selects the latest reading and listening lessons automatically.
- `lessons[]`: Ordered newest-first; IDs must be unique and match `^R-[0-9]{3,}$` (`reading`) or `^EP-[0-9]{2,}$` (`listening`).
- `lessons[].searchText` (optional): Full reading text or space-joined listening segment texts for client-side Archive search. On MoEngine, ensure total `content/index` size stays `≤ 1 MiB`.

---

### 3.2 `content/lesson/<id>` — Reading (`type: "reading"`)

```json
{
  "schemaVersion": 2,
  "id": "R-042",
  "type": "reading",
  "kind": "short",
  "date": "2026-12-16",
  "publishedAt": "2026-12-16T07:15:00Z",
  "targetLang": "ja",
  "nativeLang": "zh-CN",
  "sourceName": "LinguaLab Web",
  "sourcePlatform": "Web",
  "sourceLabel": "Web Article",
  "sourceUrl": "https://example.org/articles/library",
  "title": "地域の小さな図書館が再び集いの場に",
  "topic": "地域社会",
  "wordCount": 54,
  "text": "地域の小さな図書館が、世代を超えて交流できる静かな居場所として見直されている。",
  "translation": "社区里的小型图书馆正作为跨越世代交流的安静空间而重新受到重视。",
  "vocab": [
    {
      "id": "minaoshu",
      "lemma": "見直す",
      "reading": "みなおす",
      "surfaceForms": ["見直されている"],
      "pos": "動詞",
      "morphology": "五段他動詞（受身進行：見直されている）",
      "meaning": "重新审视、重新评价",
      "collocations": [
        { "target": "役割を見直す", "native": "重新审视其作用" }
      ]
    }
  ],
  "grammarNotes": [
    {
      "ruleId": "G-12",
      "title": "〜として",
      "explanation": "表示身份、立场或定位，相当于“作为……”。",
      "highlightSpan": "静かな居場所として",
      "clozeTarget": "として",
      "clozeHint": "表示“作为”的助词结构"
    }
  ],
  "isExample": false
}
```

- `kind`: `"short"` (default when omitted) or `"article"` (long-form web/text imports).
- Optional rendering fallbacks:
  - When `grammarNotes` is omitted or `[]`, the grammar notes panel is hidden.
  - When `vocab[].reading`, `vocab[].morphology`, or `vocab[].collocations` are omitted or empty, those sub-fields are omitted cleanly.

---

### 3.3 `content/lesson/<id>` — Listening (`type: "listening"`)

#### Example A: YouTube Video (`media.kind: "youtube"`)

```json
{
  "schemaVersion": 2,
  "id": "EP-14",
  "type": "listening",
  "date": "2026-12-16",
  "targetLang": "de",
  "nativeLang": "zh-CN",
  "sourceName": "Beispielkanal",
  "sourcePlatform": "YouTube",
  "media": {
    "kind": "youtube",
    "youtubeId": "oOk01r2eoc0"
  },
  "youtubeId": "oOk01r2eoc0",
  "youtubeUrl": "https://www.youtube.com/watch?v=oOk01r2eoc0",
  "title": "Energiepreise, Mittelstand und politischer Reformbedarf",
  "topic": "Energie",
  "durationSec": 420,
  "segments": [
    {
      "index": 1,
      "id": "EP-14#01",
      "startSec": 10.0,
      "endSec": 22.5,
      "text": "Viele Bürger fragen sich, wie bezahlbare Energie in Zukunft gesichert werden soll.",
      "translation": "许多民众都在问，未来究竟该如何保障可负担的能源供应。",
      "skeletonWords": ["Viele Bürger", "fragen sich", "bezahlbare Energie", "gesichert werden"],
      "vocab": [],
      "grammarNotes": []
    }
  ],
  "isExample": false
}
```

#### Example B: Uploaded / Podcast Audio (`media.kind: "audio"`)

```json
{
  "schemaVersion": 2,
  "id": "EP-15",
  "type": "listening",
  "date": "2026-12-16",
  "targetLang": "en",
  "nativeLang": "zh-CN",
  "sourceName": "City Audio Journal",
  "sourcePlatform": "Podcast",
  "media": {
    "kind": "audio",
    "audioUrl": "/api/media/med_a1b2c3d4e5f6.mp3",
    "mimeType": "audio/mpeg"
  },
  "youtubeId": "",
  "title": "Morning Reading Habits in Modern Cities",
  "topic": "Daily Habits",
  "durationSec": 185.4,
  "segments": [
    {
      "index": 1,
      "id": "EP-15#01",
      "startSec": 0.0,
      "endSec": 7.8,
      "text": "Even ten minutes of focused reading before checking messages can steady your attention.",
      "translation": "在查看消息前哪怕专注阅读十分钟，也能让注意力沉静下来。",
      "skeletonWords": ["ten minutes", "focused reading", "steady your attention"],
      "vocab": [],
      "grammarNotes": []
    }
  ],
  "isExample": false
}
```

- `segments[].index`: 1-based contiguous integer (`1..N`); `segments[].id` must match `<lessonId>#<index:02d>`.
- `segments[]` must be monotonically ordered (`endSec > startSec`, no negative overlap).
- Audio URLs under `/api/media/{media_id}` are served with HTTP `206 Partial Content` (`Accept-Ranges: bytes`) for accurate segment seeking and looping.

---

### 3.4 `content/grammar-rules`

```json
{
  "schemaVersion": 2,
  "updatedAt": "2026-12-16T08:00:00.000Z",
  "rules": [
    {
      "id": "G-01",
      "targetLang": "de",
      "nativeLang": "zh-CN",
      "title": "lassen + sich + Infinitiv",
      "category": "passive_alt",
      "summary": "被动替代结构，表示“某事能够/无法被做”",
      "formula": "Subjekt (Sache) + lässt/lassen + sich + (nicht) + Infinitiv",
      "points": ["用法要点 1", "用法要点 2"],
      "pitfalls": ["易错对比 1"],
      "occurrences": [
        {
          "id": "occ-R-042-G-01",
          "lessonId": "R-042",
          "lessonType": "reading",
          "sentence": "Die wirtschaftliche Lage lässt sich nicht länger schönreden.",
          "translation": "当前的经济形势已无法再被粉饰太平。",
          "highlightSpan": "lässt sich nicht länger schönreden",
          "clozeTarget": "lässt sich nicht länger schönreden",
          "clozeHint": "无法再被粉饰"
        }
      ],
      "drills": [
        {
          "id": "drill-G-01-1",
          "promptBefore": "Das Problem ",
          "promptAfter": " schnell lösen.",
          "answer": "lässt sich",
          "translation": "这个问题可以迅速解决。",
          "hint": "被动替代结构（单数）"
        }
      ],
      "isExample": false
    }
  ]
}
```

- `category`: Must match one of the `grammarCategories[].id` entries in the rule's target Language Profile (e.g., for `de`: `verbs_tenses`, `syntax_clauses`, `passive_alt`, `subjunctive`, `prepositions_case`; for `ja`: `particles`, `verb_conjugation`, `keigo_style`, `clause_connectors`, `expressions_nuance`).

---

### 3.5 `state/progress` (User-Scoped, Maintained by Frontend)

```json
{
  "schemaVersion": 2,
  "updatedAt": "2026-12-16T08:00:00.000Z",
  "lessons": {
    "EP-14": {
      "lessonId": "EP-14",
      "type": "listening",
      "completed": false,
      "lastSegmentIndex": 6,
      "completedSegments": [1, 2, 3, 4, 5],
      "bookmarkedSegments": [2, 6],
      "dictationResults": {
        "1": {
          "lastInput": "Viele Bürger fragen sich, wie bezahlbare Energie in Zukunft gesichert werden soll.",
          "passed": true,
          "errorCount": 0,
          "diacriticHint": true,
          "updatedAt": "2026-12-16T08:00:00.000Z"
        }
      },
      "updatedAt": "2026-12-16T08:00:00.000Z"
    }
  },
  "studyLog": {
    "2026-12-16": { "date": "2026-12-16", "r": true, "l": false, "v": true }
  }
}
```

---

### 3.6 `state/vocab` (User-Scoped, Maintained by Frontend)

```json
{
  "schemaVersion": 2,
  "updatedAt": "2026-12-16T08:00:00.000Z",
  "items": {
    "reformbedarf": {
      "id": "reformbedarf",
      "targetLang": "de",
      "nativeLang": "zh-CN",
      "lemma": "der Reformbedarf",
      "pos": "Nomen (m.)",
      "morphology": "Pl. selten",
      "meaning": "改革需求、亟待改革之处",
      "collocations": [{ "target": "dringender Reformbedarf", "native": "迫切的改革需求" }],
      "note": "Personal note (optional)",
      "noteUpdatedAt": "2026-12-16T08:00:00.000Z",
      "sources": [
        {
          "lessonId": "R-042",
          "lessonType": "reading",
          "sentence": "Gerade jetzt besteht dringender Reformbedarf.",
          "translation": "正是在当下，存在迫切的改革需求。",
          "matchedTerm": "Reformbedarf"
        }
      ],
      "fsrs": {
        "state": "review",
        "stability": 3.2,
        "difficulty": 5.1,
        "elapsedDays": 3,
        "scheduledDays": 3,
        "reps": 2,
        "lapses": 0,
        "due": "2026-12-19T08:00:00.000Z",
        "lastReview": "2026-12-16T08:00:00.000Z"
      },
      "fsrsUpdatedAt": "2026-12-16T08:00:00.000Z",
      "createdAt": "2026-12-10T08:00:00.000Z",
      "updatedAt": "2026-12-16T08:00:00.000Z"
    }
  },
  "deletedItems": {
    "old-word-id": "2026-12-15T12:00:00.000Z"
  }
}
```

- `deletedItems` (optional): Maps removed vocab ID -> ISO 8601 deletion timestamp for conflict-free multi-device merging. A deletion wins if its timestamp is `>=` the entry's `updatedAt`.
- `noteUpdatedAt` and `fsrsUpdatedAt` allow note edits, FSRS reviews, and progress resets to merge independently while deduplicating `sources[]` by `(lessonId, segmentIndex, sentence)`.

---

### 3.7 `state/grammar` (User-Scoped, Maintained by Frontend)

```json
{
  "schemaVersion": 2,
  "updatedAt": "2026-12-16T08:00:00.000Z",
  "mastery": {
    "G-01": "watch",
    "G-02": "unmastered"
  },
  "masteryUpdatedAt": {
    "G-01": "2026-12-16T08:00:00.000Z"
  },
  "dictationErrors": [
    {
      "id": "err-EP-14-2-G-01",
      "targetLang": "de",
      "ruleId": "G-01",
      "lessonId": "EP-14",
      "segmentIndex": 2,
      "sentence": "...",
      "userAttempt": "...",
      "recordedAt": "2026-12-16T08:00:00.000Z"
    }
  ]
}
```

- `masteryUpdatedAt` (optional): Per-rule ISO 8601 modification timestamps for conflict-free merging; falls back to document `updatedAt` when omitted in v1 payloads. Adding a dictation error does not alter unrelated rule timestamps.

---

### 3.8 Full JSON Export (`FullBackupExport`)

The in-app JSON export uses the following structure. The current web UI only supports export.

```json
{
  "exportedAt": "2026-12-16T08:00:00.000Z",
  "app": "lingua-lab",
  "schemaVersion": 2,
  "user": { "id": 1, "username": "owner" },
  "kv": {
    "content/index": { "...": "..." },
    "content/lessons": { "R-042": { "...": "..." } },
    "content/grammar-rules": { "...": "..." },
    "state/progress": { "...": "..." },
    "state/vocab": { "...": "..." },
    "state/grammar": { "...": "..." }
  }
}
```

Legacy exports can have `"app": "deutsch-video-lab"` and `"schemaVersion": 1`.

---

## 4. API & CLI Operations

### 4.1 Self-Hosted REST KV API

Authenticated session cookies are required for writes (`owner` for `app` scope; any logged-in user for their own `user` scope):

```bash
# Read shared catalog (public when PUBLIC_READ=true)
curl -fsS http://localhost:8080/api/kv/app/content/index

# Write with optimistic concurrency check (returns 412 version_conflict if stale)
curl -X PUT http://localhost:8080/api/kv/user/state/progress \
  -H "Content-Type: application/json" \
  -b cookies.jar \
  -d '{"value": { ... }, "ifVersion": "4"}'
```

Starter examples can be seeded or cleared cleanly via `/studio` (or `POST /api/studio/examples/seed` and `POST /api/studio/examples/clear`).

### 4.2 Legacy MoEngine CLI (`moe kv`)

Existing MoEngine deployments continue to work unchanged with v1 or v2 payloads:

```bash
# 1. Publish lesson payload(s)
moe kv set content/lesson/R-043 - < ./daily/R-043.json
moe kv set content/lesson/EP-15 - < ./daily/EP-15.json

# 2. Update aggregated grammar rules
moe kv set content/grammar-rules - < ./daily/grammar-rules.json

# 3. Atomically update catalog index last
moe kv set content/index - < ./daily/index.json

# 4. Inspect app-scoped or user-scoped keys
moe kv ls
moe kv ls --user <username>
moe kv set --user <username> state/progress - < ./backup/progress.json
```

For MoEngine example data management:

```bash
./scripts/seed-example.sh demo-app --user demo-user
./scripts/clear-example.sh demo-app --user demo-user
```

---

## 5. Legacy Schema v1 Reference (MoEngine `dvl-pipeline`)

The local `pipeline/` (`dvl-pipeline`) package continues to emit strict Schema v1 German payloads for existing MoEngine deployments. The frontend `schema-compat.ts` layer and the self-hosted backend both accept these payloads seamlessly without migration:

### 5.1 v1 `content/index`

```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-12-16T08:00:00.000Z",
  "currentIssue": {
    "number": 1,
    "date": "2026-12-16",
    "readingId": "R-001",
    "listeningId": "EP-01"
  },
  "lessons": [
    {
      "id": "R-001",
      "type": "reading",
      "date": "2026-12-16",
      "title": "Der Wochenmarkt öffnet wieder früher",
      "leadText": "Am Samstag öffnen die Stände schon um sieben Uhr.",
      "topic": "Alltag",
      "sourceName": "DEUTSCH LAB",
      "sourcePlatform": "YouTube",
      "wordCount": 9,
      "keywordCount": 1
    },
    {
      "id": "EP-01",
      "type": "listening",
      "date": "2026-12-16",
      "title": "Kurzer Tagesrückblick",
      "leadText": "Die neue Bahnlinie spart zehn Minuten.",
      "topic": "Verkehr",
      "sourceName": "DEUTSCH LAB",
      "sourcePlatform": "YouTube",
      "segmentCount": 1,
      "durationSec": 6
    }
  ]
}
```

### 5.2 v1 `content/lesson/R-001`

```json
{
  "schemaVersion": 1,
  "id": "R-001",
  "type": "reading",
  "kind": "short",
  "date": "2026-12-16",
  "sourceName": "DEUTSCH LAB",
  "sourcePlatform": "YouTube",
  "topic": "Alltag",
  "wordCount": 9,
  "textDe": "Am Samstag öffnen die Stände schon um sieben Uhr.",
  "translationZh": "周六摊位早上七点就开张了。",
  "vocab": [
    {
      "id": "stand",
      "lemma": "der Stand",
      "surfaceForms": ["Stände"],
      "pos": "Nomen (m.)",
      "morphology": "Pl. die Stände",
      "meaningZh": "摊位",
      "collocations": [{ "de": "einen Stand öffnen", "zh": "开张一个摊位" }]
    }
  ],
  "grammarNotes": [
    {
      "ruleId": "G-01",
      "title": "Zeitangaben mit am und um",
      "explanationZh": "星期前用 am，具体钟点前用 um。",
      "highlightSpan": "Am Samstag",
      "clozeTarget": "Am Samstag",
      "clozeHintZh": "在周六"
    }
  ]
}
```

### 5.3 v1 `content/lesson/EP-01`

```json
{
  "schemaVersion": 1,
  "id": "EP-01",
  "type": "listening",
  "date": "2026-12-16",
  "sourceName": "DEUTSCH LAB",
  "sourcePlatform": "YouTube",
  "youtubeId": "dQw4w9WgXcQ",
  "title": "Kurzer Tagesrückblick",
  "topic": "Verkehr",
  "durationSec": 6,
  "segments": [
    {
      "index": 1,
      "id": "EP-01#01",
      "startSec": 0,
      "endSec": 6,
      "textDe": "Die neue Bahnlinie spart zehn Minuten.",
      "translationZh": "新铁路线能节省十分钟。",
      "skeletonWords": ["Bahnlinie", "spart"]
    }
  ]
}
```

### 5.4 v1 `content/grammar-rules`

```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-12-16T08:00:00.000Z",
  "rules": [
    {
      "id": "G-01",
      "title": "Zeitangaben mit am und um",
      "category": "prepositions_case",
      "summaryZh": "星期与具体时刻的介词搭配",
      "formula": "am + Wochentag / um + Uhrzeit",
      "pointsZh": ["星期和一天中的时段通常用 am。", "具体整点或时刻使用 um。"],
      "occurrences": [
        {
          "id": "occ-R-001-G-01",
          "lessonId": "R-001",
          "lessonType": "reading",
          "sentenceDe": "Am Samstag öffnen die Stände schon um sieben Uhr.",
          "translationZh": "周六摊位早上七点就开张了。",
          "highlightSpan": "Am Samstag",
          "clozeTarget": "Am Samstag",
          "clozeHintZh": "在周六"
        }
      ]
    }
  ]
}
```
