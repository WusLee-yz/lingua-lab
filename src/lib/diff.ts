// ============================================================================
// Proofreading Diff Engine — Dictation & Grammar Cloze Drill
// Spec (设计方案.md §4.2 & §4.5):
// - Ignores punctuation (.,;:!?„“"‚‘'()[]{}–—-…/)
// - Strict spelling and capitalization by default (German nouns)
// - Missing words use traditional editorial caret insertion (∧ below baseline
//   + missing word(s) centered above at 0.72em); consecutive missing words
//   are grouped into ONE independent inline-flex slot to prevent collisions.
// ============================================================================

import { usesWordSegmenter } from './languages';

export interface DiffOptions {
  lang?: string;
  wordSegmentation?: 'whitespace' | 'segmenter';
  caseSensitive?: boolean;
  diacriticHint?: boolean;
}

export type ProofDiffOptions = DiffOptions;

type StrictProofDiffOp =
  | { type: 'correct'; word: string }
  | { type: 'wrong'; userWord: string; expectedWord: string }
  | { type: 'missing'; expectedWords: string[] }
  | { type: 'extra'; userWord: string };

// Accent tokens also support the existing type/userWord/expectedWord rendering API.
export type ProofDiffOp =
  | (StrictProofDiffOp & { kind?: never })
  | { type: 'accent'; userWord: string; expectedWord: string; kind: 'accent'; text: string; expected: string };

export interface ProofDiffResult {
  ops: ProofDiffOp[];
  passed: boolean;
  totalExpected: number;
  correctCount: number;
  /** Accepted words that differ only in diacritics, included in correctCount. */
  accentCount: number;
  wrongCount: number;
  missingCount: number;
  extraCount: number;
}

