<script module lang="ts">
  import type { ProofDiffResult } from '../../lib/diff';
  import { t, type TranslationKey } from '../../lib/i18n';
  import { detectArticleGender, hasKanji } from '../../lib/study-tools';
  import type { LanguageProfile, LessonVocabItem, UiLocale } from '../../lib/types';
  import RubyText from '../shared/RubyText.svelte';

  // Shared by the listening and grammar exercises. The legacy controls have
  // fixed Chinese accessibility text and remain in use on Deutsch Lab.
  export { exerciseCharacters, exerciseProof };
  export { genderBadge, readingSurface };

  function correctionLabels(uiLocale: UiLocale) {
    return {
      missing: { zh: '漏词', en: 'Missing', ja: '不足', fr: 'Omissions', es: 'Omisiones', de: 'Fehlend' }[uiLocale],
      extra: { zh: '多词', en: 'Extra', ja: '余分', fr: 'Ajouts', es: 'Adiciones', de: 'Zusätzlich' }[uiLocale],
    };
  }

  /** Anticipate the YouTube clock and pause latency near the next cue. */
  export function computeSegmentStopTime(
    seg: { startSec: number; endSec: number },
    nextSeg: { startSec: number } | null | undefined,
    opts: { isAudioOnly: boolean; playbackRate?: number },
  ): number {
    if (opts.isAudioOnly) return seg.endSec;
    const rate = Math.max(0.5, Math.min(2, opts.playbackRate || 1));
    const span = Math.max(0, seg.endSec - seg.startSec);
    const gap = nextSeg ? nextSeg.startSec - seg.endSec : Number.POSITIVE_INFINITY;
    const earliest = seg.startSec + Math.min(0.1, span * 0.5);
    if (nextSeg && gap < 0.35) {
      const lead = Math.min(0.18 * rate, span * 0.15);
      return Math.max(earliest, Math.min(seg.endSec, nextSeg.startSec - lead));
    }
    return Math.max(earliest, seg.endSec - Math.min(0.04, span * 0.1));
  }

  export interface MediaPlayerHandle {
    playVideo(): void;
    pauseVideo(): void;
    seekTo(time: number, allowSeekAhead: boolean): void;
    getCurrentTime(): number;
    setPlaybackRate(rate: number): void;
    destroy(): void;
  }

  export interface AudioPlayerCallbacks {
    initialStartSec?: number;
    initialRate?: number;
    onReady?: (player: MediaPlayerHandle) => void;
    onStateChange?: (state: number) => void;
    onPlaybackRateChange?: (rate: number) => void;
    onError?: () => void;
    onPlaybackError?: (error: unknown) => void;
  }

  /** Wrap an HTML5 <audio> element in the exact Player adapter interface used by ListeningPage. */
  export function createAudioPlayerAdapter(
    audio: HTMLAudioElement,
    callbacks: AudioPlayerCallbacks = {},
  ): MediaPlayerHandle {
    let disposed = false;
    let pendingSeek: number | null =
      callbacks.initialStartSec && callbacks.initialStartSec > 0 ? callbacks.initialStartSec : null;
    let desiredRate = callbacks.initialRate ?? 1;

    const applyPendingSeek = () => {
      if (pendingSeek !== null && audio.readyState >= 1) {
        const target = pendingSeek;
        pendingSeek = null;
        try {
          audio.currentTime = Math.max(0, target);
        } catch {
          // Ignore seek failures while stream metadata settles.
        }
      }
    };

    const onLoadedMetadata = () => {
      if (disposed) return;
      applyPendingSeek();
      try {
        audio.playbackRate = desiredRate;
      } catch {
        // Ignore unsupported playback rate.
      }
    };

    const onPlaybackError = (error: unknown) => {
      if (!disposed && (error as { name?: string })?.name !== 'AbortError') callbacks.onPlaybackError?.(error);
    };
    const onPlay = () => {
      if (!disposed) callbacks.onStateChange?.(1);
    };
    const onPause = () => {
      if (!disposed) callbacks.onStateChange?.(2);
    };
    const onEnded = () => {
      if (!disposed) callbacks.onStateChange?.(0);
    };
    const onRateChange = () => {
      if (!disposed) callbacks.onPlaybackRateChange?.(audio.playbackRate);
    };
    const onError = () => {
      if (!disposed) callbacks.onError?.();
    };

    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('ratechange', onRateChange);
    audio.addEventListener('error', onError);

    const handle: MediaPlayerHandle = {
      playVideo() {
        if (disposed) return;
        try {
          audio.playbackRate = desiredRate;
        } catch {
          // Ignore unsupported playback rate.
        }
        applyPendingSeek();
        try {
          void audio.play()?.catch(onPlaybackError);
        } catch (error) {
          onPlaybackError(error);
        }
      },
      pauseVideo() {
        if (!disposed) audio.pause();
      },
      seekTo(time: number) {
        if (disposed || !Number.isFinite(time)) return;
        const safeTime = Math.max(0, time);
        if (audio.readyState >= 1) {
          pendingSeek = null;
          try {
            audio.currentTime = safeTime;
          } catch {
            pendingSeek = safeTime;
          }
        } else {
          pendingSeek = safeTime;
        }
      },
      getCurrentTime() {
        if (disposed) return 0;
        if (pendingSeek !== null && audio.readyState < 1) return pendingSeek;
        return Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      },
      setPlaybackRate(nextRate: number) {
        if (disposed || !Number.isFinite(nextRate)) return;
        desiredRate = nextRate;
        try {
          audio.playbackRate = nextRate;
        } catch {
          // Ignore unsupported playback rate.
        }
        callbacks.onPlaybackRateChange?.(audio.playbackRate || nextRate);
      },
      destroy() {
        if (disposed) return;
        disposed = true;
        audio.removeEventListener('loadedmetadata', onLoadedMetadata);
        audio.removeEventListener('play', onPlay);
        audio.removeEventListener('pause', onPause);
        audio.removeEventListener('ended', onEnded);
        audio.removeEventListener('ratechange', onRateChange);
        audio.removeEventListener('error', onError);
        try {
          audio.pause();
          audio.removeAttribute('src');
          audio.load?.();
        } catch {
          // Ignore teardown errors in minimal DOM environments.
        }
      },
    };

    if (audio.readyState >= 1) onLoadedMetadata();
    callbacks.onReady?.(handle);
    return handle;
  }
</script>

