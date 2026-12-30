// ============================================================================
// Formatting, Highlighting & Study-Log Helpers for Deutsch Video Lab
// ============================================================================

import type { DailyStudyLogEntry, LanguagePair, LessonVocabItem, VocabEntry, VocabSourceRef } from './types';
import { createInitialFsrsCard } from './fsrs';
import { getGrammarCategoryMap, getLanguageProfile } from './languages';
import { normalizeSourceFields, normalizeVocabFields } from './schema-compat';

const DE_WEEKDAYS = ['SO', 'MO', 'DI', 'MI', 'DO', 'FR', 'SA'] as const;
const DE_MONTHS_SHORT = [
  'JAN', 'FEB', 'MÄR', 'APR', 'MAI', 'JUN',
  'JUL', 'AUG', 'SEP', 'OKT', 'NOV', 'DEZ',
] as const;
const DE_MONTHS_FULL = [
  'JANUAR', 'FEBRUAR', 'MÄRZ', 'APRIL', 'MAI', 'JUNI',
  'JULI', 'AUGUST', 'SEPTEMBER', 'OKTOBER', 'NOVEMBER', 'DEZEMBER',
] as const;

function parseYmd(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return new Date(dateStr);
  return new Date(y, m - 1, d);
}

/** e.g. "2026-12-16" -> "MI, 16. DEZ 2026" */
export function formatMastheadDateDe(dateStr: string): string {
  const dt = parseYmd(dateStr);
  if (Number.isNaN(dt.getTime())) return dateStr.toUpperCase();
  const wd = DE_WEEKDAYS[dt.getDay()];
  const day = String(dt.getDate()).padStart(2, '0');
  const mon = DE_MONTHS_SHORT[dt.getMonth()];
  return `${wd}, ${day}. ${mon} ${dt.getFullYear()}`;
}

/** e.g. "2026-12-16" -> "16.12.2026" */
export function formatDotDate(dateStr: string, locale?: string): string {
  if (locale) return localizedDate(dateStr, locale, { year: 'numeric', month: '2-digit', day: '2-digit' });
  const [y, m, d] = dateStr.split('-');
  if (!y || !m || !d) return dateStr;
  return `${d}.${m}.${y}`;
}

/** e.g. "2026-12-16" -> "12.16" (Archive column) */
export function formatMonthDay(dateStr: string, locale?: string): string {
  if (locale) return localizedDate(dateStr, locale, { month: '2-digit', day: '2-digit' });
  const [, m, d] = dateStr.split('-');
  if (!m || !d) return dateStr;
  return `${m}.${d}`;
}

/** e.g. "2026-12-16" -> "DEZEMBER 2026" (Archive month group heading) */
export function formatMonthGroupDe(dateStr: string): string {
  const dt = parseYmd(dateStr);
  if (Number.isNaN(dt.getTime())) return dateStr;
  return `${DE_MONTHS_FULL[dt.getMonth()]} ${dt.getFullYear()}`;
}

function localizedDate(dateStr: string, langCode: string, options: Intl.DateTimeFormatOptions): string {
  const dt = parseYmd(dateStr);
  if (Number.isNaN(dt.getTime())) return dateStr;
  try {
    return new Intl.DateTimeFormat(langCode, options).format(dt);
  } catch {
    return dateStr;
  }
}