// Keep compound words intact for display. Other punctuation separates words,
// including when the writer omits the space after a comma or dash.
const WORD_RE = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:[-\u00ad\u2010\u2011'’][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu;
const COMPOUND_PUNCTUATION_RE = /[-\u00ad\u2010\u2011'’]/g;

export function stripDiacritics(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');
}

export function tokenizeGermanForDiff(input: string): string[] {
  return input.normalize('NFC').match(WORD_RE) ?? [];
}

export function tokenizeTextForDiff(input: string, options: DiffOptions = {}): string[] {
  if (options.wordSegmentation !== 'segmenter' && !usesWordSegmenter(options.lang ?? '')) {
    return tokenizeGermanForDiff(input);
  }
  const text = input.normalize('NFC');
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    try {
      const segmenter = new Intl.Segmenter(options.lang ?? 'ja', { granularity: 'word' });
      return Array.from(segmenter.segment(text)).filter(part => part.isWordLike).map(part => part.segment);
    } catch {
      // The runtime may reject a custom language code.
    }
  }
  return text.match(/[^\p{P}\s]/gu) ?? [];
}

function isSingleLetterEdit(expected: string, actual: string): boolean {
  if (Math.min(expected.length, actual.length) < 3 || Math.abs(expected.length - actual.length) > 1) {
    return false;
  }
  let index = 0;
  while (index < expected.length && expected[index] === actual[index]) index++;
  return expected.slice(index + Number(expected.length >= actual.length))
    === actual.slice(index + Number(actual.length >= expected.length));
}

/**
 * Compute optimal word-level alignment (Levenshtein DP with case-insensitive
 * substitution preference so e.g. "bürger" aligns as a substitution for "Bürger"
 * rather than delete + insert).
 */
export function computeProofDiff(expectedText: string, userInput: string, options: DiffOptions = {}): ProofDiffResult {
  const expected = tokenizeTextForDiff(expectedText, options);
  const actual = tokenizeTextForDiff(userInput, options);
  const spelling = (word: string) => {
    const plain = word.replace(COMPOUND_PUNCTUATION_RE, '');
    return options.caseSensitive === false ? plain.toLowerCase() : plain;
  };
  const expectedSpelling = expected.map(spelling);
  const actualSpelling = actual.map(spelling);
  const expectedKeys = options.diacriticHint ? expectedSpelling.map(stripDiacritics) : expectedSpelling;
  const actualKeys = options.diacriticHint ? actualSpelling.map(stripDiacritics) : actualSpelling;

  const m = expected.length;
  const n = actual.length;
  // Break ties in favor of exact matches without letting a long run of accents
  // outweigh even the smallest difference in ordinary edit costs (0.05).
  const accentCost = 0.01 / (m + 1);

  // DP cost matrix
  // Match exact: 0
  // Prefer pairing similar words when a typo and an adjacent omission occur together.
  // Delete (missing expected word): 1.0
  // Insert (extra user word): 1.0
  // Note: 1.4 < 1.0 + 1.0 (2.0), so aligned wrong words prefer 'wrong' over 'missing'+'extra'.
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  const back: Array<Array<'M' | 'S' | 'D' | 'I'>> = Array.from({ length: m + 1 }, () =>
    new Array<'M' | 'S' | 'D' | 'I'>(n + 1).fill('M'),
  );

  for (let i = 1; i <= m; i++) {
    dp[i][0] = i;
    back[i][0] = 'D';
  }
  for (let j = 1; j <= n; j++) {
    dp[0][j] = j;
    back[0][j] = 'I';
  }

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const expWord = expectedSpelling[i - 1];
      const actWord = actualSpelling[j - 1];
      const matches = expectedKeys[i - 1] === actualKeys[j - 1];

      let subCost: number;
      if (matches) {
        subCost = expWord === actWord ? 0 : accentCost;
      } else if (expWord.toLowerCase() === actWord.toLowerCase()) {
        subCost = 1.05; // Strongly prefer aligning capitalization errors
      } else if (isSingleLetterEdit(expWord, actWord)) {
        subCost = 1.2;
      } else {
        subCost = 1.4; // Prefer substituting aligned typos over missing + extra
      }

      const diag = dp[i - 1][j - 1] + subCost;
      const del = dp[i - 1][j] + 1.0;
      const ins = dp[i][j - 1] + 1.0;

      if (diag <= del && diag <= ins) {
        dp[i][j] = diag;
        back[i][j] = matches ? 'M' : 'S';
      } else if (del <= ins) {
        dp[i][j] = del;
        back[i][j] = 'D';
      } else {
        dp[i][j] = ins;
        back[i][j] = 'I';
      }
    }
  }

  // Backtrack raw ops
  const rawOps: ProofDiffOp[] = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    const move = back[i][j];
    if (i > 0 && j > 0 && move === 'M') {
      const expectedWord = expected[i - 1];
      if (expectedSpelling[i - 1] === actualSpelling[j - 1]) {
        rawOps.push({ type: 'correct', word: expectedWord });
      } else {
        const userWord = actual[j - 1];
        rawOps.push({ type: 'accent', userWord, expectedWord, kind: 'accent', text: userWord, expected: expectedWord });
      }
      i--;
      j--;
    } else if (i > 0 && j > 0 && move === 'S') {
      rawOps.push({ type: 'wrong', userWord: actual[j - 1], expectedWord: expected[i - 1] });
      i--;
      j--;
    } else if (i > 0 && (j === 0 || move === 'D')) {
      rawOps.push({ type: 'missing', expectedWords: [expected[i - 1]] });
      i--;
    } else {
      rawOps.push({ type: 'extra', userWord: actual[j - 1] });
      j--;
    }
  }
  rawOps.reverse();

  // Merge consecutive 'missing' ops into a single caret-insertion slot (设计方案.md §4.2)
  const ops: ProofDiffOp[] = [];
  for (const op of rawOps) {
    const prev = ops[ops.length - 1];
    if (op.type === 'missing' && prev && prev.type === 'missing') {
      prev.expectedWords.push(...op.expectedWords);
    } else {
      ops.push(op);
    }
  }

  let exactCount = 0;
  let accentCount = 0;
  let wrongCount = 0;
  let missingCount = 0;
  let extraCount = 0;

  for (const op of ops) {
    if (op.type === 'correct') exactCount++;
    else if (op.type === 'accent') accentCount++;
    else if (op.type === 'wrong') wrongCount++;
    else if (op.type === 'missing') missingCount += op.expectedWords.length;
    else if (op.type === 'extra') extraCount++;
  }

  const passed = wrongCount === 0 && missingCount === 0 && extraCount === 0 && expected.length > 0;

  const result = {
    ops,
    passed,
    totalExpected: expected.length,
    correctCount: exactCount + accentCount,
    accentCount,
    wrongCount,
    missingCount,
    extraCount,
  };
  // Keep the original serialized shape for strict callers while exposing a zero count.
  if (!options.diacriticHint) Object.defineProperty(result, 'accentCount', { enumerable: false });
  return result;
}
