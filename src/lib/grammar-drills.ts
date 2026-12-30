import type { DictationGrammarErrorRef, GrammarOccurrence, LanguageProfile, LessonContent } from './types';

/** Reading occurrences may contain a whole article. Prefer the annotated
 * passage, then a whole token elsewhere when an older highlight is missing. */
export function clozeIndex(
  sentence: string, target: string, highlight: string, segmentation: LanguageProfile['wordSegmentation'],
): number {
  if (!target) return -1;
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const span = highlight?.trim();
  const start = span ? sentence.search(new RegExp(escape(span), 'iu')) : -1;
  const wholeWords = segmentation === 'whitespace';
  const left = wholeWords && /^[\p{L}\p{M}\p{N}_]/u.test(target) ? String.raw`(?<![\p{L}\p{M}\p{N}_])` : '';
  const right = wholeWords && /[\p{L}\p{M}\p{N}_]$/u.test(target) ? String.raw`(?![\p{L}\p{M}\p{N}_])` : '';
  const pattern = new RegExp(left + escape(target) + right, 'giu');
  let first = -1;
  for (const match of sentence.matchAll(pattern)) {
    if (first < 0) first = match.index;
    if (start < 0 || (match.index >= start && match.index + target.length <= start + span.length)) return match.index;
  }
  return first;
}

type DrillSource = GrammarOccurrence & { mistake: boolean };

function canonicalText(text?: string): string {
  return text?.normalize('NFC').trim().replace(/\s+/g, ' ') ?? '';
}

// Resolve notes before deduplication. One segment can contain several
// different cloze targets for the same rule.
export function buildDrillCorpus(
  occurrences: GrammarOccurrence[],
  errors: DictationGrammarErrorRef[],
  lessons: Record<string, LessonContent>,
): DrillSource[] {
  const corpus: DrillSource[] = [];
  const ids = new Set<string>();
  const targets = new Set<string>();
  const passage = (source: { lessonId: string; segmentIndex?: number }) =>
    JSON.stringify([source.lessonId, source.segmentIndex]);
  const mistakes = new Map(errors.map(error => [passage(error), error]));
  const covered = new Set<string>();
  function add(occ: GrammarOccurrence, mistake: boolean) {
    const key = JSON.stringify([
      occ.lessonId, occ.segmentIndex, canonicalText(occ.highlightSpan), canonicalText(occ.clozeTarget),
    ]);
    if (ids.has(occ.id) || targets.has(key)) return;
    ids.add(occ.id);
    targets.add(key);
    const sentence = occ.sentence ?? occ.sentenceDe;
    const translation = occ.translation ?? occ.translationZh;
    const clozeHint = occ.clozeHint ?? occ.clozeHintZh;
    corpus.push({
      ...occ, sentence, sentenceDe: sentence, translation, translationZh: translation,
      clozeHint, clozeHintZh: clozeHint, mistake,
    });
  }
  for (const occ of occurrences) {
    const key = passage(occ);
    covered.add(key);
    add(occ, mistakes.has(key));
  }
  for (const [key, error] of mistakes) {
    const lesson = lessons[error.lessonId];
    const segment = lesson?.type === 'listening' ? lesson.segments.find(item => item.index === error.segmentIndex) : null;
    const notes = segment?.grammarNotes?.filter(item => item.ruleId === error.ruleId) ?? [];
    if (!notes.length && covered.has(key)) continue;
    const sentence = (segment?.text ?? segment?.textDe)?.trim() || (error.sentence ?? error.sentenceDe).trim();
    const translation = segment?.translation ?? segment?.translationZh ?? '';
    // A dictation error without lesson metadata still supports a whole-sentence drill.
    for (const [index, note] of (notes.length ? notes : [null]).entries()) {
      add({
        id: index ? `${error.id}:${index}` : error.id,
        lessonType: 'listening', lessonId: error.lessonId, segmentIndex: error.segmentIndex,
        sentenceDe: sentence, translationZh: translation, highlightSpan: note?.highlightSpan ?? '',
        clozeTarget: note?.clozeTarget?.trim() || note?.highlightSpan?.trim() || sentence,
        clozeHint: note?.clozeHint ?? note?.clozeHintZh,
      }, true);
    }
  }
  return corpus;
}
