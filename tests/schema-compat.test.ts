import { describe, expect, it } from 'vitest';
import {
  EXAMPLE_CONTENT_INDEX,
  EXAMPLE_GRAMMAR_RULES,
  EXAMPLE_GRAMMAR_STATE,
  EXAMPLE_LISTENING_LESSON,
  EXAMPLE_READING_LESSON,
  EXAMPLE_VOCAB_STATE,
} from '../seed/example-data';
import {
  getCollocationPair,
  getLessonMedia,
  getLessonText,
  getTargetLang,
  normalizeContentIndex,
  normalizeGrammarRulesStore,
  normalizeGrammarUserState,
  normalizeLessonContent,
  normalizeVocabState,
} from '../src/lib/schema-compat';

describe('v1 German schema roundtrip', () => {
  it('normalizes v1 content index with German/Chinese defaults and stays idempotent', () => {
    const normalized = normalizeContentIndex(EXAMPLE_CONTENT_INDEX);
    expect(normalized.schemaVersion).toBe(1);
    expect(normalized.updatedAt).toBe(EXAMPLE_CONTENT_INDEX.updatedAt);
    expect(normalized.lessons).toHaveLength(2);
    for (const lesson of normalized.lessons) {
      expect(lesson.targetLang).toBe('de');
      expect(lesson.nativeLang).toBe('zh-CN');
    }
    expect(normalizeContentIndex(normalized)).toEqual(normalized);
  });

  it('normalizes v1 reading lesson preserving textDe/translationZh alongside canonical fields', () => {
    const normalized = normalizeLessonContent(EXAMPLE_READING_LESSON);
    expect(normalized.type).toBe('reading');
    if (normalized.type !== 'reading') throw new Error('expected reading');
    expect(normalized.schemaVersion).toBe(1);
    expect(normalized.targetLang).toBe('de');
    expect(normalized.nativeLang).toBe('zh-CN');
    expect(normalized.text).toBe(EXAMPLE_READING_LESSON.textDe);
    expect(normalized.textDe).toBe(EXAMPLE_READING_LESSON.textDe);
    expect(normalized.translation).toBe(EXAMPLE_READING_LESSON.translationZh);
    expect(normalized.translationZh).toBe(EXAMPLE_READING_LESSON.translationZh);
    expect(normalized.vocab[0].meaning).toBe(EXAMPLE_READING_LESSON.vocab[0].meaningZh);
    expect(normalized.vocab[0].collocations?.[0]).toMatchObject({
      target: 'eine Krise schönreden',
      native: '粉饰危机',
      de: 'eine Krise schönreden',
      zh: '粉饰危机',
    });
    expect(normalized.grammarNotes?.[0]).toMatchObject({
      explanation: EXAMPLE_READING_LESSON.grammarNotes?.[0].explanationZh,
      explanationZh: EXAMPLE_READING_LESSON.grammarNotes?.[0].explanationZh,
      clozeHint: EXAMPLE_READING_LESSON.grammarNotes?.[0].clozeHintZh,
      clozeHintZh: EXAMPLE_READING_LESSON.grammarNotes?.[0].clozeHintZh,
    });
    expect(normalizeLessonContent(normalized)).toEqual(normalized);
  });

  it('normalizes v1 listening lesson with inferred YouTube media and segment aliases', () => {
    const normalized = normalizeLessonContent(EXAMPLE_LISTENING_LESSON);
    expect(normalized.type).toBe('listening');
    if (normalized.type !== 'listening') throw new Error('expected listening');
    expect(normalized.schemaVersion).toBe(1);
    expect(normalized.targetLang).toBe('de');
    expect(normalized.nativeLang).toBe('zh-CN');
    expect(normalized.media).toEqual({ kind: 'youtube', youtubeId: EXAMPLE_LISTENING_LESSON.youtubeId });
    expect(normalized.youtubeId).toBe(EXAMPLE_LISTENING_LESSON.youtubeId);
    expect(normalized.segments[0].text).toBe(EXAMPLE_LISTENING_LESSON.segments[0].textDe);
    expect(normalized.segments[0].translation).toBe(EXAMPLE_LISTENING_LESSON.segments[0].translationZh);
    expect(normalizeLessonContent(normalized)).toEqual(normalized);
  });

  it('normalizes v1 grammar rules, vocab state and grammar user state idempotently', () => {
    const rules = normalizeGrammarRulesStore(EXAMPLE_GRAMMAR_RULES);
    expect(rules.schemaVersion).toBe(1);
    expect(rules.rules[0]).toMatchObject({
      targetLang: 'de',
      nativeLang: 'zh-CN',
      summary: EXAMPLE_GRAMMAR_RULES.rules[0].summaryZh,
      points: EXAMPLE_GRAMMAR_RULES.rules[0].pointsZh,
      pitfalls: EXAMPLE_GRAMMAR_RULES.rules[0].pitfallsZh,
    });
    expect(rules.rules[0].occurrences[0].sentence).toBe(EXAMPLE_GRAMMAR_RULES.rules[0].occurrences[0].sentenceDe);
    expect(normalizeGrammarRulesStore(rules)).toEqual(rules);

    const vocab = normalizeVocabState(EXAMPLE_VOCAB_STATE);
    expect(vocab.schemaVersion).toBe(1);
    expect(vocab.items.reformbedarf).toMatchObject({
      targetLang: 'de',
      nativeLang: 'zh-CN',
      meaning: EXAMPLE_VOCAB_STATE.items.reformbedarf.meaningZh,
    });
    expect(vocab.items.reformbedarf.sources[0].sentence)
      .toBe(EXAMPLE_VOCAB_STATE.items.reformbedarf.sources[0].sentenceDe);
    expect(normalizeVocabState(vocab)).toEqual(vocab);

    const grammarState = normalizeGrammarUserState(EXAMPLE_GRAMMAR_STATE);
    expect(grammarState.schemaVersion).toBe(1);
    expect(grammarState.dictationErrors[0]).toMatchObject({
      targetLang: 'de',
      sentence: EXAMPLE_GRAMMAR_STATE.dictationErrors[0].sentenceDe,
      sentenceDe: EXAMPLE_GRAMMAR_STATE.dictationErrors[0].sentenceDe,
    });
    expect(normalizeGrammarUserState(grammarState)).toEqual(grammarState);
  });
});

