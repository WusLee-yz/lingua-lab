// ============================================================================
// Lingua Lab — shared domain types for MoEngine v1 and self-hosted v2 data.
// Existing pages expect the required legacy aliases. Normalize incoming JSON
// with schema-compat before using it as one of these in-memory records.
// ============================================================================

export type LessonType = 'reading' | 'listening';
export type BackendMode = 'selfhost' | 'moengine' | 'offline';
export type UiLocale = 'zh' | 'en' | 'ja' | 'fr' | 'es' | 'de';
export type SourcePlatform = 'X' | 'YouTube' | 'Web' | 'RSS' | 'Text' | 'Podcast' | 'Audio';

export interface MediaSource {
  kind: 'youtube' | 'audio';
  youtubeId?: string;
  audioUrl?: string;
  mimeType?: string;
}

export interface GrammarCategoryDef {
  id: string;
  label: Partial<Record<UiLocale, string>> & { zh: string; en: string };
}

export interface ReadingAidConfig {
  display: 'ruby';
  label: Partial<Record<UiLocale, string>> & { zh: string; en: string };
}

export interface ArticleGenderRule {
  pattern: string;
  code: string;
  label: Partial<Record<UiLocale, string>> & { zh: string; en: string };
}

export interface ArticleGenderConfig {
  maskOnFlashcard?: boolean;
  articles: ArticleGenderRule[];
}

export interface DictionaryLinkDef {
  id: string;
  label: string;
  urlTemplate: string;
}

export interface LanguageProfile {
  code: string;
  name: string;
  nativeName: string;
  direction: 'ltr' | 'rtl';
  wordSegmentation: 'whitespace' | 'segmenter';
  caseSensitiveDictation: boolean;
  specialChars: { lower: string[]; upper: string[] };
  fontFamily: 'serif-latin' | 'serif-cjk' | 'serif-rtl';
  defaultLevel: string;
  levels: string[];
  captionLangs: string[];
  whisperLang: string;
  stripArticlePattern: string;
  readingAid?: ReadingAidConfig | null;
  articleGender?: ArticleGenderConfig | null;
  dictionaries?: DictionaryLinkDef[] | null;
  diacriticHint?: boolean;
  grammarCategories: GrammarCategoryDef[];
  promptHints: string;
}

interface SiteDefaults {
  siteTitle: string;
  siteSubtitle: string;
  defaultTargetLang: string;
  defaultNativeLang: string;
  defaultLevel: string;
  publicRead: boolean;
  allowRegistration: boolean;
}

export interface SiteConfig extends SiteDefaults {
  mode: BackendMode;
  instanceId?: string;
  needsSetup: boolean;
  setupRequiresToken?: boolean;
  hasLlmConfigured: boolean;
  hasAsrConfigured: boolean;
  profiles: LanguageProfile[];
}

export interface StudioSettings extends SiteDefaults {
  settingsVersion?: number;
  llmKeyOriginUnknown?: boolean;
  asrKeyOriginUnknown?: boolean;
  llmProvider: 'openai' | 'anthropic' | 'gemini' | 'codex' | 'claude';
  llmBaseUrl: string;
  llmModel: string;
  llmApiKeyMasked: string;
  hasLlmApiKey: boolean;
  asrProvider: 'none' | 'openai_whisper' | 'faster_whisper';
  asrBaseUrl: string;
  asrModel: string;
  asrApiKeyMasked: string;
  hasAsrApiKey: boolean;
  ytdlpProxy: string;
  hasCookies: boolean;
}

export type StudioSettingsUpdate = Partial<Omit<StudioSettings,
  'llmApiKeyMasked' | 'hasLlmApiKey' | 'asrApiKeyMasked' | 'hasAsrApiKey' | 'hasCookies'
  | 'settingsVersion' | 'llmKeyOriginUnknown' | 'asrKeyOriginUnknown'
>> & {
  expectedVersion?: number;
  llmApiKey?: string;
  asrApiKey?: string;
  clearLlmApiKey?: boolean;
  clearAsrApiKey?: boolean;
};

export interface StudioUserRecord {
  id: number;
  username: string;
  role: 'owner' | 'member';
  createdAt: string;
}

export interface YouTubeInspectResult {
  videoId: string;
  title: string;
  channel: string;
  durationSec: number | null;
  captionStatus: 'manual' | 'auto' | 'none';
  matchedCaptionLang: string | null;
  availableCaptionLangs: string[];
  hasAsrConfigured: boolean;
  recommendedMode: 'captions' | 'asr' | 'manual_subtitles';
  warning: string | null;
}

