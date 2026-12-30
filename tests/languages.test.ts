import { afterEach, describe, expect, it, vi } from 'vitest';
import { isUiLocale, resolveUiLocaleFromLang, t, UI_LOCALES } from '../src/lib/i18n';
import {
  BUILTIN_LANGUAGE_PROFILES,
  getGrammarCategoryLabel,
  getGrammarCategoryMap,
  getLanguageProfile,
  getPublication,
  getTargetLanguageChrome,
  getTargetLanguagePublication,
  isDefaultSiteTitle,
  mergeLanguageProfiles,
  usesWordSegmenter,
} from '../src/lib/languages';
import { resolveBreadcrumbFromSearch } from '../src/lib/navigation';
import { createDefaultSiteConfig } from '../src/lib/adapter';
import type { LanguageProfile, UiLocale } from '../src/lib/types';

describe('interface locale resolution and preferences', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('accepts only supported locale codes and normalizes native-language variants', () => {
    expect(UI_LOCALES.map(({ code }) => code)).toEqual(['zh', 'en', 'ja', 'fr', 'es', 'de']);
    expect(UI_LOCALES.map(({ htmlLang }) => htmlLang)).toEqual(['zh-CN', 'en', 'ja', 'fr', 'es', 'de']);
    for (const { code } of UI_LOCALES) {
      expect(isUiLocale(code)).toBe(true);
      expect(isUiLocale(code + '-XX')).toBe(false);
      expect(resolveUiLocaleFromLang(` ${code.toUpperCase()}-XX `)).toBe(code);
    }
    for (const lang of ['ko', 'it-IT', 'eng', 'fry', 'esoteric', '', null, undefined]) {
      expect(isUiLocale(lang)).toBe(false);
      expect(resolveUiLocaleFromLang(lang)).toBeNull();
    }
  });

  it('does not overwrite a chosen interface when changing explanation language', async () => {
    vi.resetModules();
    const storage = { getItem: () => null, setItem: vi.fn() };
    vi.stubGlobal('localStorage', storage);
    const { setUiLocale, getUiLocale, languageLabel } = await import('../src/lib/i18n');
    const { syncUiLocaleToNativeLang } = await import('../src/lib/languages');
    syncUiLocaleToNativeLang('fr-CA');
    expect(getUiLocale()).toBe('fr');
    expect(storage.setItem).not.toHaveBeenCalled();
    setUiLocale('ja');
    syncUiLocaleToNativeLang('en-US');
    expect(getUiLocale()).toBe('ja');
    expect(languageLabel({ name: 'English', nativeName: 'English', code: 'en' }, 'en')).toBe('English');
  });

  it('prefers site defaults over browser language and preserves an explicit choice through reconfiguration', async () => {
    vi.resetModules();
    const storage = { getItem: () => 'invalid', setItem: vi.fn() };
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('navigator', { language: 'es-MX' });
    vi.stubGlobal('document', { documentElement: { lang: 'de' } });
    const { configureUiLocale, getUiLocale, setUiLocale, subscribeUiLocale } = await import('../src/lib/i18n');
    const changes: UiLocale[] = [];
    const unsubscribe = subscribeUiLocale(locale => changes.push(locale));
    const site = { mode: 'selfhost', defaultNativeLang: 'ko' } as const;
    configureUiLocale(site);
    expect(document.documentElement.lang).toBe('es');
    configureUiLocale({ ...site, defaultNativeLang: 'ja-JP' });
    expect(document.documentElement.lang).toBe('ja');
    setUiLocale('fr');
    expect(storage.setItem).toHaveBeenCalledWith('lingualab:ui-locale', 'fr');
    configureUiLocale(site);
    expect(document.documentElement.lang).toBe('fr');
    configureUiLocale({ mode: 'moengine', defaultNativeLang: 'ja' });
    expect(getUiLocale()).toBe('zh');
    expect(document.documentElement.lang).toBe('de');
    configureUiLocale(site);
    expect(getUiLocale()).toBe('fr');
    unsubscribe();
    setUiLocale('zh');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(changes).toEqual(['zh', 'es', 'ja', 'fr', 'zh', 'fr']);
  });

  it('reads a persisted preference without applying it to MoEngine or changing its page language', async () => {
    vi.resetModules();
    vi.stubGlobal('localStorage', { getItem: () => 'de' });
    vi.stubGlobal('document', { documentElement: { lang: 'de' } });
    const { configureUiLocale, getUiLocale } = await import('../src/lib/i18n');
    configureUiLocale({ mode: 'moengine', defaultNativeLang: 'en' });
    expect(getUiLocale()).toBe('zh');
    expect(document.documentElement.lang).toBe('de');
    configureUiLocale({ mode: 'selfhost', defaultNativeLang: 'ja' });
    expect(getUiLocale()).toBe('de');
  });

  it('syncs all supported native languages even with disabled storage, ignoring unsupported choices', async () => {
    vi.resetModules();
    const blocked = () => { throw new Error('blocked'); };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
    const { getUiLocale } = await import('../src/lib/i18n');
    const { syncUiLocaleToNativeLang } = await import('../src/lib/languages');
    for (const { code } of UI_LOCALES) {
      syncUiLocaleToNativeLang(code + '-XX');
      expect(getUiLocale()).toBe(code);
      syncUiLocaleToNativeLang('ko');
      expect(getUiLocale()).toBe(code);
    }
  });

  it('interpolates translated messages and falls back to English for unknown runtime locales', () => {
    expect(t('listening.segment', 'ja', { index: 2, total: 7 })).toBe('全7区間の2番目');
    expect(t('vocab.due', 'fr', { count: 5 })).toBe('À réviser · 5');
    expect(t('fsrs.again', 'es')).toBe('Otra vez');
    expect(t('grammar.watch', 'de')).toBe('Beobachten');
    expect(t('reading.words', 'ko' as UiLocale, { count: 12 })).toBe('Words · 12');
    for (const { code } of UI_LOCALES) {
      for (const key of ['auth.seedExamples', 'vocab.exportAnki', 'studio.inspectYouTube', 'studio.retryJob',
        'common.dictionaries', 'empty.due', 'fsrs.easy', 'grammar.unmastered'] as const) {
        expect(t(key, code)).not.toBe(key);
      }
    }
  });

  it('localizes all study aid controls and interpolates the accent count in each interface language', () => {
    const keys = [
      'common.furigana', 'readingAid.toggle', 'gender.maskArticles', 'gender.maskHint',
      'dictation.diacriticTolerant', 'dictation.diacriticStrict', 'studio.readingAid',
      'studio.dictionaries',
    ] as const;
    for (const { code } of UI_LOCALES) {
      for (const key of keys) {
        expect(t(key, code)).not.toBe(key);
        expect(t(key, code).trim()).not.toBe('');
      }
    }
    expect(UI_LOCALES.map(({ code }) => t('dictation.accentNote', code, { count: 2 }))).toEqual([
      '注意 2 处重音符号', 'Check 2 accent mark(s)', 'アクセント記号を 2 箇所確認',
      'Vérifiez 2 accent(s)', 'Revisa 2 tilde(s)', '2 Akzentzeichen prüfen',
    ]);
  });
});

