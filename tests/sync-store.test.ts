import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EXAMPLE_GRAMMAR_STATE,
  EXAMPLE_KV_ENTRIES,
  EXAMPLE_PROGRESS_STATE,
  EXAMPLE_READING_LESSON,
  EXAMPLE_VOCAB_STATE,
} from '../seed/example-data';
import type { MoeKvEntry, MoeKvScopeClient } from '../src/lib/moe-client';
import { createAutoAdapter, type LabBackendAdapter } from '../src/lib/adapter';
import { getUiLocale, configureUiLocale } from '../src/lib/i18n';
import { BUILTIN_LANGUAGE_PROFILES } from '../src/lib/languages';
import { createVocabEntryFromLesson, vocabStorageKey } from '../src/lib/format';
import { normalizeGrammarUserState, normalizeVocabState } from '../src/lib/schema-compat';
import { SelfHostAdapter } from '../src/lib/selfhost-client';
import {
  ACTIVE_LANG_STORAGE_KEY,
  createEmptyGrammarUserState,
  createEmptyProgressState,
  createEmptyVocabState,
  DeutschLabStore,
  KV_KEYS,
  LabSyncStore,
  type LabSnapshot,
  lessonLoadKey,
  mergeGrammarUserState,
  mergeProgressState,
  mergeVocabState,
} from '../src/lib/sync-store';
import type { DailyStudyLogEntry, MoeAuthState, ProgressState, SiteConfig } from '../src/lib/types';

const { STATE_PROGRESS, STATE_VOCAB, STATE_GRAMMAR } = KV_KEYS;
const stateKeys = [STATE_PROGRESS, STATE_VOCAB, STATE_GRAMMAR];
const contentKeys = [KV_KEYS.CONTENT_INDEX, KV_KEYS.GRAMMAR_RULES, KV_KEYS.lesson('R-001'), KV_KEYS.lesson('EP-01')];
const basePrefix = 'dvl:kv:v1:';
const appPrefix = basePrefix + 'app:';
const now = '2026-12-17T08:00:00.000Z';
const earlier = '2026-12-16T08:00:00.000Z';

function entry(key: string, value: unknown, version: string | number = 'v1'): MoeKvEntry {
  return { key, value, version, updated_at: earlier };
}

function saved(key: string, version: string | number = 'v2') {
  return { key, version, updated_at: now };
}

function httpError(status: number) {
  return Object.assign(new Error(`HTTP ${status}`), { status });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => { resolve = finish; });
  return { promise, resolve };
}

function studyLog(date: string, flags: Partial<DailyStudyLogEntry> = {}): DailyStudyLogEntry {
  return { date, r: false, l: false, v: false, ...flags };
}

function withDay(state: ProgressState, date: string, flags: Partial<DailyStudyLogEntry> = {}): ProgressState {
  return { ...state, studyLog: { ...state.studyLog, [date]: studyLog(date, flags) } };
}

function memoryStorage() {
  const records = new Map<string, string>();
  return {
    records,
    get length() { return records.size; },
    key: (index: number) => [...records.keys()][index] ?? null,
    getItem: vi.fn((key: string) => records.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { records.set(key, value); }),
    removeItem: vi.fn((key: string) => { records.delete(key); }),
  };
}

function mockKv(prefix: 'content/' | 'state/') {
  const remote = new Map(Object.entries(EXAMPLE_KV_ENTRIES)
    .filter(([key]) => key.startsWith(prefix))
    .map(([key, value]) => [key, entry(key, value)]));
  const getEntry = vi.fn(async (key: string) => remote.get(key) ?? null);
  const set = vi.fn(async (key: string, value: unknown, opts?: Parameters<MoeKvScopeClient['set']>[2]) => {
    const current = remote.get(key);
    if ((opts?.ifVersion !== undefined && opts.ifVersion !== String(current?.version)) || (opts?.onlyIfAbsent && current)) {
      throw httpError(412);
    }
    const version = !current ? 'v1' : typeof current.version === 'number'
      ? current.version + 1 : `v${Number(current.version.slice(1)) + 1}`;
    remote.set(key, entry(key, structuredClone(value), version));
    return saved(key, version);
  });
  const client: MoeKvScopeClient = {
    getEntry: <T>(key: string) => getEntry(key) as Promise<MoeKvEntry<T> | null>,
    set,
    delete: vi.fn(),
  };
  return { client, remote, getEntry, set, delete: client.delete };
}

function fixture(role: MoeAuthState['role'] = 'owner', userId = 1, storage = memoryStorage()) {
  const appKv = mockKv('content/');
  const userKv = mockKv('state/');
  const getAuthState = vi.fn(async (): Promise<MoeAuthState> => ({
    authStatus: role === 'guest' ? 'guest' : 'authenticated',
    checked: true,
    role,
    canWrite: role !== 'guest',
    userId: role === 'guest' ? null : userId,
    username: role === 'guest' ? null : role,
    loginUrl: '/_moe/auth/login',
  }));
  const adapter = { getAuthState, appKv: appKv.client, userKv: userKv.client };
  const makeStore = () => new DeutschLabStore({ adapter, storage });
  const { records } = storage;
  const userPrefix = `${basePrefix}u:${userId}:`;
  const read = (key: string): unknown => {
    const prefix = key.startsWith('content/') ? appPrefix : userPrefix;
    return JSON.parse(records.get(prefix + key) ?? 'null');
  };
  const dirtyKeys = () => stateKeys.filter(key => read('dirty:' + key));
  return { store: makeStore(), makeStore, appKv, userKv, records, storage, getAuthState, userPrefix, read, dirtyKeys };
}

function expectEmptyState(snapshot: LabSnapshot) {
  expect(snapshot.progress).toEqual(createEmptyProgressState());
  expect(snapshot.vocab).toEqual(createEmptyVocabState());
  expect(snapshot.grammarState).toEqual(createEmptyGrammarUserState());
  expect(snapshot.sync).toMatchObject({ status: 'idle', pendingCount: 0, lastSyncedAt: null });
}