describe('v2 multi-language and audio-only normalization', () => {
  it('populates legacy aliases for a v2 Japanese reading lesson', () => {
    const raw = {
      schemaVersion: 2,
      id: 'JA-R-001',
      type: 'reading',
      date: '2026-12-20',
      targetLang: 'ja',
      nativeLang: 'en',
      sourceName: 'NHK News',
      sourcePlatform: 'Web',
      topic: 'Society',
      wordCount: 42,
      text: '東京の朝は静かで涼しい。',
      translation: 'Mornings in Tokyo are quiet and cool.',
      vocab: [
        {
          id: 'shizuka',
          lemma: '静か',
          reading: 'しずか',
          pos: 'な形容詞',
          meaning: 'quiet, peaceful',
          collocations: [{ target: '静かな朝', native: 'quiet morning' }],
        },
      ],
      grammarNotes: [
        {
          ruleId: 'JA-G-01',
          title: 'な形容詞 + で',
          explanation: 'Connects two adjectives smoothly.',
          clozeHint: 'te-form of na-adjective',
        },
      ],
    };

    const normalized = normalizeLessonContent(raw);
    expect(normalized.type).toBe('reading');
    if (normalized.type !== 'reading') throw new Error('expected reading');
    expect(normalized.schemaVersion).toBe(2);
    expect(normalized.targetLang).toBe('ja');
    expect(normalized.nativeLang).toBe('en');
    expect(normalized.text).toBe('東京の朝は静かで涼しい。');
    expect(normalized.textDe).toBe('東京の朝は静かで涼しい。');
    expect(normalized.translation).toBe('Mornings in Tokyo are quiet and cool.');
    expect(normalized.translationZh).toBe('Mornings in Tokyo are quiet and cool.');
    expect(normalized.vocab[0]).toMatchObject({
      reading: 'しずか',
      meaning: 'quiet, peaceful',
      meaningZh: 'quiet, peaceful',
      collocations: [{ target: '静かな朝', native: 'quiet morning', de: '静かな朝', zh: 'quiet morning' }],
    });
    expect(normalized.grammarNotes?.[0]).toMatchObject({
      explanation: 'Connects two adjectives smoothly.',
      explanationZh: 'Connects two adjectives smoothly.',
      clozeHint: 'te-form of na-adjective',
      clozeHintZh: 'te-form of na-adjective',
    });
  });

  it('normalizes a v2 French audio-only listening lesson without YouTube ID', () => {
    const raw = {
      schemaVersion: 2,
      id: 'FR-EP-01',
      type: 'listening',
      date: '2026-12-21',
      targetLang: 'fr',
      nativeLang: 'en',
      sourceName: 'France Inter',
      title: 'La transition énergétique',
      topic: 'Énergie',
      media: { kind: 'audio', audioUrl: '/media/fr-ep-01.mp3', mimeType: 'audio/mpeg' },
      segments: [
        {
          index: 1,
          id: 'FR-EP-01#01',
          startSec: 0,
          endSec: 12,
          text: 'La transition énergétique avance rapidement.',
          translation: 'The energy transition is advancing rapidly.',
        },
      ],
    };

    const normalized = normalizeLessonContent(raw);
    expect(normalized.type).toBe('listening');
    if (normalized.type !== 'listening') throw new Error('expected listening');
    expect(normalized.schemaVersion).toBe(2);
    expect(normalized.targetLang).toBe('fr');
    expect(normalized.nativeLang).toBe('en');
    expect(normalized.sourcePlatform).toBe('Audio');
    expect(normalized.youtubeId).toBe('');
    expect(normalized.media).toEqual({
      kind: 'audio',
      audioUrl: '/media/fr-ep-01.mp3',
      mimeType: 'audio/mpeg',
    });
    expect(normalized.segments[0]).toMatchObject({
      text: 'La transition énergétique avance rapidement.',
      textDe: 'La transition énergétique avance rapidement.',
      translation: 'The energy transition is advancing rapidly.',
      translationZh: 'The energy transition is advancing rapidly.',
    });
  });

  it('normalizes v2 grammar rules with drills and v2 user states', () => {
    const rules = normalizeGrammarRulesStore({
      schemaVersion: 2,
      updatedAt: '2026-12-22T00:00:00.000Z',
      rules: [
        {
          id: 'FR-G-01',
          targetLang: 'fr',
          nativeLang: 'en',
          title: 'Subjonctif présent',
          category: 'subjunctive_mood',
          summary: 'Used after expressions of necessity.',
          formula: 'il faut que + subjonctif',
          points: ['Follows il faut que'],
          pitfalls: ['Do not use indicative after il faut que'],
          occurrences: [
            {
              id: 'occ-1',
              lessonId: 'FR-EP-01',
              lessonType: 'listening',
              sentence: 'Il faut que nous agissions.',
              translation: 'We must act.',
              highlightSpan: 'agissions',
              clozeTarget: 'agissions',
              clozeHint: 'agir (1st pl. subj.)',
            },
          ],
          drills: [
            {
              id: 'd-1',
              promptBefore: 'Il faut que tu ',
              promptAfter: ' vite.',
              answer: 'viennes',
              translation: 'You must come quickly.',
              hint: 'venir',
            },
          ],
        },
      ],
    });

    expect(rules.schemaVersion).toBe(2);
    expect(rules.rules[0]).toMatchObject({
      targetLang: 'fr',
      nativeLang: 'en',
      summary: 'Used after expressions of necessity.',
      summaryZh: 'Used after expressions of necessity.',
      pointsZh: ['Follows il faut que'],
      pitfallsZh: ['Do not use indicative after il faut que'],
    });
    expect(rules.rules[0].drills?.[0]).toMatchObject({
      answer: 'viennes',
      answerDe: 'viennes',
      translation: 'You must come quickly.',
      translationZh: 'You must come quickly.',
      hint: 'venir',
      hintZh: 'venir',
    });

    const vocab = normalizeVocabState({
      schemaVersion: 2,
      updatedAt: '2026-12-22T00:00:00.000Z',
      items: {
        shizuka: {
          id: 'shizuka',
          targetLang: 'ja',
          nativeLang: 'en',
          lemma: '静か',
          reading: 'しずか',
          pos: 'な形容詞',
          meaning: 'quiet',
          collocations: [{ target: '静かな夜', native: 'quiet night' }],
          sources: [
            {
              lessonId: 'JA-R-001',
              lessonType: 'reading',
              sentence: '東京の朝は静かだ。',
              translation: 'Tokyo mornings are quiet.',
            },
          ],
          fsrs: EXAMPLE_VOCAB_STATE.items.reformbedarf.fsrs,
          createdAt: '2026-12-22T00:00:00.000Z',
          updatedAt: '2026-12-22T00:00:00.000Z',
        },
      },
    });
    expect(vocab.schemaVersion).toBe(2);
    expect(vocab.items.shizuka.meaningZh).toBe('quiet');
    expect(vocab.items.shizuka.sources[0].sentenceDe).toBe('東京の朝は静かだ。');
    expect(vocab.items.shizuka.sources[0].translationZh).toBe('Tokyo mornings are quiet.');

    const grammarState = normalizeGrammarUserState({
      schemaVersion: 2,
      updatedAt: '2026-12-22T00:00:00.000Z',
      mastery: { 'FR-G-01': 'watch' },
      dictationErrors: [
        {
          id: 'err-fr-1',
          targetLang: 'fr',
          ruleId: 'FR-G-01',
          lessonId: 'FR-EP-01',
          segmentIndex: 1,
          sentence: 'Il faut que nous agissions.',
          userAttempt: 'Il faut que nous agissons',
          recordedAt: '2026-12-22T00:00:00.000Z',
        },
      ],
    });
    expect(grammarState.dictationErrors[0]).toMatchObject({
      targetLang: 'fr',
      sentence: 'Il faut que nous agissions.',
      sentenceDe: 'Il faut que nous agissions.',
    });
  });
});

