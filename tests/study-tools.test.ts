import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ARTICLE_MASK_STORAGE_KEY, buildRubyRuns, buildVocabTsv, detectArticleGender, FURIGANA_STORAGE_KEY,
  furiganaStore, getDictionaryLinks, getReadingAidMeta, hasKanji, isKana, maskLeadingArticle,
  readingAidStore, stripLeadingArticle,
} from '../src/lib/study-tools';
import { createInitialFsrsCard } from '../src/lib/fsrs';
import { getLanguageProfile } from '../src/lib/languages';
import type { LanguageProfile, VocabEntry } from '../src/lib/types';

afterEach(() => vi.unstubAllGlobals());

function mockStorage() {
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  });
  return saved;
}

function reloadTools() {
  vi.resetModules();
  return import('../src/lib/study-tools');
}

describe('reading aid metadata', () => {
  it('shares the original toggle and falls back to localized furigana for Japanese', () => {
    expect(readingAidStore).toBe(furiganaStore);
    expect(getReadingAidMeta({ ...getLanguageProfile('ja'), code: 'ja-JP', readingAid: null }, 'zh'))
      .toEqual({ display: 'ruby', label: '振假名' });
  });

  it.each(['de', 'en', 'fr', 'es', 'zh-TW', 'pl'])('requires an explicit ruby profile for %s', code => {
    expect(getReadingAidMeta(getLanguageProfile(code), 'en')).toBeNull();
  });

  it('ignores retired display modes in cached profiles', () => {
    const cached = JSON.parse('{"display":"inline","label":{"zh":"旧","en":"Old"}}');
    expect(getReadingAidMeta({ ...getLanguageProfile('en'), readingAid: cached }, 'en')).toBeNull();
  });

  it('prefers configured ruby labels, then English and Chinese', () => {
    const label = { zh: '拼音', en: 'Pinyin', es: 'Lectura' };
    const profile: LanguageProfile = { ...getLanguageProfile('zh'), readingAid: { display: 'ruby', label } };
    expect(getReadingAidMeta(profile, 'es')).toEqual({ display: 'ruby', label: 'Lectura' });
    expect(getReadingAidMeta(profile, 'fr')?.label).toBe('Pinyin');
    label.en = '';
    expect(getReadingAidMeta(profile, 'de')?.label).toBe('拼音');
  });
});

describe('article gender and flashcard masking', () => {
  it.each([
    ['de', 'DER', 'Tisch', 'M', '阳性'],
    ['de', 'die', 'Tür', 'F', '阴性'],
    ['de', 'das', 'Buch', 'N', '中性'],
    ['fr', 'le', 'livre', 'M', '阳性'],
    ['fr', 'une', 'école', 'F', '阴性'],
    ['fr', 'L’', 'eau', 'M/F', '阳性/阴性'],
    ['es', 'el', 'libro', 'M', '阳性'],
    ['es', 'las', 'mañanas', 'F', '阴性'],
  ])('recognizes %s %s for current and legacy profiles', (lang, article, bareTerm, code, label) => {
    const profile = getLanguageProfile(lang);
    const lemma = '  ' + article + (article.endsWith('’') ? '' : '   ') + bareTerm + '  ';
    for (const articleGender of [profile.articleGender, undefined, null]) {
      const current = { ...profile, articleGender };
      expect(detectArticleGender(lemma, current, 'zh')).toEqual({ code, label, article, bareTerm });
      expect(maskLeadingArticle(lemma, current)).toEqual({ masked: '___ ' + bareTerm, bareTerm, hasArticle: true });
    }
  });

  it('skips invalid patterns, respects custom rule order and falls back to English or the gender code', () => {
    const label = { zh: '阴性', en: 'Feminine', es: 'Femenino' };
    const articles = [
      { pattern: '[', code: 'invalid', label },
      { pattern: '^', code: 'empty', label },
      { pattern: '^la\\s+', code: 'F', label },
      { pattern: '^l[ao]\\s+', code: 'other', label: { en: '', zh: '其他' } },
    ];
    const profile = { ...getLanguageProfile('de'), articleGender: { articles } };
    expect(detectArticleGender('La casa', profile, 'es'))
      .toEqual({ code: 'F', label: 'Femenino', article: 'La', bareTerm: 'casa' });
    expect(detectArticleGender('La casa', profile, 'fr')?.label).toBe('Feminine');
    expect(detectArticleGender('lo zio', profile, 'fr')?.label).toBe('other');
    expect(detectArticleGender('der Tisch', profile, 'en')).toBeNull();
  });

  it.each([
    ['de', 'die'], ['de', 'Dichtung'], ['fr', "l'"], ['es', '  mañana  '], ['en', 'the sun'], ['ja', '太陽'],
  ])('preserves %s terms with no leading article and noun (%s)', (lang, lemma) => {
    const profile = getLanguageProfile(lang);
    expect(detectArticleGender(lemma, profile, 'en')).toBeNull();
    expect(maskLeadingArticle(lemma, profile)).toEqual({ masked: lemma, bareTerm: lemma, hasArticle: false });
  });

  it('starts enabled and persists independently of reading aids, notifying once per change', async () => {
    const saved = mockStorage();
    const tools = await reloadTools();
    const seen: boolean[] = [];
    const unsubscribe = tools.articleMaskStore.subscribe(value => seen.push(value));
    tools.setArticleMaskEnabled(false);
    tools.setArticleMaskEnabled(false);
    expect(ARTICLE_MASK_STORAGE_KEY).toBe('lingualab:mask-article');
    expect(saved.get(ARTICLE_MASK_STORAGE_KEY)).toBe('false');
    expect(tools.getFuriganaEnabled()).toBe(true);
    expect((await reloadTools()).getArticleMaskEnabled()).toBe(false);
    unsubscribe();
    tools.setArticleMaskEnabled(true);
    expect(seen).toEqual([true, false]);
  });

  it('keeps article masking in memory when storage is blocked', async () => {
    const blocked = () => { throw new Error('blocked'); };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
    const tools = await reloadTools();
    tools.setArticleMaskEnabled(false);
    expect(tools.getArticleMaskEnabled()).toBe(false);
  });
});