function expectNoPrivateCalls(userKv: ReturnType<typeof mockKv>) {
  expect(userKv.getEntry).not.toHaveBeenCalled();
  expect(userKv.set).not.toHaveBeenCalled();
  expect(userKv.delete).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(now));
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('local-first sync', () => {
  it('writes data and the dirty queue synchronously, then debounces versioned PUTs', async () => {
    const { store, read, userKv: { set } } = fixture();
    await store.bootstrap();
    store.updateProgress((state) => withDay(state, '2026-12-17', { r: true }));
    expect(set).not.toHaveBeenCalled();
    expect(read(STATE_PROGRESS)).toEqual(store.getSnapshot().progress);
    expect(read('dirty:' + STATE_PROGRESS)).toBe(true);
    expect(read('__dirty')).toBeNull();
    expect(store.getSnapshot().sync).toMatchObject({ status: 'pending', pendingCount: 1 });

    store.updateProgress((state) => withDay(state, '2026-12-17', { r: true, v: true }));
    await vi.advanceTimersByTimeAsync(149);
    expect(set).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(set).toHaveBeenCalledExactlyOnceWith(STATE_PROGRESS, store.getSnapshot().progress, { ifVersion: 'v1' });
    expect(read('dirty:' + STATE_PROGRESS)).toBeNull();
    expect(store.getSnapshot().sync).toMatchObject({
      status: 'idle', pendingCount: 0, lastSyncedAt: expect.any(String),
    });
  });

  it('persists regular user edits immediately and syncs only to userKv with If-Match', async () => {
    const { store, appKv, userKv, read, dirtyKeys } = fixture('user', 42);
    userKv.remote.set(STATE_VOCAB, entry(STATE_VOCAB, EXAMPLE_VOCAB_STATE, 'v4'));
    userKv.remote.set(STATE_GRAMMAR, entry(STATE_GRAMMAR, EXAMPLE_GRAMMAR_STATE, 'v7'));
    const backup = await store.buildFullBackupExport();
    expect(backup.user).toEqual({ id: 42, username: 'user' });

    store.updateProgress(s => withDay(s, '2026-12-17', { r: true }));
    store.updateVocab(s => ({ ...s, items: {} }));
    store.updateGrammarState(s => ({ ...s, mastery: { 'G-01': 'mastered' } }));
    const { progress, vocab, grammarState } = store.getSnapshot();
    expect(read(STATE_PROGRESS)).toEqual(progress);
    expect(read(STATE_VOCAB)).toEqual(vocab);
    expect(normalizeGrammarUserState(read(STATE_GRAMMAR))).toEqual(grammarState);
    expect(read(STATE_GRAMMAR)).toMatchObject({ dictationErrors: EXAMPLE_GRAMMAR_STATE.dictationErrors });
    expect(dirtyKeys()).toEqual(stateKeys);
    expect(userKv.set).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(150);
    expect(appKv.getEntry.mock.calls.map(([key]) => key).sort()).toEqual([...contentKeys].sort());
    expect(userKv.getEntry.mock.calls.map(([key]) => key).sort()).toEqual([...stateKeys].sort());
    expect(userKv.set).toHaveBeenCalledTimes(3);
    expect(userKv.set).toHaveBeenCalledWith(STATE_PROGRESS, progress, { ifVersion: 'v1' });
    expect(userKv.set).toHaveBeenCalledWith(STATE_VOCAB, vocab, { ifVersion: 'v4' });
    expect(userKv.set).toHaveBeenCalledWith(STATE_GRAMMAR, read(STATE_GRAMMAR), { ifVersion: 'v7' });
    expect(dirtyKeys()).toEqual([]);
    expect(userKv.delete).not.toHaveBeenCalled();
    expect(appKv.set).not.toHaveBeenCalled();
    expect(appKv.delete).not.toHaveBeenCalled();
  });

  it('reads only appKv content for guests and keeps their practice in memory', async () => {
    const { store, appKv, userKv, storage, records } = fixture('guest');
    records.set(basePrefix + '__dirty', JSON.stringify([STATE_PROGRESS]));
    records.set(basePrefix + STATE_PROGRESS, JSON.stringify(EXAMPLE_PROGRESS_STATE));
    const before = new Map(records);
    await store.bootstrap();
    expect(store.getSnapshot().auth.authStatus).toBe('guest');
    expectEmptyState(store.getSnapshot());
    await store.loadLesson('EP-01');
    await store.loadLesson('R-001');
    expect(storage.getItem.mock.calls.every(([key]) => key.startsWith(appPrefix))).toBe(true);
    storage.getItem.mockClear();

    store.updateProgress((state) => withDay(state, '2026-12-17', { r: true }));
    store.updateVocab(() => EXAMPLE_VOCAB_STATE);
    store.updateGrammarState((state) => ({ ...state, mastery: { 'G-01': 'mastered' } }));
    await store.flushAll();
    await store.retrySync();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(store.getSnapshot().progress.studyLog['2026-12-17'].r).toBe(true);
    expect(store.getSnapshot().vocab.items).toEqual(normalizeVocabState(EXAMPLE_VOCAB_STATE).items);
    expect(store.getSnapshot().grammarState.mastery['G-01']).toBe('mastered');
    expect(store.getSnapshot().sync).toMatchObject({ status: 'idle', pendingCount: 0 });
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
    expect(records).toEqual(before);
    expectNoPrivateCalls(userKv);
    expect(appKv.getEntry.mock.calls.map(([key]) => key).sort()).toEqual([...contentKeys].sort());
    expect(appKv.set).not.toHaveBeenCalled();
    expect(appKv.delete).not.toHaveBeenCalled();
  });

  it('serializes updates to a key and sends the next one with the version returned by the first', async () => {
    const { dirtyKeys, store, userKv: { set } } = fixture();
    await store.bootstrap();

    const first = deferred<ReturnType<typeof saved>>();
    set.mockReturnValueOnce(first.promise).mockResolvedValueOnce(saved(STATE_PROGRESS, 'v3'));
    store.updateProgress((state) => withDay(state, '2026-12-17', { r: true }));
    const firstFlush = store.flushAll();
    expect(store.getSnapshot().sync.status).toBe('syncing');
    store.updateProgress((state) => withDay(state, '2026-12-17', { r: true, l: true }));
    const secondFlush = store.flushAll();

    expect(set).toHaveBeenCalledTimes(1);
    expect(set.mock.calls[0][2]).toEqual({ ifVersion: 'v1' });
    expect(dirtyKeys()).toEqual([STATE_PROGRESS]);
    first.resolve(saved(STATE_PROGRESS));
    await Promise.all([firstFlush, secondFlush]);
    expect(set).toHaveBeenCalledTimes(2);
    expect(set.mock.calls[1]).toEqual([STATE_PROGRESS, store.getSnapshot().progress, { ifVersion: 'v2' }]);
    expect(store.getSnapshot().progress.studyLog['2026-12-17']).toMatchObject({ r: true, l: true });
    expect(dirtyKeys()).toEqual([]);
  });

  it('fetches and rebases on 412, including changes made during the fetch', async () => {
    const { dirtyKeys, store, read, appKv, userKv: { set, getEntry } } = fixture();
    await store.bootstrap();
    const latest = deferred<MoeKvEntry>();
    set.mockRejectedValueOnce(httpError(412)).mockResolvedValueOnce(saved(STATE_PROGRESS, 'v3'));
    getEntry.mockReturnValueOnce(latest.promise);

    store.updateProgress((state) => withDay(state, '2026-12-17', { r: true }));
    const flushed = store.flushAll();
    await Promise.resolve();
    store.updateProgress((state) => withDay(state, '2026-12-17', { r: true, v: true }));
    const remoteProgress = withDay(EXAMPLE_PROGRESS_STATE, '2026-12-17', { l: true });
    latest.resolve(entry(STATE_PROGRESS, remoteProgress, 'v2'));
    await flushed;

    expect(getEntry).toHaveBeenLastCalledWith(STATE_PROGRESS);
    expect(appKv.getEntry).not.toHaveBeenCalledWith(STATE_PROGRESS);
    expect(appKv.set).not.toHaveBeenCalled();
    expect(set.mock.calls.map((call) => call[2])).toEqual([{ ifVersion: 'v1' }, { ifVersion: 'v2' }]);
    expect(store.getSnapshot().progress.studyLog['2026-12-17']).toEqual(studyLog('2026-12-17', {
      r: true, l: true, v: true,
    }));
    expect(read(STATE_PROGRESS)).toEqual(store.getSnapshot().progress);
    expect(dirtyKeys()).toEqual([]);
  });

  it('keeps a newer mark-unread edit when another device advances the progress version', async () => {
    const { store, userKv: { remote, set } } = fixture();
    const read: ProgressState = {
      ...createEmptyProgressState(), updatedAt: earlier,
      lessons: { 'R-001': { lessonId: 'R-001', type: 'reading', completed: true, completedAt: earlier, updatedAt: earlier } },
    };
    remote.set(STATE_PROGRESS, entry(STATE_PROGRESS, read));
    await store.bootstrap();
    remote.set(STATE_PROGRESS, entry(STATE_PROGRESS, withDay(read, '2026-12-17', { l: true }), 'v2'));
    const unread = { lessonId: 'R-001', type: 'reading' as const, completed: false, updatedAt: now };
    store.updateProgress(state => ({ ...state, lessons: { 'R-001': unread } }));
    await store.flushAll();

    expect(set.mock.calls.map(call => call[2])).toEqual([{ ifVersion: 'v1' }, { ifVersion: 'v2' }]);
    const merged = store.getSnapshot().progress;
    expect(merged.lessons['R-001']).toEqual(unread);
    expect(merged.studyLog['2026-12-17'].l).toBe(true);
    expect(remote.get(STATE_PROGRESS)?.value).toEqual(merged);
    expect(mergeProgressState(merged, read).lessons['R-001']).toEqual(unread);
  });

  it('uses create-only PUTs when no version is known or a key disappeared after a conflict', async () => {
    const { store, userKv: { set, remote } } = fixture();
    remote.delete(STATE_VOCAB);
    await store.bootstrap();
    remote.delete(STATE_GRAMMAR);
    store.updateVocab(() => EXAMPLE_VOCAB_STATE);
    store.updateGrammarState(() => EXAMPLE_GRAMMAR_STATE);
    await store.flushAll();

    expect(set.mock.calls.filter(([key]) => key === STATE_VOCAB).map((call) => call[2]))
      .toEqual([{ onlyIfAbsent: true }]);
    expect(set.mock.calls.filter(([key]) => key === STATE_GRAMMAR).map((call) => call[2]))
      .toEqual([{ ifVersion: 'v1' }, { onlyIfAbsent: true }]);
    expect(store.getSnapshot().sync.status).toBe('idle');
  });

  it('keeps cached data on a network failure and clears it after confirmed remote removal', async () => {
    const { store, makeStore, appKv, userKv } = fixture();
    await store.bootstrap();
    await store.loadLesson('EP-01');
    for (const kv of [appKv, userKv]) {
      kv.remote.clear();
      kv.getEntry.mockRejectedValue(new Error('offline'));
    }
    const offline = makeStore();
    await offline.bootstrap();
    expect(offline.getSnapshot().contentIndex.lessons).toHaveLength(2);
    expect(offline.getSnapshot().progress).toEqual(EXAMPLE_PROGRESS_STATE);
    expect(await offline.loadLesson('EP-01')).toMatchObject({ id: 'EP-01' });

    appKv.getEntry.mockReset();
    userKv.getEntry.mockReset();
    const online = makeStore();
    await online.bootstrap();
    expect(online.getSnapshot().contentIndex.lessons).toEqual([]);
    expect(online.getSnapshot().grammarRules.rules).toEqual([]);
    expect(online.getSnapshot().progress).toEqual(createEmptyProgressState());
    expect(online.getSnapshot().vocab).toEqual(createEmptyVocabState());
    expect(online.getSnapshot().grammarState).toEqual(createEmptyGrammarUserState());
    expect(await online.loadLesson('EP-01')).toBeNull();
    expect(userKv.set).not.toHaveBeenCalled();
    expect(appKv.set).not.toHaveBeenCalled();
  });

  it('preserves the queue if the conflict fetch fails and allows a manual retry', async () => {
    const { dirtyKeys, store, read, userKv: { getEntry, set, remote } } = fixture();
    await store.bootstrap();
    remote.set(STATE_PROGRESS, entry(STATE_PROGRESS, EXAMPLE_PROGRESS_STATE, 'v2'));
    getEntry.mockRejectedValueOnce(new Error('Connection reset'));
    store.updateProgress((state) => withDay(state, '2026-12-17'));
    await store.flushAll();

    expect(set).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().sync).toMatchObject({ status: 'error', pendingCount: 1, errorMessage: expect.any(String) });
    expect(dirtyKeys()).toEqual([STATE_PROGRESS]);
    expect(read(STATE_PROGRESS)).toEqual(store.getSnapshot().progress);

    await store.retrySync();
    expect(set.mock.calls.map((call) => call[2])).toEqual([
      { ifVersion: 'v1' }, { ifVersion: 'v1' }, { ifVersion: 'v2' },
    ]);
    expect(dirtyKeys()).toEqual([]);
    expect(store.getSnapshot().sync).toMatchObject({ status: 'idle', pendingCount: 0, errorMessage: null });
  });

  it('surfaces a second 412 without looping', async () => {
    const { dirtyKeys, store, userKv: { set } } = fixture();
    await store.bootstrap();
    set.mockRejectedValue(httpError(412));
    store.updateVocab((state) => ({ ...state }));
    await store.flushAll();
    expect(set).toHaveBeenCalledTimes(2);
    expect(dirtyKeys()).toEqual([STATE_VOCAB]);
    expect(store.getSnapshot().sync).toMatchObject({ status: 'error', errorMessage: '多端版本冲突 · 点击重试' });
  });

  it('keeps a failed key visible after another key succeeds', async () => {
    const { dirtyKeys, store, userKv: { set } } = fixture();
    await store.bootstrap();
    const other = deferred<ReturnType<typeof saved>>();
    set.mockRejectedValueOnce(httpError(413)).mockReturnValueOnce(other.promise);
    store.updateProgress((state) => withDay(state, '2026-12-17'));
    store.updateGrammarState((state) => ({ ...state, mastery: { 'G-01': 'mastered' } }));

    const flush = store.flushAll();
    await Promise.resolve();
    other.resolve(saved(STATE_GRAMMAR));
    await flush;
    expect(dirtyKeys()).toEqual([STATE_PROGRESS]);
    expect(store.getSnapshot().sync).toMatchObject({
      status: 'error', pendingCount: 1, errorMessage: '数据超过 1 MiB 限制',
    });
    await store.retrySync();
    expect(set.mock.calls.map(([key]) => key)).toEqual([STATE_PROGRESS, STATE_GRAMMAR, STATE_PROGRESS]);
    expect(store.getSnapshot().sync.status).toBe('idle');
  });

  it('retains queued work through offline startup and sends it on reconnect', async () => {
    const window = new EventTarget();
    const document = new EventTarget();
    const navigator = { onLine: false };
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', document);
    vi.stubGlobal('navigator', navigator);
    const { dirtyKeys, makeStore, records, userPrefix, userKv: { set } } = fixture();
    records.set(`${userPrefix}${STATE_PROGRESS}`, JSON.stringify(withDay(EXAMPLE_PROGRESS_STATE, '2026-12-17', { r: true })));
    records.set(userPrefix + '__dirty', JSON.stringify([STATE_PROGRESS]));
    const store = makeStore();
    await store.bootstrap();
    expect(store.getSnapshot().sync).toMatchObject({ status: 'pending', pendingCount: 1 });
    expect(set).not.toHaveBeenCalled();
    navigator.onLine = true;
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(set.mock.calls[0][2]).toEqual({ ifVersion: 'v1' });
    expect(store.getSnapshot().progress.studyLog['2026-12-17'].r).toBe(true);
    expect(dirtyKeys()).toEqual([]);
    expect(store.getSnapshot().sync.status).toBe('idle');
  });

  it('rechecks unavailable auth on reconnect and uploads only prior owner edits', async () => {
    const window = new EventTarget();
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', new EventTarget());
    const { dirtyKeys, makeStore, records, storage, getAuthState, userPrefix, userKv: { set } } = fixture();
    getAuthState.mockResolvedValueOnce({
      authStatus: 'unknown', checked: true, unavailable: true, role: 'guest', canWrite: false,
      userId: null, username: null, loginUrl: '/_moe/auth/login',
    });
    const ownerProgress = withDay(EXAMPLE_PROGRESS_STATE, '2026-12-17', { r: true });
    records.set(`${userPrefix}${STATE_PROGRESS}`, JSON.stringify(ownerProgress));
    records.set(userPrefix + '__dirty', JSON.stringify([STATE_PROGRESS]));
    const store = makeStore();
    await store.bootstrap();
    store.updateProgress((state) => withDay(state, '2026-12-17', { v: true }));
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();

    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(getAuthState).toHaveBeenCalledTimes(2);
    expect(set).toHaveBeenCalledExactlyOnceWith(STATE_PROGRESS, ownerProgress, { ifVersion: 'v1' });
    expect(dirtyKeys()).toEqual([]);
  });

  it('does not PUT a cached edit while the bootstrap read is still in flight', async () => {
    const { store, userKv: { getEntry, set } } = fixture();
    const pending = deferred<MoeKvEntry>();
    const getFallback = getEntry.getMockImplementation()!;
    getEntry.mockImplementation((key) => key === STATE_PROGRESS ? pending.promise : getFallback(key));
    const bootstrap = store.bootstrap();
    await Promise.resolve();
    store.updateProgress((state) => withDay(state, '2026-12-17', { r: true }), 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(set).not.toHaveBeenCalled();
    pending.resolve(entry(STATE_PROGRESS, EXAMPLE_PROGRESS_STATE));
    await bootstrap;
    await store.flushAll();
    expect(set).toHaveBeenCalledExactlyOnceWith(STATE_PROGRESS, store.getSnapshot().progress, { ifVersion: 'v1' });
    expect(store.getSnapshot().progress.studyLog['2026-12-17'].r).toBe(true);
  });

  it('automatically retries a transient sync failure', async () => {
    const { store, userKv: { set } } = fixture();
    await store.bootstrap();
    set.mockRejectedValueOnce(new Error('temporarily unavailable'));
    store.updateGrammarState((state) => ({ ...state }));
    await store.flushAll();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(set).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(set).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot().sync.status).toBe('idle');
  });

  it('flushes the pending owner queue when the document becomes hidden', async () => {
    vi.stubGlobal('window', new EventTarget());
    const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('document', document);
    const { dirtyKeys, store, userKv: { set } } = fixture();
    await store.bootstrap();
    store.updateGrammarState((state) => ({ ...state }), 10_000);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(set).not.toHaveBeenCalled();
    document.visibilityState = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(set).toHaveBeenCalledExactlyOnceWith(STATE_GRAMMAR, {
      ...store.getSnapshot().grammarState, dictationErrors: EXAMPLE_GRAMMAR_STATE.dictationErrors,
    }, { ifVersion: 'v1' });
    expect(dirtyKeys()).toEqual([]);
  });

  it('syncs vocabulary deletions through a conflict and supports immediate re-add', async () => {
    const { store, read, userKv: { remote } } = fixture();
    await store.bootstrap();
    const item = EXAMPLE_VOCAB_STATE.items.reformbedarf;
    remote.set(STATE_VOCAB, entry(STATE_VOCAB, EXAMPLE_VOCAB_STATE, 'v2'));
    store.updateVocab(({ items, ...state }) => {
      const remaining = { ...items };
      delete remaining[item.id];
      return { ...state, items: remaining };
    });

    expect(read(STATE_VOCAB)).toMatchObject({ deletedItems: { [item.id]: now } });
    await store.flushAll();
    expect(store.getSnapshot().vocab.items[item.id]).toBeUndefined();
    expect(remote.get(STATE_VOCAB)?.value).toMatchObject({ deletedItems: { [item.id]: now } });

    store.updateVocab((state) => ({ ...state, items: { ...state.items, [item.id]: item } }));
    expect(Date.parse(store.getSnapshot().vocab.items[item.id].updatedAt)).toBeGreaterThan(Date.parse(now));
    expect(store.getSnapshot().vocab.deletedItems).toBeUndefined();
    await store.flushAll();
    expect(normalizeVocabState(remote.get(STATE_VOCAB)?.value)).toEqual(store.getSnapshot().vocab);
  });
});

