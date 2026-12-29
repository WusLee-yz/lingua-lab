import type {
  Collocation, ContentIndex, GrammarRulesStore, GrammarUserState, LanguagePair, LessonContent,
  LessonGrammarNote, LessonVocabItem, ListeningSegment, MediaSource, ReadingLesson,
  VocabSourceRef, VocabState,
} from './types';

// KV documents keep their incoming version. Canonical values take precedence
// over aliases, including intentional empty strings and empty lists.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function records<T extends object>(list?: T[]): T[] {
  return Array.isArray(list) ? list.filter(isRecord) : [];
}

function documentFields(raw: { schemaVersion?: number; updatedAt?: string }) {
  return {
    schemaVersion: raw.schemaVersion === 2 ? 2 as const : 1 as const,
    updatedAt: raw.updatedAt ?? new Date(0).toISOString(),
  };
}

export function getTargetLang(item: unknown): string {
  return isRecord(item) && typeof item.targetLang === 'string' && item.targetLang.trim()
    ? item.targetLang.trim() : 'de';
}

function languages(item: LanguagePair) {
  return { targetLang: getTargetLang(item), nativeLang: item.nativeLang?.trim() || 'zh-CN' };
}

export function getCollocationPair(c: Collocation): { target: string; native: string } {
  return { target: c?.target ?? c?.de ?? '', native: c?.native ?? c?.zh ?? '' };
}

export function getLessonMedia(lesson: unknown): MediaSource | undefined {
  if (!isRecord(lesson)) return undefined;
  const media = lesson.media;
  if (isRecord(media) && media.kind === 'audio') return { ...media, kind: 'audio' };
  const youtubeId = typeof lesson.youtubeId === 'string' ? lesson.youtubeId : '';
  if (isRecord(media) && media.kind === 'youtube') {
    return { ...media, kind: 'youtube', youtubeId: typeof media.youtubeId === 'string' ? media.youtubeId : youtubeId };
  }
  return youtubeId ? { kind: 'youtube', youtubeId } : undefined;
}

export function getLessonText(lesson: unknown): string {
  if (!isRecord(lesson)) return '';
  if (typeof lesson.text === 'string') return lesson.text;
  if (typeof lesson.textDe === 'string') return lesson.textDe;
  return Array.isArray(lesson.segments) ? lesson.segments.map(getLessonText).join(' ') : '';
}

function translationFields(item: { translation?: string; translationZh?: string }) {
  const translation = item.translation ?? item.translationZh ?? '';
  return { translation, translationZh: translation };
}

export function normalizeSourceFields(source: Partial<VocabSourceRef>) {
  const sentence = source.sentence ?? source.sentenceDe ?? '';
  return { sentence, sentenceDe: sentence, ...translationFields(source) };
}

export function normalizeVocabFields(item: Partial<LessonVocabItem>) {
  const meaning = item.meaning ?? item.meaningZh ?? '';
  const collocations = records(item.collocations).map(c => {
    const { target, native } = getCollocationPair(c);
    return { ...c, target, native, de: target, zh: native };
  });
  return { meaning, meaningZh: meaning, collocations };
}

function clozeFields(item: { clozeHint?: string; clozeHintZh?: string }) {
  const clozeHint = item.clozeHint ?? item.clozeHintZh;
  return { clozeHint, clozeHintZh: clozeHint };
}

function normalizeNote(note: LessonGrammarNote) {
  const explanation = note.explanation ?? note.explanationZh ?? '';
  return { ...note, explanation, explanationZh: explanation, ...clozeFields(note) };
}

function passageFields(item: Partial<ReadingLesson> | ListeningSegment) {
  const text = getLessonText(item);
  return {
    text, textDe: text, ...translationFields(item),
    vocab: records(item.vocab).map(term => ({ ...term, ...normalizeVocabFields(term) })),
    grammarNotes: records(item.grammarNotes).map(normalizeNote),
  };
}

export function normalizeContentIndex(raw: unknown): ContentIndex {
  const index = (isRecord(raw) ? raw : {}) as Partial<ContentIndex>;
  return {
    ...index, ...documentFields(index),
    lessons: records(index.lessons).map(lesson => ({ ...lesson, ...languages(lesson) })),
  };
}

