import { describe, expect, it } from 'vitest';
import {
  classifyVocabStatus,
  createInitialFsrsCard,
  formatDueShort,
  formatDueShortZh,
  formatFsrsInterval,
  isCardDue,
  previewFsrsRatings,
  scheduleFsrsCard,
} from '../src/lib/fsrs';
import type { FsrsCardData, FsrsRating } from '../src/lib/types';

const minute = 60_000;
const day = 1_440 * minute;
const now = new Date('2026-12-16T08:00:00.000Z');
const ratings = [1, 2, 3, 4] as const;
const newCard = createInitialFsrsCard(now);
const learning = scheduleFsrsCard(newCard, 1, now).card;
const review = scheduleFsrsCard(newCard, 3, now).card;
const relearning = scheduleFsrsCard(review, 1, now).card;

describe('FSRS scheduling', () => {
  it('starts a due, untouched card', () => {
    expect(newCard).toEqual({
      state: 'new', stability: 0, difficulty: 0, elapsedDays: 0, scheduledDays: 0,
      reps: 0, lapses: 0, due: now.toISOString(),
    });
    expect(isCardDue(newCard, now)).toBe(true);
  });

  it.each<FsrsCardData>([newCard, learning, review, relearning])(
    'returns ascending intervals, consistent previews and ISO dates for a $state card',
    (card) => {
      const initial = structuredClone(card);
      for (const elapsed of [0, 10 * minute, day, 90 * day]) {
        const reviewTime = new Date(now.getTime() + elapsed);
        const outcomes = previewFsrsRatings(card, reviewTime);
        let previousInterval = 0;
        for (const rating of ratings) {
          const outcome = outcomes[rating];
          expect(outcome).toEqual(scheduleFsrsCard(card, rating, reviewTime));
          expect(outcome.intervalMs).toBeGreaterThan(previousInterval);
          expect(outcome.card.due).toBe(new Date(reviewTime.getTime() + outcome.intervalMs).toISOString());
          expect(outcome.card.lastReview).toBe(reviewTime.toISOString());
          expect(outcome.card.reps).toBe(card.reps + 1);
          expect(outcome.card.difficulty).toBeGreaterThanOrEqual(1);
          expect(outcome.card.difficulty).toBeLessThanOrEqual(10);
          expect(outcome.card.stability).toBeGreaterThan(0);
          expect(outcome.label).toBe(formatFsrsInterval(outcome.intervalMs));
          previousInterval = outcome.intervalMs;
        }
      }
      expect(card).toEqual(initial);
    },
  );

  it('graduates learning cards and counts lapses only from review', () => {
    expect(previewFsrsRatings(newCard, now)[2].card.state).toBe('learning');
    expect(previewFsrsRatings(learning, now)[2].card.state).toBe('learning');
    expect(previewFsrsRatings(learning, now)[3].card.state).toBe('review');
    expect(relearning).toMatchObject({ state: 'relearning', lapses: 1, reps: 2 });
    expect(previewFsrsRatings(relearning, now)[1].card).toMatchObject({ state: 'relearning', lapses: 1 });
    expect(previewFsrsRatings(relearning, now)[4].card).toMatchObject({ state: 'review', lapses: 1 });
  });

  it.each(['review', 'relearning'] as const)('caps %s intervals without reversing the ratings', (state) => {
    const outcomes = previewFsrsRatings({ ...review, state, stability: 100_000 }, now);
    const intervals = ratings.map((rating: FsrsRating) => outcomes[rating].intervalMs);
    expect(intervals).toEqual([...intervals].sort((a, b) => a - b));
    expect(outcomes[4].card.scheduledDays).toBe(36_500);
    intervals.forEach((value) => expect(value).toBeLessThanOrEqual(36_500 * day));
  });

  it.each(['invalid', '2026-12-17T08:00:00.000Z'])('handles unusable review times (%s)', (lastReview) => {
    const outcome = scheduleFsrsCard({ ...review, lastReview }, 3, now);
    expect(outcome.card.elapsedDays).toBe(0);
    expect(Number.isFinite(outcome.card.stability)).toBe(true);
    expect(Date.parse(outcome.card.due)).toBe(now.getTime() + outcome.intervalMs);
  });

  it.each([
    [10 * minute, '10m'],
    [12 * 60 * minute, '12h'],
    [4 * day, '4d'],
    [45 * day, '1.5mo'],
    [365 * day, '1y'],
  ])('formats %d ms as %s', (interval, label) => {
    expect(formatFsrsInterval(interval)).toBe(label);
  });

  it('uses inclusive due dates and keeps invalid due dates reviewable', () => {
    const future = { ...review, due: new Date(now.getTime() + minute).toISOString() };
    const invalid = { ...review, due: 'invalid' };
    expect(isCardDue(future, now)).toBe(false);
    expect(isCardDue(future, new Date(future.due))).toBe(true);
    expect(classifyVocabStatus(future, now)).toBe('learning');
    expect(classifyVocabStatus({ ...future, scheduledDays: 14 }, now)).toBe('mastered');
    expect(classifyVocabStatus(invalid, now)).toBe('due');
    expect(formatDueShortZh(invalid, now)).toEqual({ text: '今日', isToday: true });
  });

  it.each([
    ['zh', '今日', '3小时', '2天', '2月'],
    ['en', 'Today', '3h', '2d', '2mo'],
    ['ja', '今日', '3時間', '2日', '2か月'],
    ['fr', 'Auj.', '3h', '2j', '2 mois'],
    ['es', 'Hoy', '3h', '2d', '2 meses'],
    ['de', 'Heute', '3h', '2T', '2 Mon.'],
  ] as const)('formats due and upcoming cards in %s', (locale, today, hours, days, months) => {
    const after = (ms: number) => createInitialFsrsCard(new Date(now.getTime() + ms));
    for (const card of [newCard, after(-day), { ...newCard, due: 'invalid' }]) {
      expect(formatDueShort(card, now, locale)).toEqual({ text: today, isDueToday: true });
    }
    expect(formatDueShort(after(121 * minute), now, locale)).toEqual({ text: hours, isDueToday: true });
    expect(formatDueShort(after(day + minute), now, locale)).toEqual({ text: days, isDueToday: false });
    expect(formatDueShort(after(60 * day), now, locale)).toEqual({ text: months, isDueToday: false });
  });

  it('preserves legacy Chinese suffixes and the isToday flag', () => {
    const after = (ms: number) => createInitialFsrsCard(new Date(now.getTime() + ms));
    expect(formatDueShortZh(after(minute), now)).toEqual({ text: '1小时后', isToday: true });
    expect(formatDueShortZh(after(day), now)).toEqual({ text: '1天后', isToday: false });
    expect(formatDueShortZh(after(30 * day), now)).toEqual({ text: '1月后', isToday: false });
  });
});