describe('vocabulary storage compatibility', () => {
  it('adds a card to a ~695 KB German deck without writing duplicate aliases to either store', async () => {
    const { store, read, userKv, records, userPrefix } = fixture();
    const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
    const deck = {
      schemaVersion: 1, updatedAt: now,
      items: Object.fromEntries(Array.from({ length: 1100 }, (_, i) => {
        const id = `W-${1000 + i}`;
        return [id, {
          id, lemma: `Wort ${1000 + i}`, pos: 'noun', meaningZh: '改革需求、亟待改革之处',
          collocations: [{ de: 'dringender Reformbedarf', zh: '迫切的改革需求' }],
          sources: [{
            lessonId: 'R-001', lessonType: 'reading',
            sentenceDe: 'Gerade jetzt besteht dringender Reformbedarf im Bereich der Energie.',
            translationZh: '现在亟需改革。',
          }],
          fsrs: { ...EXAMPLE_VOCAB_STATE.items.reformbedarf.fsrs, due: now, lastReview: now },
          createdAt: now, updatedAt: now,
        }];
      })),
    };
    expect(bytes(deck)).toBeGreaterThan(690_000);
    expect(bytes(deck)).toBeLessThan(700_000);
    userKv.remote.set(STATE_VOCAB, entry(STATE_VOCAB, deck));
    await store.bootstrap();
    const item = createVocabEntryFromLesson({
      id: 'bank', lemma: 'Bank', pos: 'noun', meaning: '银行',
      collocations: [{ target: 'zur Bank', native: '去银行' }],
    }, { lessonId: 'R-002', lessonType: 'reading', sentence: 'Zur Bank.', translation: '去银行。' });
    store.updateVocab(state => ({ ...state, items: { ...state.items, [item.id]: item } }));
    await store.flushAll();
    const payload = userKv.set.mock.calls[0][1] as typeof deck;
    expect(payload.schemaVersion).toBe(1);
    expect(Object.keys(payload.items)).toHaveLength(1101);
    expect(bytes(payload)).toBeLessThan(750_000);
    expect(new TextEncoder().encode(records.get(userPrefix + STATE_VOCAB)).byteLength).toBeLessThan(750_000);
    expect(read(STATE_VOCAB)).toEqual(payload);
    expect(payload.items.bank).toMatchObject({ meaningZh: '银行', collocations: [{ de: 'zur Bank', zh: '去银行' }] });
    expect(JSON.stringify(payload)).not.toMatch(/"(meaning|sentence|translation|target|native|targetLang|nativeLang)":/);
    const { vocab, sync } = store.getSnapshot();
    expect(vocab.items['W-1000']).toMatchObject({ targetLang: 'de', nativeLang: 'zh-CN', meaning: deck.items['W-1000'].meaningZh });
    expect(vocab.items.bank.sources[0]).toMatchObject({ sentence: 'Zur Bank.', sentenceDe: 'Zur Bank.' });
    expect(sync.pendingCount).toBe(0);
  });

  it('keeps German v1 IDs and separates meanings, review progress and deletions across languages', async () => {
    const { store, makeStore, userKv } = fixture();
    userKv.remote.delete(STATE_VOCAB);
    await store.bootstrap();
    const card = (id: string, targetLang: string, meaning: string) => createVocabEntryFromLesson(
      { id, lemma: id, pos: 'noun', meaning },
      { lessonId: targetLang, lessonType: 'reading' }, { targetLang },
    );
    const de = card('bank', 'de', 'Sitzbank');
    const en = card('bank', 'en', 'lender');
    const fr = card('maison', 'fr', 'house');
    expect([de.id, en.id, fr.id]).toEqual(['bank', 'en:bank', 'fr:maison']);
    expect(vocabStorageKey('bank')).toBe('bank');
    expect(vocabStorageKey('bank', ' DE ')).toBe('bank');
    expect(vocabStorageKey('en:bank', ' EN ')).toBe('en:bank');
    store.updateVocab(state => ({ ...state, items: { [de.id]: de, [en.id]: en, [fr.id]: fr } }));
    store.updateVocab(state => ({
      ...state, items: { ...state.items, [en.id]: { ...en, fsrs: { ...en.fsrs, reps: 7 } } },
    }));
    await store.flushAll();
    const reloaded = makeStore();
    await reloaded.bootstrap();
    const { items } = reloaded.getSnapshot().vocab;
    expect(items.bank).toMatchObject({ meaning: 'Sitzbank', fsrs: { reps: 0 } });
    expect(items['en:bank']).toMatchObject({ meaning: 'lender', fsrs: { reps: 7 } });
    expect(items['fr:maison'].meaning).toBe('house');
    reloaded.updateVocab(state => ({ ...state, items: { bank: items.bank, [fr.id]: items[fr.id] } }));
    expect(reloaded.getSnapshot().vocab.deletedItems).toEqual({ 'en:bank': now });
    expect(reloaded.getSnapshot().vocab.items.bank.meaning).toBe('Sitzbank');
  });
});

describe('domain merges', () => {
  it('preserves completion through newer bookmarks, bookmark removals and per-segment attempts', () => {
    const oldAttempt = { lastInput: 'alt', passed: false, errorCount: 1, updatedAt: earlier };
    const newAttempt = { lastInput: 'neu', passed: true, errorCount: 0, updatedAt: now };
    const remote: ProgressState = {
      ...createEmptyProgressState(),
      updatedAt: earlier,
      lessons: {
        'EP-01': {
          lessonId: 'EP-01', type: 'listening', completed: true, completedAt: earlier,
          completedSegments: [3, 1], bookmarkedSegments: [1], dictationResults: { 1: newAttempt, 2: oldAttempt },
          updatedAt: earlier,
        },
      },
      studyLog: { '2026-12-16': studyLog('2026-12-16', { r: true }) },
    };
    const local: ProgressState = {
      ...createEmptyProgressState(),
      updatedAt: now,
      lessons: {
        'EP-01': {
          lessonId: 'EP-01', type: 'listening', completed: false, completedSegments: [2, 1],
          bookmarkedSegments: [], dictationResults: { 1: oldAttempt, 3: newAttempt }, updatedAt: now,
        },
        'R-001': { lessonId: 'R-001', type: 'reading', completed: true, completedAt: now, updatedAt: now },
      },
      studyLog: { '2026-12-16': studyLog('2026-12-16', { v: true }) },
    };
    const merged = mergeProgressState(remote, local);
    expect(merged.updatedAt).toBe(now);
    expect(merged.lessons['EP-01']).toMatchObject({
      completed: true, completedAt: earlier, completedSegments: [1, 2, 3],
      bookmarkedSegments: [], dictationResults: { 1: newAttempt, 2: oldAttempt, 3: newAttempt },
    });
    expect(merged.lessons['R-001']).toEqual(local.lessons['R-001']);
    expect(merged.studyLog['2026-12-16']).toEqual(studyLog('2026-12-16', { r: true, v: true }));
    expect(mergeProgressState(local, remote)).toEqual(merged);
  });

  it('migrates legacy English deletions before merging without deleting German homonyms', async () => {
    const card = { ...EXAMPLE_VOCAB_STATE.items.reformbedarf, id: 'bank', updatedAt: earlier };
    const english = { ...card, targetLang: 'en' };
    const german = { ...card, targetLang: 'de' };
    const legacy = { ...createEmptyVocabState(), items: { bank: english } };
    const deleted = { ...createEmptyVocabState(), deletedItems: { bank: now } };
    const both = { ...legacy, deletedItems: deleted.deletedItems };
    const de = { ...createEmptyVocabState(), items: { bank: german } };
    for (const [first, second] of [[legacy, deleted], [deleted, legacy], [both, de], [de, both]]) {
      const merged = mergeVocabState(first, second);
      expect(merged.deletedItems).toEqual({ 'en:bank': now });
      expect(merged.items).toEqual(first === de || second === de ? { bank: german } : {});
    }
    const { store, userKv } = fixture();
    userKv.remote.set(STATE_VOCAB, entry(STATE_VOCAB, both));
    await store.bootstrap();
    expect(store.getSnapshot().vocab).toMatchObject({ deletedItems: { 'en:bank': now } });
    expect(store.getSnapshot().vocab.items).toEqual({});
  });

  it('merges older vocabulary data and keeps the freshest entry or deletion', () => {
    const first = EXAMPLE_VOCAB_STATE.items.reformbedarf;
    const second = EXAMPLE_VOCAB_STATE.items.buerokratieabbau;
    const legacyRemote = { ...createEmptyVocabState(), updatedAt: earlier, items: { [first.id]: first, [second.id]: second } };
    const edit = { ...first, note: 'Neuer Eintrag', updatedAt: now };
    const local = {
      ...createEmptyVocabState(), updatedAt: now,
      items: { [first.id]: edit },
      deletedItems: { [second.id]: second.updatedAt },
    };
    expect(mergeVocabState(legacyRemote, local)).toEqual(local);
    expect(mergeVocabState(local, legacyRemote)).toEqual(local);
    expect(mergeVocabState(local, {
      ...createEmptyVocabState(), updatedAt: now, items: { [second.id]: { ...second, updatedAt: now } },
    })).toEqual({
      schemaVersion: 1, updatedAt: now,
      items: { [first.id]: edit, [second.id]: { ...second, updatedAt: now } },
    });
  });

  it('merges grammar mastery and deduplicates and sorts dictation errors', () => {
    const error = EXAMPLE_GRAMMAR_STATE.dictationErrors[0];
    const remote = {
      ...EXAMPLE_GRAMMAR_STATE, updatedAt: now,
      mastery: { 'G-01': 'mastered' as const },
      dictationErrors: [{ ...error, recordedAt: now }],
    };
    const local = {
      ...createEmptyGrammarUserState(), updatedAt: earlier,
      mastery: { 'G-01': 'watch' as const, 'G-02': 'unmastered' as const },
      dictationErrors: [{ ...error, userAttempt: 'older attempt' }, { ...error, id: 'another-error' }],
    };
    expect(mergeGrammarUserState(remote, local)).toEqual({
      schemaVersion: 1, updatedAt: now,
      mastery: { 'G-01': 'mastered', 'G-02': 'unmastered' },
      masteryUpdatedAt: { 'G-01': now, 'G-02': earlier },
      dictationErrors: [{ ...error, recordedAt: now }, { ...error, id: 'another-error' }],
    });
  });
});

describe('full backup', () => {
  it('loads unseen lessons and exports all six KV groups with pending local edits', async () => {
    const { store, appKv: { getEntry } } = fixture();
    await store.bootstrap();
    expect(store.getSnapshot().lessons).toEqual({});
    store.updateProgress((state) => withDay(state, '2026-12-17', { r: true }));
    const backup = await store.buildFullBackupExport();
    expect(backup).toEqual({
      app: 'deutsch-video-lab',
      schemaVersion: 1,
      exportedAt: now,
      user: { id: 1, username: 'owner' },
      kv: {
        'content/index': EXAMPLE_KV_ENTRIES[KV_KEYS.CONTENT_INDEX],
        'content/lessons': {
          'R-001': EXAMPLE_KV_ENTRIES[KV_KEYS.lesson('R-001')],
          'EP-01': EXAMPLE_KV_ENTRIES[KV_KEYS.lesson('EP-01')],
        },
        'content/grammar-rules': EXAMPLE_KV_ENTRIES[KV_KEYS.GRAMMAR_RULES],
        'state/progress': store.getSnapshot().progress,
        'state/vocab': EXAMPLE_VOCAB_STATE,
        'state/grammar': EXAMPLE_GRAMMAR_STATE,
      },
    });
    expect(getEntry).toHaveBeenCalledWith(KV_KEYS.lesson('R-001'));
    expect(getEntry).toHaveBeenCalledWith(KV_KEYS.lesson('EP-01'));
    expect(backup.kv['state/progress'].studyLog['2026-12-17'].r).toBe(true);
  });

  it('reports a missing indexed lesson so a partial export cannot pass as a full backup', async () => {
    const { store, appKv: { remote } } = fixture();
    await store.bootstrap();
    remote.delete(KV_KEYS.lesson('EP-01'));
    await expect(store.buildFullBackupExport()).rejects.toThrow('EP-01');
  });
});

