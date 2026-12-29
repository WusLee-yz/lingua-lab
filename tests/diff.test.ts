import { describe, expect, it } from 'vitest';
import { computeProofDiff, stripDiacritics, tokenizeGermanForDiff, tokenizeTextForDiff, type ProofDiffOptions } from '../src/lib/diff';

describe('German proofreading diff', () => {
  it.each([
    ['„Grüße, Bürger!“, sagte sie.', 'Grüße Bürger sagte sie'],
    ['Ja;nein…vielleicht—später/nie.', 'Ja nein vielleicht später nie'],
    ['EU‑Staaten und E-Mail', 'EU-Staaten und EMail'],
    ['Heute geht’s los.', "Heute geht's los"],
    ['Öl übermäßig süß', 'O\u0308l u\u0308berma\u0308ßig su\u0308ß'],
    ['Äpfel und Öl', '  Äpfel\tund\nÖl  '],
  ])('accepts equivalent input for %s', (expected, input) => {
    expect(computeProofDiff(expected, input)).toMatchObject({
      passed: true,
      wrongCount: 0,
      missingCount: 0,
      extraCount: 0,
    });
  });

  it('keeps compounds intact in proofreading output', () => {
    expect(tokenizeGermanForDiff('„EU‑Staaten“: Förder-Antrag, geht’s?'))
      .toEqual(['EU‑Staaten', 'Förder-Antrag', 'geht’s']);
    expect(computeProofDiff('EU-Staaten', 'EU Staaten').passed).toBe(false);
  });

  it.each([
    ['Bürger', 'bürger'],
    ['schön', 'schon'],
    ['Straße', 'Strasse'],
    ['EU-Staaten', 'EU-staaten'],
  ])('marks strict spelling and capitalization for %s', (expectedWord, userWord) => {
    expect(computeProofDiff(expectedWord, userWord)).toMatchObject({
      passed: false,
      correctCount: 0,
      wrongCount: 1,
      ops: [{ type: 'wrong', expectedWord, userWord }],
    });
  });

  it('groups adjacent missing words and counts words separately from caret slots', () => {
    expect(computeProofDiff('Der sehr kluge Bürger geht heute früh nach Hause.', 'Der Bürger geht nach Hause'))
      .toEqual({
        ops: [
          { type: 'correct', word: 'Der' },
          { type: 'missing', expectedWords: ['sehr', 'kluge'] },
          { type: 'correct', word: 'Bürger' },
          { type: 'correct', word: 'geht' },
          { type: 'missing', expectedWords: ['heute', 'früh'] },
          { type: 'correct', word: 'nach' },
          { type: 'correct', word: 'Hause' },
        ],
        passed: false,
        totalExpected: 9,
        correctCount: 5,
        wrongCount: 0,
        missingCount: 4,
        extraCount: 0,
      });
  });

  it('aligns a typo with its own word beside an omission', () => {
    expect(computeProofDiff('Er läuft heute schnell.', 'Er lauft schnell').ops).toEqual([
      { type: 'correct', word: 'Er' },
      { type: 'wrong', userWord: 'lauft', expectedWord: 'läuft' },
      { type: 'missing', expectedWords: ['heute'] },
      { type: 'correct', word: 'schnell' },
    ]);
  });

  it('marks extra words between correctly aligned words', () => {
    expect(computeProofDiff('Er spricht Deutsch.', 'Er spricht auch Deutsch.')).toMatchObject({
      passed: false,
      extraCount: 1,
      ops: [
        { type: 'correct', word: 'Er' },
        { type: 'correct', word: 'spricht' },
        { type: 'extra', userWord: 'auch' },
        { type: 'correct', word: 'Deutsch' },
      ],
    });
  });

  it('handles a dictation longer than the 35-word input threshold', () => {
    const sentence = Array.from({ length: 80 }, (_, index) => `Abschnitt${index + 1}`).join(' ');
    expect(computeProofDiff(sentence, sentence)).toMatchObject({ passed: true, correctCount: 80 });
  });

  it.each(['', '   ', '… ! « »'])('groups an empty answer into one missing slot (%j)', (input) => {
    expect(computeProofDiff('Guten Morgen!', input)).toMatchObject({
      passed: false,
      missingCount: 2,
      ops: [{ type: 'missing', expectedWords: ['Guten', 'Morgen'] }],
    });
  });

  it('handles an empty or punctuation-only exercise without passing it', () => {
    expect(computeProofDiff('„…“', '')).toEqual({
      passed: false,
      ops: [],
      totalExpected: 0,
      correctCount: 0,
      wrongCount: 0,
      missingCount: 0,
      extraCount: 0,
    });
    expect(computeProofDiff('', 'Morgen!').ops).toEqual([{ type: 'extra', userWord: 'Morgen' }]);
  });
});

