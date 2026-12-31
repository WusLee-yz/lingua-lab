import { build } from 'esbuild';
import { compile } from 'svelte/compiler';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDefaultSiteConfig } from '../src/lib/adapter';
import { createVocabEntryFromLesson } from '../src/lib/format';
import { formatDueShort } from '../src/lib/fsrs';
import { t, UI_LOCALES, type TranslationKey } from '../src/lib/i18n';
import { getLanguageProfile } from '../src/lib/languages';
import { getDictionaryLinks } from '../src/lib/study-tools';
import type { DeutschLabStore, LabSnapshot } from '../src/lib/sync-store';
import type { BackendMode, ListeningLesson, ReadingLesson, SiteConfig, UiLocale } from '../src/lib/types';

const pages = ['Today', 'Reading', 'Listening', 'Vocabulary', 'Grammar', 'Archive'] as const;
type Page = typeof pages[number] | 'Review' | 'MobileVocabulary' | 'MobileGrammar';
let ui: Record<Page, unknown> & {
  render(component: unknown, options: { props: Record<string, unknown> }): { body: string };
  getLabStore(): DeutschLabStore;
  configureUiLocale(config: SiteConfig): void;
  setUiLocale(locale: UiLocale): void;
  setFuriganaEnabled(enabled: boolean): void;
  setArticleMaskEnabled(enabled: boolean): void;
};

// Bundle the renderer, stores and real page components together in one server runtime.
beforeAll(async () => {
  const { readFileSync } = await vi.importActual<{ readFileSync(path: string, encoding: 'utf8'): string }>('node:fs');
  const { fileURLToPath } = await vi.importActual<{ fileURLToPath(url: URL): string }>('node:url');
  const result = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../src/components/pages', import.meta.url)),
      contents: [
        "export { render } from 'svelte/server';",
        "export { getLabStore } from '../../lib/sync-store';",
        "export { configureUiLocale, setUiLocale } from '../../lib/i18n';",
        "export { setFuriganaEnabled, setArticleMaskEnabled } from '../../lib/study-tools';",
        "export { default as Review } from './VocabularyPage.svelte?review';",
        "export { default as MobileVocabulary } from './VocabularyPage.svelte?mobile';",
        "export { default as MobileGrammar } from './GrammarPage.svelte?mobile';",
        ...pages.map(name => `export { default as ${name} } from './${name}Page.svelte';`),
      ].join('\n'),
    },
    write: false, bundle: true, platform: 'node', format: 'esm',
    plugins: [{
      name: 'study-page-ssr',
      setup(builder) {
        builder.onLoad({ filter: /\.svelte$/ }, ({ path, suffix }) => {
          let source = readFileSync(path, 'utf8');
          if (suffix === '?mobile') {
            // Supply the server-side fallback for Svelte's MediaQuery.
            source = source.replace("new MediaQuery('(width < 768px)')", "new MediaQuery('(width < 768px)', true)");
          }
          // Seed the link that onMount would consume before rendering the two desktop inspectors.
          if (path.endsWith('GrammarPage.svelte') || path.endsWith('VocabularyPage.svelte')) {
            source = source.replace("let selectedId = $state('');",
              "let selectedId = $state(new URLSearchParams(globalThis.window?.location.search).get('select') || '');");
          }
          // onMount, effects and clicks don't run during SSR. Seed the review state
          // and run the actual queue reconciliation in the in-memory fixture.
          if (suffix === '?review') {
            source = source.replace('  const card = $derived(', `
              let { flipped = false, shortcut, reviewIds, position = 0 } = $props();
              queue = reviewIds ?? due.map(item => item.id);
              reviewed = position;
              if (flipped) showAnswer();
              skipDeletedCards();
              const card = $derived(`);
            // Drive the real keyboard handler after the review state has initialized.
            source = source.replace('  function keydown(event: KeyboardEvent)', `
              if (shortcut) keydown({ key: shortcut, composedPath: () => [], preventDefault() {} });
              function keydown(event: KeyboardEvent)`);
          }
          return { contents: compile(source, { filename: path, generate: 'server' }).js.code };
        });
      },
    }],
  });
  ui = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(result.outputFiles[0].text));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const term = { id: 'eat', lemma: '食べる', surfaceForms: ['食べた'], reading: 'たべる', pos: 'v.', meaningZh: 'eat' };
