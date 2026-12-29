// ============================================================================
// FSRS-4.5 Scheduling Engine (4-Grade Anki Ratings: 1 Again / 2 Hard / 3 Good / 4 Easy)
// Pure TypeScript, zero external dependencies, deterministic & testable.
// ============================================================================

import type { FsrsCardData, FsrsRating, UiLocale } from './types';

// Standard FSRS-4.5 default parameter weights (w0..w16)
const W = [
  0.4, 0.6, 2.4, 5.8, // w0..w3: initial stability for Again, Hard, Good, Easy
  4.93, 0.94, 0.86, 0.01, // w4..w7: difficulty parameters
  1.49, 0.14, 0.94, // w8..w10: stability recall growth
  2.18, 0.05, 0.34, 1.26, // w11..w14: stability lapse (forget)
  0.29, 2.61, // w15: hard penalty, w16: easy bonus
] as const;

const REQUEST_RETENTION = 0.9;
const MAX_INTERVAL_DAYS = 36500;
const MS_PER_MINUTE = 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function createInitialFsrsCard(now: Date = new Date()): FsrsCardData {
  return {
    state: 'new',
    stability: 0,
    difficulty: 0,
    elapsedDays: 0,
    scheduledDays: 0,
    reps: 0,
    lapses: 0,
    due: now.toISOString(),
  };
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function initDifficulty(rating: FsrsRating): number {
  return clamp(W[4] - (rating - 3) * W[5], 1, 10);
}

function initStability(rating: FsrsRating): number {
  return Math.max(W[rating - 1], 0.1);
}

function nextDifficulty(d: number, rating: FsrsRating): number {
  const nextD = d - W[6] * (rating - 3);
  const meanReverted = W[7] * initDifficulty(3) + (1 - W[7]) * nextD;
  return clamp(meanReverted, 1, 10);
}

function retrievability(elapsedDays: number, stability: number): number {
  if (stability <= 0) return 0;
  return Math.pow(1 + elapsedDays / (9 * stability), -1);
}

function nextRecallStability(d: number, s: number, r: number, rating: FsrsRating): number {
  const hardPenalty = rating === 2 ? W[15] : 1;
  const easyBonus = rating === 4 ? W[16] : 1;
  const factor =
    Math.exp(W[8]) *
    (11 - d) *
    Math.pow(s, -W[9]) *
    (Math.exp((1 - r) * W[10]) - 1) *
    hardPenalty *
    easyBonus;
  return Math.max(0.1, s * (1 + factor));
}

function nextForgetStability(d: number, s: number, r: number): number {
  const next =
    W[11] *
    Math.pow(d, -W[12]) *
    (Math.pow(s + 1, W[13]) - 1) *
    Math.exp((1 - r) * W[14]);
  return Math.max(0.1, Math.min(s, next));
}

function nextIntervalDays(stability: number): number {
  const raw = stability * 9 * (1 / REQUEST_RETENTION - 1);
  return clamp(Math.round(raw), 1, MAX_INTERVAL_DAYS);
}

export interface FsrsScheduleOutcome {
  card: FsrsCardData;
  intervalMs: number;
  label: string; // Concise mono label: "10m", "1d", "4d", "12d"
}

export function formatFsrsInterval(intervalMs: number): string {
  const minutes = Math.round(intervalMs / MS_PER_MINUTE);
  if (minutes < 60) {
    return `${Math.max(1, minutes)}m`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  const days = Math.round(intervalMs / MS_PER_DAY);
  if (days < 30) {
    return `${Math.max(1, days)}d`;
  }
  if (days < 365) {
    const months = +(days / 30).toFixed(1);
    return `${months % 1 === 0 ? Math.round(months) : months}mo`;
  }
  const years = +(days / 365).toFixed(1);
  return `${years % 1 === 0 ? Math.round(years) : years}y`;
}

export function scheduleFsrsCard(
  card: FsrsCardData,
  rating: FsrsRating,
  now: Date = new Date(),
): FsrsScheduleOutcome {
  const lastReviewTime = card.lastReview ? Date.parse(card.lastReview) : NaN;
  const elapsedDays = Number.isFinite(lastReviewTime)
    ? Math.max(0, (now.getTime() - lastReviewTime) / MS_PER_DAY)
    : 0;

  let nextState = card.state;
  let stability = card.stability;
  let difficulty = card.difficulty;
  let lapses = card.lapses;
  const reps = card.reps + 1;
  let intervalMs: number;
  let scheduledDays = 0;

  if (card.state === 'new') {
    difficulty = initDifficulty(rating);
    stability = initStability(rating);

    if (rating === 1) {
      nextState = 'learning';
      intervalMs = 10 * MS_PER_MINUTE;
    } else if (rating === 2) {
      nextState = 'learning';
      intervalMs = 12 * 60 * MS_PER_MINUTE; // 12h
    } else if (rating === 3) {
      nextState = 'review';
      scheduledDays = nextIntervalDays(stability);
      intervalMs = scheduledDays * MS_PER_DAY;
    } else {
      nextState = 'review';
      scheduledDays = Math.max(4, nextIntervalDays(stability));
      intervalMs = scheduledDays * MS_PER_DAY;
    }
  } else if (card.state === 'learning' || card.state === 'relearning') {
    const r = retrievability(elapsedDays, Math.max(stability, 0.4));
    difficulty = nextDifficulty(difficulty || initDifficulty(3), rating);

    if (rating === 1) {
      nextState = card.state;
      stability = nextForgetStability(difficulty, Math.max(stability, 0.4), r);
      intervalMs = 10 * MS_PER_MINUTE;
    } else if (rating === 2) {
      nextState = card.state;
      stability = Math.max(0.5, stability);
      scheduledDays = 1;
      intervalMs = MS_PER_DAY;
    } else {
      nextState = 'review';
      const goodDifficulty = nextDifficulty(card.difficulty || initDifficulty(3), 3);
      const goodStability = nextRecallStability(goodDifficulty, Math.max(stability, 0.6), r, 3);
      const goodDays = Math.max(2, nextIntervalDays(goodStability));

      if (rating === 3) {
        stability = goodStability;
        scheduledDays = goodDays;
      } else {
        stability = nextRecallStability(difficulty, Math.max(stability, 1.0), r, 4);
        scheduledDays = Math.min(MAX_INTERVAL_DAYS, Math.max(4, goodDays + 1, nextIntervalDays(stability)));
      }
      intervalMs = scheduledDays * MS_PER_DAY;
    }
  } else {
    // 'review' state
    const r = retrievability(elapsedDays, Math.max(stability, 0.4));
    difficulty = nextDifficulty(difficulty || initDifficulty(3), rating);

    if (rating === 1) {
      nextState = 'relearning';
      lapses += 1;
      stability = nextForgetStability(difficulty, Math.max(stability, 0.4), r);
      intervalMs = 10 * MS_PER_MINUTE;
    } else {
      nextState = 'review';
      const currentDifficulty = card.difficulty || initDifficulty(3);
      const currentStability = Math.max(stability, 0.4);
      const hardS = nextRecallStability(nextDifficulty(currentDifficulty, 2), currentStability, r, 2);
      const goodS = nextRecallStability(nextDifficulty(currentDifficulty, 3), currentStability, r, 3);
      const easyS = nextRecallStability(nextDifficulty(currentDifficulty, 4), currentStability, r, 4);

      const hardDays = nextIntervalDays(hardS);
      const goodDays = Math.min(MAX_INTERVAL_DAYS, Math.max(hardDays + 1, nextIntervalDays(goodS)));
      const easyDays = Math.min(MAX_INTERVAL_DAYS, Math.max(goodDays + 1, nextIntervalDays(easyS)));

      if (rating === 2) {
        stability = hardS;
        scheduledDays = hardDays;
      } else if (rating === 3) {
        stability = goodS;
        scheduledDays = goodDays;
      } else {
        stability = easyS;
        scheduledDays = easyDays;
      }
      intervalMs = scheduledDays * MS_PER_DAY;
    }
  }

  const dueDate = new Date(now.getTime() + intervalMs);
  const nextCard: FsrsCardData = {
    state: nextState,
    stability: +stability.toFixed(4),
    difficulty: +difficulty.toFixed(4),
    elapsedDays: +elapsedDays.toFixed(3),
    scheduledDays,
    reps,
    lapses,
    due: dueDate.toISOString(),
    lastReview: now.toISOString(),
  };

  return {
    card: nextCard,
    intervalMs,
    label: formatFsrsInterval(intervalMs),
  };
}

export function previewFsrsRatings(
  card: FsrsCardData,
  now: Date = new Date(),
): Record<FsrsRating, FsrsScheduleOutcome> {
  return {
    1: scheduleFsrsCard(card, 1, now),
    2: scheduleFsrsCard(card, 2, now),
    3: scheduleFsrsCard(card, 3, now),
    4: scheduleFsrsCard(card, 4, now),
  };
}

export function isCardDue(card: FsrsCardData, now: Date = new Date()): boolean {
  const dueTime = new Date(card.due).getTime();
  return Number.isNaN(dueTime) || dueTime <= now.getTime();
}

export type VocabStatusFilter = 'all' | 'due' | 'learning' | 'mastered';

export function classifyVocabStatus(card: FsrsCardData, now: Date = new Date()): Exclude<VocabStatusFilter, 'all'> {
  if (isCardDue(card, now)) return 'due';
  if (card.state === 'review' && card.scheduledDays >= 14) return 'mastered';
  return 'learning';
}

const dueLabels = {
  zh: { today: '今日', hour: '小时', day: '天', month: '月' },
  en: { today: 'Today', hour: 'h', day: 'd', month: 'mo' },
  ja: { today: '今日', hour: '時間', day: '日', month: 'か月' },
  fr: { today: 'Auj.', hour: 'h', day: 'j', month: ' mois' },
  es: { today: 'Hoy', hour: 'h', day: 'd', month: ' mes' },
  de: { today: 'Heute', hour: 'h', day: 'T', month: ' Mon.' },
};

export function formatDueShort(
  card: FsrsCardData, now: Date = new Date(), locale: UiLocale = 'en',
): { text: string; isDueToday: boolean } {
  const units = dueLabels[locale];
  if (isCardDue(card, now)) return { text: units.today, isDueToday: true };
  const diffMs = Date.parse(card.due) - now.getTime();
  const hours = Math.ceil(diffMs / (60 * 60 * 1000));
  if (hours < 24) {
    return { text: `${hours}${units.hour}`, isDueToday: true };
  }
  const days = Math.ceil(diffMs / MS_PER_DAY);
  if (days < 30) {
    return { text: `${days}${units.day}`, isDueToday: false };
  }
  const months = Math.round(days / 30);
  const unit = locale === 'es' && months > 1 ? ' meses' : units.month;
  return { text: `${months}${unit}`, isDueToday: false };
}

/** Preserve the original wording and property name for existing vocabulary views. */
export function formatDueShortZh(card: FsrsCardData, now: Date = new Date()): { text: string; isToday: boolean } {
  const { text, isDueToday } = formatDueShort(card, now, 'zh');
  return { text: text === dueLabels.zh.today ? text : text + '后', isToday: isDueToday };
}