<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import { computeProofDiff } from '../../lib/diff';
  import {
    createVocabEntryFromLesson, formatDotDate, formatPair, formatTimecode,
    segmentTextWithVocab, toLocalYmd, vocabStorageKey,
  } from '../../lib/format';
  import { getLanguageProfile, getPublication, uiLocaleStore } from '../../lib/languages';
  import { resolveBreadcrumbFromSearch, viewIdentityKey } from '../../lib/navigation';
  import { getCollocationPair, getLessonMedia, getTargetLang } from '../../lib/schema-compat';
  import {
    canFireSingleKey, dictationAction, insertCharAtCursor, isAltHCombo, isEditableElement, isProtectedUmlautCombo,
  } from '../../lib/shortcuts';
  import {
    furiganaStore, getDictionaryLinks, getReadingAidMeta, setFuriganaEnabled,
  } from '../../lib/study-tools';
  import { getLabStore, lessonLoadKey } from '../../lib/sync-store';
  import type {
    DictationGrammarErrorRef, LessonProgress, ListeningLesson,
    ListeningSegment, SegmentDictationRecord, VocabSourceRef,
  } from '../../lib/types';
  import CharInputBar from '../shared/CharInputBar.svelte';
  import EmptyState, { privateSitePrompt } from '../shared/EmptyState.svelte';
  import M1Spoiler from '../shared/M1Spoiler.svelte';
  import ProofDiff from '../shared/ProofDiff.svelte';
  import ShortcutModal from '../shared/ShortcutModal.svelte';
  import SyncBadge from '../shared/SyncBadge.svelte';

  const modes = ['LISTEN', 'DICTATE', 'SHADOW', 'RETELL'] as const;
  const legacyModeLabels: Record<typeof modes[number], string> = {
    LISTEN: 'Listen',
    DICTATE: 'Dictate',
    SHADOW: 'Shadow',
    RETELL: 'Retell',
  };
  const mobileModes = ['LISTEN', 'SHADOW', 'RETELL', 'DICTATE'] as const;
  const listenModes = ['bilingual', 'target', 'blind'] as const;
  const analysisTabs = ['notes', 'vocab'] as const;
  const rates = [0.75, 0.9, 1, 1.15, 1.25];
  const shadowRates = [0.75, 0.9, 1, 1.15];
  type Mode = typeof modes[number];
  type ListenDisplayMode = typeof listenModes[number];
  type DictateLeftTab = 'analysis' | 'matrix';
  type PeekZone = 'stage' | 'analysis';

  let { playerTimeoutMs = 8000 }: { playerTimeoutMs?: number } = $props();

  function label(key: TranslationKey, legacy: string) {
    return isSelfHost ? t(key, uiLocale) : legacy;
  }

  const store = getLabStore();
  const uiLocale = $derived($uiLocaleStore);
  const accessPrompt = $derived(privateSitePrompt($store, uiLocale));
  const identityKey = $derived(viewIdentityKey($store.auth));
  const locationSearch = typeof window === 'undefined' ? '' : window.location.search;
  const mobileQuery = new MediaQuery('(width < 768px)');
  const mobile = $derived(mobileQuery.current);
  let mobileVideoExpanded = $state(false);
  let drawerOpen = $state(false);
  let mobileMatrixOpen = $state(false);
  const query = new URLSearchParams(locationSearch);
  const requestedId = query.get('id');

  function lessonSummary() {
    return store.getSnapshot().contentIndex.lessons.find(item =>
      item.type === 'listening' && (!requestedId || requestedId === item.id));
  }

  // A preloaded, verified snapshot can display the lesson while it refreshes.
  const initial = store.getSnapshot();
  const ready = initial.siteConfig.mode === 'selfhost' && !!lessonLoadKey(initial);
  const initialSummary = ready ? lessonSummary() : undefined;
  const cached = initialSummary && initial.lessons[initialSummary.id];
  const initialId = cached?.type === 'listening' && cached.segments.length ? cached.id : '';
  let loading = $state(!ready || (!!initialSummary && !initialId));
  let lessonId = $state(initialId);
  const lesson = $derived.by((): ListeningLesson | null => {
    const data = $store.lessons[lessonId];
    return data?.type === 'listening' ? data : null;
  });
  const {
    chrome, chromeLang, displayLang, displayDir, isSelfHost, isCjkUi,
    siteTitle, titleParts, cjkMasthead, rtlMasthead, uprightMasthead, pageTitle,
  } = $derived(
    getPublication($store.siteConfig, lesson ? getTargetLang(lesson) : $store.activeLang, uiLocale),
  );
  const breadcrumb = $derived(resolveBreadcrumbFromSearch(locationSearch, chrome.nav));
  const section = $derived(isSelfHost ? chrome.sections.listening : chrome.dispatchType.listening);
  const modeLabels = $derived(isSelfHost ? chrome.modes : legacyModeLabels);
  function startIndex(data: ListeningLesson, resume = 1) {
    const requested = Number(query.get('seg'));
    const start = Number.isSafeInteger(requested) && requested > 0 ? requested : resume;
    return Math.min(data.segments.length, Math.max(1, start));
  }
  const initialIndex = cached?.type === 'listening' && initialId
    ? startIndex(cached, initial.progress.lessons[initialId]?.lastSegmentIndex) : 1;
  let index = $state(initialIndex);
  let highestReached = $state(initialIndex);
  const seg = $derived(lesson?.segments[index - 1]);
  const prevSeg = $derived(index > 1 ? lesson?.segments[index - 2] : undefined);
  const nextSeg = $derived(lesson?.segments[index] ?? null);
  const total = $derived(lesson?.segments.length ?? 0);
  const pair = $derived(formatPair(index, total));
  const progress = $derived(lesson ? $store.progress.lessons[lesson.id] : undefined);
  const bookmarked = $derived(progress?.bookmarkedSegments?.includes(index) ?? false);

  const media = $derived(lesson ? getLessonMedia(lesson) : undefined);
  const isAudioOnly = $derived(media?.kind === 'audio' && Boolean(media.audioUrl));
  const youtubeId = $derived(media?.kind === 'youtube' ? (media.youtubeId || lesson?.youtubeId || '') : (lesson?.youtubeId || ''));
  const targetLang = $derived(lesson ? getTargetLang(lesson) : 'de');
  const nativeLang = $derived(lesson?.nativeLang || $store.siteConfig.defaultNativeLang || 'zh-CN');
  const nativeDir = $derived(getLanguageProfile(nativeLang, $store.siteConfig.profiles).direction);
  const profile = $derived(getLanguageProfile(targetLang, $store.siteConfig.profiles));
  const hasRubyContent = $derived(lesson?.segments.some(line =>
    line.vocab?.some(item => item.reading?.trim()),
  ));
  const readingAid = $derived(isSelfHost && hasRubyContent ? getReadingAidMeta(profile, uiLocale) : null);
  const showRuby = $derived(!!readingAid && $furiganaStore);
  const targetFontClass = $derived(
    profile.fontFamily === 'serif-cjk'
      ? 'font-target font-target-cjk'
      : profile.fontFamily === 'serif-rtl'
        ? 'font-target font-target-rtl'
        : 'font-de',
  );
  let diacriticHintOn = $state(true);
  const supportsDiacriticHints = $derived(Boolean(profile.diacriticHint));
  $effect(() => {
    // Reset even when moving between two languages that both support hints.
    targetLang;
    diacriticHintOn = supportsDiacriticHints;
  });
  const gradingOptions = $derived({
    lang: targetLang,
    wordSegmentation: profile.wordSegmentation,
    caseSensitive: profile.caseSensitiveDictation,
    diacriticHint: isSelfHost && supportsDiacriticHints && diacriticHintOn,
  });
  const vocabSegOptions = $derived({
    lang: targetLang,
    wordSegmentation: profile.wordSegmentation,
    stripArticlePattern: profile.stripArticlePattern,
  });

  $effect(() => {
    document.title = pageTitle(isSelfHost ? section : lesson?.title?.trim() || section);
  });

  const analysisLabels = $derived({
    notes: isSelfHost ? t('reading.translation', uiLocale) + ' · ' + t('grammar.title', uiLocale) : '译文与语法',
    vocab: label('reading.vocabulary', '重点词汇'),
  });
  const starLabel = $derived(t(bookmarked ? 'listening.unstar' : 'listening.star', uiLocale));
  const segmentLabel = $derived(t('listening.segment', uiLocale, { index, total }));
  const audioLabel = $derived(lesson?.sourcePlatform === 'Podcast' ? label('studio.podcast', 'PODCAST') : label('studio.audio', 'AUDIO'));
  const guidance = $derived({
    ...correctionLabels(uiLocale),
    bilingual: { zh: '双语', en: 'Bilingual', ja: '対訳', fr: 'Bilingue', es: 'Bilingüe', de: 'Zweisprachig' }[uiLocale],
    blind: { zh: '盲听', en: 'Audio only', ja: '音声のみ', fr: 'Audio seul', es: 'Solo audio', de: 'Nur Audio' }[uiLocale],
    matrix: { zh: '句序矩阵', en: 'Segment grid', ja: '区間一覧', fr: 'Grille', es: 'Cuadrícula', de: 'Übersicht' }[uiLocale],
    pause: { zh: '播完自动暂停', en: 'Pause at end', ja: '終了時に一時停止', fr: 'Pause à la fin', es: 'Pausa al final', de: 'Pause am Ende' }[uiLocale],
    punctuation: { zh: '忽略标点', en: 'Ignore punctuation', ja: '句読点は不要', fr: 'Sans ponctuation', es: 'Sin puntuación', de: 'Ohne Satzzeichen' }[uiLocale],
    case: { zh: '严格大小写', en: 'Case sensitive', ja: '大文字と小文字を区別', fr: 'Respecter la casse', es: 'Distingue mayúsculas', de: 'Groß-/Kleinschreibung beachten' }[uiLocale],
    recall: { zh: '用关键词复述', en: 'Retell using the keywords', ja: 'キーワードで言い直す', fr: 'Résumez avec les mots-clés', es: 'Resume con las palabras clave', de: 'Mit Stichwörtern nacherzählen' }[uiLocale],
    jump: { zh: '点击跳句', en: 'Select a segment', ja: '区間を選択', fr: 'Choisir un segment', es: 'Elige un segmento', de: 'Abschnitt wählen' }[uiLocale],
  });

  function listenModeLabel(display: ListenDisplayMode): string {
    if (isSelfHost) return display === 'target' ? t('listening.transcript', uiLocale) : guidance[display];
    if (display === 'bilingual') return '双语';
    if (display === 'blind') return '盲听';
    return targetLang === 'de' ? '仅德语' : '仅原文';
  }

  function segText(line: ListeningSegment): string {
    return line.text ?? line.textDe;
  }

  function segTranslation(line: ListeningSegment): string {
    return line.translation ?? line.translationZh;
  }

  const videoUrl = $derived(`https://www.youtube.com/watch?v=${encodeURIComponent(youtubeId)}`);
  const segmentUrl = $derived.by(() => {
    const url = new URL(videoUrl);
    url.searchParams.set('t', `${Math.floor(seg?.startSec ?? 0)}s`);
    return url.href;
  });

  const initialMode = modes.find(name => name === query.get('mode')?.toUpperCase()) ?? 'LISTEN';
  let mode = $state<Mode>(initialMode);
  let listenMode = $state<ListenDisplayMode>('bilingual');
  let analysisTab = $state<typeof analysisTabs[number]>('notes');
  let dictateLeftTab = $state<DictateLeftTab>('analysis');
  let shortcutsOpen = $state(false);

  // Strict single-target peek states: right stage and left analysis never open together on H.
  let peekHeld = $state(false);
  let stagePeekPinned = $state(false);
  let analysisPeekPinned = $state(false);
  let focusedPeekZone = $state<PeekZone>('stage');

  // A key records a self-check this session. Its value only controls visibility.
  let originals = $state<Partial<Record<number, boolean>>>({});
  let shadowCounts = $state<Record<number, number>>({});
  let linkedWord = $state('');
  let linkTimer: number;
  let analysis = $state<HTMLDivElement>();
  let transcript = $state<HTMLOListElement>();
  let stageScroll = $state<HTMLDivElement>();
  let input = $state<HTMLTextAreaElement>();

  // A local draft supersedes a saved attempt only until the next submission.
  let draftOwner: string | undefined;
  let drafts = $state<Record<number, string>>({});
  const attempt = $derived(drafts[index] === undefined ? progress?.dictationResults?.[index] : undefined);
  const diff = $derived.by(() => {
    if (mode !== 'DICTATE' || !seg || !attempt) return null;
    // The toolbar controls the next submission, not the score already in the matrix.
    const diffOptions = {
      ...gradingOptions,
      diacriticHint: attempt.diacriticHint ?? (isSelfHost && supportsDiacriticHints),
    };
    const result = computeProofDiff(segText(seg), attempt.lastInput, diffOptions);
    // Legacy attempts did not record the switch. Recover strict grading only
    // when it accounts for the stored errors, without mutating the record.
    if (attempt.diacriticHint === undefined && result.accentCount && !attempt.passed
      && result.wrongCount + result.missingCount + result.extraCount !== attempt.errorCount) {
      const strict = computeProofDiff(segText(seg), attempt.lastInput, { ...diffOptions, diacriticHint: false });
      if (strict.wrongCount + strict.missingCount + strict.extraCount === attempt.errorCount) return strict;
    }
    return result;
  });

  const blind = $derived(mode === 'LISTEN' && listenMode === 'blind');
  const analysisMasked = $derived(blind || (mode === 'DICTATE' && !attempt));
  const listenStagePeekActive = $derived(blind && focusedPeekZone === 'stage' && peekHeld);
  const listenAnalysisPeekActive = $derived(blind && focusedPeekZone === 'analysis' && peekHeld);
  const dictateAnalysisPeekActive = $derived(mode === 'DICTATE' && !attempt && peekHeld);
  const retellPeekActive = $derived(mode === 'RETELL' && !originals[index] && peekHeld);

  const canHoldPeek = $derived(
    blind || (mode === 'DICTATE' && !attempt) || (mode === 'RETELL' && !originals[index])
  );

  const dictateStats = $derived.by(() => {
    let passed = 0;
    let errored = 0;
    for (const line of lesson?.segments ?? []) {
      const saved = progress?.dictationResults?.[line.index];
      if (!saved) continue;
      if (saved.passed) passed++;
      else errored++;
    }
    return { passed, errored, remaining: Math.max(0, total - passed - errored) };
  });

  const retellCheckedCount = $derived(
    (lesson?.segments ?? []).filter(line => Object.hasOwn(originals, line.index)).length
  );

  $effect.pre(() => {
    if (!$store.auth.checked || draftOwner === identityKey) return;
    if (draftOwner !== undefined) {
      drafts = {};
      originals = {};
      shadowCounts = {};
      highestReached = index;
      window.clearTimeout(linkTimer);
      resetPeek();
    }
    draftOwner = identityKey;
  });

  // An open modal must never leave the other layout inert after a resize.
  $effect(() => {
    if (mobile) shortcutsOpen = false;
    else {
      drawerOpen = false;
      mobileVideoExpanded = false;
      mobileMatrixOpen = false;
    }
  });

  onMount(() => {
    try { sessionStorage.setItem('dvl:app-entered', '1'); } catch { /* Storage may be disabled. */ }
    const requestedMode = !query.has('mode') && window.history.state?.mode;
    if (requestedMode) {
      const match = modes.find(name => name === String(requestedMode).toUpperCase());
      if (match) {
        mode = match;
        loopOn = mode === 'DICTATE';
      }
    }
    void store.bootstrap();
    return () => window.clearTimeout(linkTimer);
  });

  const loadKey = $derived(lessonLoadKey($store));
  let lessonOwner: string | undefined;
  $effect(() => {
    if (!loadKey) return;
    const summary = lessonSummary();
    if (!summary) {
      lessonId = '';
      loading = false;
      return;
    }

    let cancelled = false;
    loading = !store.getSnapshot().lessons[summary.id];
    void store.loadLesson(summary.id).then(data => {
      if (cancelled) return;
      if (data?.type !== 'listening' || !data.segments?.length) {
        lessonId = '';
        return;
      }
      if (lessonOwner === identityKey && lessonId === data.id) {
        index = Math.min(index, data.segments.length);
        return;
      }
      const saved = $store.progress.lessons[data.id];
      const resume = saved?.lastSegmentIndex ?? 1;
      index = startIndex(data, resume);
      highestReached = Math.max(index, resume, ...(saved?.completedSegments ?? []),
        ...Object.keys(saved?.dictationResults ?? {}).map(Number));
      lessonOwner = identityKey;
      lessonId = data.id;
    }).finally(() => {
      if (!cancelled) {
        loading = false;
        if (lesson) void showCurrent();
      }
    });
    return () => { cancelled = true; };
  });

  function saveProgress(change: {
    bookmark?: boolean; played?: boolean; complete?: boolean; attempt?: SegmentDictationRecord;
  } = {}) {
    if (!lesson) return;
    const id = lesson.id;
    const now = new Date();
    const stamp = now.toISOString();
    const date = toLocalYmd(now);
    // YouTube also reports PLAYING when resuming after buffering or a loop.
    if (change.played && progress?.lastSegmentIndex === index && $store.progress.studyLog[date]?.l) return;
    store.updateProgress(state => {
      const entry: LessonProgress = {
        ...(state.lessons[id] ?? { lessonId: id, type: 'listening', completed: false }),
        lastSegmentIndex: index, updatedAt: stamp,
      };
      if (change.bookmark) {
        const marks = new Set(entry.bookmarkedSegments);
        if (!marks.delete(index)) marks.add(index);
        entry.bookmarkedSegments = [...marks].sort((a, b) => a - b);
      }
      if (change.attempt) {
        entry.dictationResults = { ...entry.dictationResults, [index]: change.attempt };
      }
      if (change.complete) {
        const done = new Set(entry.completedSegments).add(index);
        entry.completedSegments = [...done].sort((a, b) => a - b);
        if (done.size === total && !entry.completed) {
          entry.completed = true;
          entry.completedAt = stamp;
        }
      }
      const studied = change.played || change.complete || !!change.attempt;
      const day = state.studyLog[date] ?? { date, r: false, l: false, v: false };
      return {
        ...state,
        lessons: { ...state.lessons, [id]: entry },
        studyLog: studied ? { ...state.studyLog, [date]: { ...day, l: true } } : state.studyLog,
      };
    });
  }

  function submit() {
    if (!$store.auth.checked || draftOwner !== identityKey || !seg || !lesson || attempt) return;
    const lastInput = drafts[index] ?? '';
    const sentence = segText(seg);
    const result = computeProofDiff(sentence, lastInput, gradingOptions);
    const updatedAt = new Date().toISOString();
    const lessonId = lesson.id;
    const { grammarNotes } = seg;
    saveProgress({
      complete: result.passed,
      attempt: {
        lastInput, passed: result.passed, updatedAt,
        ...(isSelfHost && supportsDiacriticHints && { diacriticHint: gradingOptions.diacriticHint }),
        errorCount: result.wrongCount + result.missingCount + result.extraCount,
      },
    });
    if (!result.passed && grammarNotes?.length) {
      const rules = new Set(grammarNotes.map(note => note.ruleId));
      const errors: DictationGrammarErrorRef[] = [...rules].map(ruleId => ({
        id: `err-${lessonId}-${index}-${ruleId}`,
        targetLang,
        ruleId,
        lessonId,
        segmentIndex: index,
        sentence,
        sentenceDe: sentence,
        userAttempt: lastInput,
        recordedAt: updatedAt,
      }));
      store.updateGrammarState(state => ({
        ...state,
        dictationErrors: [
          ...errors,
          ...state.dictationErrors.filter(error => !errors.some(item => item.id === error.id)),
        ],
      }));
    }
    delete drafts[index];
    peekHeld = false;
    stagePeekPinned = false;
    analysisPeekPinned = false;
    if (playing) player?.pauseVideo();
    void showCurrent();
  }

  function retryDictation() {
    drafts[index] = '';
    stagePeekPinned = false;
    analysisPeekPinned = false;
    replay();
    void showCurrent(true);
  }

  function advanceDictation() {
    if (index === total) return;
    // Continuing a run opens the next editor, even when a previous run has a saved answer.
    drafts[index + 1] ??= '';
    selectSegment(index + 1, true);
  }

  function hasSource(id: string) {
    return $store.vocab.items[vocabStorageKey(id, targetLang)]?.sources.some(source =>
      source.lessonId === lesson?.id && source.segmentIndex === index);
  }

  function collect(item: LessonVocabItem) {
    if (!lesson || !seg || hasSource(item.id)) return;
    const sentence = segText(seg);
    const translation = segTranslation(seg);
    const source: VocabSourceRef = {
      lessonId: lesson.id,
      lessonType: 'listening',
      segmentIndex: index,
      sentence,
      sentenceDe: sentence,
      translation,
      translationZh: translation,
      matchedTerm: segmentTextWithVocab(sentence, [item], vocabSegOptions).find(chunk => chunk.vocabId)?.text,
    };
    store.updateVocab(state => {
      const id = vocabStorageKey(item.id, targetLang);
      const previous = state.items[id];
      if (previous?.sources.some(ref => ref.lessonId === source.lessonId && ref.segmentIndex === source.segmentIndex)) {
        return state;
      }
      const entry = previous
        ? { ...previous, sources: [...previous.sources, source], updatedAt: new Date().toISOString() }
        : createVocabEntryFromLesson(item, source, new Date(), { targetLang, nativeLang });
      return { ...state, items: { ...state.items, [id]: entry } };
    });
  }

  type Player = MediaPlayerHandle;
  interface YouTube {
    Player: new (host: HTMLElement, options: {
      width: string; height: string; videoId: string;
      playerVars: { start: number; playsinline: number; origin: string };
      events: {
        onReady: (event: { target: Player }) => void;
        onStateChange: (event: { data: number }) => void;
        onPlaybackRateChange: (event: { data: number }) => void;
        onError: () => void;
      };
    }) => Player;
  }

  let player = $state.raw<Player | null>(null);
  let unavailable = $state(false);
  let playbackBlocked = $state(false);
  let playing = $state(false);
  const playbackLabel = $derived(t(playing ? 'listening.pause' : 'listening.play', uiLocale));
  let loopOn = $state(initialMode === 'DICTATE');
  let rate = $state(1);
  let appliedRate = $state(1);
  let fraction = $state(0);
  let seekOnPlay = false;
  let seekPendingUntil = 0;
  let seekOrigin = 0;

  // Mount an HTML5 <audio> element wrapped in the exact same Player adapter interface.
  function mountAudioPlayer(host: HTMLDivElement, audioUrl: string) {
    let disposed = false;
    const audio = document.createElement('audio');
    audio.preload = 'metadata';
    audio.src = audioUrl;
    audio.className = 'sr-only';
    host.replaceChildren(audio);

    const adapter = createAudioPlayerAdapter(audio, {
      initialStartSec: seg?.startSec ?? 0,
      initialRate: rate,
      onReady(target) {
        if (disposed || unavailable) return;
        player = target;
        appliedRate = rate;
      },
      onPlaybackRateChange(nextRate) {
        if (!disposed) appliedRate = nextRate;
      },
      onStateChange(data) {
        if (disposed || unavailable) return;
        playing = data === 1;
        if (playing) {
          playbackBlocked = false;
          if (seekOnPlay && player) seekStart(player);
          saveProgress({ played: true });
        }
        if (data === 0 && player && fraction < 1) finishSegment(player, true);
      },
      onPlaybackError() {
        playing = false;
        playbackBlocked = true;
      },
      onError() {
        if (disposed) return;
        unavailable = true;
        teardown();
      },
    });

    function teardown() {
      if (disposed) return;
      disposed = true;
      player = null;
      playing = false;
      fraction = 0;
      playbackBlocked = false;
      adapter.destroy();
      host.replaceChildren();
    }

    return { destroy: teardown };
  }

  // YouTube replaces its target with an iframe. Keep the Svelte-owned parent intact across all modes.
  function mountPlayer(host: HTMLDivElement, videoId: string) {
    const apiWindow = window as Window & { YT?: YouTube };
    const src = 'https://www.youtube.com/iframe_api';
    let script = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
    const ownsScript = !script;
    let instance: Player | undefined;
    let waiting: number;
    let disposed = false;
    const timeout = window.setTimeout(fail, playerTimeoutMs);
    window.addEventListener('offline', fail);

    function stopWaiting() {
      window.clearTimeout(timeout);
      window.clearInterval(waiting);
      script?.removeEventListener('error', fail);
      if (ownsScript && !apiWindow.YT?.Player) script?.remove();
    }

    function teardown() {
      if (disposed) return;
      disposed = true;
      window.removeEventListener('offline', fail);
      stopWaiting();
      player = null;
      playing = false;
      fraction = 0;
      instance?.destroy();
    }

    function fail() {
      if (disposed) return;
      unavailable = true;
      teardown();
    }

    function connect() {
      const api = apiWindow.YT;
      if (!api?.Player || disposed || unavailable) return;
      window.clearInterval(waiting);
      const target = document.createElement('div');
      host.replaceChildren(target);
      try {
        instance = new api.Player(target, {
          width: '100%', height: '100%', videoId,
          playerVars: { start: Math.floor(seg?.startSec ?? 0), playsinline: 1, origin: location.origin },
          events: {
            onReady({ target }) {
              if (disposed || unavailable) return;
              stopWaiting();
              player = target;
              appliedRate = 1;
              player.setPlaybackRate(rate);
            },
            onPlaybackRateChange({ data }) {
              if (!disposed) appliedRate = data;
            },
            onStateChange({ data }) {
              if (disposed || unavailable) return;
              playing = data === 1;
              if (playing) {
                if (seekOnPlay && player) seekStart(player);
                saveProgress({ played: true });
              }
              if (data === 0 && player && fraction < 1) finishSegment(player, true);
            },
            onError: fail,
          },
        });
      } catch {
        fail();
      }
    }

    if (navigator.onLine === false) {
      fail();
    } else if (apiWindow.YT?.Player) {
      connect();
    } else {
      // Observe the shared API without replacing another embed's global ready callback.
      if (!script) {
        script = document.createElement('script');
        script.src = src;
        script.async = true;
        script.dataset.listening = '';
        document.head.append(script);
      }
      script.addEventListener('error', fail);
      waiting = window.setInterval(connect, 50);
    }
    return { destroy: teardown };
  }

  function seekStart(video: Player) {
    if (!seg) return;
    seekOnPlay = false;
    fraction = 0;
    // While a seek travels to the iframe getCurrentTime may still report the previous sentence.
    seekOrigin = video.getCurrentTime();
    seekPendingUntil = performance.now() + 400;
    video.seekTo(seg.startSec, true);
  }

  function replay() {
    if (!player) return;
    seekStart(player);
    player.playVideo();
  }

  function togglePlay() {
    if (!player) return;
    if (playing) player.pauseVideo();
    else if (fraction === 0 || fraction === 1) replay();
    else player.playVideo();
  }

  function finishSegment(video: Player, ended = false) {
    if (!seg) return;
    if (mode === 'SHADOW') {
      shadowCounts[index] = (shadowCounts[index] ?? 0) + 1;
    }
    if (loopOn) {
      replay();
    } else {
      playing = false;
      fraction = 1;
      if (!ended) {
        video.pauseVideo();
        video.seekTo(seg.endSec, true);
      }
    }
    if (mode !== 'DICTATE' && !progress?.completedSegments?.includes(index)) {
      saveProgress({ complete: true });
    }
  }

  $effect(() => {
    const video = player;
    if (!video || !playing || !seg) return;
    const stopAt = computeSegmentStopTime(seg, nextSeg, { isAudioOnly, playbackRate: appliedRate });
    const timer = window.setInterval(() => {
      if (!seg || !playing) return;
      const time = video.getCurrentTime();
      if (time >= seg.startSec - 0.15 && time < stopAt) {
        seekPendingUntil = 0;
        fraction = Math.min(1, Math.max(0, (time - seg.startSec) / Math.max(0.1, stopAt - seg.startSec)));
      } else if (performance.now() >= seekPendingUntil || Math.abs(time - seekOrigin) > 0.5) {
        if (time < seg.startSec - 0.15) seekStart(video);
        else finishSegment(video);
      }
    }, 40);
    return () => window.clearInterval(timer);
  });

  function setRate(next: number) {
    rate = next;
    player?.setPlaybackRate(rate);
  }

  function cycleRate() {
    setRate(rates[(rates.indexOf(rate) + 1) % rates.length]);
  }

  function stepRate(delta: -1 | 1) {
    const current = rates.indexOf(rate);
    const next = Math.min(rates.length - 1, Math.max(0, current + delta));
    if (next === current) return;
    setRate(rates[next]);
  }

  async function showCurrent(focus = false) {
    await tick();
    if (focus) input?.focus({ preventScroll: true });
    if (mobile && input && document.activeElement === input) return;
    if (mode === 'LISTEN') {
      transcript?.querySelector<HTMLElement>('[aria-current="step"]')?.scrollIntoView({ block: 'nearest' });
    } else if (stageScroll) {
      stageScroll.scrollTop = 0;
    }
  }

  function centerInput() {
    if (!mobile || !input || document.activeElement !== input) return;
    mobileVideoExpanded = false;
    input.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  $effect(() => {
    if (!mobile || !input) return;
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', centerInput);
    return () => viewport?.removeEventListener('resize', centerInput);
  });

  function resetPeek() {
    peekHeld = false;
    stagePeekPinned = false;
    analysisPeekPinned = false;
    linkedWord = '';
    if (analysis) analysis.scrollTop = 0;
  }

  function selectMode(next: Mode) {
    if (mobile && next === 'DICTATE') mobileVideoExpanded = false;
    mobileMatrixOpen = false;
    if (mode !== next) {
      resetPeek();
      focusedPeekZone = next === 'DICTATE' ? 'analysis' : 'stage';
      if (next === 'DICTATE') loopOn = true;
      else if (next === 'SHADOW' || mode === 'DICTATE') loopOn = false;
      mode = next;
    }
    void showCurrent(mode === 'DICTATE');
  }

  function selectSegment(next: number, play = false) {
    if (!lesson || next < 1 || next > total) return;
    mobileMatrixOpen = false;
    if (index !== next) {
      resetPeek();
      index = next;
      highestReached = Math.max(highestReached, next);
      fraction = 0;
      saveProgress();
      // Defer the seek while paused so browsing never starts the iframe.
      if (play || playing) replay();
      else seekOnPlay = true;
    }
    void showCurrent(mode === 'DICTATE');
  }

  function toggleOriginal(line: ListeningSegment) {
    if (line.index !== index) selectSegment(line.index);
    originals[line.index] = !originals[line.index];
    peekHeld = false;
  }

  function toggleStagePeek() {
    focusedPeekZone = 'stage';
    stagePeekPinned = !stagePeekPinned;
  }

  function toggleAnalysisPeek() {
    if (!analysisMasked) return;
    focusedPeekZone = 'analysis';
    analysisPeekPinned = !analysisPeekPinned;
  }

  async function linkWord(line: ListeningSegment, id: string) {
    selectSegment(line.index, mobile && mode === 'LISTEN');
    analysisTab = 'vocab';
    if (mobile) drawerOpen = true;
    if (blind) analysisPeekPinned = true;
    linkedWord = id;
    window.clearTimeout(linkTimer);
    linkTimer = window.setTimeout(() => linkedWord = '', 1200);
    await tick();
    analysis?.querySelector('[data-linked="true"]')?.scrollIntoView({ block: 'nearest' });
  }

  function openAnalysis(line: ListeningSegment) {
    analysisTab = line.vocab?.length ? 'vocab' : 'notes';
    drawerOpen = true;
  }

  function showDrawer(dialog: HTMLDialogElement) {
    dialog.showModal();
    return { destroy: () => dialog.close() };
  }

  function growInput() {
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${input.scrollHeight + 2}px`;
  }

  $effect(() => {
    if (input && drafts[index] !== undefined) growInput();
  });

  function startHoldPeek() {
    if (!canHoldPeek) return;
    if (mode === 'DICTATE' && !attempt) {
      dictateLeftTab = 'analysis';
      focusedPeekZone = 'analysis';
    }
    peekHeld = true;
  }

  function keydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || isProtectedUmlautCombo(event)) return;
    const key = event.key.toLowerCase();
    if (readingAid && !shortcutsOpen && key === 'g' && !event.repeat && canFireSingleKey(event)) {
      event.preventDefault();
      setFuriganaEnabled(!showRuby);
      return;
    }
    if (drawerOpen) return;
    if (key === 'escape') {
      if (shortcutsOpen) shortcutsOpen = false;
      else if (isEditableElement(event.target)) (event.target as HTMLElement).blur();
      peekHeld = false;
      return;
    }
    if (!mobile && key === '?' && canFireSingleKey(event)) {
      event.preventDefault();
      peekHeld = false;
      if (!event.repeat) shortcutsOpen = !shortcutsOpen;
      return;
    }
    if (shortcutsOpen || !seg) return;
    if (input && event.target === input) {
      if (isAltHCombo(event)) {
        event.preventDefault();
        startHoldPeek();
      } else {
        const action = dictationAction(event);
        if (!action) return;
        event.preventDefault();
        if (event.repeat) return;
        if (action === 'replay') replay();
        else submit();
      }
      return;
    }
    if (!canFireSingleKey(event)) return;
    if (event.repeat && !['arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(key)) {
      if (key === ' ' || key === 'enter') event.preventDefault();
      return;
    }
    switch (key) {
      case ' ': togglePlay(); break;
      case 'r': replay(); break;
      case 'arrowleft':
      case 'arrowup':
        selectSegment(index - 1); break;
      case 'arrowright':
      case 'arrowdown':
        selectSegment(index + 1); break;
      case '-': stepRate(-1); break;
      case '=': case '+': stepRate(1); break;
      case 'l': loopOn = !loopOn; break;
      case 's': saveProgress({ bookmark: true }); break;
      case 'h': startHoldPeek(); break;
      case '1': case '2': case '3': case '4': selectMode(modes[Number(key) - 1]); break;
      case 'enter':
        if (!diff || event.shiftKey) return;
        advanceDictation();
        break;
      default: return;
    }
    event.preventDefault();
  }

  function keyup(event: KeyboardEvent) {
    if (event.key.toLowerCase() === 'h' || event.code === 'KeyH' || event.key === 'Alt') peekHeld = false;
  }

  const segmentNumber = (n: number) => String(n).padStart(2, '0');

  function resultLabel(passed: boolean, errors: number) {
    return passed ? '✓ ' + t('common.correct', uiLocale) : t('common.incorrect', uiLocale) + ' · ' + errors;
  }

  function segmentStatus(n: number): 'passed' | 'error' | 'draft' | 'empty' {
    const saved = progress?.dictationResults?.[n];
    if (drafts[n]?.trim()) return 'draft';
    if (saved) return saved.passed ? 'passed' : 'error';
    return 'empty';
  }
</script>

<svelte:window
  onkeydown={keydown} onkeyup={keyup} onblur={() => peekHeld = false} onresize={growInput}
/>

{#snippet genderBadge(lemma: string, prof: LanguageProfile, locale: UiLocale)}
  {@const gender = detectArticleGender(lemma, prof, locale)}
  {#if gender}
    <span class="font-mono-tab text-[10px] px-1 border border-[var(--rule-soft)] text-[var(--ink-secondary)]" title={gender.label}>{gender.code}</span>
  {/if}
{/snippet}

{#snippet vocabList(line: ListeningSegment)}
  {#each line.vocab ?? [] as word (word.id)}
    {@const collected = hasSource(word.id)}
    {@const morphology = word.morphology?.trim()}
    <section class="word" data-linked={linkedWord === word.id}>
      <div class="flex items-baseline justify-between gap-2">
        <h3>
          <strong class={`${targetFontClass} font-semibold`} lang={targetLang} dir={profile.direction}>{@render readingSurface(word.lemma, showRuby ? word : undefined, targetLang)}</strong>
          {#if isSelfHost}{@render genderBadge(word.lemma, profile, uiLocale)}{/if}
          {#if word.reading && (!isSelfHost || (readingAid && (!showRuby || !hasKanji(word.lemma))))}
            <span class="muted font-zh-ui text-[12px] ml-1">{word.reading}</span>
          {/if}
          <span class="muted text-[12px] ml-1">{word.pos}</span>
        </h3>
        <button class="action collect" disabled={collected}
          onclick={event => { event.stopPropagation(); collect(word); }}>
          {collected ? '✓ ' + label('vocab.saved', '已收录') : '+ ' + label('vocab.add', '收录')}
        </button>
      </div>
      {#if morphology}<p class={`muted ${targetFontClass}`} lang={targetLang} dir={profile.direction}>{morphology}</p>{/if}
      <p lang={nativeLang} dir={nativeDir}>{word.meaning ?? word.meaningZh}</p>
      {#each word.collocations ?? [] as phrase}
        {@const col = getCollocationPair(phrase)}
        <p class="muted"><span class={targetFontClass} lang={targetLang} dir={profile.direction}>{col.target}</span> · <span lang={nativeLang} dir={nativeDir}>{col.native}</span></p>
      {/each}
      {#if isSelfHost}
        <div class="flex flex-wrap gap-1.5 mt-2" role="group" aria-label={t('common.dictionaries', uiLocale)}>
          {#each getDictionaryLinks(word.lemma, targetLang, profile) as link (link.id)}
            <a class="border border-[var(--rule-soft)] px-2 py-1 text-[11px] hover:bg-[var(--bg-inset)] hover:border-[var(--ink-primary)] transition-colors duration-[var(--motion-mechanical)] ease-linear" href={link.href} onclick={event => event.stopPropagation()} target="_blank" rel="noopener noreferrer">↗ {link.label}</a>
          {/each}
        </div>
      {/if}
    </section>
  {:else}
    <p class="font-zh-ui muted text-[12px]">{label('empty.search', '本句暂无重点词')}</p>
  {/each}
{/snippet}

{#snippet grammarList(line: ListeningSegment)}
  {#each line.grammarNotes ?? [] as note}
    <section class="grammar">
      <div class="flex items-baseline justify-between gap-3">
        <h3 class={`${targetFontClass} font-semibold`} lang={targetLang} dir={profile.direction}>{note.title}</h3>
        <a class="text-link" href={`/grammar?select=${encodeURIComponent(note.ruleId)}`}
          onclick={event => event.stopPropagation()}>↗ {label('grammar.rules', '语法库')}</a>
      </div>
      <p lang={nativeLang} dir={nativeDir} class="font-zh-editorial">{note.explanation ?? note.explanationZh}</p>
    </section>
  {/each}
{/snippet}

{#snippet notes(line: ListeningSegment, maskedNow: boolean, visibleNow: boolean)}
  <div inert={maskedNow && !visibleNow}>
    {#if analysisTab === 'notes'}
      <p lang={nativeLang} dir={nativeDir} class="font-zh-editorial translation">{segTranslation(line)}</p>
      {@render grammarList(line)}
    {:else}
      {@render vocabList(line)}
    {/if}
  </div>
{/snippet}

{#snippet dictateAnalysisNotes(line: ListeningSegment, maskedNow: boolean, visibleNow: boolean)}
  <div inert={maskedNow && !visibleNow}>
    <p lang={nativeLang} dir={nativeDir} class="font-zh-editorial translation">{segTranslation(line)}</p>
    {@render grammarList(line)}
    {#if line.vocab?.length}
      <div class="dictate-vocab-block">
        <h3 class="section-kicker font-zh-ui">{label('reading.vocabulary', '重点词汇')}</h3>
        {@render vocabList(line)}
      </div>
    {/if}
  </div>
{/snippet}

{#snippet analysisContent(line: ListeningSegment, peekActiveNow: boolean)}
  {@const isMasked = analysisMasked}
  {@const isVisible = !isMasked || analysisPeekPinned || peekActiveNow}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="analysis" bind:this={analysis} onpointerdown={() => focusedPeekZone = 'analysis'}>
    {#key `${index}-${mode}`}
      {#if isMasked}
        <M1Spoiler showHeader={false} revealed={analysisPeekPinned} peekActive={peekActiveNow}
          onToggle={toggleAnalysisPeek} barWidths={line.grammarNotes?.length || analysisTab === 'vocab'
            ? ['95%', '77%', '88%', '94%', '61%'] : ['94%', '68%']}>
          {#if mode === 'DICTATE' && !mobile}
            {@render dictateAnalysisNotes(line, isMasked, isVisible)}
          {:else}
            {@render notes(line, isMasked, isVisible)}
          {/if}
        </M1Spoiler>
      {:else if mode === 'DICTATE' && !mobile}
        {@render dictateAnalysisNotes(line, false, true)}
      {:else}
        {@render notes(line, false, true)}
      {/if}
    {/key}
  </div>
{/snippet}

{#snippet segmentMatrix(compact = false)}
  {#if lesson}
    <div class="seg-matrix-wrap" class:compact>
      {#snippet cells()}
        {#each lesson.segments as line (line.id)}
          {@const status = segmentStatus(line.index)}
          {@const current = line.index === index}
          <button
            type="button"
            class="matrix-cell"
            data-status={status}
            data-current={current ? 'true' : 'false'}
            aria-current={current ? 'step' : undefined}
            aria-label={isSelfHost ? t('listening.segment', uiLocale, { index: line.index, total }) : `SEG ${segmentNumber(line.index)}`}
            onclick={() => selectSegment(line.index, false)}
          >
            <span>{segmentNumber(line.index)}</span>
          </button>
        {/each}
      {/snippet}
      {#if isSelfHost}
        <div class="seg-matrix font-mono-tab" role="group" aria-label={guidance.matrix}>{@render cells()}</div>
      {:else}
        <div class="seg-matrix font-mono-tab" role="group" aria-label="听写句序矩阵">{@render cells()}</div>
      {/if}
      <div class="matrix-legend font-zh-ui">
        <span><i class="swatch passed"></i>{label('common.correct', '已通过')} <strong class="font-mono-tab">{dictateStats.passed}</strong></span>
        <span><i class="swatch error"></i>{label('common.incorrect', '有错题')} <strong class="font-mono-tab">{dictateStats.errored}</strong></span>
        <span><i class="swatch empty"></i>{label('archive.notStarted', '未完成')} <strong class="font-mono-tab">{dictateStats.remaining}</strong></span>
      </div>
    </div>
  {/if}
{/snippet}

{#snippet readingSurface(text: string, item: Pick<LessonVocabItem, 'lemma' | 'reading'> | undefined, lang: string)}
  {#if !item?.reading}
    {text}
  {:else if /^zh(-|$)/i.test(lang) && text === item.lemma && hasKanji(text)}
    <ruby>{text}<rp>(</rp><rt>{item.reading}</rt><rp>)</rp></ruby>
  {:else}
    <RubyText {text} reading={item.reading} lemma={item.lemma} />
  {/if}
{/snippet}

{#snippet transcriptText(line: ListeningSegment, interactive = false, isActive = false)}
  {#if interactive || (showRuby && line.vocab?.length)}
    {@const terms = showRuby && line.vocab?.length ? new Map(line.vocab.map(item => [item.id, item])) : null}
    {#each segmentTextWithVocab(segText(line), line.vocab ?? [], vocabSegOptions) as chunk}
      {@const id = chunk.vocabId}
      {@const item = id ? terms?.get(id) : undefined}
      {#if id && interactive}
        <button class="term" data-linked={isActive && linkedWord === id}
          onclick={event => { event.stopPropagation(); void linkWord(line, id); }}
        >{@render readingSurface(chunk.text, item, targetLang)}</button>
      {:else}
        {@render readingSurface(chunk.text, item, targetLang)}
      {/if}
    {/each}
  {:else}
    {segText(line)}
  {/if}
{/snippet}

{#snippet listenText(line: ListeningSegment, isActive: boolean)}
  <div inert={blind && !(isActive && (stagePeekPinned || listenStagePeekActive))}>
    <p class={`${targetFontClass} german`} lang={targetLang} dir={profile.direction}>
      {@render transcriptText(line, true, isActive)}
    </p>
    {#if mode === 'LISTEN' && listenMode !== 'target'}
      <p lang={nativeLang} dir={nativeDir} class="font-zh-editorial line-zh">{segTranslation(line)}</p>
    {/if}
  </div>
{/snippet}

{#snippet exerciseCharacters(language: LanguageProfile, locale: UiLocale, insert: (letter: string) => void)}
  {@const lower = language.specialChars.lower}
  {@const upper = language.specialChars.upper}
  {@const name = {
    zh: '特殊字符', en: 'Special characters', ja: '特殊文字', fr: 'Caractères spéciaux',
    es: 'Caracteres especiales', de: 'Sonderzeichen',
  }[locale]}
  {#if lower.length || upper.length}
    <div class="inline-flex flex-wrap max-md:flex-nowrap items-center gap-1 select-none"
      role="group" aria-label={language.nativeName + ' · ' + name}>
      {#each [lower, upper] as letters, i}
        {#if i && lower.length && upper.length}<span class="mx-1 h-4 w-px bg-[var(--rule-soft)]"></span>{/if}
        {#each letters as letter}
          <button type="button" lang={language.code} onmousedown={event => event.preventDefault()}
            class="font-de text-[13px] w-[26px] h-[26px] border bg-[var(--bg-paper)] hover:bg-[var(--ink-primary)] hover:text-[var(--bg-paper)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
            style:border-color={i ? 'var(--rule-soft)' : 'var(--ink-primary)'}
            onclick={() => insert(letter)}>{letter}</button>
        {/each}
      {/each}
    </div>
  {/if}
{/snippet}

{#snippet exerciseProof(result: ProofDiffResult, locale: UiLocale, size: string)}
  {@const labels = correctionLabels(locale)}
  <div class={`proof-diff-line ${size}`} role="region" aria-label={t('listening.answer', locale)}>
    {#each result.ops as op}
      {#if op.type === 'correct'}
        <span class="text-[var(--ink-primary)]">{op.word}</span>{' '}
      {:else if op.type === 'accent'}
        <span class="inline-block max-w-full break-words">
          <span class="proof-token-accent">{op.userWord}</span>{' '}<span class="proof-accent-hint">[{op.expectedWord}]</span>
        </span>{' '}
      {:else if op.type === 'wrong'}
        <span class="inline-block max-w-full break-words">
          <span class="proof-token-wrong">{op.userWord}</span><span class="proof-token-correction">{op.expectedWord}</span>
        </span>{' '}
      {:else if op.type === 'missing'}
        <span class="proof-caret-slot" title={labels.missing + ' · ' + op.expectedWords.join(' ')}>
          <span class="proof-caret-word">{op.expectedWords.join(' ')}</span>
          <svg class="proof-caret-svg" viewBox="0 0 10 7" fill="none" aria-hidden="true">
            <path d="M1 6L5 1.2L9 6" stroke="currentColor" stroke-width="1.35" stroke-linecap="square" />
          </svg>
        </span>{' '}
      {:else}
        <span class="proof-token-wrong" title={labels.extra + ' · ' + op.userWord}>{op.userWord}</span>{' '}
      {/if}
    {/each}
  </div>
{/snippet}

{#snippet dictation()}
  {#if diff}
    {@const size = mobile ? 'text-[16.5px]' : 'text-[20px]'}
    <div lang={targetLang} dir={profile.direction} data-font={profile.fontFamily} class="proof">
      {#if isSelfHost}
        {@render exerciseProof(diff, uiLocale, size)}
      {:else}
        <ProofDiff {diff} fontSizeClass={size} />
      {/if}
    </div>
    <div class="actions">
      <span class="font-zh-ui" role="status">
        {#if diff.passed}
          ✓ {label('common.correct', '校验通过')} · <span class="font-mono-tab">{diff.correctCount}/{diff.totalExpected}</span>
        {:else}
          {label('common.incorrect', '错写')} {diff.wrongCount} · {isSelfHost ? guidance.missing : '漏词'} {diff.missingCount} · {isSelfHost ? guidance.extra : '多词'} {diff.extraCount}
        {/if}
      </span>
      <button class="action" onclick={retryDictation}>{label('common.retry', '重新听写')}</button>
      <button class="action primary" disabled={index === total} onclick={advanceDictation}>
        {label('listening.next', '下一句')} →{#if !mobile} (<span class="font-mono-tab">Enter</span>){/if}
      </button>
    </div>
  {:else}
    {#if mobile}
      <div class="umlauts">{@render umlauts()}</div>
    {/if}
    <textarea
      class={`${targetFontClass} dictate-input`}
      bind:this={input}
      value={$store.auth.checked ? drafts[index] ?? '' : ''}
      readonly={!$store.auth.checked}
      placeholder={isSelfHost ? t('listening.placeholder', uiLocale) : mobile
        ? (targetLang === 'de' ? '盲打德语原句…' : '盲打原句…')
        : (targetLang === 'de'
          ? '按 Ctrl+Enter 重听本句，直接盲打德语（忽略标点 · 严格校验大小写）…'
          : (profile.caseSensitiveDictation
            ? '按 Ctrl+Enter 重听本句，直接盲打原句（忽略标点 · 严格校验大小写）…'
            : '按 Ctrl+Enter 重听本句，直接盲打原句（忽略标点）…'))}
      onfocus={centerInput}
      oninput={event => drafts[index] = event.currentTarget.value}
      aria-label={isSelfHost ? t('listening.dictation', uiLocale) + ' · ' + segmentLabel : `SEG ${segmentNumber(index)} 听写`}
      lang={targetLang} dir={profile.direction} rows="1" wrap="soft" autocomplete="off" autocapitalize="off" spellcheck="false"
    ></textarea>
    <div class="actions dictate-controls">
      {#if !mobile}{@render umlauts()}{/if}
      <button class="action" aria-keyshortcuts="Control+Enter" onclick={() => { replay(); input?.focus(); }}>
        {#if mobile}↻{:else}<span class="font-mono-tab key-hint">Ctrl+Enter</span>{/if} {label('listening.replay', '重听')}
      </button>
      <button class="action primary" aria-keyshortcuts="Enter" onclick={submit}>
        {label('listening.check', '提交校验')}{#if !mobile} <span class="font-mono-tab key-hint text-[11px]">(Enter)</span>{/if}
      </button>
    </div>
  {/if}
{/snippet}

{#snippet umlauts()}
  {@const insert = (char: string) => insertCharAtCursor(input ?? null, char, value => drafts[index] = value)}
  {#if isSelfHost}
    {@render exerciseCharacters(profile, uiLocale, insert)}
  {:else}
    <CharInputBar lang={targetLang} profiles={$store.siteConfig.profiles} onInsert={insert} />
  {/if}
{/snippet}

{#snippet flatSpeedBar()}
  <div class="shadow-speeds font-mono-tab" role="group" aria-label={label('listening.speed', '跟读播放速度')}>
    {#each shadowRates as r}
      <button type="button" aria-pressed={rate === r} onclick={() => setRate(r)}>
        {r === 1 ? '1.0' : r}x
      </button>
    {/each}
  </div>
{/snippet}

{#snippet mobileTransport()}
  <div class="mobile-transport" role="group" aria-label={label('listening.play', '片段播放')}>
    <button disabled={index === 1} aria-label={label('listening.previous', '上一句')} onclick={() => selectSegment(index - 1, true)}>←</button>
    <button disabled={!player} aria-label={label('listening.replay', '重播本句')} onclick={replay}>↻</button>
    <button class="play" disabled={!player} aria-label={isSelfHost ? playbackLabel : playing ? '暂停' : '播放'} onclick={togglePlay}>
      <span class="led-dot" class:playing></span>
      <span>{playing ? '❚❚' : '▶'}</span>
      {pair}
    </button>
    <button disabled={index === total} aria-label={label('listening.next', '下一句')} onclick={() => selectSegment(index + 1, true)}>→</button>
    <button class="mobile-loop" aria-label={label('listening.loop', '单句循环')} aria-pressed={loopOn} onclick={() => loopOn = !loopOn}>
      <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
        <path d="M3 12V9a4 4 0 0 1 4-4h13m-3-3 3 3-3 3M21 12v3a4 4 0 0 1-4 4H4m3 3-3-3 3-3M10.5 10.5l2-1.5v6"/>
      </svg>
    </button>
    <button aria-label={label('listening.speed', '切换播放速度')} onclick={cycleRate}>{rate === 1 ? '1.0' : rate}x</button>
  </div>
{/snippet}

{#snippet readingTools()}
  {#if readingAid}
    <button type="button" class="aid-toggle reading-toggle border border-[var(--rule-soft)] px-2 py-1 text-[11px] hover:bg-[var(--bg-inset)] hover:border-[var(--ink-primary)] transition-colors duration-[var(--motion-mechanical)] ease-linear" aria-pressed={showRuby}
      aria-keyshortcuts="G" aria-label={readingAid.label} title={t('readingAid.toggle', uiLocale)}
      onclick={() => setFuriganaEnabled(!showRuby)}>
      <kbd class="font-mono-tab max-md:hidden">G</kbd> <span>{readingAid.label}</span>
    </button>
  {/if}
{/snippet}

<div class="listening" class:font-zh-ui={!isSelfHost || isCjkUi} class:selfhost={isSelfHost} lang={isSelfHost ? chromeLang : 'zh-CN'} inert={shortcutsOpen}>
  <header>
    {#if mobile}
      {#if !loading && lesson && seg}
        <div class="console font-mono-tab">
          {@render mobileTransport()}
          <div class="audio-progress" style:width={`${fraction * 100}%`}></div>
        </div>
      {/if}
      <div class="breadcrumb font-mono-tab">
        <a class="text-link" lang={chromeLang} class:font-zh-ui={isCjkUi} href={breadcrumb.href}>{breadcrumb.label}</a>
        {#if lesson && seg}
          <span class="episode muted">/ {lesson.id.replace(/^EP-/, 'EP.')}</span>
          {#if isAudioOnly && !unavailable}
            <span class="clip-time" title={audioLabel}>{profile.code.toUpperCase()} · {formatTimecode(seg.startSec)}–{formatTimecode(seg.endSec)}</span>
          {/if}
          {#if readingAid}
            <div class="folio-tools">{@render readingTools()}</div>
          {/if}
        {/if}
        <SyncBadge {uiLocale} labels={chrome.sync} auth={$store.auth} sync={$store.sync} compact={true} onRetry={() => store.retrySync()} />
      </div>
      {#if !loading && lesson && seg}
        <div class="mobile-modes" class:font-mono-tab={!isCjkUi} lang={chromeLang} class:font-zh-ui={isCjkUi} role="group" aria-label={isSelfHost ? section : '训练模式'}>
          {#each isSelfHost ? modes : mobileModes as name}
            <button aria-pressed={mode === name} onclick={() => selectMode(name)}>{chrome.modes[name]}</button>
          {/each}
        </div>
      {/if}
    {:else}
      <!-- Layer 1: 48px Warm-Paper Zeitung Folio Bar with Centered Serif Mode Switcher -->
      <div class="folio-bar">
        <a class="back-link font-de truncate" lang={chromeLang} class:font-ui-serif={isCjkUi} href={breadcrumb.href} title={breadcrumb.label}>{breadcrumb.label}</a>

        {#if !loading && lesson && seg}
          <div class="folio-modes font-de" role="group" lang={chromeLang} class:font-ui-serif={isCjkUi}
            aria-label={isSelfHost ? siteTitle + ' · ' + section : '训练模式'}>
            {#each modes as name, i}
              <button
                type="button"
                aria-pressed={mode === name}
                onclick={() => selectMode(name)}
                title={`${modeLabels[name]} (${i + 1})`}
              >
                {modeLabels[name]}
              </button>
            {/each}
          </div>
        {:else}
          <div class="folio-brand publication-title font-de" lang={isSelfHost ? displayLang : 'en'} dir={displayDir}
            class:font-target-cjk={cjkMasthead} class:font-target-rtl={rtlMasthead}>
            {#if uprightMasthead || !titleParts.italic}{siteTitle}{:else}{titleParts.prefix}&nbsp;<i>{titleParts.italic}</i>{/if}
            {#if isSelfHost} · <span lang={chromeLang} dir="ltr" class:font-ui-serif={isCjkUi}>{section}</span>{/if}
          </div>
        {/if}

        <div class="folio-tools">
          {@render readingTools()}
          <button type="button" class="tool-btn font-zh-ui" aria-label={isSelfHost ? t('common.shortcuts', uiLocale) : undefined}
            title={isSelfHost ? t('common.shortcuts', uiLocale) : undefined} onclick={() => shortcutsOpen = true}>
            <span class="kbd font-mono-tab">?</span> <span class="shortcut-label">{label('common.shortcuts', '快捷键')}</span>
          </button>
          <div class="folio-sync">
            <SyncBadge {uiLocale} labels={chrome.sync} auth={$store.auth} sync={$store.sync} compact={true} onRetry={() => store.retrySync()} />
          </div>
        </div>
      </div>

      <!-- Layer 2: Pure 40px NTS Black Audio Transport Console (mode buttons moved cleanly to Folio above) -->
      {#if !loading && lesson && seg}
        <div class="console font-mono-tab">
          <div class="transport">
            <span class="pair">{pair}</span>
            <button class="play" disabled={!player} onclick={togglePlay} title={isSelfHost ? playbackLabel + ' (Space)' : '播放 / 暂停 (Space)'}>
              <span class="led-dot" class:playing></span>{isSelfHost ? playbackLabel : playing ? 'PAUSE' : 'PLAY'}
            </button>
            <span>{formatTimecode(seg.startSec)}–{formatTimecode(seg.endSec)}</span>
            <button class="loop" aria-pressed={loopOn} onclick={() => loopOn = !loopOn} title={isSelfHost ? t('listening.loop', uiLocale) + ' (L)' : '单句循环 (L)'}>
              ↻ {isSelfHost ? t('listening.loop', uiLocale) : 'LOOP ' + (loopOn ? 'ON' : 'OFF')}
            </button>
            <button class="speed" onclick={cycleRate}
              title={isSelfHost ? t('listening.speed', uiLocale) + ` · ${appliedRate}x` : player && rate !== appliedRate ? `实际播放速度 ${appliedRate}x · 点击切换` : '切换播放速度'}>
              {rate === 1 ? '1.0' : rate}x
            </button>
          </div>
          <span class="console-meta truncate" title={`${lesson.id} · ${formatDotDate(lesson.date, isSelfHost ? uiLocale : undefined)} · ${lesson.sourceName}`}>
            {lesson.id} · {formatDotDate(lesson.date, isSelfHost ? uiLocale : undefined)} · {lesson.sourceName.toUpperCase()}
          </span>
          <div class="audio-progress" style:width={`${fraction * 100}%`}></div>
        </div>
      {/if}
    {/if}
  </header>

  {#if accessPrompt}
    <main><EmptyState {...accessPrompt} /></main>
  {:else if loading}
    <p class="font-mono-tab muted p-6 text-[12px]" role="status">{isSelfHost ? t('common.loading', uiLocale) : 'LOADING…'}</p>
  {:else if !lesson || !seg}
    <EmptyState message={label('empty.listening', '暂无可用的精听课程')} actionLabel={'← ' + chrome.nav.today} actionHref="/" />
  {:else}
    <main aria-label={lesson.title} data-mode={mode}>
      <!-- Persistent left column holding the media player (YouTube or HTML5 audio) so switching modes never destroys playback -->
      <aside aria-label={isSelfHost ? (isAudioOnly ? audioLabel : t('studio.youtube', uiLocale)) : isAudioOnly ? '音频与辅助控制台' : '视频与辅助控制台'}>
        {#if isAudioOnly && media?.audioUrl}
          {#if !unavailable}
            <div class="sr-only" use:mountAudioPlayer={media.audioUrl}></div>
          {/if}
          {#if playbackBlocked && !unavailable}
            <div class="text-[13px] px-4 py-2 bg-[var(--bg-focus)] border-b border-[var(--rule-soft)]" role="status">
              {label('listening.playbackError', '音频未能播放。')}
              <button class="underline underline-offset-4" onclick={togglePlay}>{label('common.retry', '点击重试 · Tap to play')}</button>
            </div>
          {/if}
          <div class="audio-deck" class:mobile-hidden={mobile}>
            {#if unavailable}
              <div class="audio-deck-fallback font-zh-ui">
                <p class="font-mono-tab" role="status">{label('listening.playbackError', 'AUDIO UNAVAILABLE')}</p>
                <div class="flex gap-3">
                  <button onclick={() => unavailable = false}>↻ {label('common.retry', '重试加载')}</button>
                  <a href={media.audioUrl} target="_blank" rel="noopener noreferrer">↗ {label('studio.audio', '音频直链')}</a>
                </div>
              </div>
            {:else}
              <div class="audio-deck-head font-mono-tab">
                <span class="audio-deck-badge">
                  <span class="led-dot" class:playing></span>
                  {audioLabel}
                </span>
                <span class="audio-deck-lang">{profile.code.toUpperCase()} · {formatTimecode(seg.startSec)}–{formatTimecode(seg.endSec)}</span>
              </div>
              <p class={`audio-deck-title ${targetFontClass}`} lang={targetLang} dir={profile.direction}>{lesson.title}</p>
              <div class="audio-deck-foot font-mono-tab">
                <span class="truncate">{lesson.sourceName}</span>
                <span>{lesson.durationSec ? formatTimecode(lesson.durationSec) : pair}</span>
              </div>
            {/if}
          </div>
        {:else}
          <div class="video" id="lesson-video" class:collapsed={mobile && (!mobileVideoExpanded || unavailable)}
            inert={mobile && !mobileVideoExpanded}>
            {#if unavailable && !mobile}
              <div class="fallback font-zh-ui">
                <p class="font-mono-tab" role="status">{label('listening.playbackError', 'VIDEO UNAVAILABLE')}</p>
                <div class="flex gap-3">
                  <button onclick={() => unavailable = false}>↻ {label('common.retry', '重试加载')}</button>
                  <a href={videoUrl} target="_blank" rel="noopener noreferrer">↗ {label('studio.youtube', '在 YouTube 打开')}</a>
                </div>
              </div>
            {:else if !unavailable}
              <div class="w-full h-full" use:mountPlayer={youtubeId}></div>
            {/if}
          </div>
        {/if}

        {#if mobile}
          {#if !isAudioOnly || unavailable}
            <div class="video-strip font-mono-tab">
              {#if isAudioOnly}
                <span role="status">{label('listening.playbackError', 'AUDIO UNAVAILABLE')}</span>
                <button onclick={() => unavailable = false}>↻ {label('common.retry', '重试')}</button>
              {:else if unavailable}
                <span role="status">{label('listening.playbackError', 'VIDEO UNAVAILABLE')}</span>
                <button onclick={() => unavailable = false}>↻ {label('common.retry', '重试')}</button>
                <a href={segmentUrl} target="_blank" rel="noopener noreferrer">↗ YT</a>
              {:else}
                <span>{isSelfHost ? (mobileVideoExpanded ? 'YouTube' : guidance.blind) : mobileVideoExpanded ? 'VIDEO' : 'AUDIO ONLY'} · {formatTimecode(seg.startSec)}–{formatTimecode(seg.endSec)}</span>
                <button class="font-zh-ui" aria-controls="lesson-video" aria-expanded={mobileVideoExpanded}
                  onclick={() => mobileVideoExpanded = !mobileVideoExpanded}>
                  {isSelfHost ? 'YouTube ' + (mobileVideoExpanded ? '▴' : '▾') : mobileVideoExpanded ? '收起画面 ▴' : '展开画面 ▾'}
                </button>
              {/if}
            </div>
          {/if}
          {#if mode === 'SHADOW'}
            {@render flatSpeedBar()}
          {/if}
        {:else}
          {#if mode === 'SHADOW'}
            {@render flatSpeedBar()}
          {/if}
          <div class="micro" role="group" aria-label={isSelfHost ? segmentLabel : '片段操作'}>
            <button onclick={() => selectSegment(index - 1)} disabled={index === 1}>← {label('listening.previous', '上一句')}</button>
            <button onclick={replay} disabled={!player} title={isSelfHost ? t('listening.replay', uiLocale) + ' (R)' : '重播本句 (R)'}>↻ {label('listening.replay', '重播本句')}</button>
            <button onclick={() => selectSegment(index + 1)} disabled={index === total}>{label('listening.next', '下一句')} →</button>
            <button class="star" aria-pressed={bookmarked} title={isSelfHost ? starLabel + ' (S)' : '收藏本句 (S)'} aria-label={isSelfHost ? starLabel : '收藏本句'}
              onclick={() => saveProgress({ bookmark: true })}>{bookmarked ? '★' : '☆'}</button>
            {#if !isAudioOnly && youtubeId}
              <a class="font-mono-tab" href={segmentUrl} target="_blank" rel="noopener noreferrer">↗ YT</a>
            {/if}
          </div>

          {#if mode === 'LISTEN'}
            <div class="analysis-head">
              <h2>{label('listening.analysis', '当前片段解析')} <span class="font-mono-tab">· {isSelfHost ? pair : 'SEG ' + segmentNumber(index)}</span></h2>
              <button class="peek-trigger" data-active={listenAnalysisPeekActive} aria-pressed={analysisPeekPinned}
                disabled={!blind}
                title={isSelfHost ? t('listening.analysis', uiLocale) : '点击面板后按住 H 或点击此处仅偷看左侧解析'}
                onmousedown={event => event.preventDefault()} onclick={toggleAnalysisPeek}>{isSelfHost ? 'H · ' + t(analysisPeekPinned ? 'common.close' : 'listening.analysis', uiLocale) : 'H · PEEK'}</button>
            </div>
            <div class="tabs" role="group" aria-label={label('listening.analysis', '解析内容')}>
              {#each analysisTabs as tab}
                <button aria-pressed={analysisTab === tab}
                  onclick={() => { analysisTab = tab; if (analysis) analysis.scrollTop = 0; }}>{analysisLabels[tab]}</button>
              {/each}
            </div>
            {@render analysisContent(seg, listenAnalysisPeekActive)}

          {:else if mode === 'DICTATE'}
            <div class="tabs dictate-tabs" role="group" aria-label={label('listening.dictation', '听写辅助区')}>
              <button aria-pressed={dictateLeftTab === 'analysis'}
                onclick={() => { dictateLeftTab = 'analysis'; focusedPeekZone = 'analysis'; }}>{label('listening.analysis', '当前解析')}</button>
              <button aria-pressed={dictateLeftTab === 'matrix'}
                onclick={() => dictateLeftTab = 'matrix'}>
                {isSelfHost ? guidance.matrix : '句序矩阵'} <span class="font-mono-tab ml-1">{dictateStats.passed}/{total}</span>
              </button>
              {#if dictateLeftTab === 'analysis'}
                <button class="peek-trigger ml-auto" data-active={dictateAnalysisPeekActive}
                  aria-pressed={analysisPeekPinned} disabled={!!attempt}
                  title={isSelfHost ? 'Alt + H · ' + t('shortcuts.analysis', uiLocale) : '听写提交前按住 Alt + H 或点击偷看解析'}
                  onmousedown={event => event.preventDefault()} onclick={toggleAnalysisPeek}>{isSelfHost ? 'Alt + H · ' + t(analysisPeekPinned ? 'common.close' : 'listening.analysis', uiLocale) : 'H · PEEK'}</button>
              {/if}
            </div>
            {#if dictateLeftTab === 'analysis'}
              {@render analysisContent(seg, dictateAnalysisPeekActive)}
            {:else}
              <div class="left-scroll">
                {@render segmentMatrix()}
              </div>
            {/if}

          {:else if mode === 'SHADOW'}
            <div class="left-panel-head">
              <h2>{label('listening.shadow', '跟读句目')} <span class="font-mono-tab">· {pair}</span></h2>
              <span class="muted text-[11px]">{isSelfHost ? guidance.jump : '点击跳句'}</span>
            </div>
            <ol class="seg-nav-list">
              {#each lesson.segments as line (line.id)}
                {@const active = line.index === index}
                {@const count = shadowCounts[line.index] ?? 0}
                <li>
                  <button type="button" class="list-row-selectable seg-nav-btn" data-selected={active}
                    onclick={() => selectSegment(line.index, true)}>
                    <span class="font-mono-tab seg-nav-num">{segmentNumber(line.index)}</span>
                    <span class={`${targetFontClass} seg-nav-preview`} lang={targetLang} dir={profile.direction}>{segText(line)}</span>
                    {#if count > 0}
                      <span class="font-mono-tab seg-nav-meta">×{count}</span>
                    {/if}
                  </button>
                </li>
              {/each}
            </ol>

          {:else}
            <!-- RETELL left column: clean compact segment list, zero redundant masked analysis -->
            <div class="left-panel-head">
              <h2>{label('listening.retell', '复述句序')} <span class="font-mono-tab">· {retellCheckedCount}/{total}</span></h2>
              <span class="muted text-[11px]">{label('listening.checkedThisSession', '本轮已查看')}</span>
            </div>
            <ol class="seg-nav-list">
              {#each lesson.segments as line (line.id)}
                {@const active = line.index === index}
                {@const checked = Object.hasOwn(originals, line.index)}
                <li>
                  <button type="button" class="list-row-selectable seg-nav-btn" data-selected={active}
                    onclick={() => selectSegment(line.index)}>
                    <span class="font-mono-tab seg-nav-num">{segmentNumber(line.index)}</span>
                    <span lang={nativeLang} dir={nativeDir} class="font-zh-editorial seg-nav-preview">{segTranslation(line)}</span>
                    <span class="font-mono-tab seg-nav-meta">{checked ? '✓' : '·'}</span>
                  </button>
                </li>
              {/each}
            </ol>
          {/if}
        {/if}
      </aside>

      <!-- Right stage (or full body on mobile): 4 distinct, purpose-built training modules -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <section class="stream" aria-label={label('listening.title', '训练主舞台')} onpointerdown={() => focusedPeekZone = 'stage'}>
        <div class="toolbar">
          {#if mode === 'LISTEN'}
            <div class="submodes" role="group" aria-label={label('listening.transcript', '文稿显示')}>
              {#each listenModes as name}
                <button aria-pressed={listenMode === name} onclick={() => {
                  resetPeek();
                  focusedPeekZone = 'stage';
                  listenMode = name;
                  void showCurrent();
                }}>{listenModeLabel(name)}</button>
              {/each}
            </div>
          {:else if isSelfHost}
            {#if mode === 'RETELL'}
              <span>{guidance.recall}</span>
              {#if !mobile}<span class="muted">H · {t('listening.peek', uiLocale)}</span>{/if}
            {:else}
              <span>{modeLabels[mode]} · {loopOn ? t('listening.loop', uiLocale) : guidance.pause}</span>
              {#if mode === 'DICTATE' && supportsDiacriticHints}
                <button type="button" class="aid-toggle shrink-0 border border-[var(--rule-soft)] px-2 py-1 text-[11px] hover:border-[var(--ink-primary)]"
                  aria-pressed={diacriticHintOn} onclick={() => diacriticHintOn = !diacriticHintOn}>
                  {t(diacriticHintOn ? 'dictation.diacriticTolerant' : 'dictation.diacriticStrict', uiLocale)}
                </button>
              {/if}
              {#if mode === 'DICTATE' && !mobile}
                <span class="muted">{guidance.punctuation}{profile.caseSensitiveDictation ? ' · ' + guidance.case : ''}</span>
              {:else if !mobile}
                <span class="muted">Space · {t('listening.replay', uiLocale)} · ←/→ {guidance.jump}</span>
              {/if}
            {/if}
          {:else if mobile}
            {#if mode === 'DICTATE'}
              <span>听写 · {loopOn ? '单句循环' : '循环已关闭'}</span>
            {:else if mode === 'SHADOW'}
              <span>跟读 · {loopOn ? '单句循环' : '播完自动暂停'}</span>
            {:else}
              <span>复述 · 主动回忆</span>
            {/if}
          {:else if mode === 'DICTATE'}
            <span>听写校对舞台 · {loopOn ? '自动单句循环' : '单句循环已关闭'}</span>
            <span class="muted">{profile.caseSensitiveDictation ? '忽略标点 · 严格大小写' : '忽略标点'}</span>
          {:else if mode === 'SHADOW'}
            <span>口型跟读提词台 · {loopOn ? '单句循环' : '播完自动暂停'}</span>
            <span class="font-zh-ui muted"><span class="font-mono-tab">Space</span> 重播 · ←/→ 切句</span>
          {:else}
            <span>复述主动回忆卡 · 骨架词输出</span>
            <span class="muted">按住 <span class="font-mono-tab">H</span> 偷看 · 点击展开自检</span>
          {/if}

          {#if mobile && (mode === 'DICTATE' || mode === 'RETELL')}
            <button type="button" class="mobile-jump-btn font-mono-tab" aria-expanded={mobileMatrixOpen}
              onclick={() => mobileMatrixOpen = !mobileMatrixOpen}>
              {pair.replace('/', '/')} {mobileMatrixOpen ? '▴' : '▾'}
            </button>
          {:else if !mobile}
            <span class="font-mono-tab muted text-[11px]">{lesson.topic.toUpperCase()}</span>
          {/if}
        </div>

        {#if mobile && mobileMatrixOpen && (mode === 'DICTATE' || mode === 'RETELL')}
          <div class="mobile-jump-drawer">
            {#if mode === 'DICTATE'}
              {@render segmentMatrix(true)}
            {:else}
              <div class="seg-matrix font-mono-tab" role="group" aria-label={label('listening.retell', '复述句序跳转')}>
                {#each lesson.segments as line (line.id)}
                  {@const checked = Object.hasOwn(originals, line.index)}
                  {@const current = line.index === index}
                  <button type="button" class="matrix-cell"
                    data-status={checked ? 'passed' : 'empty'}
                    data-current={current ? 'true' : 'false'}
                    onclick={() => selectSegment(line.index)}>
                    <span>{segmentNumber(line.index)}</span>
                  </button>
                {/each}
              </div>
            {/if}
          </div>
        {/if}

        <!-- ==================== MODULE 1: LISTEN (Full Transcript Stream) ==================== -->
        {#if mode === 'LISTEN'}
          <ol class="transcript" bind:this={transcript}>
            {#each lesson.segments as line (line.id)}
              {@const active = line.index === index}
              <li class="list-row-selectable" data-selected={active}
                class:past={!active && line.index < index}
                aria-current={active ? 'step' : undefined}>
                <button class="gutter font-mono-tab" onclick={() => selectSegment(line.index, mobile)}>
                  <span>{isSelfHost ? '#' : 'SEG '}{segmentNumber(line.index)}</span>
                  <span>{formatTimecode(line.startSec)}</span>
                </button>
                {#if active && (mobile || blind)}
                  <div class="segment-tools">
                    {#if blind}
                      <button type="button" class="peek-trigger"
                        data-active={listenStagePeekActive}
                        aria-pressed={stagePeekPinned}
                        onclick={event => { event.stopPropagation(); toggleStagePeek(); }}>
                        {#if isSelfHost}{mobile ? '' : 'H · '}{t(stagePeekPinned ? 'common.close' : 'listening.transcript', uiLocale)}{:else if mobile}{stagePeekPinned ? 'HIDE' : 'PEEK'}{:else}H · PEEK{/if}
                      </button>
                    {/if}
                    {#if mobile}
                      <button class="star" aria-pressed={bookmarked} aria-label={isSelfHost ? starLabel : '收藏本句'}
                        onclick={() => saveProgress({ bookmark: true })}>{bookmarked ? '★' : '☆'}</button>
                    {/if}
                  </div>
                {/if}
                <div class="line">
                  {#if blind}
                    <M1Spoiler showHeader={false}
                      revealed={active && stagePeekPinned}
                      peekActive={active && listenStagePeekActive}
                      barWidths={['92%', '75%', '53%']}
                      onToggle={() => { if (active) toggleStagePeek(); else selectSegment(line.index, mobile); }}>
                      {@render listenText(line, active)}
                    </M1Spoiler>
                  {:else}
                    {@render listenText(line, active)}
                  {/if}

                  {#if mobile && active}
                    {#if listenMode === 'target'}
                      <div class="inline-translation">
                        <div class="inline-spoiler-head">
                          <span class="text-[11px] muted">{label('reading.translation', '中文译文')}</span>
                          <button type="button" class="peek-trigger" aria-pressed={stagePeekPinned}
                            onclick={toggleStagePeek}>{isSelfHost ? t(stagePeekPinned ? 'reading.hideTranslation' : 'reading.showTranslation', uiLocale) : stagePeekPinned ? 'HIDE' : 'PEEK'}</button>
                        </div>
                        <M1Spoiler showHeader={false} revealed={stagePeekPinned} peekActive={false}
                          onToggle={toggleStagePeek} barWidths={['94%', '68%']}>
                          <p lang={nativeLang} dir={nativeDir} class="font-zh-editorial translation" inert={!stagePeekPinned}>{segTranslation(line)}</p>
                        </M1Spoiler>
                      </div>
                    {/if}
                    <div class="segment-actions">
                      <button aria-haspopup="dialog" onclick={() => openAnalysis(line)}>
                        {label('listening.analysis', '语法与重点词汇')} ({(line.grammarNotes?.length ?? 0) + (line.vocab?.length ?? 0)}) ▴
                      </button>
                      {#if !isAudioOnly && youtubeId}
                        <a class="font-mono-tab" href={segmentUrl} target="_blank" rel="noopener noreferrer">↗ YT</a>
                      {/if}
                    </div>
                  {/if}
                </div>
              </li>
            {/each}
          </ol>

        <!-- ==================== MODULE 2: DICTATE (Single-Sentence Proofreading Stage) ==================== -->
        {:else if mode === 'DICTATE'}
          {@const saved = progress?.dictationResults?.[index]}
          <div class="focus-stage dictate-stage" bind:this={stageScroll}>
            <div class="stage-inner">
              <!-- Top context band: previous sentence for continuity -->
              {#if prevSeg}
                <button type="button" class="context-band prev" onclick={() => selectSegment(prevSeg.index)}>
                  <span class="font-mono-tab context-tag">{label('common.previous', 'PREV · SEG')} {segmentNumber(prevSeg.index)}</span>
                  <span class={`${targetFontClass} context-text`} lang={targetLang} dir={profile.direction}>{segText(prevSeg)}</span>
                </button>
              {:else}
                <div class="context-band start font-mono-tab">{isSelfHost ? segmentLabel : 'START · SEG 01'}</div>
              {/if}

              <!-- Central focused dictation surface -->
              <article class="stage-surface dictate-surface">
                <div class="surface-head">
                  <div class="surface-id font-mono-tab">
                    <strong>{isSelfHost ? '#' : 'SEG '}{segmentNumber(index)}</strong>
                    <span class="muted">{formatTimecode(seg.startSec)}–{formatTimecode(seg.endSec)}</span>
                  </div>
                  <div class="surface-meta">
                    <span class="status-tag font-zh-ui">
                      {#if isSelfHost && diff?.passed && diff.accentCount > 0}
                        ✓ {t('dictation.accentNote', uiLocale, { count: diff.accentCount })}
                      {:else if diff}
                        {isSelfHost ? resultLabel(diff.passed, diff.wrongCount + diff.missingCount + diff.extraCount) : diff.passed ? '✓ 已通过' : `${diff.wrongCount + diff.missingCount + diff.extraCount} 处待校对`}
                      {:else if drafts[index]?.trim()}
                        {label('archive.inProgress', '听写中')}
                      {:else if saved}
                        {isSelfHost ? resultLabel(saved.passed, saved.errorCount) : saved.passed ? '✓ 已通过' : `${saved.errorCount} 处错误`}
                      {:else}
                        {label('archive.notStarted', '待听写')}
                      {/if}
                    </span>
                    {#if mobile}
                      <button class="star" aria-pressed={bookmarked} aria-label={isSelfHost ? starLabel : '收藏本句'}
                        onclick={() => saveProgress({ bookmark: true })}>{bookmarked ? '★' : '☆'}</button>
                    {/if}
                  </div>
                </div>

                {@render dictation()}

                {#if mobile}
                  <div class="inline-translation">
                    <div class="inline-spoiler-head">
                      <span class="text-[11px] muted">{label('reading.translation', '中文译文')}</span>
                      {#if !attempt}
                        <button type="button" class="peek-trigger" aria-pressed={stagePeekPinned}
                          onclick={toggleStagePeek}>{isSelfHost ? t(stagePeekPinned ? 'reading.hideTranslation' : 'reading.showTranslation', uiLocale) : stagePeekPinned ? 'HIDE' : 'PEEK'}</button>
                      {/if}
                    </div>
                    {#if attempt}
                      <p lang={nativeLang} dir={nativeDir} class="font-zh-editorial translation">{segTranslation(seg)}</p>
                    {:else}
                      <M1Spoiler showHeader={false} revealed={stagePeekPinned} peekActive={false}
                        onToggle={toggleStagePeek} barWidths={['94%', '68%']}>
                        <p lang={nativeLang} dir={nativeDir} class="font-zh-editorial translation" inert={!stagePeekPinned}>{segTranslation(seg)}</p>
                      </M1Spoiler>
                    {/if}
                  </div>
                  <div class="segment-actions">
                    <button aria-haspopup="dialog" onclick={() => openAnalysis(seg)}>
                      {label('listening.analysis', '语法与重点词汇')} ({(seg.grammarNotes?.length ?? 0) + (seg.vocab?.length ?? 0)}) ▴
                    </button>
                    {#if !isAudioOnly && youtubeId}
                      <a class="font-mono-tab" href={segmentUrl} target="_blank" rel="noopener noreferrer">↗ YT</a>
                    {/if}
                  </div>
                {/if}
              </article>

              <!-- Bottom zero-spoiler next-up cue -->
              {#if nextSeg}
                <button type="button" class="context-band next font-mono-tab" onclick={() => selectSegment(nextSeg.index)}>
                  <span>{label('common.next', 'NEXT · SEG')} {segmentNumber(nextSeg.index)} · {formatTimecode(nextSeg.startSec)}–{formatTimecode(nextSeg.endSec)}</span>
                  <span class="font-zh-ui">{label('listening.next', '切至下一句')} →</span>
                </button>
              {:else}
                <div class="context-band next end font-mono-tab">
                  <span>{label('common.done', 'END')} · {pair}</span>
                </div>
              {/if}
            </div>
          </div>

        <!-- ==================== MODULE 3: SHADOW (Teleprompter Stage, Unmasked Grey ZH) ==================== -->
        {:else if mode === 'SHADOW'}
          <div class="focus-stage shadow-stage" bind:this={stageScroll}>
            <div class="stage-inner teleprompter-wrap">
              {#if prevSeg}
                <button type="button" class="teleprompter-neighbor" onclick={() => selectSegment(prevSeg.index, true)}>
                  <span class="font-mono-tab neighbor-num">{segmentNumber(prevSeg.index)}</span>
                  <span class={targetFontClass} lang={targetLang} dir={profile.direction}>{segText(prevSeg)}</span>
                </button>
              {/if}

              <article class="stage-surface teleprompter-surface">
                <div class="surface-head">
                  <div class="surface-id font-mono-tab">
                    <strong>{isSelfHost ? '#' : 'SEG '}{segmentNumber(index)}</strong>
                    <span class="muted">{formatTimecode(seg.startSec)}–{formatTimecode(seg.endSec)}</span>
                  </div>
                  <div class="surface-meta">
                    <span class="font-mono-tab shadow-counter" title={label('listening.shadow', '本句已完成跟读次数')}>
                      ×{shadowCounts[index] ?? 0}
                    </span>
                    {#if mobile}
                      <button class="star" aria-pressed={bookmarked} aria-label={isSelfHost ? starLabel : '收藏本句'}
                        onclick={() => saveProgress({ bookmark: true })}>{bookmarked ? '★' : '☆'}</button>
                    {/if}
                  </div>
                </div>

                <p class={`${targetFontClass} teleprompter-de`} lang={targetLang} dir={profile.direction}>{@render transcriptText(seg)}</p>
                <!-- Unmasked muted grey translation directly underneath per user preference -->
                {#if isSelfHost}
                  <p lang={nativeLang} dir={nativeDir} class="font-zh-editorial teleprompter-zh">{segTranslation(seg)}</p>
                {:else}
                  <p lang={nativeLang} dir={nativeDir} class="font-zh-editorial teleprompter-zh">{seg.translationZh}</p>
                {/if}

                <div class="teleprompter-footer">
                  <span class="rhythm-note font-zh-ui" role="status">
                    {#if isSelfHost}
                      {#if playing}
                        {t('listening.shadow', uiLocale)} · {loopOn ? t('listening.loop', uiLocale) : guidance.pause}
                      {:else}
                        {mobile ? '▶' : 'Space'} · {t(fraction === 1 ? 'listening.replay' : 'listening.play', uiLocale)} · → {t('listening.next', uiLocale)}
                      {/if}
                    {:else if fraction === 1 && !playing}
                      播完已暂停 · {#if mobile}点 ↻ 重播或 → 下一句{:else}<span class="font-mono-tab">Space</span> 重播 · <span class="font-mono-tab">→</span> 下一句{/if}
                    {:else if playing}
                      {loopOn ? '单句循环跟读中…' : '跟读播放中 · 播完自动暂停'}
                    {:else}
                      {#if mobile}轻点顶部 ▶ 或下方重播开始跟读{:else}按 <span class="font-mono-tab">Space</span> 开始跟读 · <span class="font-mono-tab">← / →</span> 切句{/if}
                    {/if}
                  </span>
                  <div class="stage-btns">
                    <button type="button" class="action" disabled={!player} onclick={replay}>↻ {label('listening.replay', '重播本句')}</button>
                    <button type="button" class="action primary" disabled={index === total}
                      onclick={() => selectSegment(index + 1, true)}>{label('listening.next', '下一句')} →</button>
                  </div>
                </div>

                {#if mobile}
                  <div class="segment-actions">
                    <button aria-haspopup="dialog" onclick={() => openAnalysis(seg)}>
                      {label('listening.analysis', '语法与重点词汇')} ({(seg.grammarNotes?.length ?? 0) + (seg.vocab?.length ?? 0)}) ▴
                    </button>
                    {#if !isAudioOnly && youtubeId}
                      <a class="font-mono-tab" href={segmentUrl} target="_blank" rel="noopener noreferrer">↗ YT</a>
                    {/if}
                  </div>
                {/if}
              </article>

              {#if nextSeg}
                <button type="button" class="teleprompter-neighbor" onclick={() => selectSegment(nextSeg.index, true)}>
                  <span class="font-mono-tab neighbor-num">{segmentNumber(nextSeg.index)}</span>
                  <span class={targetFontClass} lang={targetLang} dir={profile.direction}>{segText(nextSeg)}</span>
                </button>
              {/if}
            </div>
          </div>

        <!-- ==================== MODULE 4: RETELL (Single-Sentence Active Recall Card) ==================== -->
        {:else}
          {@const revealedOriginal = !!originals[index]}
          <div class="focus-stage retell-stage" bind:this={stageScroll}>
            <div class="stage-inner">
              <article class="stage-surface recall-surface">
                <div class="surface-head">
                  <div class="surface-id font-mono-tab">
                    <strong>{isSelfHost ? '#' : 'SEG '}{segmentNumber(index)}</strong>
                    <span class="muted">{formatTimecode(seg.startSec)}–{formatTimecode(seg.endSec)}</span>
                  </div>
                  <div class="surface-meta">
                    <span class="status-tag font-zh-ui">{isSelfHost ? t(revealedOriginal ? 'listening.solution' : 'listening.retell', uiLocale) : revealedOriginal ? '已展开自检' : '口头复述中'}</span>
                    {#if mobile}
                      <button class="star" aria-pressed={bookmarked} aria-label={isSelfHost ? starLabel : '收藏本句'}
                        onclick={() => saveProgress({ bookmark: true })}>{bookmarked ? '★' : '☆'}</button>
                    {/if}
                  </div>
                </div>

                <!-- Prompt: large meaning + target skeleton keywords (no hide switch) -->
                <div class="recall-prompt">
                  <p lang={nativeLang} dir={nativeDir} class="font-zh-editorial recall-zh">{segTranslation(seg)}</p>
                  {#if seg.skeletonWords?.length}
                    {#if !isSelfHost && targetLang === 'de'}
                      <div class="skeleton font-de" lang="de" aria-label="德语骨架词">
                        {#each seg.skeletonWords as word}
                          <span>{word}</span>
                        {/each}
                      </div>
                    {:else}
                      <div class={`skeleton ${targetFontClass}`} lang={targetLang} dir={profile.direction} aria-label={isSelfHost ? t('reading.vocabulary', uiLocale) : `${profile.nativeName}骨架词`}>
                        {#each seg.skeletonWords as word}
                          <span>{word}</span>
                        {/each}
                      </div>
                    {/if}
                  {/if}
                </div>

                <!-- Self-check target original under M1 shutter -->
                <div class="recall-answer">
                  <div class="recall-answer-head">
                    <span class="font-zh-ui text-[11px] uppercase tracking-[0.06em] muted">{isSelfHost ? t('listening.solution', uiLocale) : targetLang === 'de' ? '德语原文自检' : '原文自检'}</span>
                    <button type="button" class="peek-trigger"
                      data-active={retellPeekActive}
                      aria-pressed={revealedOriginal}
                      onmousedown={event => event.preventDefault()}
                      onclick={() => toggleOriginal(seg)}>
                      {#if isSelfHost}{mobile ? '' : 'H · '}{t(revealedOriginal ? 'common.close' : 'listening.transcript', uiLocale)}{:else if mobile}{revealedOriginal ? 'HIDE' : 'PEEK'}{:else}H · PEEK{/if}
                    </button>
                  </div>
                  {#key index}
                    <M1Spoiler showHeader={false}
                      revealed={revealedOriginal}
                      peekActive={retellPeekActive}
                      barWidths={['95%', '84%', '62%']}
                      onToggle={() => toggleOriginal(seg)}>
                      <p class={`${targetFontClass} recall-de`} lang={targetLang} dir={profile.direction} inert={!revealedOriginal && !retellPeekActive}>
                        {@render transcriptText(seg)}
                      </p>
                    </M1Spoiler>
                  {/key}
                </div>

                <div class="recall-controls">
                  <button type="button" class="action" class:primary={!revealedOriginal}
                    aria-expanded={revealedOriginal}
                    onclick={() => toggleOriginal(seg)}>
                    {isSelfHost ? t(revealedOriginal ? 'common.close' : 'listening.showAnswer', uiLocale) : revealedOriginal ? '收起原文' : '展开原文自检'}
                  </button>
                  <div class="stage-btns">
                    <button type="button" class="action" disabled={index === 1}
                      onclick={() => selectSegment(index - 1)}>← {label('listening.previous', '上一句')}</button>
                    <button type="button" class="action" disabled={!player}
                      onclick={replay}>↻ {label('listening.replay', '听原音核对')}</button>
                    <button type="button" class="action primary" disabled={index === total}
                      onclick={() => selectSegment(index + 1)}>{label('listening.next', '下一句')} →</button>
                  </div>
                </div>

                <!-- Unified self-check loop: reveal vocab & grammar notes inline once original is opened -->
                {#if revealedOriginal && ((seg.vocab?.length ?? 0) > 0 || (seg.grammarNotes?.length ?? 0) > 0)}
                  <div class="recall-reference">
                    {#if seg.vocab?.length}
                      <div class="recall-ref-section">
                        <h3 class="section-kicker font-zh-ui">{label('reading.vocabulary', '本句重点词汇')}</h3>
                        {@render vocabList(seg)}
                      </div>
                    {/if}
                    {#if seg.grammarNotes?.length}
                      <div class="recall-ref-section">
                        <h3 class="section-kicker font-zh-ui">{label('reading.grammar', '本句语法注')}</h3>
                        {@render grammarList(seg)}
                      </div>
                    {/if}
                  </div>
                {/if}

                {#if mobile}
                  <div class="segment-actions">
                    <span class="muted text-[11px] font-mono-tab">{isSelfHost ? '#' : 'SEG '}{segmentNumber(index)} / {segmentNumber(total)}</span>
                    {#if !isAudioOnly && youtubeId}
                      <a class="font-mono-tab" href={segmentUrl} target="_blank" rel="noopener noreferrer">↗ YT</a>
                    {/if}
                  </div>
                {/if}
              </article>
            </div>
          </div>
        {/if}
      </section>
    </main>

    {#if mobile && drawerOpen}
      <dialog class="sheet" aria-label={label('listening.analysis', '当前片段解析')} use:showDrawer onclose={() => drawerOpen = false}>
        <div class="tabs" role="group" aria-label={label('listening.analysis', '解析内容')}>
          {#each [...analysisTabs].reverse() as tab}
            <button aria-pressed={analysisTab === tab}
              onclick={() => { analysisTab = tab; if (analysis) analysis.scrollTop = 0; }}>{analysisLabels[tab]}</button>
          {/each}
          {#if analysisMasked}
            <button class="peek-trigger" aria-pressed={analysisPeekPinned} onclick={toggleAnalysisPeek}>
              {isSelfHost ? t(analysisPeekPinned ? 'common.close' : 'listening.analysis', uiLocale) : analysisPeekPinned ? 'HIDE' : 'PEEK'}
            </button>
          {/if}
          <button class="close" aria-label={label('common.close', '关闭解析')} onclick={() => drawerOpen = false}>×</button>
        </div>
        {@render analysisContent(seg, false)}
      </dialog>
    {/if}
  {/if}
</div>

<ShortcutModal {uiLocale} open={shortcutsOpen} auth={$store.auth} onClose={() => shortcutsOpen = false} />

<style>
  .listening {
    --rule: 1px solid var(--ink-primary);
    --fine: 1px solid var(--rule-soft);
    --inset: 20px;
    height: 100vh;
    overflow: hidden;
  }
  .muted, .status, .past { color: var(--ink-secondary); }
  button, a {
    transition: background-color var(--motion-mechanical) linear, color var(--motion-mechanical) linear;
  }
  button:focus-visible, a:focus-visible { outline: 1px solid currentColor; outline-offset: -2px; }
  .text-link { white-space: nowrap; }
  .text-link:hover { text-decoration: underline; text-underline-offset: 3px; }

  .console, .transport, .breadcrumb, .micro, .analysis-head, .left-panel-head, .tabs, .toolbar, .submodes {
    display: flex;
    align-items: center;
    font-size: var(--text-mono-nav);
    white-space: nowrap;
  }
  /* Desktop 48px Zeitung Folio Bar */
  .folio-bar {
    height: var(--topbar-h);
    padding-inline: var(--inset);
    background: var(--bg-paper);
    border-bottom: var(--rule);
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    gap: 12px;
    white-space: nowrap;
  }
  .back-link {
    justify-self: start;
    max-width: 100%;
    font-size: 14.5px;
    font-weight: 500;
    color: var(--ink-primary);
  }
  .back-link:hover { text-decoration: underline; text-underline-offset: 4px; }
  .folio-modes {
    justify-self: center;
    display: flex;
    align-items: center;
    gap: 30px;
    font-size: 15px;
  }
  .folio-modes button {
    padding-block: 4px;
    color: var(--ink-secondary);
    line-height: 1;
  }
  .folio-modes button:hover {
    color: var(--ink-primary);
    text-decoration: underline;
    text-underline-offset: 5px;
    text-decoration-thickness: 1px;
  }
  .folio-modes button[aria-pressed="true"] {
    color: var(--ink-primary);
    font-weight: 700;
    text-decoration: underline;
    text-underline-offset: 5px;
    text-decoration-thickness: 2px;
  }
  .folio-brand {
    justify-self: center;
    font-size: 19px;
    font-weight: 700;
    letter-spacing: -0.03em;
  }
  .folio-brand i { font-weight: 400; font-style: italic; }
  .folio-tools {
    justify-self: end;
    height: 100%;
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .tool-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 8px;
    font-size: 12px;
    color: var(--ink-primary);
  }
  .aid-toggle[aria-pressed="true"] { background: var(--ink-primary); color: var(--bg-paper); }
  .selfhost .transport .play, .selfhost .transport .loop { width: auto; padding-inline: 6px; }
  .selfhost :is(.toolbar, .tabs, .micro, .analysis-head, .left-panel-head) { overflow-x: auto; }
  .selfhost .micro > * { padding-inline: 4px; white-space: normal; line-height: 1.1; }
  .selfhost .micro :is(.star, a) { min-width: 32px; }
  .selfhost .toolbar .muted { overflow: hidden; text-overflow: ellipsis; }
  @media (width < 1260px) {
    .selfhost .shortcut-label { display: none; }
    .selfhost .folio-modes { gap: 16px; }
    .selfhost .folio-tools { gap: 6px; }
    .selfhost .reading-toggle { min-width: 32px; }
  }
  .tool-btn .kbd { font-size: 11px; color: var(--ink-secondary); }
  .tool-btn:hover { background: var(--bg-inset); }
  .folio-sync {
    display: flex;
    align-items: center;
    height: 100%;
    padding-left: 10px;
    border-left: var(--fine);
  }
  .folio-sync :global(> *) { padding-right: 0; }

  /* Pure 40px NTS Black Audio Transport Deck directly flush with video below */
  .console {
    height: 40px;
    justify-content: space-between;
    position: relative;
    color: var(--bg-paper);
    background: var(--nts-bg);
    font-weight: 500;
    letter-spacing: 0.04em;
  }
  .console { --sync-idle: var(--bg-paper); }
  .transport { gap: clamp(14px, 1.8vw, 30px); padding-inline: var(--inset); }
  .console-meta {
    padding-right: var(--inset);
    font-size: 11px;
    color: var(--sync-idle);
    letter-spacing: 0.05em;
    max-width: 38%;
  }
  .pair {
    background: var(--bg-paper);
    color: var(--ink-primary);
    font-size: 12px;
    font-weight: 600;
    padding: 2px 9px;
  }
  .play { display: flex; align-items: center; gap: 8px; width: 56px; height: 32px; }
  .play .led-dot { width: 6px; height: 6px; background: var(--sync-idle); }
  .play .playing { background: var(--signal-red); }
  .loop { border: 1px solid var(--bg-paper); height: 24px; width: 96px; font-size: 11px; }
  .speed { width: 48px; padding-block: 4px; }
  .play:not(:disabled):hover, .speed:hover { text-decoration: underline; text-underline-offset: 4px; }
  .loop:hover { background: var(--signal-red); }
  .console button[aria-pressed="true"] {
    color: var(--nts-bg);
    background: var(--bg-paper);
    font-weight: 600;
  }
  .audio-progress {
    position: absolute;
    left: 0;
    bottom: 0;
    height: 2px;
    background: var(--signal-red);
    pointer-events: none;
  }
  .breadcrumb, .micro, .toolbar { background: var(--bg-inset); border-bottom: var(--rule); }
  .breadcrumb { height: var(--subbar-h); padding-left: var(--inset); font-size: var(--text-mono-meta); }
  .breadcrumb > a { margin-right: 12px; font-weight: 600; max-width: 48%; overflow: hidden; text-overflow: ellipsis; }

  /* Unified 38% / 62% desktop split across all 4 modes so the vertical rule never jumps */
  main {
    height: calc(100vh - var(--topbar-h) - 40px);
    display: grid;
    grid-template-columns: 38% 62%;
  }

  aside, .stream { display: flex; flex-direction: column; overflow: hidden; min-width: 0; }
  aside { border-right: var(--rule); }
  .video {
    flex: none;
    width: 100%;
    aspect-ratio: 16 / 9;
    border-bottom: var(--rule);
    color: var(--bg-paper);
    background: var(--nts-bg);
    overflow: hidden;
  }
  /* Zeitung typographic audio deck box for audio/podcast-only lessons */
  .audio-deck {
    flex: none;
    width: 100%;
    padding: 18px var(--inset);
    border-bottom: var(--rule);
    background: var(--bg-focus);
    color: var(--ink-primary);
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .audio-deck.mobile-hidden {
    display: none;
  }
  .audio-deck-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    font-size: 11px;
    letter-spacing: 0.08em;
  }
  .audio-deck-badge {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-weight: 600;
  }
  .audio-deck-badge .led-dot {
    width: 6px;
    height: 6px;
    background: var(--sync-idle);
  }
  .audio-deck-badge .led-dot.playing {
    background: var(--signal-red);
  }
  .audio-deck-title {
    font-size: 19px;
    line-height: 1.32;
    font-weight: 600;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .audio-deck-title.font-target-cjk { word-break: auto-phrase; }
  .audio-deck-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    font-size: 11px;
  }
  .audio-deck-fallback {
    min-height: 108px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 14px;
    font-size: 12px;
  }
  .audio-deck-fallback p { letter-spacing: 0.1em; }
  .audio-deck-fallback button, .audio-deck-fallback a { border: var(--rule); padding: 5px 10px; }
  .audio-deck-fallback button:hover, .audio-deck-fallback a:hover { background: var(--ink-primary); color: var(--bg-focus); }
  .fallback {
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 16px;
    font-size: 12px;
  }
  .fallback p { letter-spacing: 0.1em; }
  .fallback button, .fallback a { border: 1px solid var(--bg-paper); padding: 5px 10px; }
  .fallback button:hover, .fallback a:hover { background: var(--bg-paper); color: var(--nts-bg); }

  /* SHADOW flat direct-select speed strip */
  .shadow-speeds {
    flex: none;
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    height: 34px;
    background: var(--bg-paper);
    border-bottom: var(--rule);
    font-size: 12px;
  }
  .shadow-speeds button + button { border-left: var(--rule); }
  .shadow-speeds button:hover:not([aria-pressed="true"]) { background: var(--bg-focus); }
  .shadow-speeds button[aria-pressed="true"] {
    background: var(--ink-primary);
    color: var(--bg-paper);
    font-weight: 600;
  }

  .micro, .toolbar { flex: none; height: var(--toolbar-h); }
  .micro > * {
    display: grid;
    place-items: center;
    height: 100%;
    flex: 1;
  }
  .micro > * + * { border-left: var(--rule); }
  .micro button:nth-child(2) { flex: 1.3; }
  .micro .star { color: var(--ink-primary); flex: 0.55; font-size: 18px; }
  .micro a { flex: 0.7; }
  .micro button:disabled { color: var(--sync-idle); }
  .micro button:enabled:hover, .micro a:hover { background: var(--bg-focus); }

  .analysis-head, .left-panel-head {
    flex: none;
    justify-content: space-between;
    padding: 14px var(--inset) 10px;
  }
  .left-panel-head { border-bottom: var(--fine); }
  .analysis-head h2, .left-panel-head h2 { font-size: 13px; font-weight: 600; }
  .analysis-head h2 span, .left-panel-head h2 span { font-size: 12px; }
  .tabs { flex: none; border-bottom: var(--rule); padding-inline: var(--inset); gap: 0; }
  .dictate-tabs { padding-top: 10px; }
  .tabs button:not(.peek-trigger):not(.close) { padding: 6px 14px; }
  .tabs button:not(.peek-trigger):not(.close):hover { background: var(--bg-focus); }
  .tabs button[aria-pressed="true"]:not(.peek-trigger), .action.primary {
    background: var(--ink-primary);
    color: var(--bg-paper);
  }
  .analysis, .transcript, .left-scroll, .seg-nav-list, .focus-stage {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .analysis { padding: 16px var(--inset) 32px; overflow-wrap: anywhere; }
  .left-scroll { padding: 16px var(--inset) 24px; }
  .listening :global(.m1-dot-bar) { flex-shrink: 0; }
  .analysis :global(.m1-spoiler-wrap[data-revealed="true"]) { cursor: auto; }
  .translation { font-size: 16px; line-height: 1.85; }
  .grammar { margin-top: 16px; padding-top: 14px; border-top: var(--fine); }
  .grammar h3, .word strong { font-size: 16px; }
  .grammar p { line-height: 1.85; margin-top: 7px; }
  .grammar a { font-size: 12px; }
  .section-kicker {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.06em;
    color: var(--ink-secondary);
    margin-bottom: 10px;
  }
  .dictate-vocab-block {
    margin-top: 18px;
    padding-top: 14px;
    border-top: var(--fine);
  }
  .word {
    border-left: 3px solid transparent;
    padding-left: 10px;
    font-size: 13px;
    line-height: 1.8;
    transition: border-color var(--motion-fast) var(--ease-fast);
  }
  .word + .word { margin-top: 16px; }
  .word[data-linked="true"] { border-left-color: var(--signal-red); }
  .word .collect {
    transition-property: background-color, color, border-color;
    transition-duration: var(--motion-fast);
    transition-timing-function: var(--ease-fast);
  }
  .word .collect:disabled { color: var(--ink-secondary); border-color: var(--rule-soft); }

  /* Compact left segment matrix (DICTATE) */
  .seg-matrix {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(44px, 1fr));
    gap: 6px;
  }
  .matrix-cell {
    height: 36px;
    border: 1px dotted var(--ink-primary);
    background: var(--bg-paper);
    color: var(--ink-secondary);
    font-size: 12px;
    font-weight: 500;
    position: relative;
    display: grid;
    place-items: center;
  }
  .matrix-cell:not([data-status="empty"]) { border-style: solid; }
  .matrix-cell:hover { border-color: var(--ink-primary); color: var(--ink-primary); }
  .matrix-cell[data-status="passed"] {
    background: var(--ink-primary);
    border-color: var(--ink-primary);
    color: var(--bg-paper);
  }
  .matrix-cell[data-status="error"] {
    background: var(--bg-focus);
    border-color: var(--signal-red);
    color: var(--signal-red);
  }
  .matrix-cell[data-status="draft"] {
    background: var(--bg-inset);
    border-color: var(--ink-primary);
    color: var(--ink-primary);
  }
  .matrix-cell[data-current="true"] {
    outline: 2px solid var(--ink-primary);
    outline-offset: 1px;
    font-weight: 600;
  }
  .matrix-cell[data-current="true"][data-status="empty"] {
    background: var(--bg-focus);
    border-color: var(--ink-primary);
    color: var(--ink-primary);
  }
  .matrix-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 14px;
    margin-top: 16px;
    padding-top: 12px;
    border-top: var(--fine);
    font-size: 11px;
    color: var(--ink-secondary);
  }
  .matrix-legend span { display: inline-flex; align-items: center; gap: 5px; }
  .matrix-legend strong { color: var(--ink-primary); font-weight: 600; }
  .swatch { display: inline-block; width: 9px; height: 9px; border: 1px solid var(--rule-soft); }
  .swatch.passed { background: var(--ink-primary); border-color: var(--ink-primary); }
  .swatch.error { background: var(--bg-focus); border-color: var(--signal-red); }
  .swatch.empty { background: var(--bg-focus); border: 1px dotted var(--ink-primary); }

  /* Compact left segment navigator (SHADOW & RETELL) */
  .seg-nav-list { list-style: none; margin: 0; padding: 0; }
  .seg-nav-btn {
    width: 100%;
    display: grid;
    grid-template-columns: 28px minmax(0, 1fr) auto;
    align-items: baseline;
    gap: 10px;
    padding: 10px var(--inset) 10px calc(var(--inset) - 3px);
    text-align: left;
    border-bottom: var(--fine);
  }
  .seg-nav-num { font-size: 11px; color: var(--ink-secondary); }
  .seg-nav-btn[data-selected="true"] .seg-nav-num { color: var(--ink-primary); font-weight: 600; }
  .seg-nav-preview {
    font-size: 13px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .seg-nav-meta { font-size: 11px; color: var(--ink-secondary); }

  /* Right toolbar + LISTEN transcript */
  .toolbar { justify-content: space-between; padding-inline: var(--inset); gap: 10px; }
  .submodes { gap: 20px; height: 100%; }
  .submodes button { height: 100%; }
  .submodes button:hover { text-decoration: underline; text-underline-offset: 4px; }
  .submodes button[aria-pressed="true"] {
    color: var(--signal-red);
    font-weight: 700;
  }
  @media (forced-colors: active) {
    .submodes button[aria-pressed="true"] { text-decoration: underline; }
  }
  .transcript { list-style: none; margin: 0; padding: 0; }
  .transcript li {
    display: grid;
    grid-template-columns: 84px minmax(0, 1fr) auto;
    align-items: start;
    position: relative;
    padding: 22px 28px 22px calc(var(--inset) - 3px);
    border-bottom: var(--fine);
  }
  .transcript .line { grid-column: 2 / -1; }
  .transcript li:has(.segment-tools) .line { grid-column: 2 / 3; }
  .gutter {
    text-align: left;
    display: grid;
    gap: 3px;
    padding-top: 5px;
    font-size: var(--text-mono-meta);
    color: var(--ink-secondary);
    letter-spacing: 0.04em;
  }
  li[aria-current] .gutter span:first-child { color: var(--ink-primary); font-weight: 600; }
  li:not([aria-current]) .gutter::after { content: ''; position: absolute; inset: 0; z-index: 1; }
  .segment-tools {
    grid-column: 3;
    grid-row: 1;
    display: flex;
    align-items: center;
    gap: 6px;
    margin-left: 12px;
    position: relative;
    z-index: 2;
  }
  .line { min-width: 0; overflow-wrap: anywhere; }
  .german { font-size: var(--text-listening); line-height: var(--leading-listening); }
  .term {
    position: relative;
    z-index: 2;
    display: inline;
    text-decoration: underline dashed var(--sync-idle) 1px;
    text-underline-offset: 4px;
    transition: text-decoration-color var(--motion-fast) var(--ease-fast);
  }
  .term:hover { text-decoration-color: var(--ink-primary); }
  .term[data-linked="true"] { text-decoration: underline solid var(--signal-red) 2px; }
  .line-zh { margin-top: 8px; line-height: 1.8; color: var(--ink-secondary); }

  /* ==================== Dedicated Focused Stages (DICTATE / SHADOW / RETELL) ==================== */
  .focus-stage {
    padding: 28px clamp(24px, 4vw, 52px) 48px;
    display: flex;
    flex-direction: column;
  }
  .stage-inner {
    width: 100%;
    max-width: 760px;
    margin: auto;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .stage-surface {
    background: var(--bg-focus);
    border: var(--fine);
    border-left: 3px solid var(--ink-primary);
    padding: 26px 30px;
  }
  .surface-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 18px;
    font-size: 12px;
  }
  .surface-id { display: flex; align-items: baseline; gap: 10px; letter-spacing: 0.04em; }
  .surface-id strong { font-size: 13px; color: var(--ink-primary); }
  .surface-meta { display: flex; align-items: center; gap: 10px; }
  .status-tag { font-size: 11px; color: var(--ink-secondary); border: var(--fine); padding: 2px 8px; }
  .stage-btns { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }

  /* DICTATE stage specifics */
  .context-band {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 14px;
    padding: 10px 14px;
    border: var(--fine);
    background: var(--bg-paper);
    color: var(--ink-secondary);
    text-align: left;
    font-size: 12px;
  }
  button.context-band:hover { background: var(--bg-inset); color: var(--ink-primary); }
  .context-tag { flex: none; font-size: 11px; letter-spacing: 0.05em; }
  .context-text {
    font-size: 14px;
    line-height: 1.55;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .context-band.start, .context-band.end { justify-content: flex-start; font-size: 11px; letter-spacing: 0.06em; }
  .dictate-input {
    display: block;
    width: 100%;
    min-height: 54px;
    font-size: 20px;
    line-height: 1.75;
    overflow: hidden;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
    resize: none;
    padding: 6px 0 10px;
    border-bottom: var(--rule);
    background: var(--bg-focus);
    outline: none;
  }
  .dictate-input::placeholder { color: var(--sync-idle); font-size: 15px; font-family: var(--font-sans-zh); }
  .dictate-input:focus { border-bottom-width: 2px; }
  .proof { padding-block: 6px 4px; }
  .proof :global(.proof-caret-slot), .proof :global(.whitespace-nowrap) { max-width: 100%; }
  .proof :global(.proof-caret-word), .proof :global(.whitespace-nowrap) { white-space: normal; }
  .actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 18px;
    font-size: 12px;
  }
  .dictate-controls { container-type: inline-size; }
  @container (width < 390px) {
    .key-hint { display: none; }
  }
  .actions > :global(:first-child) { margin-right: auto; }
  .action {
    border: var(--rule);
    padding: 5px 12px;
    font-size: 12px;
    line-height: 18px;
    white-space: nowrap;
  }
  .action:enabled:hover { background: var(--bg-inset); }
  .action.primary:enabled:hover { background: var(--signal-red); }
  .action.primary:disabled { background: var(--rule-soft); color: var(--ink-secondary); border-color: var(--rule-soft); }

  /* SHADOW teleprompter stage specifics */
  .teleprompter-wrap { gap: 16px; }
  .teleprompter-neighbor {
    display: grid;
    grid-template-columns: 28px minmax(0, 1fr);
    gap: 12px;
    align-items: baseline;
    text-align: left;
    padding: 8px 14px;
    color: var(--sync-idle);
    font-size: 15px;
    line-height: 1.55;
  }
  .teleprompter-neighbor:hover { color: var(--ink-secondary); background: var(--bg-inset); }
  .neighbor-num { font-size: 11px; }
  .teleprompter-surface { padding: 32px 34px; }
  .shadow-counter {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-primary);
    border: var(--rule);
    padding: 2px 8px;
  }
  .teleprompter-de {
    font-size: 25px;
    line-height: 1.55;
    color: var(--ink-primary);
  }
  .teleprompter-zh {
    margin-top: 16px;
    font-size: 15px;
    line-height: 1.75;
    color: var(--ink-secondary);
  }
  .teleprompter-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
    margin-top: 24px;
    padding-top: 16px;
    border-top: var(--fine);
  }
  .rhythm-note { font-size: 12px; color: var(--ink-secondary); }

  /* RETELL active recall stage specifics */
  .recall-surface { padding: 28px 32px; }
  .recall-zh {
    font-size: 21px;
    line-height: 1.75;
    color: var(--ink-primary);
  }
  .skeleton { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 14px; }
  .skeleton span { padding: 3px 10px; border: var(--rule); font-size: 14px; background: var(--bg-paper); }
  .recall-answer {
    margin-top: 24px;
    padding-top: 18px;
    border-top: var(--fine);
  }
  .recall-answer-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;
  }
  .recall-de {
    font-size: 20px;
    line-height: 1.65;
    color: var(--ink-primary);
  }
  .recall-controls {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: 22px;
    padding-top: 16px;
    border-top: var(--fine);
  }
  .recall-reference {
    margin-top: 24px;
    padding-top: 20px;
    border-top: var(--rule);
    display: grid;
    gap: 20px;
  }
  .recall-ref-section .grammar:first-of-type { margin-top: 0; padding-top: 0; border-top: 0; }

  /* ==================== Mobile Responsive (< 768px) ==================== */
  @media (width < 768px) {
    .listening {
      --inset: 1rem;
      --text-listening: 16.5px;
      --leading-listening: 1.6;
      height: 100dvh;
      display: flex;
      flex-direction: column;
    }
    header, aside { flex: none; }
    main, .stream { flex: 1; min-height: 0; }
    main, main[data-mode] { display: flex; flex-direction: column; height: auto; }
    aside { border: 0; }
    .console { height: auto; padding-top: env(safe-area-inset-top, 0px); letter-spacing: 0; }
    .mobile-transport {
      display: grid;
      width: 100%;
      height: 44px;
      grid-template-columns: 1fr 1fr minmax(88px, 2fr) 1fr minmax(54px, 1.3fr) minmax(46px, 1.15fr);
    }
    .mobile-transport button { height: 100%; min-width: 38px; }
    .mobile-transport button:disabled { visibility: hidden; }
    .mobile-transport button:nth-child(-n+2), .mobile-transport button:nth-child(4) { font-size: 19px; }
    .play { width: auto; justify-content: center; gap: 6px; }
    .play:not(:disabled):hover { text-decoration: none; }
    .mobile-loop { display: grid; place-items: center; }

    .breadcrumb {
      height: 38px;
      background: var(--bg-paper);
      padding-inline: var(--inset);
      justify-content: space-between;
    }
    .breadcrumb > a.text-link { max-width: none; min-width: 0; line-height: 37px; margin-right: 8px; }
    .episode { margin-right: auto; }
    .clip-time { font-size: 11px; white-space: nowrap; }
    .selfhost .episode { flex: 1; overflow: hidden; text-overflow: ellipsis; }
    .selfhost .breadcrumb > a.text-link { flex-shrink: 0; max-width: 32%; }
    .mobile-modes {
      display: grid;
      min-height: 44px;
      font-weight: 500;
      background: var(--bg-paper);
      grid-template-columns: repeat(4, auto);
      justify-content: space-between;
      padding-inline: var(--inset);
    }
    .mobile-modes button {
      min-width: 44px;
      font-size: clamp(11px, 3.25vw, 13px);
      letter-spacing: 0;
      overflow-wrap: anywhere;
    }
    .mobile-modes button:first-child { text-align: start; }
    .mobile-modes button:last-child { text-align: end; }
    .mobile-modes button[aria-pressed="true"] {
      font-weight: 700;
      text-decoration: underline;
      text-decoration-thickness: 2px;
      text-underline-offset: 6px;
    }

    /* Clip the same inline frame to a sliver so collapsing never interrupts audio. */
    .video {
      border: 0;
      max-height: min(56.25vw, 100dvh - env(safe-area-inset-top, 0px) - 250px);
      transition: max-height var(--motion-standard) var(--ease-standard);
    }
    .video.collapsed { max-height: 1px; opacity: 0; pointer-events: none; }
    .video-strip {
      flex: none;
      height: 32px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding-inline: var(--inset);
      background: var(--bg-inset);
      border-bottom: var(--rule);
      font-size: 11px;
    }
    .video-strip button, .video-strip a {
      display: grid;
      place-items: center;
      height: 100%;
      min-width: 44px;
      font-size: 12px;
      font-weight: 500;
    }
    .shadow-speeds { height: 40px; }
    .selfhost .aid-toggle { min-height: 32px; }
    .toolbar { height: 44px; padding-inline: var(--inset); font-size: 12px; gap: 6px; background: var(--bg-paper); }
    .submodes { gap: 4px; }
    .submodes button { min-width: 44px; padding-inline: 6px; }
    .submodes button:first-child { text-align: start; padding-inline-start: 0; }
    .submodes button:hover { text-decoration: none; }
    .mobile-jump-btn {
      min-height: 32px;
      min-width: 56px;
      padding: 0 8px;
      border: var(--rule);
      background: var(--bg-inset);
      font-size: 11px;
    }
    .mobile-jump-drawer {
      flex: none;
      padding: 12px var(--inset);
      background: var(--bg-inset);
      border-bottom: var(--rule);
      max-height: 36dvh;
      overflow-y: auto;
    }
    .matrix-cell { height: 40px; }

    .transcript { padding-bottom: env(safe-area-inset-bottom, 0px); overflow-x: hidden; }
    .transcript li {
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
      padding: 0 var(--inset) 16px calc(var(--inset) - 3px);
    }
    .transcript li[aria-current] { padding-bottom: 4px; }
    .transcript .line, .transcript li:has(.segment-tools) .line { grid-column: 1 / -1; }
    .gutter { display: flex; gap: 12px; padding: 0; align-items: center; height: 44px; }
    .segment-tools {
      grid-column: 2;
      margin-left: 0;
      margin-right: -8px;
    }
    .segment-tools .star, .surface-meta .star { width: 44px; height: 44px; color: var(--ink-primary); font-size: 20px; }
    .peek-trigger { min-width: 44px; min-height: 44px; border: 0; }
    .peek-trigger:not(:active) { color: var(--ink-secondary); }
    .peek-trigger:active { color: var(--signal-red); }
    [lang="de"] { overflow-wrap: anywhere; hyphens: auto; }
    .font-target { overflow-wrap: anywhere; }
    .term, .skeleton span { max-width: 100%; white-space: normal; }
    .term[data-linked="true"] { color: var(--signal-red); }
    .translation, .line-zh { font-size: 15px; line-height: 1.75; }
    .inline-translation { margin-top: 14px; padding-top: 10px; border-top: var(--fine); }
    .inline-spoiler-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 4px;
    }
    .segment-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-top: 12px;
      border-top: var(--fine);
      font-size: 12px;
    }
    .segment-actions button, .segment-actions a {
      display: flex;
      align-items: center;
      min-width: 44px;
      min-height: 44px;
      font-weight: 500;
    }
    .segment-actions a { justify-content: flex-end; }

    /* Mobile focus stages */
    .focus-stage {
      padding: 14px var(--inset) calc(24px + env(safe-area-inset-bottom, 0px));
      overflow-x: hidden;
    }
    .stage-inner { margin: 0 auto; gap: 12px; min-width: 0; max-width: 100%; }
    .stage-surface { padding: 16px; min-width: 0; max-width: 100%; }
    .context-band.prev { flex-direction: column; gap: 4px; }
    .surface-head { margin-bottom: 12px; flex-wrap: wrap; }
    .surface-meta .star { margin-right: -10px; }
    .dictate-input { font-size: 16.5px; line-height: 1.65; min-height: 48px; }
    .teleprompter-surface { padding: 18px 16px; }
    .teleprompter-de { font-size: 21px; line-height: 1.55; }
    .teleprompter-zh { font-size: 14.5px; line-height: 1.7; margin-top: 12px; }
    .teleprompter-neighbor { padding: 6px 8px; font-size: 13.5px; }
    .teleprompter-footer { margin-top: 16px; padding-top: 12px; }
    .recall-surface { padding: 18px 16px; }
    .recall-zh { font-size: 18.5px; line-height: 1.65; }
    .recall-de { font-size: 18px; line-height: 1.6; }
    .recall-controls { margin-top: 16px; padding-top: 12px; }
    .recall-controls > button { width: 100%; }
    .stage-btns { width: 100%; }
    .stage-btns > button { flex: 1; padding-inline: 8px; }
    .actions { margin-top: 10px; }
    .action { min-height: 44px; }
    .umlauts { overflow-x: auto; margin-bottom: 6px; }
    .umlauts :global([role="group"]) { display: flex; }
    .umlauts :global(button) { flex: 1 0 44px; height: 44px; font-size: 16px; }
    .proof :global(.proof-diff-line) { font-size: 16.5px; line-height: 2.15; }
    .proof :global(.proof-caret-slot) { max-width: calc(100% - 0.36em); }

    .sheet {
      position: fixed;
      inset: auto 0 0;
      z-index: 50;
      width: 100%;
      max-width: none;
      max-height: 70dvh;
      padding: 0 0 env(safe-area-inset-bottom, 0px);
      margin: 0;
      border: 0;
      border-top: 1.5px solid var(--ink-primary);
      background: var(--bg-focus);
      color: var(--ink-primary);
      overflow: hidden;
    }
    .sheet[open] {
      display: flex;
      flex-direction: column;
      animation: slide-up var(--motion-standard) var(--ease-standard);
    }
    .sheet::backdrop { background: transparent; }
    .tabs { padding-inline: 0; }
    .tabs button:not(.peek-trigger):not(.close) { min-height: 44px; padding: 0 12px; }
    .tabs .peek-trigger[aria-pressed] { margin-left: auto; padding-inline: 6px; background: transparent; }
    .tabs .peek-trigger:not(:active) { color: var(--ink-secondary); }
    .tabs .peek-trigger:active { color: var(--signal-red); }
    .tabs .close { margin-left: auto; width: 44px; font-size: 22px; }
    .analysis { flex: auto; padding-bottom: 20px; }
    .grammar a { min-height: 44px; display: inline-flex; align-items: center; }
    .grammar h3, .word h3 { min-width: 0; }
  }

  @keyframes slide-up {
    from { transform: translateY(100%); }
    to { transform: translateY(0); }
  }
</style>