describe('per-key persistence and cross-tab recovery', () => {
  it('isolates dirty data, versions and storage events by user ID on the same browser', async () => {
    const a = fixture('user', 1);
    await a.store.bootstrap();
    a.store.updateProgress(s => withDay(s, '2026-12-17', { r: true }));
    a.store.updateVocab(s => ({
      ...s, items: { ...s.items, reformbedarf: { ...s.items.reformbedarf, note: 'private to A' } },
    }));
    a.store.updateGrammarState(s => ({ ...s, mastery: { 'G-01': 'mastered' } }));
    expect(a.dirtyKeys()).toEqual(stateKeys);
    const privateKeys = stateKeys.flatMap(key => [key, 'dirty:' + key, 'ver:' + key]);
    const cached = new Map(privateKeys.map(key => [a.userPrefix + key, a.records.get(a.userPrefix + key)]));
    for (const key of stateKeys) {
      expect(a.read(key)).not.toBeNull();
      expect(a.read('ver:' + key)).toBe('v1');
    }
    expect(a.userKv.set).not.toHaveBeenCalled();

    // Only B listens on this window. Both accounts have the same display name.
    const window = new EventTarget();
    vi.stubGlobal('window', window);
    a.storage.getItem.mockClear();
    const b = fixture('user', 2, a.storage);
    b.userKv.remote.clear();
    const published = vi.fn<(snapshot: LabSnapshot) => void>();
    b.store.subscribe(published);
    expect(b.store.getSnapshot().contentIndex).toEqual(a.store.getSnapshot().contentIndex);
    await b.store.bootstrap();
    expect(b.store.getSnapshot().auth.userId).toBe(2);
    for (const [snapshot] of published.mock.calls) expectEmptyState(snapshot);
    expect(b.storage.getItem.mock.calls.some(([key]) => key.startsWith(a.userPrefix))).toBe(false);
    expect(b.dirtyKeys()).toEqual([]);
    for (const key of stateKeys) expect(b.read('ver:' + key)).toBeNull();

    published.mockClear();
    b.storage.getItem.mockClear();
    for (const [key, newValue] of cached) {
      window.dispatchEvent(Object.assign(new Event('storage'), { key, newValue, storageArea: b.storage }));
    }
    expect(published).not.toHaveBeenCalled();
    expect(b.storage.getItem).not.toHaveBeenCalled();
    expectEmptyState(b.store.getSnapshot());
    await b.store.flushAll();
    expect(b.userKv.set).not.toHaveBeenCalled();

    b.store.updateProgress(s => withDay(s, '2026-12-18', { v: true }));
    await b.store.flushAll();
    const progress = withDay({ ...createEmptyProgressState(), updatedAt: now }, '2026-12-18', { v: true });
    expect(b.userKv.set).toHaveBeenCalledExactlyOnceWith(STATE_PROGRESS, progress, { onlyIfAbsent: true });
    expect(b.read(STATE_PROGRESS)).toEqual(progress);
    for (const [key, value] of cached) expect(a.records.get(key)).toBe(value);
  });

  it('never imports an unscoped legacy queue, even if private reads fail', async () => {
    const { store, records, userKv, read } = fixture('user');
    records.set(basePrefix + STATE_PROGRESS, JSON.stringify(EXAMPLE_PROGRESS_STATE));
    records.set(basePrefix + '__dirty', JSON.stringify([STATE_PROGRESS]));
    records.set(basePrefix + '__versions', JSON.stringify({ [STATE_PROGRESS]: 83 }));
    userKv.getEntry.mockRejectedValue(new Error('offline'));
    await store.bootstrap();
    expectEmptyState(store.getSnapshot());
    expect(read('ver:' + STATE_PROGRESS)).toBeNull();
    expect(userKv.set).not.toHaveBeenCalled();
  });

  it('hides private data on focus and holds queued writes until the account is confirmed', async () => {
    const window = new EventTarget();
    vi.stubGlobal('window', window);
    const { store, getAuthState, userKv, dirtyKeys } = fixture('user', 1);
    await store.bootstrap();
    const { auth } = store.getSnapshot();
    store.updateProgress(s => withDay(s, '2026-12-17', { r: true }));

    const check = deferred<MoeAuthState>();
    getAuthState.mockReturnValueOnce(check.promise);
    window.dispatchEvent(new Event('focus'));
    expectEmptyState(store.getSnapshot());
    await vi.advanceTimersByTimeAsync(150);
    expect(userKv.set).not.toHaveBeenCalled();

    userKv.remote.clear();
    check.resolve({ ...auth, userId: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getSnapshot().auth.userId).toBe(2);
    expectEmptyState(store.getSnapshot());
    expect(userKv.set).not.toHaveBeenCalled();
    expect(dirtyKeys()).toEqual([STATE_PROGRESS]); // Still queued in user 1’s cache.
  });

  it('normalizes numeric GET, PUT and conflict versions including zero', async () => {
    const { store, read, userKv: { set, remote } } = fixture();
    remote.set(STATE_PROGRESS, entry(STATE_PROGRESS, EXAMPLE_PROGRESS_STATE, 0));
    await store.bootstrap();
    for (let i = 0; i < 3; i++) {
      if (i === 2) remote.set(STATE_PROGRESS, entry(STATE_PROGRESS, EXAMPLE_PROGRESS_STATE, 9));
      store.updateProgress(s => withDay(s, '2026-12-17', { r: true }));
      await store.flushAll();
    }
    expect(set.mock.calls.map(call => call[2])).toEqual([
      { ifVersion: '0' }, { ifVersion: '1' }, { ifVersion: '2' }, { ifVersion: '9' },
    ]);
    expect(read('ver:' + STATE_PROGRESS)).toBe('10');
    expect(read('__versions')).toBeNull();
  });

  it('keeps two stale tabs’ independent queues through an offline reload', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const { store, makeStore, dirtyKeys, read, records, userPrefix } = fixture();
    const second = makeStore();
    await Promise.all([store.bootstrap(), second.bootstrap()]);
    store.updateProgress(s => withDay(s, '2026-12-17', { r: true }));
    second.updateVocab(s => ({ ...s, items: {} }));
    expect(dirtyKeys()).toEqual([STATE_PROGRESS, STATE_VOCAB]);
    expect(records.has(userPrefix + '__dirty')).toBe(false);
    expect(read('ver:' + STATE_VOCAB)).toBe('v1');
    expect(read('ver:' + STATE_PROGRESS)).toBe('v1');

    const reopened = makeStore();
    await reopened.bootstrap();
    expect(reopened.getSnapshot().progress.studyLog['2026-12-17'].r).toBe(true);
    expect(reopened.getSnapshot().vocab.items).toEqual({});
    expect(reopened.getSnapshot().sync.pendingCount).toBe(2);
  });

  it('reconciles storage events for the changed key, including a clean acknowledgement', async () => {
    const window = new EventTarget();
    vi.stubGlobal('window', window);
    const { store, makeStore, userPrefix, userKv: { set } } = fixture();
    const second = makeStore();
    await Promise.all([store.bootstrap(), second.bootstrap()]);
    const notify = (key: string) => window.dispatchEvent(Object.assign(new Event('storage'), { key: userPrefix + key }));
    store.updateProgress(s => withDay(s, '2026-12-17', { r: true }));
    notify('dirty:' + STATE_PROGRESS);
    expect(second.getSnapshot().sync.pendingCount).toBe(1);
    expect(second.getSnapshot().progress).toEqual(store.getSnapshot().progress);
    await store.flushAll();
    notify('ver:' + STATE_PROGRESS);
    expect(second.getSnapshot().sync.status).toBe('idle');
    second.updateProgress(s => withDay(s, '2026-12-18', { v: true }));
    notify(STATE_PROGRESS);
    expect(store.getSnapshot().progress.studyLog['2026-12-18'].v).toBe(true);
    await second.flushAll();
    expect(set.mock.calls[1][2]).toEqual({ ifVersion: 'v2' });
  });

  it('does not acknowledge another tab’s edit while the first PUT is pending', async () => {
    const { store, makeStore, dirtyKeys, read, userKv: { set } } = fixture();
    const second = makeStore();
    await Promise.all([store.bootstrap(), second.bootstrap()]);
    const result = deferred<ReturnType<typeof saved>>();
    set.mockReturnValueOnce(result.promise);
    store.updateProgress(s => withDay(s, '2026-12-17', { r: true }));
    const sync = store.flushAll();
    second.updateProgress(s => withDay(s, '2026-12-18', { v: true }));
    result.resolve(saved(STATE_PROGRESS));
    await sync;
    expect(dirtyKeys()).toEqual([STATE_PROGRESS]);
    expect(read(STATE_PROGRESS)).toMatchObject({
      studyLog: { '2026-12-17': { r: true }, '2026-12-18': { v: true } },
    });
    expect(read('ver:' + STATE_PROGRESS)).toBe('v2');
  });

  it('migrates old per-user queue and versions once, even when GET fails', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const { store, records, read, dirtyKeys, userPrefix, userKv: { getEntry } } = fixture();
    records.set(userPrefix + '__versions', JSON.stringify({ [STATE_PROGRESS]: 83 }));
    records.set(userPrefix + '__dirty', JSON.stringify([STATE_PROGRESS]));
    records.set(userPrefix + STATE_PROGRESS, JSON.stringify(EXAMPLE_PROGRESS_STATE));
    getEntry.mockRejectedValue(new Error('offline'));
    await store.bootstrap();
    expect(dirtyKeys()).toEqual([STATE_PROGRESS]);
    expect(read('ver:' + STATE_PROGRESS)).toBe('83');
    expect(read('__dirty')).toBeNull();
    expect(read('__versions')).toBeNull();
  });

  it('evicts disposable lessons and retries the failed state write before reporting quota failure', async () => {
    const { store, storage, records, read } = fixture();
    await store.bootstrap();
    await store.loadLesson('EP-01');
    const lessonKey = appPrefix + KV_KEYS.lesson('EP-01');
    const unrelated = 'another-app:content/lesson/EP-01';
    records.set(unrelated, 'keep');
    storage.setItem.mockImplementation((key, value) => {
      if (records.has(lessonKey)) throw new Error('QuotaExceededError');
      records.set(key, value);
    });
    store.updateProgress(s => withDay(s, '2026-12-17', { r: true }));
    expect(records.has(lessonKey)).toBe(false);
    expect(records.get(unrelated)).toBe('keep');
    expect(read(STATE_VOCAB)).toEqual(EXAMPLE_VOCAB_STATE);
    expect(read(STATE_PROGRESS)).toEqual(store.getSnapshot().progress);
    expect(store.getSnapshot().sync.status).toBe('pending');
    expect(await store.loadLesson('R-001')).toMatchObject({ id: 'R-001' });
    expect(read(KV_KEYS.lesson('R-001'))).toBeNull();
  });

  it.each([STATE_PROGRESS, 'dirty:' + STATE_PROGRESS, 'ver:' + STATE_PROGRESS])(
    'reports %s write failures, skips new lesson caches and recovers on retry', async failedKey => {
      const { store, storage, read, userPrefix, userKv: { set } } = fixture();
      await store.bootstrap();
      const write = storage.setItem.getMockImplementation()!;
      storage.setItem.mockImplementation((key, value) => {
        if (key === userPrefix + failedKey) throw new Error('denied');
        write(key, value);
      });
      store.updateProgress(s => withDay(s, '2026-12-17', { r: true }));
      expect(store.getSnapshot().sync).toMatchObject({
        status: 'error', pendingCount: 1, errorMessage: '本地存储写入失败',
      });
      await store.loadLesson('EP-01');
      expect(read(KV_KEYS.lesson('EP-01'))).toBeNull();
      storage.setItem.mockImplementation(write);
      await store.retrySync();
      expect(set).toHaveBeenCalledOnce();
      expect(read(STATE_PROGRESS)).toEqual(store.getSnapshot().progress);
      expect(store.getSnapshot().sync.status).toBe('idle');
    },
  );
});

