import { describe, expect, it } from 'vitest';
import { formatMastheadDate, formatMonthGroup, segmentTextWithVocab } from '../src/lib/format';

const term = { id: 'sein', lemma: 'sein', pos: 'Verb', meaningZh: '是' };

describe('German vocabulary highlighting', () => {
  it('rejects matches inside Unicode words, numbers and identifiers on either side', () => {
    const text = 'Dasein Seinige äsein seinü ßsein sein中 中sein 3sein sein₁ _sein sein_';
    expect(segmentTextWithVocab(text, [term])).toEqual([{ text }]);
  });

  it('preserves punctuation and the longest literal phrase, ignoring case', () => {
    const text = '„SEIN“, frei sein! ÄUßERST (gut) — sein.';
    const chunks = segmentTextWithVocab(text, [
      term,
      { ...term, id: 'frei', surfaceForms: ['frei', 'frei sein'] },
      { ...term, id: 'gut', surfaceForms: ['äußerst (gut)'] },
    ]);
    expect(chunks.map(c => c.text).join('')).toBe(text);
    expect(chunks.filter(c => c.vocabId)).toEqual([
      { text: 'SEIN', vocabId: 'sein' },
      { text: 'frei sein', vocabId: 'frei' },
      { text: 'ÄUßERST (gut)', vocabId: 'gut' },
      { text: 'sein', vocabId: 'sein' },
    ]);
  });
});

describe('multi-language vocabulary highlighting', () => {
  it('highlights vocabulary inside continuous Japanese text in segmenter mode', () => {
    const text = '東京の朝はとても静かで、経済成長が話題になっている。';
    const chunks = segmentTextWithVocab(
      text,
      [
        { id: 'keizai', lemma: '経済', pos: '名詞', meaning: 'economy' },
        { id: 'keizai-seichou', lemma: '経済成長', pos: '名詞', meaning: 'economic growth' },
        { id: 'shizuka', lemma: '静か', pos: 'な形容詞', meaning: 'quiet' },
      ],
      { lang: 'ja', wordSegmentation: 'segmenter' },
    );
    expect(chunks.map(c => c.text).join('')).toBe(text);
    expect(chunks.filter(c => c.vocabId)).toEqual([
      { text: '静か', vocabId: 'shizuka' },
      { text: '経済成長', vocabId: 'keizai-seichou' },
    ]);
  });

  it('strips French and Spanish articles from lemmas when surfaceForms are omitted', () => {
    const frText = 'La transition soutient économie et énergie sur le marché.';
    const frChunks = segmentTextWithVocab(
      frText,
      [
        { id: 'marche', lemma: 'le marché', pos: 'nom', meaning: 'market' },
        { id: 'economie', lemma: "l'économie", pos: 'nom', meaning: 'economy' },
        { id: 'energie', lemma: 'l’énergie', pos: 'nom', meaning: 'energy' },
        { id: 'transition', lemma: 'la transition', pos: 'nom', meaning: 'transition' },
      ],
      { lang: 'fr' },
    );
    expect(frChunks.map(c => c.text).join('')).toBe(frText);
    expect(frChunks.filter(c => c.vocabId)).toEqual([
      { text: 'transition', vocabId: 'transition' },
      { text: 'économie', vocabId: 'economie' },
      { text: 'énergie', vocabId: 'energie' },
      { text: 'marché', vocabId: 'marche' },
    ]);

    const esText = 'Necesitamos crecimiento y reformas urgentes en el país.';
    const esChunks = segmentTextWithVocab(
      esText,
      [
        { id: 'crecimiento', lemma: 'el crecimiento', pos: 'sustantivo', meaning: 'growth' },
        { id: 'reformas', lemma: 'las reformas', pos: 'sustantivo', meaning: 'reforms' },
        { id: 'pais', lemma: 'el país', pos: 'sustantivo', meaning: 'country' },
      ],
      { lang: 'es' },
    );
    expect(esChunks.map(c => c.text).join('')).toBe(esText);
    expect(esChunks.filter(c => c.vocabId)).toEqual([
      { text: 'crecimiento', vocabId: 'crecimiento' },
      { text: 'reformas', vocabId: 'reformas' },
      { text: 'país', vocabId: 'pais' },
    ]);
  });
});

describe('multi-language masthead and month group dates', () => {
  it('preserves German editorial date formatting and formats other languages via Intl', () => {
    expect(formatMastheadDate('2026-12-16', 'de')).toBe('MI, 16. DEZ 2026');
    expect(formatMonthGroup('2026-12-16', 'de')).toBe('DEZEMBER 2026');

    expect(formatMastheadDate('2026-12-16', 'en')).toContain('2026');
    expect(formatMastheadDate('2026-12-16', 'en')).toContain('16');
    expect(formatMonthGroup('2026-12-16', 'en')).toBe('December 2026');

    expect(formatMastheadDate('2026-12-16', 'ja')).toContain('2026');
    expect(formatMonthGroup('2026-12-16', 'ja')).toContain('2026');
    expect(formatMonthGroup('2026-12-16', 'ja')).toContain('12');

    expect(formatMonthGroup('2026-12-16', 'fr').toLowerCase()).toContain('décembre');
    expect(formatMonthGroup('2026-12-16', 'es').toLowerCase()).toContain('diciembre');

    expect(formatMastheadDate('not-a-date', 'en')).toBe('not-a-date');
    expect(formatMonthGroup('not-a-date', 'ja')).toBe('not-a-date');
  });
});