describe('built-in language profiles', () => {
  it('provides all 5 built-in profiles with complete metadata', () => {
    expect(BUILTIN_LANGUAGE_PROFILES.map(p => p.code)).toEqual(['de', 'en', 'ja', 'fr', 'es']);

    const de = getLanguageProfile('de');
    expect(de).toMatchObject({
      code: 'de',
      name: 'German',
      nativeName: 'Deutsch',
      direction: 'ltr',
      wordSegmentation: 'whitespace',
      caseSensitiveDictation: true,
      fontFamily: 'serif-latin',
      stripArticlePattern: '^(der|die|das)\\s+',
    });

    const en = getLanguageProfile('en');
    expect(en).toMatchObject({
      code: 'en',
      wordSegmentation: 'whitespace',
      caseSensitiveDictation: false,
      fontFamily: 'serif-latin',
    });

    const ja = getLanguageProfile('ja');
    expect(ja).toMatchObject({
      code: 'ja',
      nativeName: '日本語',
      wordSegmentation: 'segmenter',
      caseSensitiveDictation: false,
      fontFamily: 'serif-cjk',
      defaultLevel: 'N3-N2',
    });

    const fr = getLanguageProfile('fr');
    expect(fr).toMatchObject({
      code: 'fr',
      nativeName: 'Français',
      wordSegmentation: 'whitespace',
      caseSensitiveDictation: false,
    });
    expect(fr.specialChars.lower).toContain('œ');

    const es = getLanguageProfile('es');
    expect(es).toMatchObject({
      code: 'es',
      nativeName: 'Español',
      wordSegmentation: 'whitespace',
      caseSensitiveDictation: false,
    });
    expect(es.specialChars.lower).toContain('ñ');

    for (const profile of BUILTIN_LANGUAGE_PROFILES) {
      if (profile.code === 'ja') expect(profile.readingAid?.display).toBe('ruby');
      else expect(profile.readingAid).toBeUndefined();
      expect(profile.dictionaries?.some(link => link.id === 'forvo')).toBe(true);
      expect(profile.grammarCategories.length).toBeGreaterThan(0);
      for (const cat of profile.grammarCategories) {
        expect(cat.label.zh).toBeTruthy();
        expect(cat.label.en).toBeTruthy();
      }
    }
  });

  it('resolves region subtags, whitespace and empty codes to built-in profiles', () => {
    expect(getLanguageProfile('de-AT').code).toBe('de');
    expect(getLanguageProfile('en-GB').code).toBe('en');
    expect(getLanguageProfile('ja-JP').code).toBe('ja');
    expect(getLanguageProfile('  FR-CA  ').code).toBe('fr');
    expect(getLanguageProfile('es-MX').code).toBe('es');
    expect(getLanguageProfile('').code).toBe('de');
  });
});