const metadata = {
  schemaVersion: 2, date: '2026-12-15', sourceName: 'Journal', targetLang: 'ja', nativeLang: 'en',
  topic: 'Food', title: '朝ごはん',
} as const;
const passage = {
  textDe: 'パンを食べた。', translationZh: 'I ate bread.', vocab: [term],
  grammarNotes: [{ ruleId: 'past', title: 'た', explanationZh: 'Past tense' }],
};
const reading: ReadingLesson = {
  ...metadata, ...passage, id: 'R1', type: 'reading', sourcePlatform: 'Web', sourceUrl: 'https://example.org', wordCount: 7,
};
const listening: ListeningLesson = {
  ...metadata, id: 'L1', type: 'listening', sourcePlatform: 'Audio', youtubeId: '',
  media: { kind: 'audio', audioUrl: '/audio/test' },
  segments: [{ ...passage, id: 's1', index: 1, startSec: 0, endSec: 4, skeletonWords: ['パン'] }],
};
const entry = createVocabEntryFromLesson(term, {
  lessonId: reading.id, lessonType: 'reading', sentence: passage.textDe, translation: passage.translationZh,
}, new Date('2020-01-01'), metadata);

function fixture(locale: UiLocale, mode: BackendMode = 'selfhost') {
  const store = ui.getLabStore();
  const initial = store.getSnapshot();
  const siteConfig = { ...createDefaultSiteConfig(mode), defaultTargetLang: 'ja', defaultNativeLang: locale };
  ui.configureUiLocale(siteConfig);
  ui.setUiLocale(locale);
  ui.setFuriganaEnabled(true);
  ui.setArticleMaskEnabled(true);
  const snapshot: LabSnapshot = {
    ...initial, initialized: true, loading: false, activeLang: 'ja', siteConfig,
    auth: { ...initial.auth, checked: true, authStatus: 'authenticated', role: 'owner', canWrite: true, backendMode: mode },
    contentIndex: {
      ...initial.contentIndex,
      lessons: [
        { ...reading, title: metadata.title, leadText: passage.textDe, keywordCount: 1 },
        { ...listening, leadText: passage.textDe, segmentCount: 1 },
      ],
    },
    lessons: { R1: reading, L1: listening },
    vocab: { ...initial.vocab, items: { [entry.id]: entry } },
    grammarState: { ...initial.grammarState, dictationErrors: [{
      id: 'e1', ruleId: 'past', lessonId: 'L1', segmentIndex: 1, sentenceDe: passage.textDe,
      userAttempt: 'パン', recordedAt: '2026-12-15T12:00:00Z',
    }] },
    grammarRules: { ...initial.grammarRules, rules: [{
      id: 'past', targetLang: 'ja', title: 'た', category: 'verb_conjugation', summaryZh: 'Past tense',
      formula: 'verb + た', pointsZh: ['Use the past form.'], pitfallsZh: ['Check the verb ending.'],
      occurrences: [{
        id: 'o1', lessonId: 'R1', lessonType: 'reading', sentenceDe: passage.textDe,
        translationZh: passage.translationZh, highlightSpan: '食べた', clozeTarget: '食べた',
      }],
    }] },
  };
  vi.spyOn(store, 'getSnapshot').mockReturnValue(snapshot);
  return snapshot;
}

function languageFixture(
  targetLang: string, text: string, words: [lemma: string, reading: string][],
  locale: UiLocale = 'en', mode: BackendMode = 'selfhost',
) {
  const snapshot = fixture(locale, mode);
  snapshot.activeLang = snapshot.siteConfig.defaultTargetLang = targetLang;
  const vocab = words.map(([lemma, reading], i) => ({
    id: 'word-' + i, lemma, reading, pos: 'n.', meaningZh: 'definition',
  }));
  const content = { text, textDe: text, translationZh: 'Translation', vocab, grammarNotes: [] };
  snapshot.lessons.R1 = { ...reading, ...content, targetLang, title: text };
  snapshot.lessons.L1 = {
    ...listening, targetLang, title: text, segments: [{ ...listening.segments[0], ...content }],
  };
  snapshot.contentIndex.lessons = snapshot.contentIndex.lessons.map(item => ({ ...item, targetLang, title: text, leadText: text }));
  snapshot.vocab.items = Object.fromEntries(vocab.map(item => {
    const card = createVocabEntryFromLesson(item, {
      lessonId: 'R1', lessonType: 'reading', sentence: text, translation: content.translationZh,
    }, new Date('2020-01-01'), { targetLang, nativeLang: locale });
    return [card.id, card];
  }));
  const rule = snapshot.grammarRules.rules[0];
  rule.targetLang = targetLang;
  rule.occurrences[0].sentenceDe = text;
  snapshot.grammarState.dictationErrors = [];
  return snapshot;
}