export function normalizeLessonContent(raw: unknown): LessonContent {
  const lesson = (isRecord(raw) ? raw : {}) as Partial<LessonContent> & Pick<LessonContent, 'type'>;
  const common = {
    schemaVersion: lesson.schemaVersion === 2 ? 2 as const : 1 as const,
    id: lesson.id ?? '', date: lesson.date ?? '', topic: lesson.topic ?? '',
    sourceName: lesson.sourceName ?? '', ...languages(lesson),
  };
  if (lesson.type === 'listening') {
    const media = getLessonMedia(lesson);
    return {
      ...lesson, ...common, type: 'listening', title: lesson.title ?? '', media,
      sourcePlatform: lesson.sourcePlatform ?? (media?.kind === 'audio' ? 'Audio' : 'YouTube'),
      youtubeId: media?.youtubeId ?? '',
      segments: records(lesson.segments).map(segment => ({ ...segment, ...passageFields(segment) })),
    };
  }
  return {
    ...lesson, ...common, type: 'reading', sourcePlatform: lesson.sourcePlatform ?? 'Text',
    wordCount: lesson.wordCount ?? 0, ...passageFields(lesson),
  };
}

export function normalizeGrammarRulesStore(raw: unknown): GrammarRulesStore {
  const store = (isRecord(raw) ? raw : {}) as Partial<GrammarRulesStore>;
  return {
    ...store, ...documentFields(store),
    rules: records(store.rules).map(rule => {
      const summary = rule.summary ?? rule.summaryZh ?? '';
      const points = rule.points ?? rule.pointsZh ?? [];
      const pitfalls = rule.pitfalls ?? rule.pitfallsZh ?? [];
      return {
        ...rule, ...languages(rule),
        summary, summaryZh: summary, points, pointsZh: points, pitfalls, pitfallsZh: pitfalls,
        occurrences: records(rule.occurrences).map(occ => ({
          ...occ, ...normalizeSourceFields(occ), ...clozeFields(occ),
        })),
        drills: records(rule.drills).map(drill => {
          const answer = drill.answer ?? drill.answerDe ?? '';
          const hint = drill.hint ?? drill.hintZh;
          return { ...drill, answer, answerDe: answer, hint, hintZh: hint, ...translationFields(drill) };
        }),
      };
    }),
  };
}

export function normalizeVocabState(raw: unknown): VocabState {
  const state = (isRecord(raw) ? raw : {}) as Partial<VocabState>;
  const entries = Object.entries(state.items ?? {}).filter(([, item]) => isRecord(item));
  return {
    ...state, ...documentFields(state),
    items: Object.fromEntries(entries.map(([id, item]) => [id, {
      ...item, ...languages(item), ...normalizeVocabFields(item),
      sources: records(item.sources).map(source => ({ ...source, ...normalizeSourceFields(source) })),
    }])),
  };
}

export function normalizeGrammarUserState(raw: unknown): GrammarUserState {
  const state = (isRecord(raw) ? raw : {}) as Partial<GrammarUserState>;
  return {
    ...state, ...documentFields(state), mastery: state.mastery ?? {},
    dictationErrors: records(state.dictationErrors).map(error => {
      const sentence = error.sentence ?? error.sentenceDe ?? '';
      return { ...error, targetLang: getTargetLang(error), sentence, sentenceDe: sentence };
    }),
  };
}

// Preserve review history, deletion clocks, and non-default languages. Only
// remove fields which normalizeVocabState/normalizeGrammarUserState reconstruct.
export function compactVocabState(state: VocabState): VocabState {
  return {
    ...state, schemaVersion: 1,
    items: Object.fromEntries(Object.entries(state.items).map(([id, item]) => {
      const { meaning, targetLang, nativeLang, sources, collocations, ...rest } = item;
      return [id, {
        ...rest,
        meaningZh: meaning ?? item.meaningZh,
        ...(targetLang && targetLang !== 'de' && { targetLang }),
        ...(nativeLang && nativeLang !== 'zh-CN' && { nativeLang }),
        collocations: collocations?.map(({ target, native, ...pair }) => ({
          ...pair, de: target ?? pair.de, zh: native ?? pair.zh,
        })),
        sources: sources.map(({ sentence, translation, ...source }) => ({
          ...source, sentenceDe: sentence ?? source.sentenceDe,
          translationZh: translation ?? source.translationZh,
        })),
      }];
    })),
  };
}

export function compactGrammarUserState(state: GrammarUserState): GrammarUserState {
  return {
    ...state, schemaVersion: 1,
    dictationErrors: state.dictationErrors.map(({ sentence, targetLang, ...error }) => ({
      ...error, sentenceDe: sentence ?? error.sentenceDe,
      ...(targetLang && targetLang !== 'de' && { targetLang }),
    })),
  };
}