describe('furigana', () => {
  it('recognizes kanji, the repetition mark and both kana scripts', () => {
    expect(hasKanji('かな㐀')).toBe(true);
    expect(hasKanji('々')).toBe(true);
    expect(hasKanji('コーヒー')).toBe(false);
    expect(isKana('ひらがなカタカナコーヒー')).toBe(true);
    expect(isKana('かな漢字')).toBe(false);
    expect(isKana('')).toBe(false);
  });

  it('keeps compounds intact and aligns prefix, internal kana and okurigana', () => {
    expect(buildRubyRuns('習慣', ' シュウカン ')).toEqual([{ text: '習慣', ruby: 'しゅうかん' }]);
    expect(buildRubyRuns('書き出す', 'かきだす')).toEqual([
      { text: '書', ruby: 'か' }, { text: 'き' }, { text: '出', ruby: 'だ' }, { text: 'す' },
    ]);
    expect(buildRubyRuns('向き合う', 'むきあう', '向き合う')).toEqual([
      { text: '向', ruby: 'む' }, { text: 'き' }, { text: '合', ruby: 'あ' }, { text: 'う' },
    ]);
    expect(buildRubyRuns('お茶', 'おちゃ')).toEqual([{ text: 'お' }, { text: '茶', ruby: 'ちゃ' }]);
  });

  it('uses the dictionary reading for a stable stem only', () => {
    expect(buildRubyRuns('整理される', 'せいりする', '整理する')).toEqual([
      { text: '整理', ruby: 'せいり' }, { text: 'される' },
    ]);
    expect(buildRubyRuns('書き出した', 'かきだす', '書き出す')).toEqual([
      { text: '書', ruby: 'か' }, { text: 'き' }, { text: '出', ruby: 'だ' }, { text: 'した' },
    ]);
    expect(buildRubyRuns('食べた', 'たべる', '食べる')).toEqual([{ text: '食', ruby: 'た' }, { text: 'べた' }]);
    expect(buildRubyRuns('整理した', 'せいり', '整理')).toEqual([{ text: '整理', ruby: 'せいり' }, { text: 'した' }]);
  });

  it.each([
    ['かな', 'かな'], ['こない', 'くる', '来る'], ['来た', 'くる', '来る'], ['行った', 'いく', '行く'],
    ['行った', 'いった', '行く'], ['整理した', 'せいり', '整理する'], ['読んだ', 'かく', '書く'],
    ['整理', null], ['整理', '  '], ['整理', 'seiri'], ['書き出す', 'かききだす'], ['読む', 'む'],
  ])('leaves %s alone without an unambiguous reading', (text, reading, lemma?: string) => {
    expect(buildRubyRuns(text, reading, lemma)).toEqual([{ text }]);
  });

  it('defaults on, persists changes, and stops notifying after unsubscribe', async () => {
    const saved = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    });
    vi.resetModules();
    const { furiganaStore, setFuriganaEnabled } = await import('../src/lib/study-tools');
    const seen: boolean[] = [];
    const unsubscribe = furiganaStore.subscribe(enabled => seen.push(enabled));
    setFuriganaEnabled(false);
    setFuriganaEnabled(false);
    expect(saved.get(FURIGANA_STORAGE_KEY)).toBe('false');
    vi.resetModules();
    expect((await import('../src/lib/study-tools')).getFuriganaEnabled()).toBe(false);
    unsubscribe();
    setFuriganaEnabled(true);
    expect(seen).toEqual([true, false]);
  });

  it('keeps a session preference when storage is blocked', async () => {
    const blocked = () => { throw new Error('private mode'); };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
    vi.resetModules();
    const tools = await import('../src/lib/study-tools');
    expect(tools.getFuriganaEnabled()).toBe(true);
    tools.setFuriganaEnabled(false);
    expect(tools.getFuriganaEnabled()).toBe(false);
  });
});

