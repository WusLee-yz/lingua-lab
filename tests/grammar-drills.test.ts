import { describe, expect, it } from 'vitest';
import { EXAMPLE_LISTENING_LESSON } from '../seed/example-data';
import { buildDrillCorpus } from '../src/lib/grammar-drills';
import type { DictationGrammarErrorRef, GrammarOccurrence } from '../src/lib/types';

const example: GrammarOccurrence = {
  id: 'example', lessonType: 'listening', lessonId: 'L-1', segmentIndex: 1,
  sentenceDe: 'I have eaten.', translationZh: '我吃过了。', highlightSpan: 'have eaten', clozeTarget: 'have',
};
const error: DictationGrammarErrorRef = {
  id: 'attempt', lessonId: 'L-1', segmentIndex: 1, ruleId: 'perfect',
  sentenceDe: example.sentenceDe, userAttempt: 'I has eaten.', recordedAt: '2026-12-27T09:00:00Z',
};

describe('grammar drill sources', () => {
  it('deduplicates canonical sources and occurrence IDs across the corpus and dictation mistakes', () => {
    const lesson = {
      ...EXAMPLE_LISTENING_LESSON, id: example.lessonId,
      segments: [{
        ...EXAMPLE_LISTENING_LESSON.segments[0], index: 1, textDe: example.sentenceDe,
        grammarNotes: ['have', 'eaten', 'eaten'].map(clozeTarget => ({
          ruleId: 'perfect', title: 'Present perfect', explanationZh: '', highlightSpan: 'have eaten', clozeTarget,
        })),
      }],
    };
    const corpus = buildDrillCorpus([
      example,
      { ...example, id: 'duplicate', highlightSpan: ' have  eaten ', clozeTarget: 'have ' },
      { ...example, clozeTarget: 'I' },
      { ...example, id: 'another-highlight', highlightSpan: 'have' },
      { ...example, id: 'another-segment', segmentIndex: 2 },
    ], [error, { ...error, id: 'retry' }], { [lesson.id]: lesson });
    expect(corpus.map(item => [item.segmentIndex, item.highlightSpan, item.clozeTarget, item.mistake])).toEqual([
      [1, 'have eaten', 'have', true],
      [1, 'have', 'have', true],
      [2, 'have eaten', 'have', false],
      [1, 'have eaten', 'eaten', true],
    ]);
    expect(new Set(corpus.map(item => item.id)).size).toBe(corpus.length);
  });

  it('keeps one fallback per uncovered segment and skips a repeated occurrence ID', () => {
    const corpus = buildDrillCorpus([example], [
      error, { ...error, segmentIndex: 2, id: example.id },
      { ...error, segmentIndex: 3 }, { ...error, segmentIndex: 3, id: 'other' },
    ], {});
    expect(corpus.map(item => item.clozeTarget)).toEqual(['have', example.sentenceDe]);
  });
});