function render(page: Page, search = page === 'Reading' ? '?id=R1' : '', props = {}) {
  if (search) vi.stubGlobal('window', { location: new URL(search, 'https://example.org/') });
  else vi.unstubAllGlobals();
  const html = ui.render(ui[page], { props }).body.replace(/<!--.*?-->/gs, '');
  expect(html).not.toMatch(/<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?<button\b/);
  expect(html).not.toMatch(/\{(count|due|new|index|total)\}/);
  expect(html).not.toMatch(/朗读|发音口音|Pronounce word|Read aloud|Speech accent|aria-keyshortcuts="A"/);
  return html;
}

function expectLabels(html: string, locale: UiLocale, keys: TranslationKey[]) {
  for (const key of keys) expect(html, key).toContain(t(key, locale));
  if (locale !== 'zh') {
    expect(html).not.toMatch(/快捷键|进入精|已收录|搜索|词库|词条|语法|课程|未开始|已完成|重点词|个人笔记|听写|跟读|复述|收藏|登录|复习|朗读|精听|未读|校验|译文|切换|原句|语境|特殊字符输入|校对结果|漏词|多词|暂无/);
  }
}

function expectWordTools(html: string) {
  for (const { href, label } of getDictionaryLinks(term.lemma, 'ja')) {
    expect(html).toContain(`href="${href}" target="_blank" rel="noopener noreferrer"`);
    expect(html).toContain(`↗ ${label}`);
  }
}