describe('authorization boundaries and terminal sync errors', () => {
  it('blocks queued owner writes if authorization expires during bootstrap', async () => {
    const { store, records, read, userPrefix, userKv: { getEntry, set } } = fixture();
    records.set(userPrefix + STATE_PROGRESS, JSON.stringify(EXAMPLE_PROGRESS_STATE));
    records.set(userPrefix + 'dirty:' + STATE_PROGRESS, 'true');
    getEntry.mockRejectedValueOnce(httpError(401));
    await store.bootstrap();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(store.getSnapshot().auth.canWrite).toBe(false);
    expect(store.getSnapshot().sync.errorMessage).toBe('登录已过期 · 请重新登录');
    expect(read('dirty:' + STATE_PROGRESS)).toBe(true);
    expect(set).not.toHaveBeenCalled();
  });

  it.each([[401, '登录已过期 · 请重新登录'], [403, '无写入权限（只读）']] as const)(
    'revokes writes on %i and waits for renewed authorization', async (status, errorMessage) => {
      const window = new EventTarget();
      vi.stubGlobal('window', window);
      const { store, getAuthState, read, dirtyKeys, userKv: { set } } = fixture();
      await store.bootstrap();
      expect(store.getSnapshot().auth.authStatus).toBe('authenticated');
      store.updateProgress(s => withDay(s, '2026-12-17', { r: true }));
      set.mockRejectedValueOnce(httpError(status));
      await store.flushAll();
      expect(store.getSnapshot().auth.canWrite).toBe(false);
      expect(store.getSnapshot().sync).toMatchObject({ status: 'error', errorMessage });
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(120_000);
      await store.flushAll();
      expect(set).toHaveBeenCalledTimes(1);
      expect(dirtyKeys()).toEqual([STATE_PROGRESS]);
      expect(read(STATE_PROGRESS)).toMatchObject({ studyLog: { '2026-12-17': { r: true } } });
      await store.retrySync();
      await vi.advanceTimersByTimeAsync(0);
      expect(getAuthState).toHaveBeenCalledTimes(2);
      expect(set).toHaveBeenCalledTimes(2);
      expect(dirtyKeys()).toEqual([]);
    },
  );

  it('suspends a 413 even while a different key retries automatically', async () => {
    const { store, dirtyKeys, userKv: { set } } = fixture();
    await store.bootstrap();
    set.mockRejectedValueOnce(httpError(413)).mockRejectedValueOnce(httpError(503));
    store.updateProgress(s => withDay(s, '2026-12-17'));
    store.updateGrammarState(s => ({ ...s }));
    await store.flushAll();
    await vi.advanceTimersByTimeAsync(120_000);
    await store.flushAll();
    expect(set.mock.calls.map(([key]) => key)).toEqual([STATE_PROGRESS, STATE_GRAMMAR, STATE_GRAMMAR]);
    expect(dirtyKeys()).toEqual([STATE_PROGRESS]);
    expect(store.getSnapshot().sync.errorMessage).toBe('数据超过 1 MiB 限制');
  });

  it('never publishes a pending owner note to a guest or its backup', async () => {
    const window = new EventTarget();
    vi.stubGlobal('window', window);
    const { store, makeStore, getAuthState, userKv, userPrefix, read, dirtyKeys } = fixture();
    await store.bootstrap();
    const privateNote = 'unsynced personal note';
    store.updateVocab(s => ({
      ...s, items: { ...s.items, reformbedarf: { ...s.items.reformbedarf, note: privateNote } },
    }));
    getAuthState.mockResolvedValue({
      authStatus: 'guest', checked: true, role: 'guest', canWrite: false,
      userId: null, username: null, loginUrl: '/_moe/auth/login',
    });
    userKv.getEntry.mockClear();
    const guest = makeStore();
    const published: string[] = [];
    guest.subscribe(s => published.push(JSON.stringify(s)));
    await guest.bootstrap();
    window.dispatchEvent(Object.assign(new Event('storage'), { key: userPrefix + STATE_VOCAB }));
    expect(guest.getSnapshot().auth.authStatus).toBe('guest');
    expect(guest.getSnapshot().vocab).toEqual(createEmptyVocabState());
    const backup = await guest.buildFullBackupExport();
    expect(backup.kv[STATE_VOCAB]).toEqual(createEmptyVocabState());
    expect(JSON.stringify(backup)).not.toContain(privateNote);
    expect(published.join('')).not.toContain(privateNote);
    expectNoPrivateCalls(userKv);
    expect(read(STATE_VOCAB)).toMatchObject({ items: { reformbedarf: { note: privateNote } } });
    expect(dirtyKeys()).toEqual([STATE_VOCAB]);
  });

  it('retains owner edits through a thrown auth check and restores them on reconnection', async () => {
    const { store, makeStore, getAuthState, dirtyKeys, read, userKv: { set } } = fixture();
    await store.bootstrap();
    store.updateProgress(s => withDay(s, '2026-12-17', { r: true }));
    const pending = read(STATE_PROGRESS);
    getAuthState.mockRejectedValueOnce(new Error('offline'));
    const offline = makeStore();
    await offline.bootstrap();
    expect(offline.getSnapshot().auth).toMatchObject({ authStatus: 'unknown', canWrite: false });
    offline.updateProgress(s => withDay(s, '2026-12-17', { l: true }));
    expect(read(STATE_PROGRESS)).toEqual(pending);
    expect(dirtyKeys()).toEqual([STATE_PROGRESS]);
    expect(set).not.toHaveBeenCalled();
    await offline.bootstrap();
    await offline.flushAll();
    expect(set).toHaveBeenCalledExactlyOnceWith(STATE_PROGRESS, pending, { ifVersion: 'v1' });
  });
});

describe('authoritative lesson and backup reads', () => {
  it('shares one request even when publishing a stale cache triggers re-entrant reads', async () => {
    const { store, records, appKv: { getEntry } } = fixture('guest');
    const key = KV_KEYS.lesson('EP-01');
    records.set(appPrefix + key, JSON.stringify(EXAMPLE_KV_ENTRIES[key]));
    const wait = deferred<MoeKvEntry | null>();
    getEntry.mockReturnValueOnce(wait.promise);
    let reentrant: Promise<unknown> | undefined;
    store.subscribe(s => {
      if (s.lessons['EP-01']) reentrant = store.loadLesson('EP-01');
    });
    const first = store.loadLesson('EP-01');
    const second = store.loadLesson('EP-01');
    expect(first).toBe(second);
    expect(first).toBe(reentrant);
    wait.resolve(null);
    await expect(first).resolves.toBeNull();
    expect(store.getSnapshot().lessons['EP-01']).toBeUndefined();
    expect(await store.loadLesson('EP-01')).toBeNull();
    expect(getEntry).toHaveBeenCalledExactlyOnceWith(key);
  });

  it('caches a thrown 404 but allows retry after a transient error', async () => {
    const { store, appKv: { getEntry } } = fixture();
    getEntry.mockRejectedValueOnce(httpError(404)).mockRejectedValueOnce(httpError(502));
    expect(await store.loadLesson('gone')).toBeNull();
    expect(await store.loadLesson('gone')).toBeNull();
    expect(await store.loadLesson('EP-01')).toBeNull();
    expect(await store.loadLesson('EP-01')).toMatchObject({ id: 'EP-01' });
    expect(getEntry.mock.calls.map(([key]) => key)).toEqual([
      KV_KEYS.lesson('gone'), KV_KEYS.lesson('EP-01'), KV_KEYS.lesson('EP-01'),
    ]);
  });

  it('waits for bootstrap when export is the first operation', async () => {
    const { store, getAuthState, appKv: { getEntry } } = fixture();
    const index = deferred<MoeKvEntry>();
    const get = getEntry.getMockImplementation()!;
    getEntry.mockImplementation(key => key === KV_KEYS.CONTENT_INDEX ? index.promise : get(key));
    const backup = store.buildFullBackupExport();
    await vi.advanceTimersByTimeAsync(0);
    expect(getAuthState).toHaveBeenCalledOnce();
    expect(store.getSnapshot().loading).toBe(true);
    index.resolve(entry(KV_KEYS.CONTENT_INDEX, EXAMPLE_KV_ENTRIES[KV_KEYS.CONTENT_INDEX]));
    const { kv } = await backup;
    expect(Object.keys(kv['content/lessons'])).toEqual(['R-001', 'EP-01']);
    expect(kv['state/vocab']).toEqual(EXAMPLE_VOCAB_STATE);
  });

  it.each([KV_KEYS.CONTENT_INDEX, KV_KEYS.GRAMMAR_RULES, STATE_PROGRESS, STATE_VOCAB, STATE_GRAMMAR])(
    'rejects a failed %s read even with an owner cache and retries after recovery', async failedKey => {
      const { store, makeStore, appKv, userKv } = fixture();
      const { getEntry } = failedKey.startsWith('content/') ? appKv : userKv;
      await store.bootstrap();
      const get = getEntry.getMockImplementation()!;
      getEntry.mockImplementation(key => key === failedKey ? Promise.reject(httpError(503)) : get(key));
      const reopened = makeStore();
      await reopened.bootstrap();
      await expect(reopened.buildFullBackupExport()).rejects.toThrow(failedKey);
      getEntry.mockImplementation(get);
      await expect(reopened.buildFullBackupExport()).resolves.toHaveProperty('kv.state/progress');
    },
  );

  it('refuses a cached lesson after failed revalidation', async () => {
    const { store, makeStore, appKv: { getEntry } } = fixture();
    await store.bootstrap();
    await store.loadLesson('EP-01');
    const get = getEntry.getMockImplementation()!;
    getEntry.mockImplementation(key => key === KV_KEYS.lesson('EP-01') ? Promise.reject(httpError(500)) : get(key));
    await expect(makeStore().buildFullBackupExport()).rejects.toThrow('EP-01');
  });

  it('accepts confirmed empty keys without inventing lessons', async () => {
    const { store, appKv: { remote, getEntry } } = fixture('guest');
    remote.clear();
    getEntry.mockRejectedValueOnce(httpError(404));
    const { kv } = await store.buildFullBackupExport();
    expect(kv['content/index']?.lessons).toEqual([]);
    expect(kv['content/lessons']).toEqual({});
    expect(kv['state/vocab']).toEqual(createEmptyVocabState());
  });

  it('exports only shared content and empty states after guest practice', async () => {
    const { store, appKv, userKv, storage } = fixture('guest');
    await store.bootstrap();
    store.updateProgress(s => withDay(s, '2026-12-17', { l: true }));
    store.updateVocab(() => EXAMPLE_VOCAB_STATE);
    store.updateGrammarState(() => EXAMPLE_GRAMMAR_STATE);
    const backup = await store.buildFullBackupExport();
    expect(backup).not.toHaveProperty('user');
    expect(backup.kv[KV_KEYS.CONTENT_INDEX]).toEqual(EXAMPLE_KV_ENTRIES[KV_KEYS.CONTENT_INDEX]);
    expect(backup.kv[KV_KEYS.GRAMMAR_RULES]).toEqual(EXAMPLE_KV_ENTRIES[KV_KEYS.GRAMMAR_RULES]);
    expect(Object.keys(backup.kv['content/lessons'])).toEqual(['R-001', 'EP-01']);
    expect(backup.kv[STATE_PROGRESS]).toEqual(createEmptyProgressState());
    expect(backup.kv[STATE_VOCAB]).toEqual(createEmptyVocabState());
    expect(backup.kv[STATE_GRAMMAR]).toEqual(createEmptyGrammarUserState());
    expect(store.getSnapshot().vocab.items).toEqual(normalizeVocabState(EXAMPLE_VOCAB_STATE).items);
    expectNoPrivateCalls(userKv);
    expect(appKv.getEntry.mock.calls.map(([key]) => key).sort()).toEqual([...contentKeys].sort());
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
  });
});