describe('custom profile merging and overrides', () => {
  const customKo: LanguageProfile = {
    code: 'ko',
    name: 'Korean',
    nativeName: '한국어',
    direction: 'ltr',
    wordSegmentation: 'whitespace',
    caseSensitiveDictation: false,
    specialChars: { lower: [], upper: [] },
    fontFamily: 'serif-cjk',
    defaultLevel: 'TOPIK II',
    levels: ['TOPIK I', 'TOPIK II'],
    captionLangs: ['ko', 'ko-KR'],
    whisperLang: 'ko',
    stripArticlePattern: '',
    grammarCategories: [
      { id: 'particles', label: { zh: '助词', en: 'Particles' } },
      { id: 'honorifics', label: { zh: '敬语', en: 'Honorifics' } },
    ],
    promptHints: 'Explain speech levels.',
  };

  it('merges custom profiles and lets custom entries override built-ins by code', () => {
    const customDe: LanguageProfile = {
      ...getLanguageProfile('de'),
      code: 'DE',
      defaultLevel: 'C1',
      promptHints: 'Focus on academic C1 style.',
    };

    const merged = mergeLanguageProfiles(BUILTIN_LANGUAGE_PROFILES, [customKo, customDe]);
    expect(merged.map(p => p.code.toLowerCase())).toEqual(['de', 'en', 'ja', 'fr', 'es', 'ko']);
    expect(merged.find(p => p.code.toLowerCase() === 'de')).toMatchObject({
      defaultLevel: 'C1',
      promptHints: 'Focus on academic C1 style.',
    });

    expect(getLanguageProfile('ko', [customKo]).nativeName).toBe('한국어');
    expect(getLanguageProfile('de', [customDe]).defaultLevel).toBe('C1');
  });
});

