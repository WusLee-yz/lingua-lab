import { describe, expect, it } from 'vitest';
import {
  EXAMPLE_CONTENT_INDEX as index,
  EXAMPLE_GRAMMAR_RULES as grammarRules,
  EXAMPLE_GRAMMAR_STATE as grammarState,
  EXAMPLE_KV_ENTRIES as entries,
  EXAMPLE_LISTENING_LESSON as listening,
  EXAMPLE_PROGRESS_STATE as progress,
  EXAMPLE_READING_LESSON as reading,
  EXAMPLE_VOCAB_STATE as vocab,
} from '../seed/example-data';
import { computeProofDiff, tokenizeGermanForDiff } from '../src/lib/diff';
import { KV_KEYS } from '../src/lib/sync-store';

function sourceLesson(lessonId: string, segmentIndex?: number) {
  if (lessonId === reading.id && segmentIndex === undefined) return reading;
  if (lessonId === listening.id) {
    const segment = listening.segments.find((entry) => entry.index === segmentIndex);
    if (segment) return segment;
  }
  throw new Error(`Cannot resolve lesson ${lessonId} at segment ${segmentIndex}`);
}

describe('example KV dataset', () => {
  it('contains all six groups with each lesson stored under its own key', () => {
    expect(entries).toEqual({
      [KV_KEYS.CONTENT_INDEX]: index,
      [KV_KEYS.lesson('R-001')]: reading,
      [KV_KEYS.lesson('EP-01')]: listening,
      [KV_KEYS.GRAMMAR_RULES]: grammarRules,
      [KV_KEYS.STATE_PROGRESS]: progress,
      [KV_KEYS.STATE_VOCAB]: vocab,
      [KV_KEYS.STATE_GRAMMAR]: grammarState,
    });
    for (const [key, value] of Object.entries(entries)) {
      const json = JSON.stringify(value);
      expect(JSON.parse(json), key).toMatchObject({ schemaVersion: 1 });
      expect(new TextEncoder().encode(json).length, key).toBeLessThan(1024 * 1024);
    }
  });

  it('aligns the current issue and index summaries with the two lesson payloads', () => {
    expect(index.currentIssue).toMatchObject({
      readingId: reading.id,
      listeningId: listening.id,
      date: reading.date,
    });
    expect(index.currentIssue?.date).toBe(listening.date);
    expect(index.lessons.map(({ id }) => id)).toEqual([reading.id, listening.id]);
    for (const lesson of [reading, listening]) {
      const summary = index.lessons.find(({ id }) => id === lesson.id);
      expect(summary).toMatchObject({
        type: lesson.type, date: lesson.date, topic: lesson.topic, sourceName: lesson.sourceName,
        sourcePlatform: lesson.sourcePlatform, isExample: true,
      });
      expect(lesson.isExample).toBe(true);
    }
    expect(reading.wordCount).toBe(tokenizeGermanForDiff(reading.textDe).length);
    expect(index.lessons[0]).toMatchObject({ wordCount: reading.wordCount, keywordCount: reading.vocab.length });
    expect(reading.textDe.startsWith(index.lessons[0].leadText)).toBe(true);
    expect(index.lessons[1]).toMatchObject({
      title: listening.title, segmentCount: listening.segments.length, durationSec: listening.durationSec,
      leadText: listening.segments[0].textDe,
    });
  });

  it('has sequential, non-overlapping and bounded listening segments', () => {
    expect(listening.youtubeId).toMatch(/^[\w-]{11}$/);
    expect(new URL(listening.youtubeUrl!).searchParams.get('v')).toBe(listening.youtubeId);
    let previousEnd = 0;
    for (const [index, segment] of listening.segments.entries()) {
      expect(segment.index).toBe(index + 1);
      expect(segment.id).toBe(`${listening.id}#${String(index + 1).padStart(2, '0')}`);
      expect(segment.startSec).toBeGreaterThanOrEqual(previousEnd);
      expect(segment.endSec).toBeGreaterThan(segment.startSec);
      expect(segment.endSec).toBeLessThanOrEqual(listening.durationSec!);
      previousEnd = segment.endSec;
    }
  });

  it('indexes the complete reading body and every listening segment in order', () => {
    const [article, episode] = index.lessons;
    expect(article.searchText).toBe(reading.textDe);
    expect(article.searchText).toContain('Bürokratieabbau');
    expect(article.searchText).toContain('Wirtschaftswachstum');
    expect(episode.searchText).toBe(listening.segments.map(segment => segment.textDe).join(' '));
    expect(episode.searchText).toContain('Fachkräftemangel');
    expect(episode.searchText).toContain('Genehmigungsverfahren');
  });

  it('resolves grammar notes, source sentences, highlights and cloze targets in both directions', () => {
    const seenIds = new Set<string>();
    for (const rule of grammarRules.rules) {
      expect(rule.isExample).toBe(true);
      for (const occurrence of rule.occurrences) {
        expect(seenIds.has(occurrence.id)).toBe(false);
        seenIds.add(occurrence.id);
        const source = sourceLesson(occurrence.lessonId, occurrence.segmentIndex);
        expect(occurrence.lessonType).toBe('type' in source ? 'reading' : 'listening');
        expect(source.textDe).toContain(occurrence.sentenceDe);
        expect(source.translationZh).toContain(occurrence.translationZh);
        expect(occurrence.sentenceDe).toContain(occurrence.highlightSpan);
        expect(occurrence.highlightSpan).toContain(occurrence.clozeTarget);
        expect(source.grammarNotes).toContainEqual(expect.objectContaining({
          ruleId: rule.id, title: rule.title, highlightSpan: occurrence.highlightSpan,
          clozeTarget: occurrence.clozeTarget,
        }));
      }
    }
    for (const source of [reading, ...listening.segments]) {
      const lessonId = 'index' in source ? listening.id : reading.id;
      const segmentIndex = 'index' in source ? source.index : undefined;
      for (const note of source.grammarNotes ?? []) {
        const rule = grammarRules.rules.find(({ id }) => id === note.ruleId);
        expect(rule?.occurrences.some((occ) => occ.lessonId === lessonId && occ.segmentIndex === segmentIndex))
          .toBe(true);
      }
    }
  });

  it('links stored vocabulary and FSRS cards to actual lesson terms', () => {
    for (const [id, item] of Object.entries(vocab.items)) {
      expect(item).toMatchObject({ id, isExample: true });
      expect(item.sources.length).toBeGreaterThan(0);
      for (const ref of item.sources) {
        const source = sourceLesson(ref.lessonId, ref.segmentIndex);
        expect(ref.lessonType).toBe('type' in source ? 'reading' : 'listening');
        expect(source.textDe).toContain(ref.sentenceDe);
        expect(source.translationZh).toContain(ref.translationZh);
        expect(ref.sentenceDe).toContain(ref.matchedTerm);
        expect(source.vocab).toContainEqual(expect.objectContaining({
          id, lemma: item.lemma, surfaceForms: expect.arrayContaining([ref.matchedTerm]),
        }));
      }
      if (item.fsrs.lastReview) {
        const scheduled = Date.parse(item.fsrs.lastReview) + item.fsrs.scheduledDays * 86_400_000;
        expect(item.fsrs.due).toBe(new Date(scheduled).toISOString());
      } else {
        expect(item.fsrs.due).toBe(item.createdAt);
        expect(item.fsrs).toMatchObject({ state: 'new', reps: 0, scheduledDays: 0 });
      }
    }
  });

  it('resolves progress, bookmarks, dictation and mastery to valid lesson and rule IDs', () => {
    for (const [id, record] of Object.entries(progress.lessons)) {
      expect(index.lessons).toContainEqual(expect.objectContaining({ id, type: record.type }));
      expect(record.lessonId).toBe(id);
      if (record.type !== 'listening') continue;
      for (const segment of [record.lastSegmentIndex, ...record.completedSegments ?? [], ...record.bookmarkedSegments ?? []]) {
        expect(sourceLesson(id, segment)).toBeDefined();
      }
      for (const [segment, attempt] of Object.entries(record.dictationResults ?? {})) {
        const source = sourceLesson(id, Number(segment));
        const diff = computeProofDiff(source.textDe, attempt.lastInput);
        expect(attempt.passed).toBe(diff.passed);
        expect(attempt.errorCount).toBe(diff.missingCount + diff.wrongCount + diff.extraCount);
      }
    }
    for (const [date, day] of Object.entries(progress.studyLog)) expect(day.date).toBe(date);
    for (const id of Object.keys(grammarState.mastery)) {
      expect(grammarRules.rules).toContainEqual(expect.objectContaining({ id }));
    }
    for (const error of grammarState.dictationErrors) {
      const source = sourceLesson(error.lessonId, error.segmentIndex);
      expect(source.textDe).toBe(error.sentenceDe);
      expect(source.grammarNotes).toContainEqual(expect.objectContaining({ ruleId: error.ruleId }));
      expect(progress.lessons[error.lessonId].dictationResults?.[error.segmentIndex]).toMatchObject({
        lastInput: error.userAttempt, passed: false, updatedAt: error.recordedAt,
      });
    }
  });
});