describe.each(UI_LOCALES)('study pages in $nativeName', ({ code, htmlLang }) => {
  it('annotates inflections and dictionary headwords, with an unannotated fallback', () => {
    const snapshot = fixture(code);
    const html = render('Reading');
    expectLabels(html, code, ['common.furigana', 'common.shortcuts', 'reading.focus', 'reading.translation',
      'reading.source', 'reading.complete', 'reading.vocabulary', 'reading.grammar', 'vocab.saved']);
    expectWordTools(html);
    expect(html).toContain('<ruby>食<rp>(</rp><rt>た</rt><rp>)</rp></ruby>べた');
    expect(html).toContain('</ruby>べる');
    expect(html).toContain('aria-keyshortcuts="G"');
    ui.setFuriganaEnabled(false);
    snapshot.vocab.items = {};
    const plain = render('Reading');
    expect(plain).toContain(t('vocab.add', code));
    expect(plain).not.toContain('<ruby>');
    expect(plain).toContain(term.reading);
  });

  it('renders localized FSRS filters, due dates, export and word tools', () => {
    const snapshot = fixture(code);
    const due = new Date(Date.now() + 4.5 * 86_400_000).toISOString();
    const future = { ...entry, id: 'ja:other', fsrs: { ...entry.fsrs, due } };
    snapshot.vocab.items[future.id] = future;
    const html = render('Vocabulary');
    expectLabels(html, code, ['vocab.exportAnki', 'vocab.search', 'vocab.dueNow', 'vocab.learning', 'vocab.mastered',
      'vocab.new', 'vocab.startReview', 'vocab.nextReview', 'vocab.note', 'vocab.context', 'vocab.remove']);
    expectWordTools(html);
    expect(html.match(/<ruby>/g)).toHaveLength(3);
    for (const item of [entry, future]) {
      expect(html).toContain('>' + formatDueShort(item.fsrs, new Date(), code).text + '<');
    }
  });

  it('hides the reading until reveal when furigana is off, and localizes all four ratings', () => {
    fixture(code);
    const review = render('Review');
    expect(review).toContain('</ruby>べる');
    expect(review).toContain('self-center min-h-[34px] max-md:my-1');
    expect(render('Vocabulary')).not.toContain('self-center min-h-[34px] max-md:my-1');
    ui.setFuriganaEnabled(false);
    const front = render('Review');
    expectLabels(front, code, ['vocab.endReview', 'vocab.showAnswer', 'common.furigana']);
    expect(front).toContain(term.lemma);
    expect(front).not.toContain(term.reading);
    expect(front).not.toMatch(/<ruby>|Jisho|Weblio|Forvo/);
    const answer = render('Review', '', { flipped: true });
    expect(answer).toContain(term.reading);
    expectWordTools(answer);
    expectLabels(answer, code, ['fsrs.again', 'fsrs.hard', 'fsrs.good', 'fsrs.easy']);
  });

  it('renders a six-locale folio, grammar examples and archive controls', () => {
    fixture(code);
    const today = render('Today');
    expectLabels(today, code, ['today.featured', 'today.startReading', 'today.startListening', 'today.startReview', 'auth.logout']);
    const select = today.match(/<select[^>]*>.*?<\/select>/s)?.[0] ?? '';
    expect(select).toContain(`aria-label="${t('common.uiLanguage', code)}"`);
    expect(select.match(/<option\b/g)).toHaveLength(6);
    for (const locale of UI_LOCALES) expect(select).toContain(`value="${locale.code}"`);
    const grammar = render('Grammar');
    expect(grammar).toContain({
      zh: '助词', en: 'Particles', ja: '助詞', fr: 'Particules', es: 'Partículas', de: 'Partikeln',
    }[code]);
    expectLabels(grammar, code, ['grammar.search', 'grammar.formula', 'grammar.practice', 'grammar.unmastered',
      'grammar.watch', 'grammar.mastered', 'grammar.examples', 'grammar.points', 'grammar.pitfalls', 'grammar.mistakes']);
    expectLabels(render('Archive'), code, ['archive.search', 'archive.type', 'common.filter', 'studio.topic',
      'archive.notStarted', 'archive.completed', 'listening.starred']);
  });

  it('renders transcript ruby, dictation, shadowing and retelling in the chosen UI language', () => {
    const snapshot = fixture(code);
    const listen = render('Listening');
    expect(listen).toMatch(new RegExp(`<div[^>]*lang="${htmlLang}"[^>]*class="listening|<div class="listening[^>]*lang="${htmlLang}"`));
    expectLabels(listen, code, ['listening.analysis', 'listening.play', 'common.furigana', 'reading.translation', 'listening.transcript']);
    expect(listen).toContain('</ruby>べた');
    const dictate = render('Listening', '?id=L1&mode=dictate');
    expectLabels(dictate, code, ['listening.placeholder', 'listening.check', 'listening.dictation']);
    expectWordTools(dictate);
    expectLabels(render('Listening', '?id=L1&mode=shadow'), code, ['listening.replay', 'listening.next']);
    expectLabels(render('Listening', '?id=L1&mode=retell'), code, ['listening.showAnswer', 'listening.solution', 'listening.checkedThisSession']);
    ui.setFuriganaEnabled(false);
    expect(render('Listening')).not.toContain('<ruby>');

    const updatedAt = '2026-12-16T00:00:00Z';
    snapshot.progress = { ...snapshot.progress, lessons: { L1: {
      lessonId: 'L1', type: 'listening', completed: false, updatedAt,
      dictationResults: { 1: { lastInput: '', errorCount: 1, passed: false, updatedAt } },
    } } };
    expectLabels(render('Listening', '?id=L1&mode=dictate'), code, ['listening.answer', 'common.incorrect', 'common.retry']);
    snapshot.lessons.L1 = { ...listening, targetLang: 'de' };
    snapshot.progress.lessons = {};
    const german = render('Listening', '?id=L1&mode=dictate');
    expectLabels(german, code, ['listening.placeholder']);
    expect(german).toContain('ä');
  });

  it('localizes empty libraries and omits irrelevant controls', () => {
    const snapshot = fixture(code);
    snapshot.vocab.items = {};
    snapshot.grammarRules.rules = [];
    snapshot.contentIndex.lessons = [];
    snapshot.lessons = {};
    expectLabels(render('Archive'), code, ['empty.archive']);
    expectLabels(render('Grammar'), code, ['empty.grammar']);
    expectLabels(render('Listening'), code, ['empty.listening']);
    expectLabels(render('Reading', ''), code, ['empty.reading']);
    const vocabulary = render('Vocabulary');
    expectLabels(vocabulary, code, ['empty.vocab']);
    expect(vocabulary).not.toContain(t('vocab.exportAnki', code));
    expect(vocabulary).not.toContain(t('vocab.startReview', code));
    expectLabels(render('Today'), code, ['empty.lessons', 'studio.import']);
    snapshot.siteConfig.needsSetup = true;
    expectLabels(render('Today'), code, ['sync.setupTitle', 'auth.setup']);
    snapshot.siteConfig.needsSetup = false;
    snapshot.siteConfig.publicRead = false;
    snapshot.auth.canWrite = false;
    expectLabels(render('Today'), code, ['sync.signInTitle', 'auth.login']);
  });
});

