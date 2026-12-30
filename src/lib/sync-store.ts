// ============================================================================
// 0ms Local-First Cache + Background If-Match KV Sync Engine
// Spec (设计方案.md §2.5, §4.7, §5.1, §5.2 & moe guide data):
// - Signed in: 0ms localStorage write -> debounced serialized PUT with If-Match
// - Conflict (412): re-fetch remote entry, deterministic domain merge, retry PUT
// - Guest read-only mode: memory-only mutations for trying tools, NEVER writes KV
// - No keepalive: true / sendBeacon; flushes cleanly on visibilitychange -> hidden
// - Sync indicator state machine: idle | pending | syncing | error
// ============================================================================

import { createAutoAdapter, createDefaultSiteConfig, type LabBackendAdapter } from './adapter';
import { vocabStorageKey } from './format';
import { configureUiLocale } from './i18n';
import type { MoeErrorLike, MoeKvEntry } from './moe-client';
import {
  compactGrammarUserState,
  compactVocabState,
  normalizeContentIndex,
  normalizeGrammarRulesStore,
  normalizeGrammarUserState,
  normalizeLessonContent,
  normalizeVocabState,
} from './schema-compat';
import type { SelfHostAdapter } from './selfhost-client';
import type {
  ContentIndex,
  FullBackupExport,
  GrammarRulesStore,
  GrammarUserState,
  LessonContent,
  MoeAuthState,
  ProgressState,
  SiteConfig,
  SyncIndicatorState,
  VocabEntry,
  VocabState,
} from './types';

export const KV_KEYS = {
  CONTENT_INDEX: 'content/index',
  GRAMMAR_RULES: 'content/grammar-rules',
  STATE_PROGRESS: 'state/progress',
  STATE_VOCAB: 'state/vocab',
  STATE_GRAMMAR: 'state/grammar',
  lesson: (id: string) => `content/lesson/${id}`,
} as const;

export type WritableStateKey =
  | typeof KV_KEYS.STATE_PROGRESS
  | typeof KV_KEYS.STATE_VOCAB
  | typeof KV_KEYS.STATE_GRAMMAR;

const STORAGE_PREFIX = 'dvl:kv:v1:';
const AUTH_SIGNAL = 'lingualab:auth';
const APP_STORAGE_PREFIX = STORAGE_PREFIX + 'app:';
export const ACTIVE_LANG_STORAGE_KEY = 'lingualab:active-lang';
const STATE_KEYS = [KV_KEYS.STATE_PROGRESS, KV_KEYS.STATE_VOCAB, KV_KEYS.STATE_GRAMMAR] as const;
type StateValue = ProgressState | VocabState | GrammarUserState;