describe('dictionary links', () => {
  it('uses the profile article and only valid HTTPS query templates, encoding each placeholder', () => {
    const dictionaries = [
      { id: 'one', label: 'One', urlTemplate: 'https://example.org/{q}?query={q}' },
      { id: 'http', label: 'HTTP', urlTemplate: 'http://example.org/{q}' },
      { id: 'script', label: 'Script', urlTemplate: 'javascript:alert("{q}")' },
      { id: 'space', label: 'Space', urlTemplate: 'https://example.org/ {q}' },
      { id: 'none', label: 'Missing', urlTemplate: 'https://example.org/' },
    ];
    const profile = { ...getLanguageProfile('it'), stripArticlePattern: '^il\\s+', dictionaries };
    const query = encodeURIComponent('caffè / tè?');
    expect(getDictionaryLinks(' IL caffè / tè? ', 'it', profile)).toEqual([
      { id: 'one', label: 'One', href: 'https://example.org/' + query + '?query=' + query },
    ]);
    expect(getDictionaryLinks('il tè', 'it', { ...profile, dictionaries: dictionaries.slice(1) })).toEqual([]);
    expect(getDictionaryLinks('il', 'it', { ...profile, stripArticlePattern: '^il$' })).toEqual([]);
  });

  it('falls back to the original stripping and links on invalid patterns and empty dictionary lists', () => {
    const profile = { ...getLanguageProfile('fr'), stripArticlePattern: '(' };
    for (const dictionaries of [undefined, null, []]) {
      expect(getDictionaryLinks('L’école', 'fr', { ...profile, dictionaries })).toEqual(getDictionaryLinks('école', 'fr'));
    }
  });

  it('leaves internal articles alone and honors a custom pattern even when it has no match', () => {
    const profile = { ...getLanguageProfile('fr'), stripArticlePattern: 'le\\s+', dictionaries: [] };
    expect(getDictionaryLinks('sous le soleil', 'fr', profile)[0].href).toContain('sous%20le%20soleil');
    expect(getDictionaryLinks('la mer', 'fr', profile)[0].href).toContain('la%20mer');
  });

  it.each([
    ['ja', '習慣', '習慣', ['Jisho', 'Weblio', 'Forvo']],
    ['de-AT', ' DER Fuß / Fuß? ', 'Fuß / Fuß?', ['DWDS', 'Duden', 'Wiktionary']],
    ['en', 'an ice cream', 'ice cream', ['Cambridge', 'Merriam-Webster']],
    ['fr', 'L’école', 'école', ['Larousse', 'WordReference']],
    ['es', 'las mañanas', 'mañanas', ['RAE', 'WordReference']],
    ['ko', '가 & 나', '가 & 나', ['Wiktionary', 'Forvo']],
  ] as const)('selects %s dictionaries and encodes only the cleaned lookup term', (lang, term, cleaned, labels) => {
    expect(stripLeadingArticle(term, lang)).toBe(cleaned);
    const links = getDictionaryLinks(term, lang);
    expect(links.map(link => link.label)).toEqual(labels);
    for (const { href } of links) {
      expect(href).toContain(encodeURIComponent(cleaned));
      expect(new URL(href).protocol).toBe('https:');
    }
  });

  it('preserves word prefixes and avoids sending empty queries', () => {
    expect(stripLeadingArticle("l'eau", 'fr')).toBe('eau');
    expect(stripLeadingArticle('theory', 'en')).toBe('theory');
    expect(getDictionaryLinks(' ', 'ja')).toEqual([]);
    expect(getDictionaryLinks('今日', 'ja')[2].href).toBe('https://forvo.com/search/%E4%BB%8A%E6%97%A5/ja/');
  });
});

describe('Anki export', () => {
  it('writes seven BOM-prefixed tab-separated fields and preserves v1 examples', () => {
    const entry: VocabEntry = {
      id: '1', lemma: '習慣', targetLang: 'ja', pos: 'noun', reading: 'しゅうかん',
      meaning: 'habit \t custom', meaningZh: '习惯', fsrs: createInitialFsrsCard(), createdAt: '', updatedAt: '',
      sources: [{
        lessonId: 'r', lessonType: 'reading', sentence: '毎朝の\r\n習慣', translation: 'morning\nroutine',
        sentenceDe: 'legacy', translationZh: 'legacy',
      }],
    };
    const legacy = {
      ...entry, targetLang: undefined, lemma: 'Buch', reading: undefined, meaning: undefined, meaningZh: '书',
      sources: [{ ...entry.sources[0], sentence: undefined, translation: undefined, sentenceDe: 'Ein Buch', translationZh: '一本书' }],
    };
    expect(buildVocabTsv([entry, legacy])).toBe(
      '\uFEFF習慣\tしゅうかん\tnoun\thabit custom\t毎朝の 習慣\tmorning routine\tlingualab::ja noun\n' +
      'Buch\t\tnoun\t书\tEin Buch\t一本书\tlingualab::de noun',
    );
    expect(buildVocabTsv([{ ...entry, sources: [] }]).split('\t')).toHaveLength(7);
    expect(buildVocabTsv([])).toBe('\uFEFF');
  });
});