describe('front page metadata and study lists', () => {
  it.each(['Reading', 'Listening', 'Vocabulary', 'Grammar', 'Archive'] as const)(
    'offers a return link on private %s pages without hiding public lessons', page => {
      const snapshot = fixture('en');
      const loginUrl = '/login?return_to=%2F' + page.toLowerCase();
      snapshot.siteConfig.publicRead = false;
      snapshot.auth = { ...snapshot.auth, role: 'guest', canWrite: false, authStatus: 'guest', loginUrl };
      snapshot.lessons = {};
      snapshot.contentIndex.lessons = [];
      snapshot.vocab.items = {};
      snapshot.grammarRules.rules = [];
      const html = render(page);
      expectLabels(html, 'en', ['sync.signInTitle', 'auth.login']);
      expect(html).toContain(`href="${loginUrl}"`);
      snapshot.siteConfig.publicRead = true;
      expect(render(page)).not.toContain(t('sync.signInTitle', 'en'));
    },
  );

  it.each([
    ['zh', '3 个重点词', '3 段'], ['en', '3 key terms', '3 segments'], ['ja', '重要単語 3語', '3区間'],
    ['fr', '3 mots clés', '3 segments'], ['es', '3 palabras clave', '3 segmentos'], ['de', '3 Schlüsselwörter', '3 Abschnitte'],
  ] as const)('uses localized counts on the %s front page', (locale, keywords, segments) => {
    const snapshot = fixture(locale);
    snapshot.contentIndex.lessons[0].keywordCount = 3;
    snapshot.contentIndex.lessons[1].segmentCount = 3;
    const html = render('Today');
    expect(html).toContain(keywords);
    expect(html).toContain(segments);
    if (locale === 'fr') expect(html).toMatch(/title="Lexique"[^>]*>V<\/span>/);
  });

  it.each([
    ['de', 'zh', true], ['de', 'ja', true], ['ja', 'en', true], ['de', 'fr', false],
  ] as const)('chooses both byline styles for %s lessons in %s', (lang, locale, upright) => {
    languageFixture(lang, 'Journal', [], locale);
    const bylines = render('Today').match(/<p class="by\b[^>]*>/g) ?? [];
    expect(bylines).toHaveLength(2);
    for (const line of bylines) expect(line.includes('not-italic')).toBe(upright);
  });

  it.each(['Vocabulary', 'Grammar'] as const)('marks mixed-language %s rows on both layouts and colors only a populated inspector', page => {
    const snapshot = fixture('en');
    snapshot.contentIndex.lessons[1].targetLang = 'fr';
    for (const layout of [page, `Mobile${page}`] as const) {
      snapshot.activeLang = 'ja';
      const row = () => render(layout).split('list-row-selectable')[1].split('</button>')[0];
      expect(row()).not.toContain('>JA</span>');
      snapshot.activeLang = null;
      expect(row()).toContain('>JA</span>');
    }
    if (page === 'Grammar') expect(render(page)).toMatch(/shrink-0 whitespace-nowrap[^>]*>×1<\/span>/);
    const pane = () => render(page).match(/<aside\b[^>]*>/)?.[0] ?? '';
    expect(pane()).toContain('bg-[var(--bg-focus)]');
    snapshot.vocab.items = {};
    snapshot.grammarRules.rules = [];
    expect(pane()).toContain('bg-[var(--bg-paper)]');
    expect(pane()).not.toContain('bg-[var(--bg-focus)]');
  });
});

describe('linked study items and synchronized reviews', () => {
  it('opens cross-language links in the right edition without changing the saved filter', () => {
    const snapshot = fixture('en');
    snapshot.activeLang = 'de';
    const rule = snapshot.grammarRules.rules[0];
    snapshot.grammarRules.rules.unshift({ ...rule, id: 'de-rule', targetLang: 'de', title: 'German rule' });
    snapshot.vocab.items.word = { ...entry, id: 'word', targetLang: 'de', lemma: 'German word' };
    expect(render('Grammar')).toContain('German rule');
    expect(render('Vocabulary')).toContain('German word');
    const grammar = render('Grammar', '?select=past');
    expect(grammar).toContain('Past tense');
    expect(grammar).not.toContain('German rule');
    const vocab = render('Vocabulary', '?select=ja%3Aeat');
    expect(vocab).toContain('I ate bread.');
    expect(vocab).not.toContain('German word');
    expect(snapshot.activeLang).toBe('de');
    snapshot.activeLang = null;
    expect(render('Grammar', '?select=past')).toContain('German rule');
    expect(render('Vocabulary', '?select=ja%3Aeat')).toContain('German word');
  });

  it('skips deleted cards and closes the previous answer before showing the next card', () => {
    fixture('en');
    const reviewIds = ['ja:first', 'ja:deleted', entry.id];
    const review = render('Review', '', { reviewIds, position: 1, flipped: true });
    expect(review).toContain('03 / 03');
    expect(review).toContain(t('vocab.showAnswer', 'en'));
    expect(review).not.toContain('I ate bread.');
    expect(review).not.toContain(t('vocab.reviewComplete', 'en'));
    expect(render('Review', '', { reviewIds: ['ja:deleted'] })).toContain(t('vocab.reviewComplete', 'en'));
  });

  it('waits for account verification before treating hidden cards as deleted', () => {
    const snapshot = fixture('en');
    snapshot.auth.checked = false;
    snapshot.vocab.items = {};
    const waiting = render('Review', '', { reviewIds: [entry.id] });
    expect(waiting).toContain(t('common.loading', 'en'));
    expect(waiting).not.toContain(t('vocab.reviewComplete', 'en'));
  });
});

describe('profile-driven study aids', () => {
  it('uses the German lesson masthead even when the homepage filter and default are French', () => {
    const snapshot = languageFixture('de', 'Der Treffpunkt.', [['der Treffpunkt', '']], 'zh');
    snapshot.activeLang = snapshot.siteConfig.defaultTargetLang = 'fr';
    snapshot.lessons['R-003'] = { ...snapshot.lessons.R1, id: 'R-003' };
    const reader = render('Reading', '?id=R-003').split('</header>')[0];
    const listener = render('Listening', '?id=L1').split('</header>')[0];
    expect(reader).toContain('aria-label="Deutsch Lab · 精读"');
    expect(reader.replace(/<[^>]+>/g, '').replace(/&nbsp;|\s+/g, ' ')).toContain('Deutsch Lab · 精读 · R-003');
    expect(listener).toContain('aria-label="Deutsch Lab · 精听"');
    expect(reader + listener).not.toContain('Français');
    expect(snapshot.activeLang).toBe('fr');
  });

  it('uses the active filter only when a lesson is unavailable', () => {
    const snapshot = fixture('zh');
    snapshot.activeLang = 'fr';
    for (const page of ['Reading', 'Listening'] as const) {
      expect(render(page).split('</header>')[0]).toContain('日本語ラボ');
      expect(render(page, '?id=missing').split('</header>')[0]).toContain('Français');
    }
  });

  it.each([
    ['de', 'Der Treffpunkt.', 'der Treffpunkt', '/ˈtʁɛfˌpʊŋkt/'],
    ['en', 'A journal.', 'journal', '/ˈdʒɜːnəl/'],
    ['fr', 'La convivialité.', 'la convivialité', '/kɔ̃vivjalite/'],
    ['es', 'La rutina.', 'la rutina', '/ruˈtina/'],
  ])('omits legacy readings and pronunciation controls in %s lessons, lists and both sides of cards',
    (lang, text, lemma, legacyReading) => {
      for (const locale of ['zh', 'en'] as const) {
        languageFixture(lang, text, [[lemma, legacyReading]], locale);
        const reader = render('Reading');
        const body = reader.match(/<p class="text\b[^>]*>(.*?)<\/p>/s)?.[1];
        expect(body?.replace(/<[^>]+>/g, '')).toBe(text);
        expect(reader).toContain(lemma);
        expect(reader).not.toContain('<select');
        expect(reader).toContain('↗ Forvo');
        for (const html of [reader, render('Listening'), render('Listening', '?id=L1&mode=dictate'),
          render('Vocabulary'), render('Review'), render('Review', '', { flipped: true }), render('Grammar')]) {
          expect(html).not.toContain(legacyReading);
          expect(html).not.toMatch(/音标|IPA|<ruby>|aria-keyshortcuts="G"/);
        }
        if (lang === 'en') {
          for (const link of ['Cambridge', 'Merriam-Webster']) expect(reader).toContain('↗ ' + link);
          expect(reader).toContain('https://forvo.com/search/journal/en/');
          expect(render('Review')).not.toContain('aria-keyshortcuts="M"');
        }
      }
    });

  it('uses the configured dictionary for a language without ruby', () => {
    const snapshot = languageFixture('en', 'A journal.', [['journal', '']]);
    snapshot.siteConfig.profiles = snapshot.siteConfig.profiles.map(profile => profile.code === 'en' ? {
      ...profile,
      dictionaries: [{ id: 'custom', label: 'Glossary', urlTemplate: 'https://example.org/lookup/{q}' }],
    } : profile);
    for (const html of [render('Reading'), render('Listening', '?id=L1&mode=dictate'), render('Vocabulary')]) {
      expect(html).toContain('href="https://example.org/lookup/journal"');
      expect(html).not.toContain('Cambridge');
    }
  });

  it('shows Pinyin for a custom Chinese profile only when ruby is configured', () => {
    const snapshot = languageFixture('zh', '学习', [['学习', 'xuéxí']]);
    for (const page of ['Reading', 'Listening', 'Vocabulary', 'Review'] as const) {
      expect(render(page)).not.toMatch(/xuéxí|<ruby>|aria-keyshortcuts="G"/);
    }
    snapshot.siteConfig.profiles = [...snapshot.siteConfig.profiles, {
      ...getLanguageProfile('zh'), readingAid: { display: 'ruby', label: { zh: '拼音', en: 'Pinyin' } },
    }];
    for (const page of ['Reading', 'Listening', 'Vocabulary', 'Review'] as const) {
      const html = render(page);
      expect(html).toContain('aria-label="Pinyin"');
      expect(html).toMatch(/<ruby\b[^>]*>学习<rp>\(<\/rp><rt>xuéxí<\/rt>/);
    }
  });

  it('uses each row’s profile when the current selection in a mixed list has no ruby', () => {
    const snapshot = languageFixture('de', 'Heute in der Stadt.', [['heute', ''], ['die Stadt', '/ʃtat/']]);
    snapshot.activeLang = null;
    snapshot.vocab.items[entry.id] = entry;
    const mixed = render('Vocabulary');
    expect(mixed).toContain('aria-label="Furigana"');
    expect(mixed).toContain('</ruby>べる');
    expect(mixed).toContain('title="Fem.">F</span>');
    expect(mixed).not.toContain('/ʃtat/');
    expect(render('Review')).not.toContain('aria-keyshortcuts="G"');
  });

  it('requires content for the Japanese toggle and checks later listening segments', () => {
    const snapshot = languageFixture('ja', 'パン。', [['パン', '']]);
    for (const page of ['Reading', 'Listening', 'Vocabulary', 'Review'] as const) {
      expect(render(page)).not.toContain('aria-keyshortcuts="G"');
    }
    snapshot.lessons.L1 = {
      ...listening, segments: [
        { ...listening.segments[0], text: 'パン。', vocab: [] },
        { ...listening.segments[0], index: 2, id: 's2', startSec: 4, endSec: 6 },
      ],
    };
    expect(render('Listening')).toContain('aria-keyshortcuts="G"');
    expect(render('Listening', '?id=L1&seg=2')).toContain('</ruby>べた');
  });

  it('renders all German gender badges and dictionary links in lesson and vocabulary views', () => {
    languageFixture('de', 'Reformbedarf für die Stadt und das Land.', [
      ['der Reformbedarf', '/ʁeˈfɔʁmbəˌdaʁf/'], ['die Stadt', '/ʃtat/'], ['das Land', '/lant/'],
    ]);
    for (const html of [render('Reading'), render('Vocabulary'), render('Listening', '?id=L1&mode=dictate')]) {
      for (const [label, code] of [['Masc.', 'M'], ['Fem.', 'F'], ['Neut.', 'N']]) {
        expect(html).toContain(`title="${label}">${code}</span>`);
      }
      expect(html).not.toContain('/ʃtat/');
      for (const link of ['DWDS', 'Duden']) expect(html).toContain('↗ ' + link);
      expect(html).toContain('https://forvo.com/search/Reformbedarf/de/');
      expect(html).not.toContain('Accent hints');
    }
  });

  it.each([
    ['de', 'der Treffpunkt', 'Treffpunkt', 'Masc.', 'M'],
    ['fr', 'la convivialité', 'convivialité', 'Fem.', 'F'],
    ['es', 'la rutina', 'rutina', 'Fem.', 'F'],
    ['de', 'der Reformbedarf', 'Reformbedarf', 'Masc.', 'M'],
    ['fr', 'la boulangerie', 'boulangerie', 'Fem.', 'F'],
    ['es', 'el barrio', 'barrio', 'Masc.', 'M'],
  ])('masks the article and gender badge until the %s card for %s is flipped or masking is disabled',
    (lang, lemma, bareTerm, label, code) => {
      languageFixture(lang, lemma, [[lemma, '']]);
      const front = render('Review');
      expect(front).toContain('aria-keyshortcuts="M" aria-pressed="true"');
      expectLabels(front, 'en', ['gender.maskArticles', 'gender.maskHint']);
      expect(front).toContain('___ ' + bareTerm);
      expect(front).not.toContain(lemma);
      expect(front).not.toContain(`title="${label}">${code}</span>`);
      const answer = render('Review', '', { flipped: true });
      render('Review', '', { shortcut: 'm' });
      const unmasked = render('Review');
      expect(unmasked).toContain('aria-keyshortcuts="M" aria-pressed="false"');
      for (const html of [answer, unmasked]) {
        expect(html).not.toContain('___ ');
        expect(html).toContain(`>${lemma}</h1>`);
        expect(html).toContain(`title="${label}">${code}</span>`);
      }
    });

  it('offers article practice for upcoming nouns without masking the current non-noun', () => {
    languageFixture('de', 'Heute.', [['heute', ''], ['das Haus', '']]);
    const front = render('Review');
    expect(front).toContain('aria-keyshortcuts="M"');
    expect(front).toContain('self-center min-h-[34px] max-md:my-1');
    expect(front).toContain('max-md:hidden">M</kbd><span class="max-md:hidden"> · </span>');
    expect(front).toContain('>heute</h1>');
    expect(front).not.toContain('___ ');
    for (const page of ['Reading', 'Listening', 'Vocabulary', 'Review'] as const) {
      expect(render(page)).not.toContain('aria-keyshortcuts="G"');
    }
  });

  it.each([false, undefined])('keeps a strict French attempt after reload (saved accent mode %s)', diacriticHint => {
    const snapshot = languageFixture('fr', 'Un café.', [['un café', '']]);
    const updatedAt = '2026-12-16T00:00:00Z';
    snapshot.progress = { ...snapshot.progress, lessons: { L1: {
      lessonId: 'L1', type: 'listening', completed: false, updatedAt,
      dictationResults: { 1: { lastInput: 'un cafe', errorCount: 1, passed: false, updatedAt, diacriticHint } },
    } } };
    const result = render('Listening', '?id=L1&mode=dictate');
    expect(result).toContain(t('dictation.diacriticTolerant', 'en'));
    expect(result).toMatch(/class="proof-token-wrong[^"]*">cafe<\/span>/);
    expect(result).not.toContain('proof-token-accent');
  });

  it('offers accent hints in Spanish dictation', () => {
    languageFixture('es', 'El café.', [['el café', '']]);
    expect(render('Listening', '?id=L1&mode=dictate')).toContain(t('dictation.diacriticTolerant', 'en'));
  });

  it('offers French accent hints only in DICTATE and marks accepted accent errors in context', () => {
    const snapshot = languageFixture('fr', 'Un café sucré.', [['un café', '/kafe/']]);
    const listen = render('Listening');
    expect(listen).not.toContain('Accent hints');
    expect(listen).not.toContain('/kafe/');
    const search = '?id=L1&mode=dictate';
    const dictate = render('Listening', search);
    expect(dictate).toMatch(/aria-pressed="true"[^>]*>\s*Accent hints\s*<\/button>/);
    expect(dictate).toContain('title="Masc.">M</span>');
    const updatedAt = '2026-12-16T00:00:00Z';
    snapshot.progress = { ...snapshot.progress, lessons: { L1: {
      lessonId: 'L1', type: 'listening', completed: true, updatedAt,
      dictationResults: { 1: { lastInput: 'un cafe sucre', errorCount: 0, passed: true, updatedAt } },
    } } };
    const result = render('Listening', search);
    expect(result).toContain('✓ ' + t('dictation.accentNote', 'en', { count: 2 }));
    expect(result).toMatch(/class="proof-token-accent[^"]*">cafe<\/span>/);
    expect(result).toMatch(/class="proof-accent-hint[^"]*">\[café\]<\/span>/);
    expect(result).not.toContain('proof-token-wrong');
  });

  it('leaves the legacy German card unmasked and the new tools hidden in MoEngine', () => {
    languageFixture('de', 'Das Land.', [['das Land', 'legacy reading']], 'zh', 'moengine');
    for (const page of ['Reading', 'Listening', 'Vocabulary', 'Review', 'Grammar'] as const) {
      const html = render(page);
      expect(html).not.toMatch(/aria-keyshortcuts="[GM]"|发音口音|考冠词|Forvo|>N<\/span>|___ Land/);
    }
    expect(render('Review')).toContain('>das Land</h1>');
    expect(render('Review')).toContain('legacy reading');
  });
});

it('keeps Deutsch Lab controls and omits selfhost tools in MoEngine', () => {
  fixture('fr', 'moengine');
  const readingHtml = render('Reading');
  for (const text of ['Deutsch', 'Lab', '专注', '快捷键', '中文译文', '重点词汇与搭配', '✓ 已收录', '标记为已读']) {
    expect(readingHtml).toContain(text);
  }
  expect(readingHtml).not.toMatch(/<ruby>|Jisho|Weblio|Forvo|朗读单词/);
  const vocabulary = render('Vocabulary');
  expect(vocabulary).toContain('开始今日复习');
  expect(vocabulary).not.toMatch(/Anki|<ruby>|Jisho/);
  const today = render('Today');
  expect(today).not.toContain('<select');
  expect(today).toContain('7 词，1 个关键词');
  expect(today).toContain('共 1 段');
  expect(today).toMatch(/title="Vocabulary"[^>]*>V<\/span>/);
  expect(render('Archive')).toContain('全部状态');
  expect(render('Grammar')).toContain('语法分类');
  expect(render('Listening')).toContain('快捷键');
});