describe('independent field conflicts', () => {
  it('recognizes a later legacy review without replacing a newer independent note', () => {
    const item = EXAMPLE_VOCAB_STATE.items.reformbedarf;
    const review = { ...item, updatedAt: now, fsrs: { ...item.fsrs, lastReview: now } };
    const note = { ...item, note: 'edited separately', updatedAt: earlier };
    const a = { ...createEmptyVocabState(), items: { [item.id]: review } };
    const b = { ...createEmptyVocabState(), items: { [item.id]: note } };
    expect(mergeVocabState(a, b).items[item.id]).toMatchObject({ note: note.note, fsrs: review.fsrs });
  });

  it('respects sparse, independent mastery timestamps in either direction', () => {
    const a = {
      ...createEmptyGrammarUserState(), updatedAt: earlier,
      mastery: { x: 'mastered', y: 'unmastered' } as const, masteryUpdatedAt: { x: earlier },
    };
    const b = {
      ...createEmptyGrammarUserState(), updatedAt: now,
      mastery: { x: 'unmastered', y: 'watch' } as const, masteryUpdatedAt: { y: now },
    };
    const merged = mergeGrammarUserState(a, b);
    expect(merged.mastery).toEqual({ x: 'mastered', y: 'watch' });
    expect(merged.masteryUpdatedAt).toEqual({ x: earlier, y: now });
    expect(mergeGrammarUserState(b, a)).toEqual(merged);
  });

  it('preserves notes and reviews in both directions, unioning sources by lesson, segment and sentence', () => {
    const item = EXAMPLE_VOCAB_STATE.items.reformbedarf;
    const [reading, listening] = item.sources;
    const note = {
      ...item, note: 'new note', updatedAt: now, sources: [reading, listening],
    };
    const reviewed = {
      ...item, fsrs: { ...item.fsrs, lastReview: earlier, reps: 8 },
      sources: [listening, { ...listening, segmentIndex: 4 }, { ...listening, sentenceDe: 'Anderer Satz.' },
        { ...listening, lessonId: 'EP-02' }],
    };
    const a = { ...createEmptyVocabState(), items: { [item.id]: note } };
    const b = { ...createEmptyVocabState(), items: { [item.id]: reviewed } };
    const merged = mergeVocabState(a, b);
    expect(merged).toEqual(mergeVocabState(b, a));
    expect(merged.items[item.id]).toMatchObject({
      note: 'new note', fsrs: reviewed.fsrs, sources: [reading, ...reviewed.sources],
    });
    const deleted = { ...createEmptyVocabState(), deletedItems: { [item.id]: now } };
    expect(mergeVocabState(merged, deleted).items).toEqual({});
  });

  it('keeps a note through a later independent review and honors a subsequent explicit reset', async () => {
    const { store, userKv: { remote } } = fixture();
    await store.bootstrap();
    const item = EXAMPLE_VOCAB_STATE.items.reformbedarf;
    const later = '2026-12-18T12:00:00.000Z';
    const other = { ...item, note: 'independent note', updatedAt: now };
    remote.set(STATE_VOCAB, entry(STATE_VOCAB, {
      ...EXAMPLE_VOCAB_STATE, items: { [item.id]: other },
    }, 'v2'));
    vi.setSystemTime(later);
    const review = { ...item.fsrs, lastReview: later, reps: 12 };
    store.updateVocab(s => ({ ...s, items: { ...s.items, [item.id]: { ...item, fsrs: review } } }));
    await store.flushAll();
    const merged = store.getSnapshot().vocab;
    expect(merged.items[item.id]).toMatchObject({ note: other.note, fsrs: review });
    vi.setSystemTime(new Date('2026-12-19'));
    const reset = EXAMPLE_VOCAB_STATE.items.buerokratieabbau.fsrs;
    store.updateVocab(s => ({
      ...s, items: { ...s.items, [item.id]: { ...s.items[item.id], fsrs: reset, note: '' } },
    }));
    expect(mergeVocabState(merged, store.getSnapshot().vocab).items[item.id]).toMatchObject({
      note: '', fsrs: reset,
    });
  });

  it('merges independent rule edits without giving all rules the time of a later dictation', async () => {
    const { store, userKv: { remote } } = fixture();
    await store.bootstrap();
    const other = {
      ...EXAMPLE_GRAMMAR_STATE, updatedAt: now,
      mastery: { 'G-01': 'watch' as const, 'G-02': 'mastered' as const },
      masteryUpdatedAt: { 'G-01': earlier, 'G-02': now },
    };
    remote.set(STATE_GRAMMAR, entry(STATE_GRAMMAR, other, 'v2'));
    store.updateGrammarState(s => ({ ...s, mastery: { ...s.mastery, 'G-01': 'mastered' } }));
    vi.setSystemTime(new Date('2026-12-19'));
    store.updateGrammarState(s => ({ ...s, dictationErrors: [] }));
    await store.flushAll();
    expect(store.getSnapshot().grammarState).toMatchObject({
      mastery: { 'G-01': 'mastered', 'G-02': 'mastered' },
      masteryUpdatedAt: { 'G-01': now, 'G-02': now },
    });
  });
});