describe('unknown language fallbacks', () => {
  it('builds RTL fallback profiles for Arabic and other RTL scripts', () => {
    const ar = getLanguageProfile('ar');
    expect(ar).toMatchObject({
      code: 'ar',
      name: 'AR',
      nativeName: 'AR',
      direction: 'rtl',
      wordSegmentation: 'whitespace',
      caseSensitiveDictation: false,
      fontFamily: 'serif-rtl',
      whisperLang: 'ar',
      captionLangs: ['ar'],
    });
    expect(ar.grammarCategories).toEqual([
      { id: 'general', label: { zh: '综合语法', en: 'General Grammar' } },
    ]);

    expect(getLanguageProfile('ar-EG')).toMatchObject({
      code: 'ar-eg',
      direction: 'rtl',
      fontFamily: 'serif-rtl',
      captionLangs: ['ar-eg', 'ar'],
      whisperLang: 'ar',
    });
    expect(getLanguageProfile('he').direction).toBe('rtl');
    expect(getLanguageProfile('fa').direction).toBe('rtl');
  });

  it('selects segmenter and CJK font fallbacks for Chinese, Thai, Korean and Latin languages', () => {
    expect(usesWordSegmenter('ja')).toBe(true);
    expect(usesWordSegmenter('zh-TW')).toBe(true);
    expect(usesWordSegmenter('th')).toBe(true);
    expect(usesWordSegmenter('de')).toBe(false);

    expect(getLanguageProfile('zh-TW')).toMatchObject({
      direction: 'ltr',
      wordSegmentation: 'segmenter',
      fontFamily: 'serif-cjk',
      captionLangs: ['zh-tw', 'zh'],
      whisperLang: 'zh',
    });
    expect(getLanguageProfile('th')).toMatchObject({
      direction: 'ltr',
      wordSegmentation: 'segmenter',
      fontFamily: 'serif-latin',
    });
    expect(getLanguageProfile('ko')).toMatchObject({
      direction: 'ltr',
      wordSegmentation: 'whitespace',
      fontFamily: 'serif-cjk',
    });
    expect(getLanguageProfile('pt-BR')).toMatchObject({
      code: 'pt-br',
      direction: 'ltr',
      wordSegmentation: 'whitespace',
      fontFamily: 'serif-latin',
      captionLangs: ['pt-br', 'pt'],
      whisperLang: 'pt',
    });
  });
});

describe('grammar category maps and labels', () => {
  it('prefers native labels and falls back to English, Chinese and then the category ID', () => {
    const profile: LanguageProfile = {
      ...getLanguageProfile('ko'),
      grammarCategories: [
        { id: 'particles', label: { zh: '助词', en: 'Particles', ja: '助詞' } },
        { id: 'ending', label: { zh: '词尾', en: '' } },
        { id: 'other', label: { zh: '', en: '' } },
      ],
    };
    expect(getGrammarCategoryMap('ko', 'ja', [profile])).toEqual({
      all: 'すべて', particles: '助詞', ending: '词尾', other: 'other',
    });
    expect(getGrammarCategoryLabel('particles', 'ko', 'de', [profile])).toBe('Particles');
    expect(UI_LOCALES.map(({ code }) => getGrammarCategoryMap('ko', code).all))
      .toEqual(['全部', 'All', 'すべて', 'Tout', 'Todo', 'Alle']);
  });
  it('returns localized maps and labels in zh and en, with raw-id fallback', () => {
    const deZh = getGrammarCategoryMap('de', 'zh');
    expect(deZh.all).toBe('全部');
    expect(deZh.passive_alt).toBe('被动与替代');

    const deEn = getGrammarCategoryMap('de', 'en');
    expect(deEn.all).toBe('All');
    expect(deEn.passive_alt).toBe('Passive & Alternatives');

    expect(getGrammarCategoryLabel('particles', 'ja', 'zh')).toBe('助词');
    expect(getGrammarCategoryLabel('particles', 'ja', 'en')).toBe('Particles');
    expect(getGrammarCategoryLabel('ser_estar_por_para', 'es', 'en')).toBe('Ser vs. Estar & Por vs. Para');
    expect(getGrammarCategoryLabel('general', 'ar', 'zh')).toBe('综合语法');
    expect(getGrammarCategoryLabel('general', 'ar', 'en')).toBe('General Grammar');

    // Unknown or prototype property names fall back to raw ID without leaking Object.prototype
    expect(getGrammarCategoryLabel('unknown_cat', 'de', 'en')).toBe('unknown_cat');
    expect(getGrammarCategoryLabel('toString', 'de', 'en')).toBe('toString');
  });
});