export function formatMastheadDate(dateStr: string, langCode = 'de'): string {
  if (langCode === 'de') return formatMastheadDateDe(dateStr);
  return localizedDate(dateStr, langCode, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
}

export function formatMonthGroup(dateStr: string, langCode = 'de'): string {
  if (langCode === 'de') return formatMonthGroupDe(dateStr);
  return localizedDate(dateStr, langCode, { month: 'long', year: 'numeric' });
}

/** e.g. 72 -> "01:12" */
export function formatTimecode(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

/** e.g. (6, 18) -> "06/18" */
export function formatPair(current: number, total: number): string {
  const width = Math.max(2, String(total).length);
  return `${String(current).padStart(width, '0')}/${String(total).padStart(width, '0')}`;
}

/** e.g. 42 -> "ISSUE 042" */
export function formatIssueNumber(num: number): string {
  return `ISSUE ${String(num).padStart(3, '0')}`;
}

/** Local YYYY-MM-DD for today or offset days */
export function toLocalYmd(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Build last 14 days (oldest -> newest) for STUDY LOG · 14 DAYS */
export function buildLast14Days(
  studyLog: Record<string, DailyStudyLogEntry>,
  anchorDate: Date = new Date(),
): DailyStudyLogEntry[] {
  const days: DailyStudyLogEntry[] = [];
  for (let i = 13; i >= 0; i--) {
    const dt = new Date(anchorDate);
    dt.setDate(anchorDate.getDate() - i);
    const ymd = toLocalYmd(dt);
    days.push(studyLog[ymd] ?? { date: ymd, r: false, l: false, v: false });
  }
  return days;
}

export interface TextSegmentChunk {
  text: string;
  vocabId?: string;
  highlight?: boolean;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface VocabSegmentationOptions {
  lang?: string;
  wordSegmentation?: 'whitespace' | 'segmenter';
  stripArticlePattern?: string;
}

type LessonTerm = Omit<LessonVocabItem, 'meaningZh'> & { meaningZh?: string };

/** Match literal surface forms, falling back to an article-free lemma. */
export function segmentTextWithVocab(
  text: string, vocab: readonly LessonTerm[], options: VocabSegmentationOptions = {},
): TextSegmentChunk[] {
  if (!text || vocab.length === 0) return [{ text }];

  const profile = getLanguageProfile(options.lang ?? 'de');
  const article = options.stripArticlePattern ?? profile.stripArticlePattern;
  let strip: RegExp | undefined;
  try {
    if (article) strip = new RegExp(article, 'iu');
  } catch {
    // A malformed custom profile should still allow exact lemma matching.
  }
  const formToVocabId = new Map<string, string>();
  const patterns: string[] = [];

  for (const item of vocab) {
    const forms =
      item.surfaceForms && item.surfaceForms.length > 0
        ? item.surfaceForms
        : [(strip ? item.lemma.replace(strip, '') : item.lemma).replace(/\s*\([^)]*\)$/, '').trim()];
    for (const f of forms) {
      if (!f) continue;
      formToVocabId.set(f.toLowerCase(), item.id);
      patterns.push(f);
    }
  }

  if (patterns.length === 0) return [{ text }];
  // Match longer phrases first
  patterns.sort((a, b) => b.length - a.length);

  const words = '(' + patterns.map(escapeRegExp).join('|') + ')';
  const continuous = (options.wordSegmentation ?? profile.wordSegmentation) === 'segmenter';
  const re = new RegExp(continuous ? words : String.raw`(?<![\p{L}\p{N}_])${words}(?![\p{L}\p{N}_])`, 'giu');
  const parts = text.split(re);
  const chunks: TextSegmentChunk[] = [];
  for (const part of parts) {
    if (!part) continue;
    const matchId = formToVocabId.get(part.toLowerCase());
    if (matchId) {
      chunks.push({ text: part, vocabId: matchId });
    } else {
      chunks.push({ text: part });
    }
  }
  return chunks;
}

/**
 * Split a sentence to highlight a target substring (in pure black bold/underline).
 */
export function segmentTextWithHighlight(text: string, span?: string): TextSegmentChunk[] {
  if (!text || !span) return [{ text }];
  const idx = text.toLowerCase().indexOf(span.toLowerCase());
  if (idx === -1) return [{ text }];
  const chunks: TextSegmentChunk[] = [];
  if (idx > 0) chunks.push({ text: text.slice(0, idx) });
  chunks.push({ text: text.slice(idx, idx + span.length), highlight: true });
  if (idx + span.length < text.length) chunks.push({ text: text.slice(idx + span.length) });
  return chunks;
}

/** German v1 cards have always been keyed by the bare lesson term ID. */
export function vocabStorageKey(itemId: string, targetLang?: string): string {
  const lang = (targetLang || 'de').trim().toLowerCase();
  if (lang === 'de' || itemId.startsWith(`${lang}:`)) return itemId;
  return `${lang}:${itemId}`;
}

/** Create a new VocabEntry from a lesson vocab item + source sentence reference. */
export function createVocabEntryFromLesson(
  item: LessonTerm & LanguagePair,
  source: Omit<VocabSourceRef, 'sentenceDe' | 'translationZh'> & Partial<VocabSourceRef>,
  now: Date | LanguagePair = new Date(),
  options: LanguagePair | string = {},
  nativeLang?: string,
): VocabEntry {
  const date = now instanceof Date ? now : new Date();
  const languages = !(now instanceof Date) ? now : typeof options === 'string'
    ? { targetLang: options, nativeLang } : options;
  const iso = date.toISOString();
  const targetLang = languages.targetLang ?? item.targetLang ?? 'de';
  return {
    id: vocabStorageKey(item.id, targetLang),
    lemma: item.lemma,
    reading: item.reading,
    targetLang,
    nativeLang: languages.nativeLang ?? item.nativeLang ?? 'zh-CN',
    pos: item.pos,
    morphology: item.morphology,
    ...normalizeVocabFields(item),
    sources: [{ ...source, ...normalizeSourceFields(source) }],
    fsrs: createInitialFsrsCard(date),
    createdAt: iso,
    updatedAt: iso,
  };
}

export const GRAMMAR_CATEGORY_LABELS = getGrammarCategoryMap('de', 'zh');