describe('canonical precedence over legacy aliases', () => {
  it('prefers canonical values over aliases including intentional empty strings and empty lists', () => {
    const lesson = normalizeLessonContent({
      schemaVersion: 2,
      id: 'MIX-1',
      type: 'reading',
      date: '2026-12-22',
      sourceName: 'Test',
      topic: 'Mix',
      wordCount: 1,
      text: '',
      textDe: 'Legacy text should lose',
      translation: 'Canonical translation',
      translationZh: 'Legacy translation should lose',
      vocab: [
        {
          id: 'w1',
          lemma: 'test',
          pos: 'Noun',
          meaning: '',
          meaningZh: 'Legacy meaning should lose',
          collocations: [{ target: '', native: 'Canonical native', de: 'Legacy de', zh: 'Legacy zh' }],
        },
      ],
      grammarNotes: [
        {
          ruleId: 'G-1',
          title: 'Rule',
          explanation: '',
          explanationZh: 'Legacy explanation',
          clozeHint: '',
          clozeHintZh: 'Legacy hint',
        },
      ],
    });

    expect(lesson.type).toBe('reading');
    if (lesson.type !== 'reading') throw new Error('expected reading');
    expect(lesson.text).toBe('');
    expect(lesson.textDe).toBe('');
    expect(lesson.translation).toBe('Canonical translation');
    expect(lesson.translationZh).toBe('Canonical translation');
    expect(lesson.vocab[0].meaning).toBe('');
    expect(lesson.vocab[0].meaningZh).toBe('');
    expect(lesson.vocab[0].collocations?.[0]).toEqual({
      target: '',
      native: 'Canonical native',
      de: '',
      zh: 'Canonical native',
    });
    expect(lesson.grammarNotes?.[0]).toMatchObject({
      explanation: '',
      explanationZh: '',
      clozeHint: '',
      clozeHintZh: '',
    });

    const rules = normalizeGrammarRulesStore({
      schemaVersion: 2,
      updatedAt: '2026-12-22T00:00:00.000Z',
      rules: [
        {
          id: 'R1',
          title: 'Rule 1',
          category: 'general',
          summary: '',
          summaryZh: 'Legacy summary',
          formula: 'X',
          points: [],
          pointsZh: ['Legacy point'],
          pitfalls: [],
          pitfallsZh: ['Legacy pitfall'],
          occurrences: [
            {
              id: 'o1',
              lessonId: 'L1',
              lessonType: 'reading',
              sentence: 'Canonical sentence',
              sentenceDe: 'Legacy sentence',
              translation: '',
              translationZh: 'Legacy trans',
              highlightSpan: 'Canonical',
              clozeTarget: 'Canonical',
            },
          ],
          drills: [
            {
              id: 'd1',
              promptBefore: '',
              promptAfter: '',
              answer: 'Canonical answer',
              answerDe: 'Legacy answer',
              translation: '',
              translationZh: 'Legacy drill trans',
              hint: '',
              hintZh: 'Legacy hint',
            },
          ],
        },
      ],
    });
    expect(rules.rules[0]).toMatchObject({
      summary: '',
      summaryZh: '',
      points: [],
      pointsZh: [],
      pitfalls: [],
      pitfallsZh: [],
    });
    expect(rules.rules[0].occurrences[0]).toMatchObject({
      sentence: 'Canonical sentence',
      sentenceDe: 'Canonical sentence',
      translation: '',
      translationZh: '',
    });
    expect(rules.rules[0].drills?.[0]).toMatchObject({
      answer: 'Canonical answer',
      answerDe: 'Canonical answer',
      translation: '',
      translationZh: '',
      hint: '',
      hintZh: '',
    });
  });

  it('handles helpers safely on malformed or partial inputs', () => {
    expect(getTargetLang(null)).toBe('de');
    expect(getTargetLang({ targetLang: '  ja  ' })).toBe('ja');
    expect(getCollocationPair({ target: 'a', de: 'b', zh: 'c' })).toEqual({ target: 'a', native: 'c' });
    expect(getLessonMedia({ media: { kind: 'youtube' }, youtubeId: 'abc123' })).toEqual({
      kind: 'youtube',
      youtubeId: 'abc123',
    });
    expect(getLessonMedia({ media: { kind: 'audio', audioUrl: '/a.mp3' }, youtubeId: 'ignored' })).toEqual({
      kind: 'audio',
      audioUrl: '/a.mp3',
    });
    expect(getLessonMedia(null)).toBeUndefined();
    expect(getLessonText({ segments: [{ text: 'One' }, { textDe: 'Two' }] })).toBe('One Two');
    expect(getLessonText(null)).toBe('');
  });
});