describe('self-hosted siteConfig, activeLang, refreshContent, logout and v2 normalization', () => {
  const selfHostConfig: SiteConfig = {
    mode: 'selfhost',
    siteTitle: 'Lingua Lab',
    siteSubtitle: 'MULTILINGUAL JOURNAL',
    defaultTargetLang: 'ja',
    defaultNativeLang: 'en',
    defaultLevel: 'N3-N2',
    publicRead: true,
    needsSetup: false,
    allowRegistration: true,
    hasLlmConfigured: true,
    hasAsrConfigured: false,
    profiles: BUILTIN_LANGUAGE_PROFILES,
  };

  afterEach(() => {
    configureUiLocale({ mode: 'moengine', defaultNativeLang: 'zh-CN' });
  });

  function selfhostFixture() {
    const storage = memoryStorage();
    const appKv = mockKv('content/');
    const userKv = mockKv('state/');
    let config = { ...selfHostConfig, publicRead: false };
    const auth: MoeAuthState = {
      backendMode: 'selfhost', authStatus: 'authenticated', userId: 1, username: 'alice',
      canWrite: true, role: 'owner', checked: true, loginUrl: '/login',
    };
    const getAuthState = vi.fn(async () => auth);
    const getSiteConfig = vi.fn(async () => config);
    const adapter: LabBackendAdapter = {
      mode: 'selfhost', getSiteConfig, getAuthState,
      appKv: appKv.client, userKv: userKv.client, logout: vi.fn(async () => ({})),
    };
    return {
      storage, appKv, userKv, getAuthState, getSiteConfig, auth, adapter,
      setPublic: (publicRead: boolean) => { config = { ...config, publicRead }; },
      makeStore: () => new DeutschLabStore({ adapter, storage }),
    };
  }

  it('blocks focus bootstraps and discards an older auth result across a delayed logout', async () => {
    const win = new EventTarget();
    vi.stubGlobal('window', win);
    const { makeStore, getAuthState, userKv, storage, auth, adapter } = selfhostFixture();
    vi.stubGlobal('localStorage', storage);
    const store = makeStore();
    await store.bootstrap();
    await store.loadLesson('R-001');
    store.updateProgress(state => withDay(state, now));
    const check = deferred<MoeAuthState>();
    getAuthState.mockReturnValueOnce(check.promise);
    const stale = store.bootstrap();
    await vi.advanceTimersByTimeAsync(0);
    expect(getAuthState).toHaveBeenCalledTimes(2);

    const response = deferred<void>();
    adapter.logout = vi.fn(() => response.promise);
    const logout = store.logout();
    const duplicate = store.logout();
    expect(store.getSnapshot().auth.authStatus).toBe('guest');
    expectEmptyState(store.getSnapshot());
    expect(store.getSnapshot().lessons).toEqual({});
    win.dispatchEvent(new Event('focus'));
    await store.bootstrap();
    await vi.advanceTimersByTimeAsync(500);
    expect(getAuthState).toHaveBeenCalledTimes(2);
    expect(storage.getItem('lingualab:auth')).toBeNull();
    expect(userKv.set).not.toHaveBeenCalled();
    expect(adapter.logout).toHaveBeenCalledOnce();
    response.resolve();
    await Promise.all([logout, duplicate]);
    expect(storage.getItem('lingualab:auth')).toBeTruthy();
    check.resolve(auth);
    await stale;
    expectEmptyState(store.getSnapshot());
    expect(store.getSnapshot()).toMatchObject({
      auth: { authStatus: 'guest', canWrite: false }, contentIndex: { lessons: [] },
      grammarRules: { rules: [] }, lessons: {},
    });
  });

  it('reports failed logout, clears local data and allows a subsequent retry', async () => {
    const { makeStore, adapter } = selfhostFixture();
    const store = makeStore();
    await store.bootstrap();
    adapter.logout = vi.fn().mockRejectedValueOnce(httpError(503)).mockResolvedValueOnce({});
    await expect(store.logout()).rejects.toMatchObject({ status: 503 });
    expect(store.getSnapshot()).toMatchObject({
      auth: { canWrite: false }, sync: { status: 'error' }, contentIndex: { lessons: [] },
    });
    await store.logout();
    expectEmptyState(store.getSnapshot());
  });

  it('never writes private catalog, grammar or lessons when config fails during refresh', async () => {
    const { storage, makeStore, setPublic, getSiteConfig, appKv } = selfhostFixture();
    setPublic(true);
    const store = makeStore();
    await store.bootstrap();
    expect(storage.getItem(appPrefix + KV_KEYS.CONTENT_INDEX)).toBeTruthy();
    const revision = store.getSnapshot().contentRevision;
    storage.setItem.mockClear();
    appKv.getEntry.mockClear();
    setPublic(false);
    getSiteConfig.mockRejectedValueOnce(httpError(503));
    await store.refreshContent();
    expect(store.getSnapshot().contentRevision).toBeGreaterThan(revision);
    expect(store.getSnapshot().contentIndex.lessons).toHaveLength(2);
    expect(store.getSnapshot().grammarRules.rules.length).toBeGreaterThan(0);
    expect(await store.loadLesson('R-001')).toMatchObject({ id: 'R-001' });
    expect(appKv.getEntry.mock.calls.map(([key]) => key)).toEqual(contentKeys.slice(0, 3));
    expect(storage.setItem.mock.calls.filter(([key]) => key.startsWith(appPrefix))).toEqual([]);
    expect([...storage.records.keys()].some(key => key.startsWith(appPrefix))).toBe(false);
  });

  it('keeps shared writes off after a failed config refresh overlaps a successful focus check', async () => {
    const win = new EventTarget();
    vi.stubGlobal('window', win);
    const { storage, makeStore, setPublic, getSiteConfig } = selfhostFixture();
    setPublic(true);
    const store = makeStore();
    await store.bootstrap();
    const wait = deferred<void>();
    getSiteConfig.mockImplementationOnce(async () => {
      await wait.promise;
      throw httpError(503);
    });
    const refresh = store.refreshContent();
    win.dispatchEvent(new Event('focus'));
    await store.bootstrap();
    setPublic(false);
    storage.setItem.mockClear();
    wait.resolve();
    await refresh;
    await store.loadLesson('R-001');
    expect(storage.setItem.mock.calls.filter(([key]) => key.startsWith(appPrefix))).toEqual([]);
  });

  it('honors a private app KV header even when discovery and /me report public content', async () => {
    const storage = memoryStorage();
    const fetchImpl = vi.fn<typeof fetch>(async url => {
      if (url === '/api/config') return Response.json(selfHostConfig);
      if (url === '/api/auth/me') return Response.json({
        user: { id: 1, username: 'owner', role: 'owner' }, publicRead: true,
      });
      const key = String(url).replace('/api/kv/app/', '');
      if (!Object.hasOwn(EXAMPLE_KV_ENTRIES, key)) return Response.json({}, { status: 404 });
      return Response.json(entry(key, EXAMPLE_KV_ENTRIES[key as keyof typeof EXAMPLE_KV_ENTRIES]), {
        headers: { 'X-LinguaLab-Public-Read': '0' },
      });
    });
    const store = new DeutschLabStore({ storage, adapter: createAutoAdapter({ fetchImpl }) });
    await store.bootstrap();
    expect(store.getSnapshot().siteConfig.publicRead).toBe(false);
    expect(store.getSnapshot().contentIndex.lessons).toHaveLength(2);
    expect(await store.loadLesson('R-001')).toMatchObject({ id: 'R-001' });
    expect(storage.setItem.mock.calls.filter(([key]) => key.startsWith(appPrefix))).toEqual([]);
  });

  it('drops a delayed private lesson even if config becomes public before its body arrives', async () => {
    const { makeStore, setPublic, appKv, storage } = selfhostFixture();
    const store = makeStore();
    await store.bootstrap();
    const pending = deferred<MoeKvEntry | null>();
    appKv.getEntry.mockReturnValueOnce(pending.promise);
    const late = store.loadLesson('R-001');
    setPublic(true);
    await store.bootstrap();
    pending.resolve(entry(KV_KEYS.lesson('R-001'), { ...EXAMPLE_READING_LESSON, textDe: 'private' }));
    expect(await late).toBeNull();
    expect(storage.getItem(appPrefix + KV_KEYS.lesson('R-001'))).toBeNull();
  });

  it('suspends lesson loading during an auth signal and reloads the current lesson for the verified owner', async () => {
    const win = new EventTarget();
    vi.stubGlobal('window', win);
    const { makeStore, appKv } = selfhostFixture();
    const store = makeStore();
    await store.bootstrap();
    const before = lessonLoadKey(store.getSnapshot());
    await store.loadLesson('R-001');
    expect(lessonLoadKey(store.getSnapshot())).toBe(before);
    win.dispatchEvent(Object.assign(new Event('storage'), { key: 'lingualab:auth', newValue: 'check' }));
    expect(lessonLoadKey(store.getSnapshot())).toBeNull();
    expect(store.getSnapshot().lessons).toEqual({});
    await store.bootstrap();
    const after = lessonLoadKey(store.getSnapshot());
    expect(after).toBeTruthy();
    expect(after).not.toBe(before);
    expect(await store.loadLesson('R-001')).toMatchObject({ id: 'R-001' });
    expect(appKv.getEntry.mock.calls.filter(([key]) => key === KV_KEYS.lesson('R-001'))).toHaveLength(2);
  });

  it('never uploads user 1 edits from MoEngine or another self-hosted instance to owner 1', async () => {
    const { storage, userKv, makeStore, getSiteConfig } = selfhostFixture();
    const moe = fixture('owner', 1, storage);
    await moe.store.bootstrap();
    moe.store.updateVocab(() => EXAMPLE_VOCAB_STATE);
    expect(moe.dirtyKeys()).toEqual([STATE_VOCAB]);
    userKv.remote.clear();
    getSiteConfig.mockResolvedValue({ ...selfHostConfig, instanceId: 'instance-a' });
    const store = makeStore();
    await store.bootstrap();
    await store.flushAll();
    expectEmptyState(store.getSnapshot());
    expect(userKv.set).not.toHaveBeenCalled();
    store.updateVocab(() => EXAMPLE_VOCAB_STATE);
    getSiteConfig.mockResolvedValue({ ...selfHostConfig, instanceId: 'instance-b' });
    await store.bootstrap();
    await store.flushAll();
    expectEmptyState(store.getSnapshot());
    expect(userKv.set).not.toHaveBeenCalled();
    expect(storage.getItem(basePrefix + 'sh:instance-a:u:1:dirty:state/vocab')).toBe('true');
    expect(moe.dirtyKeys()).toEqual([STATE_VOCAB]);
  });

  it('writes all fresh self-hosted state documents as v2 on disk and over KV', async () => {
    const { storage, userKv, makeStore } = selfhostFixture();
    userKv.remote.clear();
    const store = makeStore();
    await store.bootstrap();
    store.updateProgress(state => withDay(state, now));
    store.updateVocab(state => ({ ...state, items: EXAMPLE_VOCAB_STATE.items }));
    store.updateGrammarState(state => ({ ...state, mastery: { example: 'watch' } }));
    await store.flushAll();
    expect(userKv.set).toHaveBeenCalledTimes(3);
    for (const key of stateKeys) {
      expect(userKv.remote.get(key)?.value).toMatchObject({ schemaVersion: 2 });
      expect(JSON.parse(storage.getItem(basePrefix + 'sh:default:u:1:' + key)!)).toMatchObject({ schemaVersion: 2 });
    }
    expect(store.getSnapshot().sync.pendingCount).toBe(0);
  });

  it('applies a saved private policy immediately even when the config refresh fails', async () => {
    const { storage, makeStore, setPublic, getSiteConfig } = selfhostFixture();
    setPublic(true);
    const store = makeStore();
    await store.bootstrap();
    await store.loadLesson('R-001');
    expect(store.getSnapshot().contentIndex.lessons).toHaveLength(2);
    getSiteConfig.mockRejectedValueOnce(httpError(503));
    const refresh = store.refreshContent(false);
    expect(store.getSnapshot().contentIndex.lessons).toEqual([]);
    expect(store.getSnapshot().grammarRules.rules).toEqual([]);
    expect(store.getSnapshot().lessons).toEqual({});
    await refresh;
    expect(store.getSnapshot().siteConfig.publicRead).toBe(false);
    await store.loadLesson('EP-01');
    expect([...storage.records.keys()].some(key => key.startsWith(appPrefix + 'content/'))).toBe(false);
  });

  it.each([false, true])('pins a queued PUT to its owner before any cross-tab signal (client rechecked = %s)', async rechecked => {
    let cookieUser = 1;
    const writes: string[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
      if (url === '/api/config') return Response.json({ ...selfHostConfig, publicRead: false });
      if (url === '/api/auth/me') return Response.json({
        user: { id: cookieUser, username: 'user', role: 'member' }, publicRead: false,
      });
      if (init?.method === 'PUT') {
        const expected = new Headers(init.headers).get('X-Expected-User-Id');
        if (expected !== String(cookieUser)) return Response.json({ detail: 'session_user_mismatch' }, { status: 401 });
        writes.push(String(init.body));
        return Response.json(saved(STATE_PROGRESS));
      }
      return Response.json({}, { status: 404 });
    });
    const storage = memoryStorage();
    const adapter = createAutoAdapter({ fetchImpl });
    const store = new DeutschLabStore({ adapter, storage });
    await store.bootstrap();
    store.updateProgress(state => withDay(state, '2026-12-17', { r: true }));
    cookieUser = 2;
    if (rechecked) await adapter.getAuthState();
    fetchImpl.mockClear();
    await store.flushAll();
    expect(writes).toEqual([]);
    expect(fetchImpl.mock.calls).toHaveLength(rechecked ? 0 : 1);
    if (!rechecked) {
      const [, init] = fetchImpl.mock.calls[0];
      expect(new Headers(init?.headers).get('X-Expected-User-Id')).toBe('1');
    }
    expect(store.getSnapshot().auth.canWrite).toBe(false);
    expect(storage.getItem(basePrefix + 'sh:default:u:1:dirty:state/progress')).toBe('true');
    await store.bootstrap();
    expect(store.getSnapshot().auth.userId).toBe(2);
    expectEmptyState(store.getSnapshot());
    expect(writes).toEqual([]);
  });

  it('never exposes private lesson text to a fresh guest, even with legacy shared cache entries and a 401', async () => {
    const { storage, appKv, getAuthState, auth, makeStore } = selfhostFixture();
    const lesson = KV_KEYS.lesson('R-001');
    const secret = { ...EXAMPLE_READING_LESSON, textDe: 'ONLY ALICE' };
    appKv.remote.set(lesson, entry(lesson, secret));
    const owner = makeStore();
    await owner.bootstrap();
    expect(await owner.loadLesson('R-001')).toMatchObject({ textDe: 'ONLY ALICE' });
    expect(storage.setItem.mock.calls.some(([key]) => key.startsWith(appPrefix + 'content/'))).toBe(false);
    // Simulate a browser cache written by an older release.
    storage.setItem(appPrefix + lesson, JSON.stringify(secret));
    storage.setItem(appPrefix + KV_KEYS.lesson('unindexed'), JSON.stringify(secret));
    storage.setItem(appPrefix + KV_KEYS.CONTENT_INDEX, JSON.stringify(owner.getSnapshot().contentIndex));
    storage.setItem(appPrefix + KV_KEYS.GRAMMAR_RULES, JSON.stringify(owner.getSnapshot().grammarRules));
    appKv.getEntry.mockRejectedValue(httpError(401));
    getAuthState.mockResolvedValue({ ...auth, authStatus: 'guest', role: 'guest', canWrite: false, userId: null, username: null });
    const guest = makeStore();
    guest.subscribe(snap => {
      expect(snap.lessons).toEqual({});
      expect(snap.contentIndex.lessons).toEqual([]);
      expect(snap.grammarRules.rules).toEqual([]);
    });
    await guest.bootstrap();
    expect(await guest.loadLesson('R-001')).toBeNull();
    expect([...storage.records.keys()].some(key => key.startsWith(appPrefix + 'content/'))).toBe(false);
  });

  it('invalidates stale reads on private policy changes, 401 and logout', async () => {
    const { storage, appKv, makeStore, setPublic } = selfhostFixture();
    const store = makeStore();
    setPublic(true);
    await store.bootstrap();
    await store.loadLesson('R-001');
    expect(storage.getItem(appPrefix + KV_KEYS.lesson('R-001'))).toBeTruthy();
    const pending = deferred<MoeKvEntry | null>();
    appKv.getEntry.mockReturnValueOnce(pending.promise);
    const late = store.loadLesson('EP-01');
    setPublic(false);
    const revision = store.getSnapshot().contentRevision;
    await store.refreshContent();
    expect(store.getSnapshot().contentRevision).toBeGreaterThan(revision);
    expect(store.getSnapshot().contentIndex.lessons).toHaveLength(2);
    expect(store.getSnapshot().grammarRules.rules.length).toBeGreaterThan(0);
    pending.resolve(entry(KV_KEYS.lesson('EP-01'), EXAMPLE_KV_ENTRIES[KV_KEYS.lesson('EP-01')]));
    expect(await late).toBeNull();
    expect(store.getSnapshot().lessons).toEqual({});
    expect([...storage.records.keys()].some(key => key.startsWith(appPrefix + 'content/'))).toBe(false);
    await store.loadLesson('R-001');
    expect(store.getSnapshot().lessons['R-001']).toBeTruthy();
    appKv.getEntry.mockRejectedValueOnce(httpError(401));
    expect(await store.loadLesson('denied')).toBeNull();
    expect(store.getSnapshot()).toMatchObject({ lessons: {}, contentIndex: { lessons: [] }, grammarRules: { rules: [] } });
    expect(store.getSnapshot().lessons).toEqual({});
    setPublic(true);
    await store.bootstrap();
    await store.loadLesson('R-001');
    storage.setItem(basePrefix + 'u:1:priv-content:content/lesson/old', 'legacy');
    await store.logout();
    expect(store.getSnapshot().lessons).toEqual({});
    expect(store.getSnapshot().contentIndex.lessons).toEqual([]);
    expect([...storage.records.keys()].some(key => key.includes('content/'))).toBe(false);
  });

  it.each(['broadcast', 'storage'])('suspends User 1 edits before checking User 2 via %s', async transport => {
    let channel: { onmessage?: (event: MessageEvent) => void } = {};
    const postMessage = vi.fn();
    const win = Object.assign(new EventTarget(), {
      BroadcastChannel: class {
        onmessage?: (event: MessageEvent) => void;
        postMessage = postMessage;
        constructor(name: string) {
          expect(name).toBe('lingualab:auth');
          channel = this;
        }
      },
    });
    vi.stubGlobal('window', win);
    const { userKv, getAuthState, auth, makeStore, storage } = selfhostFixture();
    vi.stubGlobal('localStorage', storage);
    const store = makeStore();
    await store.bootstrap();
    store.updateProgress(state => withDay(state, '2026-12-17', { r: true }));
    const check = deferred<MoeAuthState>();
    getAuthState.mockReturnValueOnce(check.promise);
    userKv.remote.clear();
    if (transport === 'broadcast') channel.onmessage!(new MessageEvent('message', { data: 'switch' }));
    else win.dispatchEvent(Object.assign(new Event('storage'), { key: 'lingualab:auth', newValue: 'switch' }));
    expect(store.getSnapshot().auth.canWrite).toBe(false);
    expectEmptyState(store.getSnapshot());
    await vi.advanceTimersByTimeAsync(500);
    expect(userKv.set).not.toHaveBeenCalled();
    check.resolve({ ...auth, userId: 2, username: 'bob' });
    await store.bootstrap();
    await store.flushAll();
    expect(store.getSnapshot().auth.userId).toBe(2);
    expectEmptyState(store.getSnapshot());
    expect(userKv.set).not.toHaveBeenCalled();
    expect(storage.getItem(basePrefix + 'sh:default:u:1:dirty:state/progress')).toBe('true');
    expect(storage.getItem(basePrefix + 'sh:default:u:2:state/progress')).not.toContain('2026-12-17');
    expect(postMessage).not.toHaveBeenCalled();
    await store.logout();
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(storage.getItem('lingualab:auth'));
  });

  it('abandons a late 412 before fetching or merging a new account’s state', async () => {
    const win = new EventTarget();
    vi.stubGlobal('window', win);
    const { userKv, getAuthState, auth, makeStore } = selfhostFixture();
    const store = makeStore();
    await store.bootstrap();
    store.updateProgress(state => withDay(state, '2026-12-17', { r: true }));
    const pending = deferred<void>();
    userKv.set.mockImplementationOnce(async () => {
      await pending.promise;
      throw httpError(412);
    });
    const flush = store.flushAll();
    expect(userKv.set).toHaveBeenCalledOnce();
    userKv.remote.clear();
    getAuthState.mockResolvedValue({ ...auth, userId: 2 });
    win.dispatchEvent(Object.assign(new Event('storage'), { key: 'lingualab:auth', newValue: 'switch' }));
    await store.bootstrap();
    userKv.getEntry.mockClear();
    pending.resolve();
    await flush;
    expect(userKv.getEntry).not.toHaveBeenCalled();
    expect(userKv.set).toHaveBeenCalledOnce();
    expectEmptyState(store.getSnapshot());
  });

  it('exports LabSyncStore alias, loads siteConfig on bootstrap, configures UI locale and exposes SelfHostAdapter', async () => {
    expect(LabSyncStore).toBe(DeutschLabStore);
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify(selfHostConfig), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        user: { id: 1, username: 'owner', role: 'owner' },
        role: 'owner',
        needsSetup: false,
        publicRead: true,
      }), { status: 200 }))
      .mockResolvedValue(new Response(JSON.stringify({ error: 'Not found' }), { status: 404 }));

    const adapter = createAutoAdapter({ fetchImpl });
    const store = new LabSyncStore({ adapter, storage: memoryStorage() });
    expect(store.getSelfHostClient()).toBeNull();
    expect(store.getSnapshot().siteConfig.mode).toBe('moengine');

    await store.bootstrap();

    expect(store.getSnapshot().siteConfig).toEqual(selfHostConfig);
    expect(getUiLocale()).toBe('en');
    expect(store.getSelfHostClient()).toBeInstanceOf(SelfHostAdapter);
    expect(store.getSnapshot().auth).toMatchObject({
      backendMode: 'selfhost',
      authStatus: 'authenticated',
      role: 'owner',
      canWrite: true,
    });
  });

  it('persists activeLang under lingualab:active-lang and restores it on a new store instance', () => {
    const browserLocalStorage = memoryStorage();
    vi.stubGlobal('localStorage', browserLocalStorage);

    const { store, makeStore } = fixture('guest');
    expect(store.getSnapshot().activeLang).toBeNull();

    const seen: Array<string | null> = [];
    store.subscribe(s => seen.push(s.activeLang));
    store.setActiveLang('ja');

    expect(store.getSnapshot().activeLang).toBe('ja');
    expect(browserLocalStorage.records.get(ACTIVE_LANG_STORAGE_KEY)).toBe('ja');
    expect(seen).toEqual([null, 'ja']);

    const reopened = makeStore();
    expect(reopened.getSnapshot().activeLang).toBe('ja');

    reopened.setActiveLang(null);
    expect(reopened.getSnapshot().activeLang).toBeNull();
    expect(browserLocalStorage.records.has(ACTIVE_LANG_STORAGE_KEY)).toBe(false);
  });

  it('refreshes content index, grammar rules, siteConfig and clears stale/missing lessons', async () => {
    const appKv = mockKv('content/');
    const userKv = mockKv('state/');
    let currentConfig = selfHostConfig;
    const adapter: LabBackendAdapter = {
      mode: 'selfhost',
      getSiteConfig: vi.fn(async () => currentConfig),
      getAuthState: vi.fn(async (): Promise<MoeAuthState> => ({
        backendMode: 'selfhost',
        authStatus: 'authenticated',
        checked: true,
        role: 'owner',
        canWrite: true,
        userId: 1,
        username: 'owner',
        loginUrl: '/login',
      })),
      appKv: appKv.client,
      userKv: userKv.client,
    };

    const store = new DeutschLabStore({ adapter, storage: memoryStorage() });
    await store.bootstrap();

    // Prime negative cache for a lesson not yet imported and load an existing lesson
    expect(await store.loadLesson('JA-01')).toBeNull();
    expect(await store.loadLesson('R-001')).toMatchObject({ id: 'R-001' });

    // Simulate Studio importing a new v2 Japanese lesson and updating site title
    currentConfig = { ...selfHostConfig, siteTitle: 'Studio Updated' };
    appKv.remote.set(KV_KEYS.CONTENT_INDEX, entry(KV_KEYS.CONTENT_INDEX, {
      schemaVersion: 2,
      updatedAt: now,
      lessons: [
        {
          id: 'JA-01',
          type: 'reading',
          date: '2026-12-27',
          targetLang: 'ja',
          nativeLang: 'en',
          title: '東京の朝',
          leadText: '東京の朝は静かだ。',
          topic: 'Daily',
          sourceName: 'NHK',
          sourcePlatform: 'Web',
        },
      ],
    }, 'v2'));
    appKv.remote.set(KV_KEYS.lesson('JA-01'), entry(KV_KEYS.lesson('JA-01'), {
      schemaVersion: 2,
      id: 'JA-01',
      type: 'reading',
      date: '2026-12-27',
      targetLang: 'ja',
      nativeLang: 'en',
      sourceName: 'NHK',
      sourcePlatform: 'Web',
      topic: 'Daily',
      wordCount: 12,
      text: '東京の朝は静かだ。',
      translation: 'Tokyo mornings are quiet.',
      vocab: [{ id: 'asa', lemma: '朝', reading: 'あさ', pos: '名詞', meaning: 'morning' }],
    }, 'v1'));

    await store.refreshContent();

    expect(store.getSnapshot().siteConfig.siteTitle).toBe('Studio Updated');
    expect(store.getSnapshot().contentIndex.lessons.map(l => l.id)).toEqual(['JA-01']);
    expect(store.getSnapshot().lessons).toEqual({});

    const loaded = await store.loadLesson('JA-01');
    expect(loaded).toMatchObject({
      schemaVersion: 2,
      id: 'JA-01',
      targetLang: 'ja',
      nativeLang: 'en',
      text: '東京の朝は静かだ。',
      textDe: '東京の朝は静かだ。',
      translation: 'Tokyo mornings are quiet.',
      translationZh: 'Tokyo mornings are quiet.',
    });
  });

  it('logs out cleanly, clears private state, and respects publicRead when clearing shared content', async () => {
    const appKv = mockKv('content/');
    const userKv = mockKv('state/');
    const logout = vi.fn(async () => ({ ok: true as const }));
    const privateConfig: SiteConfig = { ...selfHostConfig, publicRead: false };
    const adapter: LabBackendAdapter = {
      mode: 'selfhost',
      getSiteConfig: vi.fn(async () => privateConfig),
      getAuthState: vi.fn(async (): Promise<MoeAuthState> => ({
        backendMode: 'selfhost',
        publicRead: false,
        authStatus: 'authenticated',
        checked: true,
        role: 'owner',
        canWrite: true,
        userId: 1,
        username: 'owner',
        loginUrl: '/login',
      })),
      logout,
      appKv: appKv.client,
      userKv: userKv.client,
    };

    const store = new DeutschLabStore({ adapter, storage: memoryStorage() });
    await store.bootstrap();
    store.updateProgress(s => withDay(s, '2026-12-17', { r: true }));
    expect(store.getSnapshot().sync.pendingCount).toBe(1);
    expect(store.getSnapshot().contentIndex.lessons).toHaveLength(2);

    await store.logout();

    expect(logout).toHaveBeenCalledOnce();
    expect(store.getSnapshot().auth).toMatchObject({
      authStatus: 'guest',
      role: 'guest',
      canWrite: false,
      userId: null,
      username: null,
    });
    expectEmptyState(store.getSnapshot());
    // Private site (publicRead: false) clears shared content from memory on logout
    expect(store.getSnapshot().contentIndex.lessons).toEqual([]);
    expect(store.getSnapshot().grammarRules.rules).toEqual([]);
    expect(userKv.set).not.toHaveBeenCalled();
  });

  it('normalizes v2 listening audio lessons, grammar rules, vocab and grammar state on load', async () => {
    const appKv = mockKv('content/');
    const userKv = mockKv('state/');
    appKv.remote.clear();
    userKv.remote.clear();

    appKv.remote.set(KV_KEYS.CONTENT_INDEX, entry(KV_KEYS.CONTENT_INDEX, {
      schemaVersion: 2,
      updatedAt: now,
      lessons: [
        {
          id: 'FR-EP-01',
          type: 'listening',
          date: '2026-12-27',
          targetLang: 'fr',
          nativeLang: 'en',
          title: 'Énergie verte',
          leadText: 'La transition avance.',
          topic: 'Énergie',
          sourceName: 'Radio France',
          sourcePlatform: 'Audio',
          mediaKind: 'audio',
        },
      ],
    }));
    appKv.remote.set(KV_KEYS.lesson('FR-EP-01'), entry(KV_KEYS.lesson('FR-EP-01'), {
      schemaVersion: 2,
      id: 'FR-EP-01',
      type: 'listening',
      date: '2026-12-27',
      targetLang: 'fr',
      nativeLang: 'en',
      sourceName: 'Radio France',
      title: 'Énergie verte',
      topic: 'Énergie',
      media: { kind: 'audio', audioUrl: '/media/fr.mp3', mimeType: 'audio/mpeg' },
      segments: [
        {
          index: 1,
          id: 'FR-EP-01#01',
          startSec: 0,
          endSec: 10,
          text: 'La transition avance.',
          translation: 'The transition moves forward.',
          vocab: [{ id: 'transition', lemma: 'la transition', pos: 'nom', meaning: 'transition' }],
        },
      ],
    }));
    appKv.remote.set(KV_KEYS.GRAMMAR_RULES, entry(KV_KEYS.GRAMMAR_RULES, {
      schemaVersion: 2,
      updatedAt: now,
      rules: [
        {
          id: 'FR-G-01',
          targetLang: 'fr',
          nativeLang: 'en',
          title: 'Présent',
          category: 'verbs_tenses',
          summary: 'Present tense',
          formula: 'sujet + verbe',
          points: ['Regular -er ending'],
          occurrences: [
            {
              id: 'o1',
              lessonId: 'FR-EP-01',
              lessonType: 'listening',
              sentence: 'La transition avance.',
              translation: 'The transition moves forward.',
              highlightSpan: 'avance',
              clozeTarget: 'avance',
            },
          ],
        },
      ],
    }));
    userKv.remote.set(STATE_VOCAB, entry(STATE_VOCAB, {
      schemaVersion: 2,
      updatedAt: now,
      items: {
        transition: {
          id: 'transition',
          targetLang: 'fr',
          nativeLang: 'en',
          lemma: 'la transition',
          pos: 'nom',
          meaning: 'transition',
          sources: [
            {
              lessonId: 'FR-EP-01',
              lessonType: 'listening',
              segmentIndex: 1,
              sentence: 'La transition avance.',
              translation: 'The transition moves forward.',
            },
          ],
          fsrs: EXAMPLE_VOCAB_STATE.items.reformbedarf.fsrs,
          createdAt: now,
          updatedAt: now,
        },
      },
    }));
    userKv.remote.set(STATE_GRAMMAR, entry(STATE_GRAMMAR, {
      schemaVersion: 2,
      updatedAt: now,
      mastery: { 'FR-G-01': 'watch' },
      dictationErrors: [
        {
          id: 'e1',
          targetLang: 'fr',
          ruleId: 'FR-G-01',
          lessonId: 'FR-EP-01',
          segmentIndex: 1,
          sentence: 'La transition avance.',
          userAttempt: 'La transition avances',
          recordedAt: now,
        },
      ],
    }));

    const adapter: LabBackendAdapter = {
      mode: 'selfhost',
      getSiteConfig: vi.fn(async () => selfHostConfig),
      getAuthState: vi.fn(async (): Promise<MoeAuthState> => ({
        backendMode: 'selfhost',
        authStatus: 'authenticated',
        checked: true,
        role: 'owner',
        canWrite: true,
        userId: 1,
        username: 'owner',
        loginUrl: '/login',
      })),
      appKv: appKv.client,
      userKv: userKv.client,
    };

    const store = new DeutschLabStore({ adapter, storage: memoryStorage() });
    await store.bootstrap();

    expect(store.getSnapshot().grammarRules.rules[0]).toMatchObject({
      summary: 'Present tense',
      summaryZh: 'Present tense',
      pointsZh: ['Regular -er ending'],
    });
    expect(store.getSnapshot().vocab.items['fr:transition']).toMatchObject({
      targetLang: 'fr',
      meaning: 'transition',
      meaningZh: 'transition',
    });
    expect(store.getSnapshot().vocab.items['fr:transition'].sources[0]).toMatchObject({
      sentence: 'La transition avance.',
      sentenceDe: 'La transition avance.',
      translationZh: 'The transition moves forward.',
    });
    expect(store.getSnapshot().grammarState.dictationErrors[0]).toMatchObject({
      targetLang: 'fr',
      sentence: 'La transition avance.',
      sentenceDe: 'La transition avance.',
    });

    const lesson = await store.loadLesson('FR-EP-01');
    expect(lesson?.type).toBe('listening');
    if (lesson?.type === 'listening') {
      expect(lesson.media).toEqual({ kind: 'audio', audioUrl: '/media/fr.mp3', mimeType: 'audio/mpeg' });
      expect(lesson.youtubeId).toBe('');
      expect(lesson.sourcePlatform).toBe('Audio');
      expect(lesson.segments[0]).toMatchObject({
        text: 'La transition avance.',
        textDe: 'La transition avance.',
        translationZh: 'The transition moves forward.',
      });
    }

    const backup = await store.buildFullBackupExport();
    expect(backup.app).toBe('lingua-lab');
    expect(backup.schemaVersion).toBe(2);
  });
});