function readActiveLangPreference(): string | null {
  try {
    const saved = globalThis.localStorage?.getItem(ACTIVE_LANG_STORAGE_KEY);
    return saved && saved.trim() ? saved.trim() : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCleanV1VocabItem(item: unknown): boolean {
  if (!isRecord(item) || typeof item.meaningZh !== 'string' || item.meaning !== undefined) return false;
  if (item.collocations !== undefined) {
    if (!Array.isArray(item.collocations)) return false;
    for (const c of item.collocations) {
      if (!isRecord(c) || c.target !== undefined || c.native !== undefined) return false;
    }
  }
  return true;
}

function isCleanV1GrammarNote(note: unknown): boolean {
  return isRecord(note)
    && typeof note.explanationZh === 'string'
    && note.explanation === undefined
    && note.clozeHint === undefined;
}

function normalizeLoadedContentIndex(raw: unknown): ContentIndex {
  if (
    isRecord(raw)
    && raw.schemaVersion === 1
    && typeof raw.updatedAt === 'string'
    && Array.isArray(raw.lessons)
    && raw.lessons.every(isRecord)
  ) {
    return raw as unknown as ContentIndex;
  }
  return normalizeContentIndex(raw);
}

function normalizeLoadedLesson(raw: unknown): LessonContent {
  if (
    isRecord(raw)
    && raw.schemaVersion === 1
    && typeof raw.id === 'string'
    && typeof raw.date === 'string'
    && typeof raw.topic === 'string'
    && typeof raw.sourceName === 'string'
    && typeof raw.sourcePlatform === 'string'
  ) {
    if (
      raw.type === 'reading'
      && typeof raw.wordCount === 'number'
      && typeof raw.textDe === 'string'
      && typeof raw.translationZh === 'string'
      && raw.text === undefined
      && raw.translation === undefined
      && Array.isArray(raw.vocab)
      && raw.vocab.every(isCleanV1VocabItem)
      && (raw.grammarNotes === undefined
        || (Array.isArray(raw.grammarNotes) && raw.grammarNotes.every(isCleanV1GrammarNote)))
    ) {
      return raw as unknown as LessonContent;
    }
    if (
      raw.type === 'listening'
      && typeof raw.title === 'string'
      && typeof raw.youtubeId === 'string'
      && raw.media === undefined
      && Array.isArray(raw.segments)
      && raw.segments.every(seg =>
        isRecord(seg)
        && typeof seg.textDe === 'string'
        && typeof seg.translationZh === 'string'
        && seg.text === undefined
        && seg.translation === undefined
        && (seg.vocab === undefined || (Array.isArray(seg.vocab) && seg.vocab.every(isCleanV1VocabItem)))
        && (seg.grammarNotes === undefined
          || (Array.isArray(seg.grammarNotes) && seg.grammarNotes.every(isCleanV1GrammarNote))),
      )
    ) {
      return raw as unknown as LessonContent;
    }
  }
  return normalizeLessonContent(raw);
}

function normalizeLoadedGrammarRules(raw: unknown): GrammarRulesStore {
  if (
    isRecord(raw)
    && raw.schemaVersion === 1
    && typeof raw.updatedAt === 'string'
    && Array.isArray(raw.rules)
    && raw.rules.every(rule =>
      isRecord(rule)
      && typeof rule.summaryZh === 'string'
      && rule.summary === undefined
      && Array.isArray(rule.pointsZh)
      && rule.points === undefined
      && rule.pitfalls === undefined
      && Array.isArray(rule.occurrences)
      && rule.occurrences.every(occ =>
        isRecord(occ)
        && typeof occ.sentenceDe === 'string'
        && typeof occ.translationZh === 'string'
        && occ.sentence === undefined
        && occ.translation === undefined
        && occ.clozeHint === undefined,
      )
      && (rule.drills === undefined || (Array.isArray(rule.drills) && rule.drills.every(drill =>
        isRecord(drill)
        && typeof drill.answerDe === 'string'
        && typeof drill.translationZh === 'string'
        && drill.answer === undefined
        && drill.translation === undefined
        && drill.hint === undefined,
      ))),
    )
  ) {
    return raw as unknown as GrammarRulesStore;
  }
  return normalizeGrammarRulesStore(raw);
}

// Older multilingual decks used the raw lesson ID. Normalize them before
// reconciling local, remote or conflicting records, without changing German IDs.
function keyVocabItems(items: VocabState['items']): VocabState['items'] {
  const keyed: VocabState['items'] = {};
  for (const [key, item] of Object.entries(items)) {
    const id = vocabStorageKey(key, item.targetLang);
    const entry = item.id === id ? item : { ...item, id };
    keyed[id] = Object.hasOwn(keyed, id) ? mergeVocabEntry(keyed[id], entry) : entry;
  }
  return keyed;
}

function normalizeLoadedVocabState(raw: unknown): VocabState {
  const state = normalizeVocabState(raw);
  if (state.deletedItems) return mergeVocabState(state, createEmptyVocabState());
  return { ...state, items: keyVocabItems(state.items) };
}

function normalizeLoadedState(key: WritableStateKey, raw: unknown): StateValue {
  if (key === KV_KEYS.STATE_VOCAB) return normalizeLoadedVocabState(raw);
  if (key === KV_KEYS.STATE_GRAMMAR) return normalizeGrammarUserState(raw);
  return raw as ProgressState;
}

function userStoragePrefix(auth: MoeAuthState, siteConfig: Pick<SiteConfig, 'mode' | 'instanceId'>): string | null {
  if (!auth.canWrite) return null;
  const userScope = auth.userId != null ? String(auth.userId) : auth.username ? 'name:' + auth.username : null;
  if (userScope == null) return null;
  return siteConfig.mode === 'selfhost'
    ? `${STORAGE_PREFIX}sh:${siteConfig.instanceId || 'default'}:u:${userScope}:`
    : `${STORAGE_PREFIX}u:${userScope}:`;
}

export function createEmptyContentIndex(): ContentIndex {
  return { schemaVersion: 1, updatedAt: new Date(0).toISOString(), lessons: [] };
}

export function createEmptyGrammarRules(): GrammarRulesStore {
  return { schemaVersion: 1, updatedAt: new Date(0).toISOString(), rules: [] };
}

export function createEmptyProgressState(): ProgressState {
  return { schemaVersion: 1, updatedAt: new Date(0).toISOString(), lessons: {}, studyLog: {} };
}

export function createEmptyVocabState(): VocabState {
  return { schemaVersion: 1, updatedAt: new Date(0).toISOString(), items: {} };
}

export function createEmptyGrammarUserState(): GrammarUserState {
  return { schemaVersion: 1, updatedAt: new Date(0).toISOString(), mastery: {}, dictationErrors: [] };
}

// ----------------------------------------------------------------------------
// Deterministic Domain Mergers (used on HTTP 412 If-Match version conflict)
// ----------------------------------------------------------------------------

function newerTimestamp(a?: string, b?: string): boolean {
  const ta = (a && Date.parse(a)) || 0;
  const tb = (b && Date.parse(b)) || 0;
  return ta >= tb;
}

function latestUpdatedAt(remote: { updatedAt: string }, local: { updatedAt: string }): string {
  return newerTimestamp(local.updatedAt, remote.updatedAt) ? local.updatedAt : remote.updatedAt;
}

export function mergeProgressState(remote: ProgressState, local: ProgressState): ProgressState {
  const lessons: ProgressState['lessons'] = { ...remote.lessons };
  for (const [id, localEntry] of Object.entries(local.lessons)) {
    const remoteEntry = lessons[id];
    if (!remoteEntry) {
      lessons[id] = localEntry;
      continue;
    }
    const base = newerTimestamp(localEntry.updatedAt, remoteEntry.updatedAt) ? localEntry : remoteEntry;
    const other = base === localEntry ? remoteEntry : localEntry;

    // Reading has an explicit "mark unread" action. Its latest state wins,
    // including an omitted completedAt when a user undoes completion.
    if (base.type === 'reading') {
      lessons[id] = base;
      continue;
    }

    // Completed segments accumulate. Bookmarks use the latest list to preserve removals.
    const completedSegments = Array.from(
      new Set([...(remoteEntry.completedSegments ?? []), ...(localEntry.completedSegments ?? [])]),
    ).sort((a, b) => a - b);

    const bookmarkedSegments =
      base.bookmarkedSegments !== undefined ? base.bookmarkedSegments : other.bookmarkedSegments;

    const dictationResults = { ...remoteEntry.dictationResults };
    for (const [segment, attempt] of Object.entries(localEntry.dictationResults ?? {})) {
      const index = Number(segment);
      if (newerTimestamp(attempt.updatedAt, dictationResults[index]?.updatedAt)) {
        dictationResults[index] = attempt;
      }
    }

    lessons[id] = {
      ...other,
      ...base,
      completed: base.completed || other.completed,
      completedAt: base.completed ? base.completedAt ?? other.completedAt : other.completed ? other.completedAt : undefined,
      completedSegments: completedSegments.length > 0 ? completedSegments : undefined,
      bookmarkedSegments,
      dictationResults: Object.keys(dictationResults).length > 0 ? dictationResults : undefined,
    };
  }

  const studyLog: ProgressState['studyLog'] = { ...remote.studyLog };
  for (const [date, localDay] of Object.entries(local.studyLog)) {
    const remoteDay = studyLog[date];
    studyLog[date] = remoteDay
      ? {
          date,
          r: remoteDay.r || localDay.r,
          l: remoteDay.l || localDay.l,
          v: remoteDay.v || localDay.v,
        }
      : localDay;
  }

  return {
    schemaVersion: remote.schemaVersion === 2 || local.schemaVersion === 2 ? 2 : 1,
    updatedAt: latestUpdatedAt(remote, local),
    lessons,
    studyLog,
  };
}

function mergeVocabEntry(remote: VocabEntry, local: VocabEntry): VocabEntry {
  const base = newerTimestamp(local.updatedAt, remote.updatedAt) ? local : remote;
  const other = base === local ? remote : local;
  const sources = new Map<string, VocabEntry['sources'][number]>();
  for (const ref of [...base.sources, ...other.sources]) {
    const key = JSON.stringify([ref.lessonId, ref.segmentIndex, ref.sentence ?? ref.sentenceDe]);
    if (!sources.has(key)) sources.set(key, ref);
  }

  // Legacy entries have only an item clock and the review time. An absent
  // note without a timestamp is not an explicit deletion.
  const noteTime = (item: VocabEntry) => {
    if (item.noteUpdatedAt || item.note === undefined) return item.noteUpdatedAt;
    return item.updatedAt === item.fsrs.lastReview ? item.createdAt : item.updatedAt;
  };
  const reviewTime = (item: VocabEntry) => item.fsrs.lastReview ?? item.fsrsUpdatedAt;
  const note = newerTimestamp(noteTime(base), noteTime(other)) ? base : other;
  const review = newerTimestamp(reviewTime(base), reviewTime(other)) ? base : other;
  return {
    ...base,
    note: note.note,
    noteUpdatedAt: note === base ? note.noteUpdatedAt : noteTime(note),
    fsrs: review.fsrs,
    fsrsUpdatedAt: review.fsrsUpdatedAt,
    sources: [...sources.values()],
  };
}

export function mergeVocabState(remote: VocabState, local: VocabState): VocabState {
  // Resolve bare tombstones before the original language information is
  // lost. A bare item in the same document takes precedence over its peer.
  const deletedItems: Record<string, string> = {};
  for (const [state, peer] of [[remote, local], [local, remote]]) {
    for (const [key, deletedAt] of Object.entries(state.deletedItems ?? {})) {
      const own = state.items[key];
      const id = vocabStorageKey(key, (own ?? peer.items[key])?.targetLang);
      // A document already containing the prefixed card can independently
      // delete a German homonym under the bare key.
      const deletedId = !own && Object.hasOwn(state.items, id) ? key : id;
      if (newerTimestamp(deletedAt, deletedItems[deletedId])) deletedItems[deletedId] = deletedAt;
    }
  }
  const remoteItems = keyVocabItems(remote.items);
  const localItems = keyVocabItems(local.items);
  const items: VocabState['items'] = {};
  for (const id of new Set([...Object.keys(remoteItems), ...Object.keys(localItems)])) {
    // Discard pre-deletion fields before unioning sources on a re-added item.
    const live = (item?: VocabEntry) =>
      item && (!deletedItems[id] || !newerTimestamp(deletedItems[id], item.updatedAt)) ? item : undefined;
    const a = live(remoteItems[id]);
    const b = live(localItems[id]);
    if (!a && !b) continue;
    items[id] = a && b ? mergeVocabEntry(a, b) : (a ?? b)!;
    delete deletedItems[id];
  }

  return {
    schemaVersion: remote.schemaVersion === 2 || local.schemaVersion === 2 ? 2 : 1,
    updatedAt: latestUpdatedAt(remote, local),
    items,
    ...(Object.keys(deletedItems).length > 0 && { deletedItems }),
  };
}

export function mergeGrammarUserState(
  remote: GrammarUserState,
  local: GrammarUserState,
): GrammarUserState {
  const mastery: GrammarUserState['mastery'] = {};
  const masteryUpdatedAt: Record<string, string> = {};
  for (const id of new Set([...Object.keys(remote.mastery), ...Object.keys(local.mastery)])) {
    // A sparse clock map identifies edits to specific rules. Only legacy
    // records with no map at all use the document timestamp as a fallback.
    const localTime = local.masteryUpdatedAt ? local.masteryUpdatedAt[id] : local.updatedAt;
    const remoteTime = remote.masteryUpdatedAt ? remote.masteryUpdatedAt[id] : remote.updatedAt;
    const useLocal = !remote.mastery[id] || (local.mastery[id] && newerTimestamp(localTime, remoteTime));
    mastery[id] = useLocal ? local.mastery[id] : remote.mastery[id];
    const changedAt = useLocal ? localTime : remoteTime;
    if (changedAt) masteryUpdatedAt[id] = changedAt;
  }

  const errorMap = new Map<string, GrammarUserState['dictationErrors'][number]>();
  for (const err of remote.dictationErrors) errorMap.set(err.id, err);
  for (const err of local.dictationErrors) {
    if (newerTimestamp(err.recordedAt, errorMap.get(err.id)?.recordedAt)) errorMap.set(err.id, err);
  }

  const dictationErrors = Array.from(errorMap.values()).sort((a, b) =>
    Date.parse(b.recordedAt) - Date.parse(a.recordedAt) || a.id.localeCompare(b.id),
  );

  return {
    schemaVersion: remote.schemaVersion === 2 || local.schemaVersion === 2 ? 2 : 1,
    updatedAt: latestUpdatedAt(remote, local),
    mastery,
    masteryUpdatedAt,
    dictationErrors,
  };
}

// ----------------------------------------------------------------------------
// Sync Engine Implementation
// ----------------------------------------------------------------------------

export interface StorageLike {
  readonly length?: number;
  key?(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  get length(): number { return this.map.size; }
  key(index: number): string | null { return [...this.map.keys()][index] ?? null; }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

export interface LabSnapshot {
  initialized: boolean;
  loading: boolean;
  siteConfig: SiteConfig;
  activeLang: string | null;
  auth: MoeAuthState;
  sync: SyncIndicatorState;
  contentRevision: number;
  contentIndex: ContentIndex;
  grammarRules: GrammarRulesStore;
  lessons: Record<string, LessonContent>;
  progress: ProgressState;
  vocab: VocabState;
  grammarState: GrammarUserState;
}

export type LabStoreSnapshot = LabSnapshot;

// A primitive dependency keeps lesson effects independent of their own store
// emissions. Re-run after verification, account changes or catalog refreshes.
export function lessonLoadKey(snapshot: LabSnapshot): string | null {
  if (!snapshot.initialized || snapshot.loading || !snapshot.auth.checked) return null;
  return `${snapshot.auth.userId ?? 'guest'}:${snapshot.contentRevision}`;
}

type Subscriber = (snapshot: LabSnapshot) => void;

function emptyPrivateState(): Pick<LabSnapshot, 'sync' | 'progress' | 'vocab' | 'grammarState'> {
  return {
    sync: { status: 'idle', pendingCount: 0, errorMessage: null, lastSyncedAt: null },
    progress: createEmptyProgressState(),
    vocab: createEmptyVocabState(),
    grammarState: createEmptyGrammarUserState(),
  };
}

export class DeutschLabStore {
  private adapter: LabBackendAdapter;
  private storage: StorageLike | null;
  private versions: Record<string, string> = {};
  private dirtyKeys = new Set<WritableStateKey>();
  private timers = new Map<WritableStateKey, ReturnType<typeof setTimeout>>();
  private inflight = new Map<WritableStateKey, Promise<void>>();
  private syncErrors = new Map<WritableStateKey, string>();
  private authError: string | null = null;
  private oversized = new Set<WritableStateKey>();
  private storageFailures = new Map<string, { key: string; value: unknown }>();
  private cacheLessons = true;
  private failedReads = new Set<string>();
  private session = 0;
  private authEpoch = 0;
  private loggingOut = false;
  private logoutPromise: Promise<void> | null = null;
  private publicReadConfirmed = false;
  private contentEpoch = 0;
  private authChannel?: BroadcastChannel;
  private lastAuthSignal?: string;
  private lessonRequests = new Map<string, Promise<LessonContent | null>>();
  private missingLessons = new Set<string>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;
  private subscribers = new Set<Subscriber>();
  private bootstrapPromise: Promise<void> | null = null;
  private refreshOnBootstrap = false;
  private checkingSession = false;
  private listenersBound = false;

  private snapshot: LabSnapshot = {
    initialized: false,
    contentRevision: 0,
    loading: false,
    siteConfig: createDefaultSiteConfig('moengine'),
    activeLang: null,
    auth: {
      authStatus: 'unknown',
      checked: false,
      role: 'guest',
      canWrite: false,
      userId: null,
      username: null,
      loginUrl: '/_moe/auth/login',
    },
    contentIndex: createEmptyContentIndex(),
    grammarRules: createEmptyGrammarRules(),
    lessons: {},
    ...emptyPrivateState(),
  };

  constructor(opts?: { adapter?: LabBackendAdapter; storage?: StorageLike }) {
    this.adapter = opts?.adapter ?? createAutoAdapter();
    try {
      this.storage = opts?.storage ?? globalThis.localStorage ?? new MemoryStorage();
    } catch {
      this.storage = null;
    }
    this.snapshot.siteConfig = createDefaultSiteConfig(this.adapter.mode ?? 'moengine');
    if (this.adapter.mode === 'selfhost') this.snapshot.siteConfig.publicRead = false;
    this.snapshot.activeLang = readActiveLangPreference();
    // An unresolved auto adapter might point to a private instance. Never
    // expose shared cache data, even briefly, until its policy is confirmed.
    if (!this.adapter.getSiteConfig && this.adapter.mode !== 'selfhost') {
      this.publicReadConfirmed = true;
      this.hydratePublicContent();
    }
  }

  private hydratePublicContent(): void {
    const cachedIndex = this.readLocal<unknown>(KV_KEYS.CONTENT_INDEX);
    const cachedGrammar = this.readLocal<unknown>(KV_KEYS.GRAMMAR_RULES);
    this.snapshot.contentIndex = cachedIndex ? normalizeLoadedContentIndex(cachedIndex) : createEmptyContentIndex();
    this.snapshot.grammarRules = cachedGrammar ? normalizeLoadedGrammarRules(cachedGrammar) : createEmptyGrammarRules();
  }

  getSelfHostClient(): SelfHostAdapter | null {
    return this.adapter.selfhost ?? null;
  }

  setActiveLang(lang: string | null): void {
    const normalized = typeof lang === 'string' && lang.trim() ? lang.trim() : null;
    if (normalized === this.snapshot.activeLang) return;
    this.snapshot = { ...this.snapshot, activeLang: normalized };
    try {
      if (normalized) globalThis.localStorage?.setItem(ACTIVE_LANG_STORAGE_KEY, normalized);
      else globalThis.localStorage?.removeItem(ACTIVE_LANG_STORAGE_KEY);
    } catch {
      // Storage may be disabled by the browser.
    }
    this.emit();
  }

  getSnapshot(): LabSnapshot {
    // A restored tab may belong to a previous login. Hide its private data
    // until MoEngine confirms the account, retaining the original queue.
    if (this.checkingSession) {
      return {
        ...this.snapshot,
        ...emptyPrivateState(),
        ...(this.privateContent && {
          contentIndex: createEmptyContentIndex(), grammarRules: createEmptyGrammarRules(), lessons: {},
        }),
        loading: true,
        auth: {
          authStatus: 'unknown', checked: false, role: 'guest', canWrite: false,
          userId: null, username: null, loginUrl: this.snapshot.auth.loginUrl,
        },
      };
    }
    return this.snapshot;
  }

  subscribe(fn: Subscriber): () => void {
    this.subscribers.add(fn);
    fn(this.getSnapshot());
    return () => {
      this.subscribers.delete(fn);
    };
  }

  private emit(): void {
    this.snapshot = { ...this.snapshot };
    const snap = this.getSnapshot();
    for (const fn of this.subscribers) {
      fn(snap);
    }
  }

  private get privateContent(): boolean {
    return this.snapshot.siteConfig.mode === 'selfhost' && !this.snapshot.siteConfig.publicRead;
  }

  private clearSharedContent(): void {
    const shared = APP_STORAGE_PREFIX + 'content/';
    // Older self-hosted releases stored private lessons in the unpartitioned user namespace.
    const userPrefix = userStoragePrefix(this.snapshot.auth, { mode: 'moengine' });
    const legacyPrivate = userPrefix && userPrefix + 'priv-content:';
    const keys = new Set([APP_STORAGE_PREFIX + KV_KEYS.CONTENT_INDEX, APP_STORAGE_PREFIX + KV_KEYS.GRAMMAR_RULES]);
    for (const { id } of this.snapshot.contentIndex.lessons) keys.add(APP_STORAGE_PREFIX + KV_KEYS.lesson(id));
    for (const id of [...Object.keys(this.snapshot.lessons), ...this.lessonRequests.keys()]) {
      keys.add(APP_STORAGE_PREFIX + KV_KEYS.lesson(id));
    }
    for (const key of this.storageFailures.keys()) {
      if (key.startsWith(shared) || (legacyPrivate && key.startsWith(legacyPrivate))) this.storageFailures.delete(key);
    }
    try {
      const storage = this.storage;
      if (storage) {
        for (let i = 0; i < (storage.length ?? 0); i++) {
          const key = storage.key?.(i);
          if (key?.startsWith(shared) || (legacyPrivate && key?.startsWith(legacyPrivate))) keys.add(key);
        }
        // Lightweight adapters may not support enumeration.
        if (!storage.key) {
          const index = JSON.parse(storage.getItem(APP_STORAGE_PREFIX + KV_KEYS.CONTENT_INDEX) ?? 'null');
          if (Array.isArray(index?.lessons)) {
            for (const item of index.lessons) if (item?.id) keys.add(APP_STORAGE_PREFIX + KV_KEYS.lesson(item.id));
          }
        }
      }
    } catch { /* Still clear known keys and memory when storage is blocked or corrupt. */ }
    for (const key of keys) {
      try { this.storage?.removeItem(key); } catch { /* Storage disabled. */ }
    }
  }

  private invalidateLessonRequests(): void {
    this.contentEpoch++;
    this.lessonRequests.clear();
    this.missingLessons.clear();
  }

  private purgeContent(): void {
    this.clearSharedContent();
    this.invalidateLessonRequests();
    this.snapshot = {
      ...this.snapshot, contentRevision: this.snapshot.contentRevision + 1,
      lessons: {}, contentIndex: createEmptyContentIndex(), grammarRules: createEmptyGrammarRules(),
    };
  }

  private applySiteConfig(config: SiteConfig): void {
    const wasPrivate = this.privateContent;
    const old = this.snapshot.siteConfig;
    const changedBackend = this.snapshot.initialized
      && (old.mode !== config.mode || old.instanceId !== config.instanceId);
    if (changedBackend) {
      // Detach this queue before a storage event or a flush can see the new prefix.
      this.resetPrivateState();
      this.snapshot.auth = {
        ...this.snapshot.auth, authStatus: 'unknown', checked: false, role: 'guest',
        canWrite: false, userId: null, username: null,
      };
      this.checkingSession = true;
    }
    this.publicReadConfirmed = config.publicRead === true;
    this.snapshot = { ...this.snapshot, siteConfig: config };
    configureUiLocale(config);
    // Invalidate on transitions in both directions. A delayed private body
    // must never be written under a newly public policy.
    const policyChanged = this.snapshot.initialized && wasPrivate !== this.privateContent;
    if (changedBackend || policyChanged || (this.privateContent && !this.snapshot.initialized)) {
      this.purgeContent();
      this.emit();
    }
    if (policyChanged) this.refreshOnBootstrap = true;
  }

  private applyConfigResult(config: SiteConfig | null): void {
    if (config) {
      this.applySiteConfig(config);
    } else {
      this.publicReadConfirmed = false;
      if (this.snapshot.siteConfig.mode === 'selfhost') {
        this.applySiteConfig({ ...this.snapshot.siteConfig, publicRead: false });
      }
    }
  }

  private localKey(key: string): string | null {
    if (key.startsWith('content/')) {
      if (!this.publicReadConfirmed || this.privateContent || (this.adapter.getSiteConfig && !this.snapshot.auth.checked)) return null;
      if (this.snapshot.siteConfig.mode === 'moengine' && this.adapter.getSiteConfig && this.adapter.mode !== 'moengine') return null;
      return APP_STORAGE_PREFIX + key;
    }
    const prefix = userStoragePrefix(this.snapshot.auth, this.snapshot.siteConfig);
    return prefix ? prefix + key : null;
  }

  private readLocal<T>(key: string): T | null {
    const storageKey = this.localKey(key);
    if (!storageKey) return null;
    // A failed write is still the current value for this tab. Never replace
    // it with stale disk data while waiting for storage to recover.
    const failure = this.storageFailures.get(storageKey);
    if (failure) return (failure.value as T | undefined) ?? null;
    try {
      const raw = this.storage?.getItem(storageKey);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }

  private evictCachedLessons(): boolean {
    if (!this.storage) return false;
    const prefix = APP_STORAGE_PREFIX + KV_KEYS.lesson('');
    const keys = new Set<string>();
    for (let i = 0; i < (this.storage.length ?? 0); i++) {
      const key = this.storage.key?.(i);
      if (key?.startsWith(prefix)) keys.add(key);
    }
    // Lightweight storage adapters may not support key enumeration.
    for (const { id } of this.snapshot.contentIndex.lessons) keys.add(prefix + id);
    for (const id of Object.keys(this.snapshot.lessons)) keys.add(prefix + id);
    let evicted = false;
    for (const key of keys) {
      if (this.storage.getItem(key) !== null) {
        this.storage.removeItem(key);
        evicted = true;
      }
    }
    return evicted;
  }

  private serializedValue(key: string, value: unknown): unknown {
    if (value && STATE_KEYS.some(stateKey => key === stateKey)) {
      if (this.snapshot.siteConfig.mode === 'selfhost') return { ...value, schemaVersion: 2 };
      if (key === KV_KEYS.STATE_PROGRESS) return { ...value, schemaVersion: 1 };
      if (key === KV_KEYS.STATE_VOCAB) return compactVocabState(value as VocabState);
      if (key === KV_KEYS.STATE_GRAMMAR) return compactGrammarUserState(value as GrammarUserState);
    }
    return value;
  }

  private writeLocal(key: string, value: unknown): boolean {
    const storageKey = this.localKey(key);
    if (!storageKey) return false;
    const write = () => {
      if (!this.storage) throw new Error('Storage unavailable');
      if (value == null) this.storage.removeItem(storageKey);
      else this.storage.setItem(storageKey, JSON.stringify(this.serializedValue(key, value)));
    };
    try {
      try {
        write();
      } catch (error) {
        // Once space runs short, leave it for edits for the rest of this session.
        this.cacheLessons = false;
        if (key.startsWith('content/lesson/') || !this.evictCachedLessons()) throw error;
        write();
      }
      this.storageFailures.delete(storageKey);
      return true;
    } catch {
      this.storageFailures.set(storageKey, { key, value });
      return false;
    }
  }

  private persistKeyMeta(key: WritableStateKey): boolean {
    const dirty = this.writeLocal('dirty:' + key, this.dirtyKeys.has(key) || null);
    const version = this.writeLocal('ver:' + key, this.versions[key]);
    return dirty && version;
  }

  // Only migrate metadata already inside this user's namespace. Legacy
  // unscoped records have no verifiable owner and must never be imported.
  private migrateScopedMeta(): void {
    const dirty = this.readLocal<string[]>('__dirty');
    const versions = this.readLocal<Record<string, string | number>>('__versions');
    if (!dirty && !versions) return;
    let migrated = true;
    for (const key of STATE_KEYS) {
      if (Array.isArray(dirty) && dirty.includes(key) && this.readLocal('dirty:' + key) === null) {
        if (!this.writeLocal('dirty:' + key, true)) migrated = false;
      }
      if (versions?.[key] != null && this.readLocal('ver:' + key) === null) {
        if (!this.writeLocal('ver:' + key, String(versions[key]))) migrated = false;
      }
    }
    if (migrated) {
      this.writeLocal('__dirty', null);
      this.writeLocal('__versions', null);
    }
  }

  // A storage event can arrive after the next edit or PUT response. Always
  // consult the latest per-key values, even when the event is still queued.
  private reconcileKey(key: WritableStateKey): StateValue | null | undefined {
    if (!userStoragePrefix(this.snapshot.auth, this.snapshot.siteConfig)) return;

    const version = this.readLocal<string | number>('ver:' + key);
    if (version != null) this.versions[key] = String(version);
    else delete this.versions[key];

    const rawValue = this.readLocal<StateValue>(key);
    const value = rawValue ? normalizeLoadedState(key, rawValue) : null;
    if (value && value !== this.getStateValueByKey(key)
      && JSON.stringify(value) !== JSON.stringify(this.getStateValueByKey(key))) {
      this.setStateValueByKey(key, value);
    }
    if (value && this.readLocal('dirty:' + key)) {
      this.dirtyKeys.add(key);
    } else {
      this.dirtyKeys.delete(key);
      this.syncErrors.delete(key);
      this.oversized.delete(key);
    }
    return rawValue;
  }

  // Signal only a change. Identity and permissions always come from /auth/me.
  broadcastAuthChange(): void {
    if (typeof window === 'undefined' || this.snapshot.siteConfig.mode !== 'selfhost') return;
    const signal = `${Date.now()}-${Math.random()}`;
    this.lastAuthSignal = signal;
    try { this.authChannel?.postMessage(signal); } catch { /* Fall back to storage. */ }
    try { globalThis.localStorage?.setItem(AUTH_SIGNAL, signal); } catch { /* Storage disabled. */ }
  }

  private onAuthChange(signal: unknown): void {
    if (this.loggingOut) return;
    if (this.snapshot.siteConfig.mode !== 'selfhost' && this.adapter.mode !== 'selfhost') return;
    if (typeof signal === 'string') {
      if (signal === this.lastAuthSignal) return;
      this.lastAuthSignal = signal;
    }
    // Detach before the first await, including any in-flight 412 recovery.
    // Pending edits remain only in the original writer's storage namespace.
    this.authEpoch++;
    this.purgeContent();
    this.resetPrivateState();
    this.snapshot.auth = {
      ...this.snapshot.auth, authStatus: 'unknown', checked: false, role: 'guest',
      canWrite: false, userId: null, username: null,
    };
    this.checkingSession = true;
    this.bootstrapPromise = null;
    this.emit();
    void this.bootstrap();
  }

  private bindBrowserLifecycle(): void {
    if (this.listenersBound || typeof window === 'undefined') return;
    this.listenersBound = true;

    try {
      if (typeof window.BroadcastChannel === 'function') {
        this.authChannel = new window.BroadcastChannel(AUTH_SIGNAL);
        this.authChannel.onmessage = event => this.onAuthChange(event.data);
      }
    } catch { /* Some embedded browsers only allow storage events. */ }

    window.addEventListener('storage', (event) => {
      if (event.key === AUTH_SIGNAL && event.newValue != null) {
        this.onAuthChange(event.newValue);
        return;
      }
      const prefix = userStoragePrefix(this.snapshot.auth, this.snapshot.siteConfig);
      if (!prefix || !event.key?.startsWith(prefix) || (event.storageArea && event.storageArea !== this.storage)) return;
      const changed = STATE_KEYS.filter(k => event.key === prefix + k
        || event.key === prefix + 'dirty:' + k || event.key === prefix + 'ver:' + k);
      if (!changed.length) return;
      for (const key of changed) this.reconcileKey(key);
      this.updateSyncBadge();
      this.emit();
    });

    window.addEventListener('online', () => {
      if (this.authError) return;
      if (this.snapshot.auth.authStatus === 'unknown') {
        void this.bootstrap();
      } else if (this.snapshot.auth.canWrite && this.dirtyKeys.size > 0) {
        void this.flushAll();
      }
    });

    const checkSession = () => {
      if (this.loggingOut || !this.snapshot.initialized || this.bootstrapPromise || this.authError) return;
      this.checkingSession = this.snapshot.auth.canWrite;
      void this.bootstrap();
      if (this.checkingSession) this.emit();
    };
    window.addEventListener('focus', checkSession);
    window.addEventListener('pageshow', event => {
      if (event.persisted) checkSession();
    });

    // Per moe guide data: flush pending writes on visibilitychange -> hidden
    // using normal fetch (NEVER keepalive: true / sendBeacon).
    if (typeof document === 'undefined') return;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkSession();
      if (document.visibilityState === 'hidden' && this.snapshot.auth.canWrite && this.dirtyKeys.size > 0) {
        void this.flushAll();
      }
    });
  }

  async bootstrap(): Promise<void> {
    if (this.loggingOut) return;
    if (this.bootstrapPromise) return this.bootstrapPromise;
    const epoch = this.authEpoch;
    const pending = this._bootstrapInternal(epoch).finally(() => {
      if (this.bootstrapPromise === pending) this.bootstrapPromise = null;
    });
    this.bootstrapPromise = pending;
    return pending;
  }

  private resetPrivateState(): void {
    // Invalidate outstanding requests before detaching the previous queue.
    // Its values, dirty flags and versions stay in that user's namespace.
    this.session++;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.inflight.clear();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryAttempt = 0;
    this.checkingSession = false;
    this.snapshot = { ...this.snapshot, ...emptyPrivateState() };
    this.versions = {};
    this.dirtyKeys.clear();
    this.syncErrors.clear();
    this.oversized.clear();
    for (const key of STATE_KEYS) this.failedReads.delete(key);
  }

  private async _bootstrapInternal(epoch: number): Promise<void> {
    this.bindBrowserLifecycle();
    if (!this.snapshot.initialized) {
      this.snapshot.loading = true;
      this.emit();
    }

    if (this.adapter.getSiteConfig) {
      const revision = this.snapshot.contentRevision;
      const session = this.session;
      const config = await this.adapter.getSiteConfig().catch(() => null);
      if (epoch !== this.authEpoch || session !== this.session) return;
      if (!config || revision === this.snapshot.contentRevision) this.applyConfigResult(config);
    }
    if (epoch !== this.authEpoch) return;
    const session = this.session;
    let auth: MoeAuthState;
    try {
      auth = await this.adapter.getAuthState();
    } catch {
      auth = {
        authStatus: 'unknown', checked: true, unavailable: true, canWrite: false,
        role: 'guest', userId: null, username: null, loginUrl: this.snapshot.auth.loginUrl,
      };
    }
    if (epoch !== this.authEpoch || session !== this.session) return;
    // A temporary config failure can be followed by selfhost discovery on
    // the auth call. Fail closed before any shared cache read or write.
    if (auth.backendMode === 'selfhost' || this.adapter.mode === 'selfhost' || this.snapshot.siteConfig.mode === 'selfhost') {
      if (this.snapshot.siteConfig.mode !== 'selfhost') {
        const config = await this.adapter.getSiteConfig?.().catch(() => null);
        if (epoch !== this.authEpoch || session !== this.session) return;
        this.applySiteConfig(config?.mode === 'selfhost'
          ? config : { ...createDefaultSiteConfig('selfhost'), publicRead: false });
      }
      if (auth.publicRead === false && !this.privateContent) {
        this.applySiteConfig({ ...this.snapshot.siteConfig, publicRead: false });
      }
    }
    if (epoch !== this.authEpoch) return;
    const verifiedSession = this.checkingSession;
    this.checkingSession = false;
    const authStatus = auth.unavailable || !auth.checked ? 'unknown' : auth.authStatus;
    const canWrite = authStatus === 'authenticated' && auth.canWrite;
    auth = {
      ...auth, authStatus, canWrite,
      userId: canWrite ? auth.userId : null,
      username: canWrite ? auth.username : null,
    };

    // A later bootstrap can follow a login or logout in the same browser.
    // Keep pending edits and guest practice intact when the account is unchanged.
    const previous = this.snapshot.auth;
    const prefix = userStoragePrefix(auth, this.snapshot.siteConfig);
    const sameSession = authStatus === 'guest' ? previous.authStatus === 'guest'
      : prefix !== null && prefix === userStoragePrefix(previous, this.snapshot.siteConfig);
    if (this.snapshot.siteConfig.mode === 'selfhost' && previous.checked && previous.userId !== auth.userId) {
      if (this.privateContent || !canWrite) this.purgeContent();
      if (authStatus !== 'unknown') this.broadcastAuthChange();
    }
    this.snapshot = { ...this.snapshot, auth };
    if (!this.snapshot.initialized && this.adapter.getSiteConfig && !this.privateContent) this.hydratePublicContent();
    this.authError = null;
    if (sameSession && !this.refreshOnBootstrap) {
      if (verifiedSession) this.snapshot.contentRevision++;
      this.emit();
      return;
    }
    this.refreshOnBootstrap = false;
    this.snapshot.loading = true;
    if (!sameSession) this.resetPrivateState();
    const activeSession = this.session;
    try {
      if (prefix) {
        if (this.snapshot.siteConfig.mode === 'moengine') this.migrateScopedMeta();
        for (const key of STATE_KEYS) this.reconcileKey(key);
      }
      this.updateSyncBadge();
      this.emit();

      if (epoch !== this.authEpoch) return;
      await Promise.all([
        this.pullCatalog(),
        ...(canWrite ? STATE_KEYS.map(key => this.pullStateKey(key)) : []),
      ]);
    } finally {
      if (epoch === this.authEpoch && activeSession === this.session) {
        this.snapshot = {
          ...this.snapshot, contentRevision: this.snapshot.contentRevision + 1, initialized: true, loading: false,
        };
        this.updateSyncBadge();
        this.emit();
      }
    }

    if (epoch === this.authEpoch && activeSession === this.session && this.snapshot.auth.canWrite && this.dirtyKeys.size > 0) {
      void this.flushAll();
    }
  }

  private userKv() {
    return this.adapter.selfhost?.userKvFor(this.snapshot.auth.userId) ?? this.adapter.userKv;
  }

  private markPrivateResponse(): void {
    if (this.privateContent) return;
    // A private response overrides discovery, even on a 404. Preserve
    // authorized in-flight reads while disabling all shared caching.
    this.publicReadConfirmed = false;
    this.snapshot = {
      ...this.snapshot,
      siteConfig: { ...this.snapshot.siteConfig, publicRead: false },
      contentRevision: this.snapshot.contentRevision + 1,
    };
    if (this.snapshot.auth.canWrite) this.clearSharedContent();
    else this.purgeContent();
    this.emit();
  }

  // The SDK can report a missing key as null or a 404. Other failures must
  // stay distinct from confirmed empty values, especially for backups.
  private async readRemote<T>(key: string): Promise<MoeKvEntry<T> | null> {
    const epoch = this.authEpoch;
    const session = this.session;
    const revision = this.contentEpoch;
    const isState = key.startsWith('state/');
    const stale = () => epoch !== this.authEpoch || (isState ? session !== this.session : revision !== this.contentEpoch);
    if (isState && !this.snapshot.auth.canWrite) throw new Error('无法读取个人学习状态');
    try {
      const entry = isState
        ? await this.userKv().getEntry<T>(key)
        : await this.adapter.appKv.getEntry<T>(key, () => {
            if (!stale()) this.markPrivateResponse();
          });
      if (stale()) throw new Error('Stale read');
      if (entry !== null && entry?.value == null) throw new Error('Invalid KV entry');
      this.failedReads.delete(key);
      return entry;
    } catch (error) {
      if (stale()) throw error;
      const status = (error as MoeErrorLike)?.status;
      if (status === 404) {
        this.failedReads.delete(key);
        return null;
      }
      this.failedReads.add(key);
      if (!isState && status === 401 && this.snapshot.siteConfig.mode === 'selfhost') {
        this.publicReadConfirmed = false;
        this.snapshot.siteConfig = { ...this.snapshot.siteConfig, publicRead: false };
      }
      if ((status === 401 || status === 403) && session === this.session && this.snapshot.auth.canWrite) {
        this.revokeWriteAccess(status, !isState && status === 401);
      } else if (!isState && status === 401) {
        this.purgeContent();
        this.emit();
      }
      throw error;
    }
  }

  private async pullKey<T>(
    key: string,
    empty: () => T,
    normalize: (raw: unknown) => T,
    apply: (val: T) => void,
  ): Promise<void> {
    const revision = this.contentEpoch;
    const entry = await this.readRemote<T>(key).catch(() => undefined);
    if (entry === undefined || revision !== this.contentEpoch || (this.privateContent && !this.snapshot.auth.canWrite)) return;
    const value = entry ? normalize(entry.value) : empty();
    apply(value);
    if (this.snapshot.auth.canWrite) this.writeLocal(key, entry ? value : undefined);
  }

  async refreshContent(savedPublicRead?: boolean): Promise<void> {
    if (this.loggingOut) return;
    const epoch = this.authEpoch;
    // A successful settings PUT is authoritative even if the next config
    // request fails. Invalidate open tabs before any further content read.
    if (savedPublicRead !== undefined && savedPublicRead !== this.snapshot.siteConfig.publicRead) {
      this.applySiteConfig({ ...this.snapshot.siteConfig, publicRead: savedPublicRead });
      this.broadcastAuthChange();
    }
    if (this.bootstrapPromise) await this.bootstrapPromise;
    if (epoch !== this.authEpoch) return;
    const session = this.session;
    // Resolve the policy before starting reads. No private response may
    // reach a cache while a public-to-private change is being discovered.
    if (this.adapter.getSiteConfig) {
      this.publicReadConfirmed = false;
      const beforeConfig = this.snapshot.contentRevision;
      const config = await this.adapter.getSiteConfig().catch(() => null);
      if (epoch !== this.authEpoch || session !== this.session) return;
      // A focus check can advance the revision during discovery. A failed
      // config read must still disable caching for this refresh.
      if (!config || beforeConfig === this.snapshot.contentRevision) {
        this.applyConfigResult(config && savedPublicRead === false ? { ...config, publicRead: false } : config);
      }
      if (epoch !== this.authEpoch) return;
      if (session !== this.session) return this.bootstrap();
    }
    const revision = this.contentEpoch;
    await this.pullCatalog();
    if (epoch !== this.authEpoch || session !== this.session || revision !== this.contentEpoch) return;
    this.invalidateLessonRequests();
    this.snapshot = {
      ...this.snapshot, contentRevision: this.snapshot.contentRevision + 1,
      ...(!this.failedReads.has(KV_KEYS.CONTENT_INDEX) && { lessons: {} }),
    };
    this.emit();
  }

  private async pullCatalog(): Promise<void> {
    if (this.privateContent && !this.snapshot.auth.canWrite) return;
    const tasks: Promise<unknown>[] = [
      this.pullKey(
        KV_KEYS.CONTENT_INDEX,
        createEmptyContentIndex,
        normalizeLoadedContentIndex,
        value => this.snapshot.contentIndex = value,
      ),
      this.pullKey(
        KV_KEYS.GRAMMAR_RULES,
        createEmptyGrammarRules,
        normalizeLoadedGrammarRules,
        value => this.snapshot.grammarRules = value,
      ),
    ];

    await Promise.all(tasks);
  }

  logout(): Promise<void> {
    if (this.logoutPromise) return this.logoutPromise;
    this.authEpoch++;
    this.loggingOut = true;
    this.authError = null;
    // Publish the promise before notifying subscribers, including re-entrant
    // callers. Navigation buttons use the sync badge for errors, while forms
    // await the original promise and can display their own failure message.
    const pending = Promise.resolve().then(() => this.finishLogout());
    this.logoutPromise = pending;
    const clear = () => { this.logoutPromise = null; };
    void pending.then(clear, clear);
    this.resetToGuest();
    return pending;
  }

  private async finishLogout(): Promise<void> {
    try {
      await this.adapter.logout?.();
    } catch (error) {
      this.authError = '退出登录失败，请重试 · Sign-out failed, please retry.';
      throw error;
    } finally {
      this.authEpoch++;
      this.loggingOut = false;
      this.resetToGuest();
      this.broadcastAuthChange();
    }
  }

  private resetToGuest(): void {
    this.purgeContent();
    this.refreshOnBootstrap = true;
    this.bootstrapPromise = null;
    this.resetPrivateState();
    this.storageFailures.clear();
    this.snapshot = {
      ...this.snapshot,
      loading: false,
      auth: {
        ...this.snapshot.auth,
        authStatus: 'guest',
        checked: true,
        unavailable: false,
        role: 'guest',
        canWrite: false,
        userId: null,
        username: null,
      },
    };
    this.updateSyncBadge();
    this.emit();
  }

  private async pullStateKey(key: WritableStateKey): Promise<void> {
    const session = this.session;
    const initialVersion = this.versions[key];
    const entry = await this.readRemote<StateValue>(key).catch(() => undefined);
    if (entry === undefined || session !== this.session || !this.snapshot.auth.canWrite) return;

    const local = this.reconcileKey(key);
    // Another tab may have completed a newer write during this GET.
    if (initialVersion !== this.versions[key] && !this.dirtyKeys.has(key)) return;
    this.applyRemoteState(key, entry, local);
  }

  private emptyState(key: WritableStateKey): StateValue {
    if (key === KV_KEYS.STATE_PROGRESS) return createEmptyProgressState();
    if (key === KV_KEYS.STATE_VOCAB) return createEmptyVocabState();
    return createEmptyGrammarUserState();
  }

  private applyRemoteState(
    key: WritableStateKey, entry: MoeKvEntry<StateValue> | null, local: StateValue | null | undefined,
  ): void {
    if (entry) this.versions[key] = String(entry.version);
    else delete this.versions[key];

    let value: StateValue;
    if (!this.dirtyKeys.has(key)) {
      value = entry ? normalizeLoadedState(key, entry.value) : this.emptyState(key);
    } else if (!entry) {
      value = this.getStateValueByKey(key);
    } else if (key === KV_KEYS.STATE_VOCAB) {
      // Keep both raw key sets available until both deletion maps are resolved.
      value = mergeVocabState(normalizeVocabState(entry.value), normalizeVocabState(local ?? this.snapshot.vocab));
    } else if (key === KV_KEYS.STATE_PROGRESS) {
      value = mergeProgressState(entry.value as ProgressState, this.snapshot.progress);
    } else {
      value = mergeGrammarUserState(normalizeGrammarUserState(entry.value), this.snapshot.grammarState);
    }
    this.setStateValueByKey(key, value);
    this.writeLocal(key, value);
    this.persistKeyMeta(key);
  }

  private async loadAfterAuth(id: string): Promise<LessonContent | null> {
    const epoch = this.authEpoch;
    await this.bootstrap();
    return epoch === this.authEpoch && this.snapshot.auth.checked ? this.loadLesson(id) : null;
  }

  loadLesson(id: string): Promise<LessonContent | null> {
    if (this.loggingOut || !id || this.missingLessons.has(id)) return Promise.resolve(null);
    if (this.adapter.getSiteConfig && !this.snapshot.auth.checked) {
      return this.loadAfterAuth(id);
    }
    if (this.privateContent && (this.checkingSession || !this.snapshot.auth.canWrite)) return Promise.resolve(null);
    const pending = this.lessonRequests.get(id);
    if (pending) return pending;
    const key = KV_KEYS.lesson(id);
    if (Object.hasOwn(this.snapshot.lessons, id) && !this.failedReads.has(key)) {
      return Promise.resolve(this.snapshot.lessons[id]);
    }

    const rawCached = this.readLocal<LessonContent>(key);
    const cached = rawCached ? normalizeLoadedLesson(rawCached) : null;
    const request = this.fetchLesson(id, key).finally(() => {
      if (this.lessonRequests.get(id) === request) this.lessonRequests.delete(id);
    });
    this.lessonRequests.set(id, request);
    if (cached && !this.snapshot.lessons[id]) {
      this.snapshot.lessons = { ...this.snapshot.lessons, [id]: cached };
      this.emit();
    }
    return request;
  }

  private async fetchLesson(id: string, key: string): Promise<LessonContent | null> {
    const revision = this.contentEpoch;
    const entry = await this.readRemote<LessonContent>(key).catch(() => undefined);
    if (revision !== this.contentEpoch) return null;
    if (entry === undefined) return this.snapshot.lessons[id] ?? null;
    const normalized = entry ? normalizeLoadedLesson(entry.value) : null;
    if (normalized) {
      this.snapshot.lessons = { ...this.snapshot.lessons, [id]: normalized };
    } else {
      this.missingLessons.add(id);
      const lessons = { ...this.snapshot.lessons };
      delete lessons[id];
      this.snapshot.lessons = lessons;
    }
    if (this.snapshot.auth.canWrite && (!normalized || this.cacheLessons)) {
      this.writeLocal(key, normalized ?? undefined);
      this.updateSyncBadge();
    }
    this.emit();
    return normalized;
  }

  // --------------------------------------------------------------------------
  // State Mutators (0ms Local-First Write + Background Sync for Signed-In Users)
  // --------------------------------------------------------------------------

  updateProgress(updater: (prev: ProgressState) => ProgressState, debounceMs = 150): void {
    if (this.loggingOut || this.checkingSession) return;
    this.reconcileKey(KV_KEYS.STATE_PROGRESS);
    const updated = updater(this.snapshot.progress);
    const next: ProgressState = {
      ...updated,
      schemaVersion: this.snapshot.siteConfig.mode === 'selfhost' ? 2 : 1,
      updatedAt: new Date().toISOString(),
    };
    this.snapshot.progress = next;
    this.commitMutation(KV_KEYS.STATE_PROGRESS, next, debounceMs);
  }

  updateVocab(updater: (prev: VocabState) => VocabState, debounceMs = 150): void {
    if (this.loggingOut || this.checkingSession) return;
    this.reconcileKey(KV_KEYS.STATE_VOCAB);
    const previousItems = { ...this.snapshot.vocab.items };
    const deletedItems = { ...this.snapshot.vocab.deletedItems };
    const now = Date.now();
    const updated = updater(this.snapshot.vocab);
    if (updated === this.snapshot.vocab) {
      this.updateSyncBadge();
      this.emit();
      return;
    }
    const next: VocabState = {
      ...updated,
      schemaVersion: this.snapshot.siteConfig.mode === 'selfhost' ? 2 : 1,
      updatedAt: new Date(now).toISOString(),
    };
    next.items = keyVocabItems(next.items);
    for (const [id, item] of Object.entries(previousItems)) {
      if (!Object.hasOwn(next.items, id)) {
        deletedItems[id] = new Date(Math.max(now, Date.parse(item.updatedAt) || 0)).toISOString();
        continue;
      }
      const edit = next.items[id];
      if (edit !== item) {
        const updatedAt = next.updatedAt;
        next.items[id] = {
          ...edit,
          updatedAt,
          noteUpdatedAt: edit.note !== item.note ? updatedAt
            : item.noteUpdatedAt ?? (item.note !== undefined ? item.updatedAt : undefined),
          fsrsUpdatedAt: edit.fsrs !== item.fsrs ? updatedAt : item.fsrsUpdatedAt,
        };
      }
    }
    for (const id of Object.keys(deletedItems)) {
      if (!Object.hasOwn(next.items, id)) continue;
      // An explicit re-add must be newer even when both actions occur in the same millisecond.
      const itemTime = new Date(Math.max(now, (Date.parse(deletedItems[id]) || 0) + 1));
      next.items[id] = { ...next.items[id], updatedAt: itemTime.toISOString() };
      delete deletedItems[id];
    }
    if (Object.keys(deletedItems).length > 0) next.deletedItems = deletedItems;
    else delete next.deletedItems;
    this.snapshot.vocab = normalizeVocabState(next);
    this.commitMutation(KV_KEYS.STATE_VOCAB, this.snapshot.vocab, debounceMs);
  }

  updateGrammarState(updater: (prev: GrammarUserState) => GrammarUserState, debounceMs = 150): void {
    if (this.loggingOut || this.checkingSession) return;
    this.reconcileKey(KV_KEYS.STATE_GRAMMAR);
    const previous = this.snapshot.grammarState;
    const mastery = { ...previous.mastery };
    const updated = updater(previous);
    const next: GrammarUserState = {
      ...updated,
      schemaVersion: this.snapshot.siteConfig.mode === 'selfhost' ? 2 : 1,
      updatedAt: new Date().toISOString(),
    };
    next.masteryUpdatedAt = {};
    for (const [id, value] of Object.entries(next.mastery)) {
      const oldTime = previous.masteryUpdatedAt ? previous.masteryUpdatedAt[id] : previous.updatedAt;
      if (value !== mastery[id]) next.masteryUpdatedAt[id] = next.updatedAt;
      else if (oldTime) next.masteryUpdatedAt[id] = oldTime;
    }
    this.snapshot.grammarState = normalizeGrammarUserState(next);
    this.commitMutation(KV_KEYS.STATE_GRAMMAR, this.snapshot.grammarState, debounceMs);
  }

  private commitMutation(key: WritableStateKey, value: unknown, debounceMs: number): void {
    // Guest read-only mode: memory-only sandbox, NEVER persists to KV or server
    if (!this.snapshot.auth.canWrite) {
      this.emit();
      return;
    }

    // 1. 0ms synchronous local persistence
    this.dirtyKeys.add(key);
    this.oversized.delete(key);
    this.writeLocal(key, value);
    this.persistKeyMeta(key);
    this.updateSyncBadge();
    this.emit();

    // 2. Schedule debounced background sync
    const existingTimer = this.timers.get(key);
    if (existingTimer) clearTimeout(existingTimer);

    const timer = setTimeout(() => {
      this.timers.delete(key);
      void this.syncKey(key);
    }, debounceMs);
    this.timers.set(key, timer);
  }

  private getStateValueByKey(key: WritableStateKey): ProgressState | VocabState | GrammarUserState {
    if (key === KV_KEYS.STATE_PROGRESS) return this.snapshot.progress;
    if (key === KV_KEYS.STATE_VOCAB) return this.snapshot.vocab;
    return this.snapshot.grammarState;
  }

  private setStateValueByKey(
    key: WritableStateKey,
    value: ProgressState | VocabState | GrammarUserState,
  ): void {
    if (key === KV_KEYS.STATE_PROGRESS) this.snapshot.progress = value as ProgressState;
    else if (key === KV_KEYS.STATE_VOCAB) this.snapshot.vocab = value as VocabState;
    else this.snapshot.grammarState = value as GrammarUserState;
  }

  private async syncKey(key: WritableStateKey): Promise<void> {
    if (this.loggingOut || !this.snapshot.auth.canWrite || this.snapshot.loading) return;
    const session = this.session;
    if (this.checkingSession) {
      await this.bootstrapPromise;
      if (session !== this.session) return;
    }
    if (this.oversized.has(key)) return;
    this.reconcileKey(key);
    if (!this.dirtyKeys.has(key)) return;

    // Serialize writes per key: wait for in-flight write to complete before issuing next
    const existing = this.inflight.get(key);
    if (existing) {
      await existing;
      if (session === this.session && !this.syncErrors.has(key)) await this.syncKey(key);
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.syncErrors.delete(key);
      this.updateSyncBadge();
      this.emit();
      return;
    }

    const work = this._performSyncKey(key, session).finally(() => {
      if (session !== this.session) return;
      this.inflight.delete(key);
      this.updateSyncBadge();
      this.emit();
    });

    this.inflight.set(key, work);
    this.updateSyncBadge();
    this.emit();
    await work;
  }

  private async _performSyncKey(key: WritableStateKey, session: number): Promise<void> {
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!this.snapshot.auth.canWrite || !this.dirtyKeys.has(key)) return;
        const payload = this.getStateValueByKey(key);
        const version = this.versions[key];
        let res;
        try {
          res = await this.userKv().set(key, this.serializedValue(key, payload),
            version != null ? { ifVersion: String(version) } : { onlyIfAbsent: true });
        } catch (err) {
          if (session !== this.session) return;
          if ((err as MoeErrorLike)?.status !== 412 || attempt > 0) throw err;
          const entry = await this.readRemote<StateValue>(key);
          if (session !== this.session || !this.snapshot.auth.canWrite) return;
          const local = this.reconcileKey(key);
          if (!this.dirtyKeys.has(key)) return;
          this.applyRemoteState(key, entry, local);
          continue;
        }

        if (session !== this.session || !this.snapshot.auth.canWrite) return;
        this.reconcileKey(key);
        // A newer local edit (including one from another tab) still needs a
        // PUT. Never clear its flag or replace a newer server version.
        if (version !== this.versions[key]) return;
        this.versions[key] = String(res.version);
        if (this.getStateValueByKey(key) === payload) this.dirtyKeys.delete(key);
        this.syncErrors.delete(key);
        if (this.syncErrors.size === 0) this.retryAttempt = 0;
        this.snapshot.sync.lastSyncedAt = new Date().toISOString();
        this.persistKeyMeta(key);
        return;
      }
    } catch (rawErr) {
      if (session !== this.session) return;
      const status = (rawErr as MoeErrorLike)?.status;
      if (status === 401 || status === 403) {
        this.revokeWriteAccess(status);
        return;
      }
      if (status === 413) {
        this.oversized.add(key);
        this.syncErrors.set(key, '数据超过 1 MiB 限制');
        return;
      }
      this.syncErrors.set(key, status === 412 ? '多端版本冲突 · 点击重试' : '连接断开 · 点击重试');
      this.scheduleAutoRetry();
    }
  }

  private revokeWriteAccess(status: 401 | 403, contentDenied = false): void {
    if (contentDenied || this.privateContent) this.purgeContent();
    else this.snapshot = { ...this.snapshot, contentRevision: this.snapshot.contentRevision + 1 };
    this.snapshot.initialized = true;
    this.snapshot.loading = false;
    this.authError = status === 401 ? '登录已过期 · 请重新登录' : '无写入权限（只读）';
    this.snapshot.auth = {
      ...this.snapshot.auth, authStatus: 'unknown', canWrite: false, role: 'guest', userId: null, username: null,
    };
    this.resetPrivateState();
    this.updateSyncBadge();
    this.emit();
  }

  private scheduleAutoRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    const delayMs = Math.min(30_000, 2_000 * Math.pow(2, this.retryAttempt));
    this.retryAttempt = Math.min(this.retryAttempt + 1, 5);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.dirtyKeys.size > 0 && this.snapshot.auth.canWrite) {
        void this.flushAll();
      }
    }, delayMs);
  }

  private updateSyncBadge(): void {
    let errorMessage = this.authError;
    if (this.snapshot.auth.canWrite) {
      const storageFailed = Array.from(this.storageFailures).some(([id, { key }]) => id === this.localKey(key));
      errorMessage = storageFailed ? '本地存储写入失败' : this.syncErrors.values().next().value ?? null;
    }
    this.snapshot.sync = {
      ...this.snapshot.sync,
      status: errorMessage ? 'error' : this.inflight.size ? 'syncing' : this.dirtyKeys.size ? 'pending' : 'idle',
      pendingCount: this.dirtyKeys.size,
      errorMessage,
    };
  }

  async flushAll(): Promise<void> {
    for (const [key, timer] of this.timers.entries()) {
      clearTimeout(timer);
      this.timers.delete(key);
    }
    const keys = Array.from(this.dirtyKeys);
    await Promise.all(keys.map((k) => this.syncKey(k)));
  }

  /**
   * Manual retry — strictly ONLY invoked from the • Sync ! error state.
   */
  async retrySync(): Promise<void> {
    if (this.snapshot.sync.status !== 'error') return;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.retryAttempt = 0;
    if (this.authError) {
      await this.bootstrap();
      if (this.snapshot.auth.canWrite) await this.flushAll();
      return;
    }
    if (!this.snapshot.auth.canWrite) return;
    this.oversized.clear();
    for (const [id, { key, value }] of this.storageFailures) {
      if (id === this.localKey(key)) this.writeLocal(key, value);
    }
    this.snapshot.sync = {
      ...this.snapshot.sync,
      status: 'syncing',
      errorMessage: null,
    };
    this.emit();
    await this.flushAll();
    this.updateSyncBadge();
    this.emit();
  }

  /**
   * Build complete JSON backup of all 6 KV groups (invoked from ? modal footer).
   */
  async buildFullBackupExport(): Promise<FullBackupExport> {
    await this.bootstrap();
    const { auth, contentIndex } = this.snapshot;
    const session = this.session;
    if (auth.authStatus === 'unknown') throw new Error('无法导出完整备份：登录状态未知');
    const required = [KV_KEYS.CONTENT_INDEX, KV_KEYS.GRAMMAR_RULES, ...(auth.canWrite ? STATE_KEYS : [])];
    const checkReads = () => {
      if (session !== this.session || this.checkingSession) throw new Error('无法导出完整备份：登录状态已变更');
      const failed = required.find(key => this.failedReads.has(key));
      if (failed) {
        this.refreshOnBootstrap = true;
        throw new Error(`无法导出完整备份：读取 ${failed} 失败`);
      }
    };
    checkReads();
    const lessons: Record<string, LessonContent> = {};
    for (const summary of contentIndex.lessons) {
      const lesson = await this.loadLesson(summary.id);
      if (!lesson || this.failedReads.has(KV_KEYS.lesson(summary.id))) {
        throw new Error(`无法导出完整备份：缺少课程 ${summary.id}`);
      }
      lessons[summary.id] = lesson;
    }
    checkReads();
    const hasV2 = this.snapshot.siteConfig.mode === 'selfhost'
      || contentIndex.schemaVersion === 2
      || this.snapshot.grammarRules.schemaVersion === 2
      || Object.values(lessons).some(lesson => lesson.schemaVersion === 2)
      || (auth.canWrite && (
        this.snapshot.progress.schemaVersion === 2
        || this.snapshot.vocab.schemaVersion === 2
        || this.snapshot.grammarState.schemaVersion === 2
      ));
    const { vocab, grammarState } = this.snapshot;
    return {
      exportedAt: new Date().toISOString(),
      app: this.snapshot.siteConfig.mode === 'selfhost' ? 'lingua-lab' : 'deutsch-video-lab',
      schemaVersion: hasV2 ? 2 : 1,
      ...(auth.canWrite && { user: { id: auth.userId, username: auth.username } }),
      kv: {
        'content/index': contentIndex,
        'content/lessons': lessons,
        'content/grammar-rules': this.snapshot.grammarRules,
        'state/progress': auth.canWrite ? this.snapshot.progress : createEmptyProgressState(),
        'state/vocab': auth.canWrite ? (hasV2 ? vocab : compactVocabState(vocab)) : createEmptyVocabState(),
        'state/grammar': auth.canWrite ? (hasV2 ? grammarState : compactGrammarUserState(grammarState)) : createEmptyGrammarUserState(),
      },
    };
  }
}

export { DeutschLabStore as LabSyncStore };

let singletonStore: DeutschLabStore | null = null;

export function getLabStore(): DeutschLabStore {
  if (!singletonStore) {
    singletonStore = new DeutschLabStore();
  }
  return singletonStore;
}