describe('opt-in dictation accent hints', () => {
  const hints: ProofDiffOptions = { diacriticHint: true };

  it('strips combining marks while preserving other letters, case and non-Latin text', () => {
    expect(stripDiacritics('Árbol cafe\u0301 español Straße œ 日本語')).toBe('Arbol cafe espanol Straße œ 日本語');
  });

  it.each([
    ['café', 'cafe'], ['español', 'espanol'], ['élève', 'eleve'], ['café', 'cafè'], ['ou', 'où'],
  ])('accepts %s typed as %s and reports one hint per word', (expected, text) => {
    const result = computeProofDiff(expected, text, hints);
    expect(result).toMatchObject({
      passed: true, correctCount: 1, accentCount: 1, wrongCount: 0, missingCount: 0, extraCount: 0,
      ops: [{ type: 'accent', userWord: text, expectedWord: expected }],
    });
    const accent = result.ops.find(op => op.kind === 'accent');
    expect(accent?.text).toBe(text);
    expect(accent?.expected).toBe(expected);
  });

  it('does not relax German spelling by default or with explicit strict mode', () => {
    const strict = computeProofDiff('schön', 'schon');
    expect(strict).toEqual(computeProofDiff('schön', 'schon', { diacriticHint: false }));
    expect(strict.accentCount).toBe(0);
    expect(strict).toMatchObject({
      passed: false, wrongCount: 1, missingCount: 0, extraCount: 0,
      ops: [{ type: 'wrong', userWord: 'schon', expectedWord: 'schön' }],
    });
  });

  it('applies the usual case, punctuation and Unicode normalization before assigning hints', () => {
    expect(computeProofDiff('Café', 'cafe', hints)).toMatchObject({ passed: false, wrongCount: 1, accentCount: 0 });
    const result = computeProofDiff('Café, l’école! Español', "cafe\u0301 L'ecole ESPANOL", {
      ...hints, caseSensitive: false,
    });
    expect(result).toMatchObject({
      passed: true, correctCount: 3, accentCount: 2,
      ops: [
        { type: 'correct', word: 'Café' },
        { type: 'accent', userWord: "L'ecole", expectedWord: 'l’école' },
        { type: 'accent', userWord: 'ESPANOL', expectedWord: 'Español' },
      ],
    });
  });

  it('aligns accent hints beside omissions, substitutions and extra words without passing real errors', () => {
    const result = computeProofDiff('un café très chaud et du thé', 'un cafe froid et du bon the', hints);
    expect(result).toMatchObject({
      passed: false, accentCount: 2, wrongCount: 1, missingCount: 1, extraCount: 1,
    });
    expect(result.ops.filter(op => op.kind === 'accent').map(op => op.expected)).toEqual(['café', 'thé']);
    expect(computeProofDiff('Straße', 'Strasse', hints)).toMatchObject({ passed: false, wrongCount: 1, accentCount: 0 });
    expect(computeProofDiff('', '', hints)).toMatchObject({ passed: false, accentCount: 0 });
  });

  it('prefers an exact neighbor over an avoidable accent hint', () => {
    expect(computeProofDiff('café cafe', 'café', hints)).toMatchObject({
      accentCount: 0, missingCount: 1,
      ops: [{ type: 'correct', word: 'café' }, { type: 'missing', expectedWords: ['cafe'] }],
    });
  });
});

describe('multi-language proofreading diff', () => {
  it('segments and diffs Japanese continuous text in segmenter mode', () => {
    const tokens = tokenizeTextForDiff('東京の朝は静かだ。', { lang: 'ja', wordSegmentation: 'segmenter' });
    expect(tokens.length).toBeGreaterThan(2);
    expect(tokens.join('')).toBe('東京の朝は静かだ');

    expect(computeProofDiff('東京の朝は、静かだ！', '東京の朝は静かだ', { lang: 'ja', wordSegmentation: 'segmenter' }))
      .toMatchObject({
        passed: true,
        wrongCount: 0,
        missingCount: 0,
        extraCount: 0,
      });

    const missing = computeProofDiff('今日は新しい本を読みました。', '今日は本を読みました', {
      lang: 'ja',
      wordSegmentation: 'segmenter',
    });
    expect(missing.passed).toBe(false);
    expect(missing.missingCount).toBeGreaterThan(0);
    expect(missing.ops.some(op => op.type === 'missing')).toBe(true);

    const wrong = computeProofDiff('猫が走る。', '犬が走る', { lang: 'ja' });
    expect(wrong.passed).toBe(false);
    expect(wrong.wrongCount).toBe(1);
    expect(wrong.ops).toContainEqual({ type: 'wrong', userWord: '犬', expectedWord: '猫' });

    const extra = computeProofDiff('雨が降る。', '冷たい雨が降る', { lang: 'ja', wordSegmentation: 'segmenter' });
    expect(extra.passed).toBe(false);
    expect(extra.extraCount).toBeGreaterThan(0);
  });

  it('supports case-insensitive English dictation while still catching spelling errors', () => {
    expect(computeProofDiff(
      "The European Central Bank's policy changed.",
      'the european central banks policy changed',
      { lang: 'en', caseSensitive: false },
    )).toMatchObject({
      passed: true,
      wrongCount: 0,
      missingCount: 0,
      extraCount: 0,
    });

    expect(computeProofDiff(
      'Economic growth requires patience.',
      'economic groth requires patience',
      { lang: 'en', caseSensitive: false },
    )).toMatchObject({
      passed: false,
      wrongCount: 1,
      ops: [
        { type: 'correct', word: 'Economic' },
        { type: 'wrong', userWord: 'groth', expectedWord: 'growth' },
        { type: 'correct', word: 'requires' },
        { type: 'correct', word: 'patience' },
      ],
    });

    // Strict case remains default when caseSensitive is omitted
    expect(computeProofDiff('Economic growth', 'economic growth', { lang: 'en' }).passed).toBe(false);
  });
});