export interface JobRecord {
  id: string;
  sourceId?: string;
  kind: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  progressMessage: string;
  targetLang: string;
  nativeLang: string;
  lessonIds: string[];
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface SourceRecord {
  id: string;
  kind: 'youtube_channel' | 'rss_reading' | 'podcast_rss';
  name: string;
  url: string;
  targetLang: string;
  nativeLang: string;
  level: string | null;
  maxDurationSec: number | null;
  checkIntervalHours: number;
  enabled: boolean;
  lastCheckedAt: string | null;
  lastError: string | null;
  createdAt: string;
}

export interface InviteRecord {
  code: string;
  maxUses: number | null;
  uses: number;
  expiresAt: string | null;
  revoked: boolean;
  note: string | null;
  createdAt: string;
}

export interface LanguagePair {
  targetLang?: string;
  nativeLang?: string;
}

export interface Collocation {
  target?: string;
  native?: string;
  de?: string;
  zh?: string;
}

export interface LessonVocabItem {
  id: string;
  lemma: string;
  reading?: string;
  surfaceForms?: string[];
  pos: string;
  morphology?: string;
  meaning?: string;
  meaningZh: string;
  collocations?: Collocation[];
}

export interface LessonGrammarNote {
  ruleId: string;
  title: string;
  explanation?: string;
  explanationZh: string;
  highlightSpan?: string;
  clozeTarget?: string;
  clozeHint?: string;
  clozeHintZh?: string;
}

// ----------------------------------------------------------------------------
// KV Key 1: content/index
// ----------------------------------------------------------------------------

export interface LessonSummary extends LanguagePair {
  id: string;
  type: LessonType;
  date: string; // YYYY-MM-DD
  title: string;
  leadText: string;
  searchText?: string; // Reading body or all segment texts for Archive search
  topic: string;
  sourceName: string;
  sourcePlatform: SourcePlatform;
  mediaKind?: MediaSource['kind'];
  wordCount?: number;
  keywordCount?: number;
  segmentCount?: number;
  durationSec?: number;
  isExample?: boolean;
}

export interface CurrentIssueMeta {
  number: number; // e.g. 1 or 42 -> "ISSUE 042"
  date: string;   // YYYY-MM-DD
  readingId?: string;
  listeningId?: string;
}

export interface ContentIndex {
  schemaVersion: 1 | 2;
  updatedAt: string;
  currentIssue?: CurrentIssueMeta;
  lessons: LessonSummary[];
}

// ----------------------------------------------------------------------------
// KV Key 2: content/lesson/<id>
// ----------------------------------------------------------------------------

export interface ReadingLesson extends LanguagePair {
  schemaVersion: 1 | 2;
  id: string;
  type: 'reading';
  kind?: 'short' | 'article'; // Defaults to short when omitted in KV
  date: string;
  publishedAt?: string;
  sourceName: string;
  sourcePlatform: SourcePlatform;
  sourceLabel?: string;
  sourceUrl?: string;
  title?: string;
  topic: string;
  wordCount: number;
  text?: string;
  textDe: string;
  translation?: string;
  translationZh: string;
  vocab: LessonVocabItem[];
  grammarNotes?: LessonGrammarNote[];
  isExample?: boolean;
}

export interface ListeningSegment {
  index: number; // 1-based
  id: string;    // e.g. "EP-01#01"
  startSec: number;
  endSec: number;
  text?: string;
  textDe: string;
  translation?: string;
  translationZh: string;
  skeletonWords?: string[];
  vocab?: LessonVocabItem[];
  grammarNotes?: LessonGrammarNote[];
}

export interface ListeningLesson extends LanguagePair {
  schemaVersion: 1 | 2;
  id: string;
  type: 'listening';
  date: string;
  sourceName: string;
  sourcePlatform: SourcePlatform;
  media?: MediaSource;
  youtubeId: string;
  youtubeUrl?: string;
  title: string;
  topic: string;
  durationSec?: number;
  segments: ListeningSegment[];
  isExample?: boolean;
}

export type LessonContent = ReadingLesson | ListeningLesson;

// ----------------------------------------------------------------------------
// KV Key 3: content/grammar-rules
// ----------------------------------------------------------------------------

export type GrammarCategory = string;
export type GermanGrammarCategory =
  | 'verbs_tenses'
  | 'syntax_clauses'
  | 'passive_alt'
  | 'subjunctive'
  | 'prepositions_case';

export interface GrammarOccurrence {
  id: string;
  lessonId: string;
  lessonType: LessonType;
  segmentIndex?: number;
  sentence?: string;
  sentenceDe: string;
  translation?: string;
  translationZh: string;
  highlightSpan: string;
  clozeTarget: string;
  clozeHint?: string;
  clozeHintZh?: string;
}

export interface GrammarCustomDrill {
  id: string;
  promptBefore: string;
  promptAfter: string;
  answer?: string;
  answerDe: string;
  translation?: string;
  translationZh: string;
  hint?: string;
  hintZh?: string;
}

export interface GrammarRule extends LanguagePair {
  id: string;
  title: string;
  category: GrammarCategory;
  summary?: string;
  summaryZh: string;
  formula: string;
  points?: string[];
  pointsZh: string[];
  pitfalls?: string[];
  pitfallsZh?: string[];
  occurrences: GrammarOccurrence[];
  drills?: GrammarCustomDrill[];
  isExample?: boolean;
}

export interface GrammarRulesStore {
  schemaVersion: 1 | 2;
  updatedAt: string;
  rules: GrammarRule[];
}

// ----------------------------------------------------------------------------
// KV Key 4: state/progress
// ----------------------------------------------------------------------------

export interface SegmentDictationRecord {
  lastInput: string;
  diacriticHint?: boolean; // Accent grading mode at submission, absent on older attempts.
  passed: boolean;
  errorCount: number;
  updatedAt: string;
}

export interface LessonProgress {
  lessonId: string;
  type: LessonType;
  completed: boolean;
  completedAt?: string;
  lastSegmentIndex?: number;
  completedSegments?: number[];
  bookmarkedSegments?: number[];
  dictationResults?: Record<number, SegmentDictationRecord>;
  updatedAt: string;
}

export interface DailyStudyLogEntry {
  date: string; // YYYY-MM-DD
  r: boolean;
  l: boolean;
  v: boolean;
}

export interface ProgressState {
  schemaVersion: 1 | 2;
  updatedAt: string;
  lessons: Record<string, LessonProgress>;
  studyLog: Record<string, DailyStudyLogEntry>;
}

// ----------------------------------------------------------------------------
// KV Key 5: state/vocab
// ----------------------------------------------------------------------------

export type FsrsCardState = 'new' | 'learning' | 'review' | 'relearning';
export type FsrsRating = 1 | 2 | 3 | 4; // 1=Again, 2=Hard, 3=Good, 4=Easy

export interface FsrsCardData {
  state: FsrsCardState;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  reps: number;
  lapses: number;
  due: string; // ISO-8601
  lastReview?: string;
}

export interface VocabSourceRef {
  lessonId: string;
  lessonType: LessonType;
  segmentIndex?: number;
  sentence?: string;
  sentenceDe: string;
  translation?: string;
  translationZh: string;
  matchedTerm?: string;
}

export interface VocabEntry extends LanguagePair {
  id: string;
  lemma: string;
  reading?: string;
  pos: string;
  morphology?: string;
  meaning?: string;
  meaningZh: string;
  collocations?: Collocation[];
  note?: string;
  noteUpdatedAt?: string;
  sources: VocabSourceRef[];
  fsrs: FsrsCardData;
  fsrsUpdatedAt?: string; // Includes explicit resets, which clear lastReview
  createdAt: string;
  updatedAt: string;
  isExample?: boolean;
}

export interface VocabState {
  schemaVersion: 1 | 2;
  updatedAt: string;
  items: Record<string, VocabEntry>;
  deletedItems?: Record<string, string>; // Item ID -> ISO-8601 removal time
}

// ----------------------------------------------------------------------------
// KV Key 6: state/grammar
// ----------------------------------------------------------------------------

export type GrammarMastery = 'unmastered' | 'watch' | 'mastered';

export interface DictationGrammarErrorRef {
  id: string;
  targetLang?: string;
  ruleId: string;
  lessonId: string;
  segmentIndex: number;
  sentence?: string;
  sentenceDe: string;
  userAttempt: string;
  recordedAt: string;
}

export interface GrammarUserState {
  schemaVersion: 1 | 2;
  updatedAt: string;
  mastery: Record<string, GrammarMastery>;
  masteryUpdatedAt?: Record<string, string>;
  dictationErrors: DictationGrammarErrorRef[];
}

// ----------------------------------------------------------------------------
// Auth, Sync Status & Navigation Helpers
// ----------------------------------------------------------------------------

export type MoeRole = 'owner' | 'member' | 'user' | 'guest';

export interface MoeAuthState {
  backendMode?: BackendMode;
  needsSetup?: boolean;
  setupRequiresToken?: boolean;
  publicRead?: boolean;
  authStatus: 'unknown' | 'guest' | 'authenticated';
  checked: boolean;
  unavailable?: boolean; // Auth check could not reach MoEngine
  role: MoeRole;
  canWrite: boolean; // Any logged-in user can write to their own kv('user')
  userId: number | null; // Stable MoEngine user ID from client.me().user.id
  username: string | null;
  loginUrl: string;
}

export type SyncIndicatorStatus = 'idle' | 'pending' | 'syncing' | 'error';

export interface SyncIndicatorState {
  status: SyncIndicatorStatus;
  pendingCount: number;
  errorMessage: string | null;
  lastSyncedAt: string | null;
}

export interface FullBackupExport {
  exportedAt: string;
  app: 'deutsch-video-lab' | 'lingua-lab';
  schemaVersion: 1 | 2;
  user?: { id: number | null; username: string | null };
  kv: {
    'content/index': ContentIndex | null;
    'content/lessons': Record<string, LessonContent>;
    'content/grammar-rules': GrammarRulesStore | null;
    'state/progress': ProgressState;
    'state/vocab': VocabState;
    'state/grammar': GrammarUserState;
  };
}