describe('publication identity and UI chrome', () => {
  it.each([
    ['fr', 'Français'], ['en', 'English'], ['es', 'Español'], ['de', 'Deutsch'],
    ['ru', 'Русский'], ['el', 'Ελληνικά'], ['vi', 'Tiếng Việt'],
  ])('keeps the final Lab italic in the %s edition with Japanese UI', (lang, nativeName) => {
    const profiles = [{ ...getLanguageProfile(lang), nativeName }];
    const publication = getPublication({ ...createDefaultSiteConfig('selfhost'), profiles }, lang, 'ja');
    expect(publication).toMatchObject({
      siteTitle: nativeName + ' Lab', titleParts: { prefix: nativeName, italic: 'Lab' },
      displayDir: 'ltr', isCjkUi: true, isCjk: false, isRtl: false,
      cjkMasthead: false, rtlMasthead: false, uprightMasthead: false,
    });
  });

  it.each(['ja', 'zh', 'ko', 'ar'])('keeps a Latin custom title upright for the %s profile', lang => {
    const siteTitle = 'My Paper';
    const publication = getPublication({ ...createDefaultSiteConfig('selfhost'), siteTitle }, lang, 'en');
    const rtl = lang === 'ar';
    expect(publication).toMatchObject({
      isCjk: !rtl, isRtl: rtl, cjkMasthead: !rtl, rtlMasthead: rtl, uprightMasthead: true,
      displayDir: rtl ? 'rtl' : 'ltr', titleParts: { prefix: siteTitle, italic: '' },
    });
  });

  it.each([
    ['한국어 연구실', 'ltr'], ['中文 日报', 'ltr'], ['かな ラボ', 'ltr'],
    ['مختبر اللغة', 'rtl'], ['עיתון יומי', 'rtl'],
  ])('detects the script of “%s” independently of the edition', (siteTitle, displayDir) => {
    const publication = getPublication({ ...createDefaultSiteConfig('selfhost'), siteTitle }, 'en', 'fr');
    expect(publication).toMatchObject({
      isCjk: false, isRtl: false, cjkMasthead: displayDir === 'ltr', rtlMasthead: displayDir === 'rtl',
      displayDir, uprightMasthead: true, titleParts: { prefix: siteTitle, italic: '' },
    });
  });

  it.each([
    ['ja', '今日', '単語帳', '文法', 'アーカイブ', '管理'],
    ['fr', 'Aujourd’hui', 'Lexique', 'Grammaire', 'Archives', 'Studio'],
    ['es', 'Hoy', 'Vocabulario', 'Gramática', 'Archivo', 'Estudio'],
    ['de', 'Heute', 'Wortschatz', 'Grammatik', 'Archiv', 'Studio'],
  ] as const)('provides independent %s controls for the English edition', (locale, today, vocabulary, grammar, archive, studio) => {
    const site = createDefaultSiteConfig('selfhost');
    const publication = getPublication(site, 'en', locale);
    expect(publication.chrome.nav).toMatchObject({ today, vocabulary, grammar, archive, studio });
    expect(publication.chrome.sync.syncPending(7)).toContain('(7)');
    expect(publication).toMatchObject({
      displayLang: 'en', chromeLang: locale, isZhUi: false, isCjkUi: locale === 'ja', isCjk: false,
    });
    const legacy = getPublication({ ...site, mode: 'moengine' }, 'en', locale);
    expect(legacy).toMatchObject({ chromeLang: 'en', isCjkUi: false, isZhUi: false });
    expect(legacy.chrome).toBe(getTargetLanguageChrome('de'));
  });

  const navZh = { today: '今日', vocabulary: '词库', vocabShort: '词库', grammar: '语法', archive: '归档', studio: '管理' };
  const navEn = { today: 'Today', vocabulary: 'Vocabulary', vocabShort: 'Vocab', grammar: 'Grammar', archive: 'Archive', studio: 'Studio' };
  const modesEn = { LISTEN: 'LISTEN', DICTATE: 'DICTATE', SHADOW: 'SHADOW', RETELL: 'RETELL' };

  it.each([
    ['ja', '日本語ラボ', '日本語精読・精聴ジャーナル', '第001号', '第—号'],
    ['de', 'Deutsch Lab', 'SPRACHJOURNAL', 'Ausgabe 001', 'Ausgabe —'],
    ['en', 'English Lab', 'LANGUAGE JOURNAL', 'Issue 001', 'Issue —'],
    ['fr', 'Français Lab', 'JOURNAL DE LANGUE', 'N° 001', 'N° —'],
    ['es', 'Español Lab', 'DIARIO DE IDIOMAS', 'N.º 001', 'N.º —'],
  ])('keeps %s publication text independent of the UI', (lang, title, subtitle, issue, empty) => {
    const publication = getTargetLanguagePublication(lang);
    expect(publication).toMatchObject({ defaultTitle: title, subtitle });
    expect(publication.formatIssue()).toBe(empty);
    expect(publication.formatIssue(0)).toBe(empty);
    expect(isDefaultSiteTitle(' ' + title + ' ')).toBe(true);
    for (const locale of ['zh', 'en'] as const) {
      const chrome = getTargetLanguageChrome(lang, 'selfhost', locale);
      expect(chrome.defaultTitle).toBe(title);
      expect(chrome.defaultSubtitle).toBe(subtitle);
      expect(chrome.formatIssue(1)).toBe(issue);
      expect(chrome.nav).toEqual(locale === 'zh' ? navZh : navEn);
    }
  });

  it.each([
    ['zh', '读', '听', '词'], ['en', 'R', 'L', 'V'], ['ja', '読', '聴', '単'],
    ['fr', 'L', 'É', 'V'], ['es', 'L', 'E', 'V'], ['de', 'L', 'H', 'W'],
  ] as const)('keeps all three Study Log tracks distinct in %s and preserves MoEngine initials', (locale, reading, listening, vocabTrack) => {
    expect(getTargetLanguageChrome('ja', 'selfhost', locale)).toMatchObject({
      dispatchShort: { reading, listening }, vocabTrack,
    });
    expect(getTargetLanguageChrome('ja', 'moengine', locale)).toMatchObject({
      dispatchShort: { reading: 'R', listening: 'L' }, vocabTrack: 'V',
    });
  });

  it('uses Chinese controls by default for self-hosted editions', () => {
    const ja = getTargetLanguageChrome('ja', 'selfhost');
    expect(ja.modes).toEqual({ LISTEN: '精听', DICTATE: '听写', SHADOW: '跟读', RETELL: '复述' });
    expect(ja.sections).toEqual({
      reading: '精读', listening: '精听', studyLog: '学习记录 · 14天', vocabulary: '词库复习',
      grammar: '语法聚焦', recent: '最近课程', edition: '语言版本', all: '全部', setupKicker: '初始设置',
    });
    expect(ja.dispatchType).toEqual({ reading: '精读', listening: '精听' });
    expect(ja.sync.syncPending(3)).toBe('待同步 (3)');
    expect(getTargetLanguageChrome(' JA-jp ', 'selfhost', 'zh')).toEqual(ja);
  });

  it('uses English controls for a Japanese edition with English UI', () => {
    const ja = getTargetLanguageChrome('ja', 'selfhost', 'en');
    expect(ja.modes).toEqual(modesEn);
    expect(ja.sections).toEqual({
      reading: 'READING', listening: 'LISTENING', studyLog: 'STUDY LOG · 14 DAYS', vocabulary: 'VOCABULARY',
      grammar: 'GRAMMAR', recent: 'RECENT DISPATCHES', edition: 'EDITION', all: 'ALL', setupKicker: 'INSTANCE SETUP',
    });
    expect(ja.dispatchType).toEqual({ reading: 'Reading', listening: 'Listening' });
    expect(ja.sync.syncPending(3)).toBe('Sync (3)');
    expect(ja.sync.setup).toBe('SETUP');
    expect(ja.sync.sync).toBe('Sync');
  });

  it('recognizes built-in, legacy and custom profile defaults without matching arbitrary lab names', () => {
    const profiles = [{ ...getLanguageProfile('pl'), nativeName: 'Polski' }];
    const pl = getTargetLanguageChrome('pl', 'selfhost', 'zh', profiles);
    expect(pl.defaultTitle).toBe('Polski Lab');
    expect(pl.defaultSubtitle).toBe('Polski Journal');
    expect(pl.formatIssue(42)).toBe('Issue 042');
    expect(pl.nav).toEqual(navZh);
    for (const title of [' ', ' Lingua Lab ', '日本語ラボ', 'Polski Lab']) {
      expect(isDefaultSiteTitle(title, profiles)).toBe(true);
    }
    expect(isDefaultSiteTitle('Polski Lab')).toBe(false);
    expect(isDefaultSiteTitle('My Lab', profiles)).toBe(false);
  });

  it('keeps the locked Deutsch Lab defaults outside self-hosted mode', () => {
    const legacy = getTargetLanguageChrome('de', 'moengine');
    expect(getTargetLanguageChrome('ja')).toEqual(legacy);
    expect(getTargetLanguageChrome('fr', 'offline', 'en')).toEqual(legacy);
    expect(legacy.defaultTitle).toBe('Deutsch Lab');
    expect(legacy.defaultSubtitle).toBe('Sprachjournal');
    expect(legacy.nav).toEqual(navEn);
    expect(legacy.modes).toEqual(modesEn);
    expect(legacy.formatIssue(1)).toBe('Issue 001');
    expect(legacy.formatIssue(0)).toBe('Issue —');
    expect(legacy.sync.readOnly).toBe('READ-ONLY');
    expect(legacy.sync.sync).toBe('Sync');
    expect(legacy.sync.syncPending(5)).toBe('Sync (5)');
    expect(legacy.sections.setupKicker).toBe('INSTANCE SETUP · INITIALIZATION');
    expect(getPublication().pageTitle()).toBe('Today · Deutsch Lab');
    expect(getPublication({ ...createDefaultSiteConfig('moengine'), siteTitle: 'مختبر اللغة' }, 'ar', 'ja'))
      .toMatchObject({
        displayLang: 'de', displayDir: 'ltr', isRtl: false, uprightMasthead: false,
        titleParts: { prefix: 'Deutsch', italic: 'Lab' },
      });
  });

  it('switches default names and fixed subtitles across editions while keeping custom branding', () => {
    const config = { ...createDefaultSiteConfig('selfhost'), defaultTargetLang: 'ja', siteSubtitle: 'Old subtitle' };
    const ja = getPublication(config);
    expect(ja.cjkMasthead).toBe(true);
    expect(ja.pageTitle()).toBe('日本語ラボ');
    expect(ja.pageTitle(ja.chrome.nav.vocabulary)).toBe('日本語ラボ · 词库');
    expect(ja.siteSubtitle).toBe('日本語精読・精聴ジャーナル');
    const de = getPublication({ ...config, siteTitle: ja.siteTitle }, 'de');
    expect(de.siteTitle).toBe('Deutsch Lab');
    expect(de.siteSubtitle).toBe('SPRACHJOURNAL');
    expect(de.chrome.nav).toEqual(navZh);
    const fr = getPublication({ ...config, siteTitle: ' 日本語 ラボ ' }, 'fr-CA', 'en');
    expect(fr.cjkMasthead).toBe(true);
    expect(fr.titleParts.italic).toBe('');
    expect(fr.siteSubtitle).toBe('JOURNAL DE LANGUE');
    expect(fr.pageTitle(fr.chrome.nav.archive)).toBe('日本語 ラボ · Archive');
  });

  it('translates only the breadcrumb label and keeps selection, term and return links intact', () => {
    const { nav } = getTargetLanguageChrome('ja', 'selfhost');
    const search = '?from=vocabulary&fromId=a%2Fb&fromLabel=天気';
    expect(resolveBreadcrumbFromSearch(search, nav)).toEqual({
      origin: 'vocabulary', label: '← 词库 · 天気', href: '/vocabulary?restore=1&select=a%2Fb',
    });
    expect(resolveBreadcrumbFromSearch(search).label).toBe('← Vocabulary · 天気');
    expect(resolveBreadcrumbFromSearch('?from=grammar&fromLabel=は', nav).label).toBe('← 语法 · は');
    expect(resolveBreadcrumbFromSearch('?from=archive', nav).label).toBe('← 归档');
    expect(resolveBreadcrumbFromSearch('', nav).label).toBe('← 今日');
  });
});
