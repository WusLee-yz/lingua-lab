import { build } from 'esbuild';
import { compile } from 'svelte/compiler';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EXAMPLE_VOCAB_STATE } from '../seed/example-data';
import { createDefaultSiteConfig } from '../src/lib/adapter';
import { SelfHostAdapter } from '../src/lib/selfhost-client';
import { DeutschLabStore } from '../src/lib/sync-store';
import { getLanguageProfile, getTargetLanguageChrome } from '../src/lib/languages';
import { t, UI_LOCALES } from '../src/lib/i18n';
import { computeProofDiff } from '../src/lib/diff';
import type { LanguageProfile, MoeAuthState, SiteConfig, VocabEntry, VocabState } from '../src/lib/types';

const components = ['TopNav', 'SyncBadge', 'M1Spoiler', 'ProofDiff', 'ShortcutModal', 'UmlautBar', 'CharInputBar', 'EmptyState', 'RubyText'] as const;
type ComponentName = typeof components[number];
type Line = { left: number; right: number; center: number };
type AudioPlayerHandle = {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(time: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  setPlaybackRate(rate: number): void;
  destroy(): void;
};
let ui: {
  TodayPage: unknown;
  ReadingPage: unknown;
  ListeningPage: unknown;
  configureUiLocale: (config: SiteConfig) => void;
  getLabStore: () => DeutschLabStore;
  render: (component: unknown, options: { props: Record<string, unknown> }) => { body: string };
  focusDialog: (node: HTMLElement) => { destroy(): void };
  observeLines: (node: HTMLElement, update: (lines: Line[]) => void) => { destroy(): void } | undefined;
  editExistingCard: (id: string, changes: Partial<VocabEntry>) => (prev: VocabState) => VocabState;
  createAudioPlayerAdapter: (
    audio: HTMLAudioElement,
    callbacks?: {
      initialStartSec?: number;
      initialRate?: number;
      onReady?: (player: AudioPlayerHandle) => void;
      onStateChange?: (state: number) => void;
      onPlaybackRateChange?: (rate: number) => void;
      onError?: () => void;
      onPlaybackError?: (error: unknown) => void;
    },
  ) => AudioPlayerHandle;
} & Record<ComponentName, unknown>;

// Vitest runs in Node without the Astro Svelte plugin. Compile the actual
// components and renderer together in memory so SSR uses one Svelte runtime.
beforeAll(async () => {
  const { readFileSync } = await vi.importActual<{ readFileSync(path: string, encoding: 'utf8'): string }>('node:fs');
  const { fileURLToPath } = await vi.importActual<{ fileURLToPath(url: URL): string }>('node:url');
  const result = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../src/components/shared', import.meta.url)),
      contents: [
        "export { render } from 'svelte/server';",
        "export { default as TodayPage } from '../pages/TodayPage.svelte';",
        "export { default as ReadingPage } from '../pages/ReadingPage.svelte';",
        "export { default as ListeningPage } from '../pages/ListeningPage.svelte';",
        "export { configureUiLocale } from '../../lib/i18n';",
        "export { getLabStore } from '../../lib/sync-store';",
        "export { focusDialog } from './ShortcutModal.svelte';",
        "export { observeLines } from './M1Spoiler.svelte';",
        "export { editExistingCard } from '../pages/VocabularyPage.svelte';",
        "export { createAudioPlayerAdapter } from '../pages/ListeningPage.svelte';",
        ...components.map(name => `export { default as ${name} } from './${name}.svelte';`),
      ].join('\n'),
    },
    write: false, bundle: true, platform: 'node', format: 'esm',
    plugins: [{
      name: 'svelte-ssr',
      setup(builder) {
        builder.onLoad({ filter: /\.svelte$/ }, ({ path }) => ({
          contents: compile(readFileSync(path, 'utf8'), {
            filename: path, generate: 'server',
          }).js.code,
        }));
      },
    }],
  });
  const code = encodeURIComponent(result.outputFiles[0].text);
  ui = await import(/* @vite-ignore */ 'data:text/javascript,' + code);
});
afterEach(() => vi.unstubAllGlobals());

const auth: MoeAuthState = {
  checked: true, authStatus: 'authenticated', role: 'user', canWrite: true,
  userId: 2, username: 'Lena', loginUrl: '/_moe/auth/login?return_to=%2F',
};
const guest: MoeAuthState = {
  ...auth, authStatus: 'guest', role: 'guest', canWrite: false, userId: null, username: null,
};
const sync = { status: 'idle' };
function render(name: ComponentName, props: Record<string, unknown>) {
  return ui.render(ui[name], { props }).body;
}

describe('vocabulary edits', () => {
  it('ignores debounced notes and ratings when another tab has deleted the card before reconciliation', async () => {
    const records = new Map<string, string>();
    const storage = {
      getItem: (key: string) => records.get(key) ?? null,
      setItem: (key: string, value: string) => records.set(key, value),
      removeItem: (key: string) => records.delete(key),
    };
    const adapter = new SelfHostAdapter({
      fetchImpl: async url => {
        if (url === '/api/auth/logout') return Response.json({ ok: true });
        if (url === '/api/config') return Response.json(createDefaultSiteConfig('selfhost'));
        if (url === '/api/auth/me') return Response.json({ user: { id: 1, role: 'owner', username: 'owner' } });
        if (url === '/api/kv/user/state/vocab') return Response.json({ value: EXAMPLE_VOCAB_STATE, version: '1' });
        return Response.json({}, { status: 404 });
      },
    });
    const first = new DeutschLabStore({ adapter, storage });
    const second = new DeutschLabStore({ adapter, storage });
    await first.bootstrap();
    await second.bootstrap();
    const { id, fsrs } = first.getSnapshot().vocab.items.reformbedarf;
    const note = ui.editExistingCard(id, { note: 'late edit' });
    const rating = ui.editExistingCard(id, { fsrs: { ...fsrs, reps: 5 } });
    expect(note(first.getSnapshot().vocab).items[id].note).toBe('late edit');
    expect(rating(first.getSnapshot().vocab).items[id].fsrs.reps).toBe(5);
    second.updateVocab(prev => {
      const items = { ...prev.items };
      delete items[id];
      return { ...prev, items };
    });
    expect(first.getSnapshot().vocab.items[id]).toBeDefined();
    const before = [...records];
    first.updateVocab(note);
    first.updateVocab(rating);
    expect(first.getSnapshot().vocab.items[id]).toBeUndefined();
    expect(first.getSnapshot().vocab.deletedItems?.[id]).toBeTruthy();
    expect([...records]).toEqual(before);
    await second.logout();
  });

  it('leaves an incomplete card untouched instead of editing a missing FSRS record', () => {
    const state = {
      ...EXAMPLE_VOCAB_STATE, items: { partial: { id: 'partial' } as VocabEntry },
    };
    expect(ui.editExistingCard('partial', { note: 'ignore' })(state)).toBe(state);
  });
});

describe('shared controls', () => {
  it('keeps the four centered desktop folio links and sync cell, even with a legacy shortcut callback', () => {
    const html = render('TopNav', { active: 'grammar', auth, sync, onOpenShortcuts: vi.fn() });
    const header = html.split('</header>')[0];
    const nav = header.split('<nav')[1].split('</nav>')[0];
    expect(header).toContain('md:grid-cols-[1fr_auto_1fr]');
    expect(nav).toContain('justify-self-center');
    expect(nav.match(/<a /g)).toHaveLength(4);
    expect(nav).not.toContain('<button');
    expect(nav).toContain('href="/grammar" aria-current="page"');
    expect(nav.replace(/^[^>]*>|<[^>]*>/g, '').replace(/\s/g, '')).toBe('TodayVocabularyGrammarArchive');
    expect(header).toContain('Sync');
  });

  it('renders the four mobile routes with one full-bleed active cell below a single rule', () => {
    const html = render('TopNav', { active: 'vocabulary', auth, sync });
    const [header, tabs] = html.split('</header>');
    expect(header).toContain('sticky top-0');
    expect(header).toContain('min-h-[calc(44px+env(safe-area-inset-top,0px))]');
    expect(header).toContain('pt-[env(safe-area-inset-top,0px)]');
    expect(header).toContain('aria-label="Deutsch Lab"');
    expect(header).toMatch(/Deutsch[\s\u00A0]+<i/);
    expect(header).toContain('>Lab</i>');
    expect(header).not.toContain('Deutsch Video Lab');
    expect(header).not.toContain('<svg');
    expect(tabs).toContain('fixed bottom-0 left-0 right-0 z-40 md:hidden');
    expect(tabs).toContain('<div class="h-[4px] w-full bg-[var(--bg-paper)]" aria-hidden="true"></div>');
    expect(tabs).toContain('grid grid-cols-4 border-t border-[var(--ink-primary)]');
    expect(tabs.match(/\bborder-t\b/g)).toHaveLength(1);
    expect(tabs).not.toContain('border-b');
    const links = [...tabs.matchAll(/<a href="([^"]+)"([^>]*)>([^<]+)<\/a>/g)];
    expect(links.map(([, href, , label]) => [href, label.trim()])).toEqual([
      ['/', 'Today'], ['/vocabulary', 'Vocab'], ['/grammar', 'Grammar'], ['/archive', 'Archive'],
    ]);
    for (const [, href, attrs] of links) {
      expect(attrs).toContain('min-h-[calc(var(--mobile-tabbar-h)+var(--safe-bottom))]');
      expect(attrs).toContain('pb-[env(safe-area-inset-bottom,0px)]');
      expect(attrs).not.toContain('border-r ');
      expect(attrs.includes('aria-current="page"')).toBe(href === '/vocabulary');
      expect(attrs.includes('bg-[var(--ink-primary)] text-[var(--bg-paper)]')).toBe(href === '/vocabulary');
    }
  });

  it('can omit the mobile tabs without removing the masthead or guest badge', () => {
    const html = render('TopNav', { active: 'today', auth: guest, sync, showMobileTabBar: false });
    expect(html).not.toContain('mobile-tabbar');
    expect(html).toContain('aria-label="Deutsch Lab"');
    expect(html).not.toContain('Deutsch Video Lab');
    expect(html).toContain('READ-ONLY');
    expect(html).toContain('href="/" aria-current="page"');
  });

  it('centers empty-state actions and underlines the label inside the touch target', () => {
    for (const props of [{ actionHref: '/' }, { onAction: vi.fn() }]) {
      const html = render('EmptyState', { message: 'Leer', actionLabel: 'Weiter', ...props });
      const action = html.match(/<(?:a|button)\b[^>]*>/)?.[0];
      expect(action).toContain('inline-flex items-center');
      expect(action).toContain('underline underline-offset-4 decoration-[var(--ink-primary)]');
      expect(action).not.toMatch(/border-b|pb-0\.5/);
    }
  });

  it('uses the mechanical motion token and solid hover colors throughout', () => {
    const error = render('SyncBadge', { auth, sync: { status: 'error', errorMessage: '本地存储写入失败' } });
    expect(error).toContain('hover:bg-[var(--ink-primary)]');
    expect(error).toContain('title="本地存储写入失败"');
    const controls = [
      error,
      render('SyncBadge', { auth: guest, sync }),
      render('TopNav', { active: 'archive', auth, sync }),
      render('UmlautBar', { onInsert: vi.fn() }),
      render('EmptyState', { message: 'Leer', actionLabel: 'Weiter', actionHref: '/' }),
      render('EmptyState', { message: 'Leer', actionLabel: 'Weiter', onAction: vi.fn() }),
      render('ShortcutModal', { open: true, auth: guest, onClose: vi.fn() }),
    ];
    for (const control of controls) {
      expect(control).not.toMatch(/duration-\[80ms\]|hover:opacity|rgba\(/);
      const classes = [...control.matchAll(/class="([^"]*transition-[^"]*)"/g)];
      expect(classes.length).toBeGreaterThan(0);
      for (const [, list] of classes) expect(list).toContain('duration-[var(--motion-mechanical)] ease-linear');
    }
  });

  it('keeps both sides of an extreme wrong word inside a wrapping pair', () => {
    const input = 'xyz'.repeat(500);
    const html = render('ProofDiff', { diff: computeProofDiff('Genehmigungsverfahren', input) });
    expect(html).toContain('max-w-full break-words');
    expect(html).not.toContain('whitespace-nowrap');
    expect(html).toContain(`class="proof-token-wrong">${input}`);
    expect(html).toContain('class="proof-token-correction">Genehmigungsverfahren');
  });

  it('explains private sync on the guest read-only badge', () => {
    const html = render('SyncBadge', { auth: guest, sync });
    expect(html).toContain('READ-ONLY');
    expect(html).toContain(`href="${guest.loginUrl}"`);
    expect(html).toContain('title="未登录只读 · 点击登录以同步个人学习进度与词库"');
  });

  it('keeps the login link and failure reason visible when write permission is lost', () => {
    const html = render('SyncBadge', {
      auth: { ...guest, authStatus: 'unknown' },
      sync: { status: 'error', errorMessage: '登录已过期 · 请重新登录' },
    });
    expect(html).toContain(`href="${guest.loginUrl}"`);
    expect(html).toContain('title="登录已过期 · 请重新登录"');
    expect(html).toContain('bg-[var(--signal-red)]');
    expect(html).toContain('Sync !');
  });
});

describe('RubyText', () => {
  it('renders contiguous safe ruby annotations, including fallback parentheses', () => {
    const html = render('RubyText', { text: '書き出す', reading: 'かきだす' }).replace(/<!--.*?-->/g, '');
    expect(html).toBe('<ruby>書<rp>(</rp><rt>か</rt><rp>)</rp></ruby>き<ruby>出<rp>(</rp><rt>だ</rt><rp>)</rp></ruby>す');
    expect(render('RubyText', { text: '整理される', reading: 'せいりする', lemma: '整理する' }))
      .toContain('<rt>せいり</rt>');
  });

  it('omits annotations when hidden or missing and escapes markup in plain text', () => {
    for (const options of [{ showRuby: false, reading: 'しゅうかん' }, {}, { reading: '<script>' }]) {
      const html = render('RubyText', { text: '習慣', ...options });
      expect(html.replace(/<!--.*?-->/g, '')).toBe('習慣');
    }
    expect(render('RubyText', { text: '<script>' })).not.toContain('<script>');
  });
});

describe('shortcut dialog', () => {
  it('uses an opaque backdrop, Chinese UI headings and buttons and lists hold-H in all three modes', () => {
    const html = render('ShortcutModal', { open: true, auth: guest, onClose: vi.fn() });
    expect(html).toMatch(/fixed inset-0[^"]+bg-\[var\(--bg-inset\)\]/);
    expect(html).toContain('role="dialog" tabindex="-1"');
    expect(html.match(/<h3 class="font-zh-ui/g)).toHaveLength(4);
    expect(html).toContain(`href="${guest.loginUrl}"`);
    expect(html).toMatch(/<a [^>]*font-zh-ui[^>]*>登录同步个人进度 →<\/a>/);
    expect(html).not.toContain('PRIVATE SYNC ACTIVE');
    expect(html).toMatch(/<button [^>]*font-zh-ui[^>]*>导出完整 JSON/);
    expect(html.match(/>按住 H</g)).toHaveLength(3);
    expect(html).toMatch(/Listening 精听<\/h3>[^]*?按住 H[^]*?偷看原文/);
    expect(html).toContain('>- / =<');
    expect(html).toContain('Grammar 浏览');
    expect(render('ShortcutModal', { open: false, auth, onClose: vi.fn() })).not.toContain('role="dialog"');
  });

  it('shows a regular user’s name and private sync status', () => {
    const html = render('ShortcutModal', { open: true, auth, onClose: vi.fn() });
    expect(html).toContain('LENA · PRIVATE SYNC ACTIVE');
    expect(html).not.toContain('OWNER');
    expect(html).not.toContain('登录同步个人进度');
  });

  it('focuses the dialog and restores focus after inert is removed', async () => {
    class Element { focus = vi.fn(); }
    vi.stubGlobal('HTMLElement', Element);
    const previous = new Element();
    const node = Object.assign(new Element(), { ownerDocument: { activeElement: previous } });
    const action = ui.focusDialog(node as unknown as HTMLElement);
    expect(node.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(previous.focus).not.toHaveBeenCalled();
    action.destroy();
    await Promise.resolve();
    expect(previous.focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});

describe('M1 text mask', () => {
  it.each([
    [true, false, true], [false, true, true], [false, false, false], [true, true, true],
  ])('distinguishes reveal=%s from hold=%s with fallback bars on the server', (revealed, peekActive, visible) => {
    const html = render('M1Spoiler', {
      title: '中文译文', revealed, peekActive, children: () => {}, barWidths: ['72%', '25%'],
    });
    expect(html).toContain(`data-active="${peekActive}" aria-expanded="${visible}"`);
    expect(html).toContain('peek-trigger min-h-[32px] min-w-[44px]');
    expect(html).toContain('active:text-[var(--signal-red)]');
    expect(html).toContain('active:border-[var(--signal-red)]');
    expect(html).toMatch(/<span class="hidden md:inline"[^>]*>H · PEEK<\/span>/);
    expect(html).toContain(`<span class="md:hidden">${visible ? 'HIDE' : 'PEEK'}</span>`);
    expect(html).toContain(`data-revealed="${visible}"`);
    const content = html.match(/<div class="m1-spoiler-content"[^>]*>/)?.[0];
    expect(content).toContain(`aria-hidden="${!visible}"`);
    expect(content?.includes(' inert')).toBe(!visible);
    expect(html).toMatch(/font-zh-ui[^>]*>中文译文/);
    expect(html.match(/m1-dot-bar/g)).toHaveLength(2);
    expect(html).toContain('width: 72%');
    expect(html).toContain('width: 25%');
  });

  it('measures wrapped lines relative to the content, combining adjacent fragments on reflow', () => {
    const update = vi.fn();
    const disconnect = vi.fn();
    const observe = vi.fn();
    let resize!: () => void;
    vi.stubGlobal('ResizeObserver', class {
      constructor(fn: () => void) { resize = fn; }
      observe = observe;
      disconnect = disconnect;
    });
    vi.stubGlobal('NodeFilter', { SHOW_TEXT: 4 });
    const rects = [
      { left: 101, top: 44, width: 20, height: 14 },
      { left: 121, top: 43, width: 39, height: 16 },
      { left: 100, top: 68, width: 31, height: 14 },
      { left: 100, top: 93, width: 0, height: 14 },
    ];
    const node = {
      getBoundingClientRect: () => ({ left: 100, top: 40 }),
      ownerDocument: {
        createTreeWalker: () => ({ nextNode: vi.fn().mockReturnValueOnce(true) }),
        createRange: () => ({ selectNodeContents: vi.fn(), getClientRects: () => rects }),
      },
    } as unknown as HTMLElement;
    const action = ui.observeLines(node, update);
    expect(observe).toHaveBeenCalledWith(node);
    expect(update).toHaveBeenCalledWith([
      { left: 1, right: 60, center: 11 }, { left: 0, right: 31, center: 35 },
    ]);
    rects[2].width = 25;
    resize();
    expect(update.mock.lastCall?.[0][1]).toEqual({ left: 0, right: 25, center: 35 });
    rects.length = 0;
    resize();
    expect(update).toHaveBeenLastCalledWith([]);
    action?.destroy();
    expect(disconnect).toHaveBeenCalledOnce();
    const unavailable = { ownerDocument: { createRange: () => ({}) } } as unknown as HTMLElement;
    expect(ui.observeLines(unavailable, update)).toBeUndefined();
  });
});

const selfHostConfig: SiteConfig = {
  mode: 'selfhost',
  siteTitle: 'Lingua Lab',
  siteSubtitle: 'SPRACHJOURNAL',
  defaultTargetLang: 'de',
  defaultNativeLang: 'zh-CN',
  defaultLevel: 'B1-B2',
  publicRead: true,
  needsSetup: false,
  allowRegistration: false,
  hasLlmConfigured: true,
  hasAsrConfigured: false,
  profiles: [],
};

const ownerAuth: MoeAuthState = {
  ...auth,
  backendMode: 'selfhost',
  role: 'owner',
  loginUrl: '/login?return_to=%2F',
};

describe('multi-language & self-hosted shared controls', () => {
  it('renders language-specific special character bars and hides completely for languages without special chars', () => {
    const deHtml = render('CharInputBar', { lang: 'de', onInsert: vi.fn() });
    expect(deHtml).toContain('aria-label="德语特殊字符输入"');
    for (const ch of ['ä', 'ö', 'ü', 'ß', 'Ä', 'Ö', 'Ü']) {
      expect(deHtml).toContain(`>${ch}<`);
    }
    expect(deHtml).toContain('bg-[var(--rule-soft)]');

    const frHtml = render('CharInputBar', { lang: 'fr', onInsert: vi.fn() });
    expect(frHtml).toContain('role="group"');
    for (const ch of ['é', 'ç', 'œ', 'É', 'Œ']) expect(frHtml).toContain(`>${ch}<`);

    const esHtml = render('CharInputBar', { lang: 'es', onInsert: vi.fn() });
    for (const ch of ['ñ', '¿', '¡', 'Ñ']) expect(esHtml).toContain(`>${ch}<`);

    const enHtml = render('CharInputBar', { lang: 'en', onInsert: vi.fn() });
    expect(enHtml).not.toContain('<button');
    expect(enHtml).not.toContain('role="group"');

    const jaHtml = render('CharInputBar', { lang: 'ja', onInsert: vi.fn() });
    expect(jaHtml).not.toContain('<button');
    expect(jaHtml).not.toContain('role="group"');

    const customProfile: LanguageProfile = {
      code: 'pl',
      name: 'Polish',
      nativeName: 'Polski',
      direction: 'ltr',
      wordSegmentation: 'whitespace',
      caseSensitiveDictation: false,
      specialChars: { lower: ['ą', 'ć', 'ł'], upper: [] },
      fontFamily: 'serif-latin',
      defaultLevel: 'B1',
      levels: ['A2', 'B1', 'B2'],
      captionLangs: ['pl'],
      whisperLang: 'pl',
      stripArticlePattern: '',
      grammarCategories: [],
      promptHints: '',
    };
    const plHtml = render('CharInputBar', { lang: 'pl', profiles: [customProfile], onInsert: vi.fn() });
    expect(plHtml).toContain('>ł<');
    expect(plHtml).not.toContain('bg-[var(--rule-soft)]');
  });

  it('delegates UmlautBar to CharInputBar while preserving the German aria-label', () => {
    const html = render('UmlautBar', { onInsert: vi.fn() });
    expect(html).toContain('aria-label="德语特殊字符输入"');
    expect(html).toContain('>ß<');
    expect(html).toContain('>Ü<');
  });

  it('keeps regional filters distinct in both the navigation buttons and the narrow picker', () => {
    const html = render('TopNav', {
      active: 'grammar', auth: ownerAuth, sync, siteConfig: selfHostConfig, uiLocale: 'en',
      availableLangs: ['en-US', 'en-GB'], activeLang: 'en-GB', onSelectLang: vi.fn(),
    });
    for (const code of ['EN-US', 'EN-GB']) {
      expect(html.split('>' + code + '<')).toHaveLength(3);
      expect(html.split('aria-label="' + code + ' · ')).toHaveLength(3);
    }
    expect(html).toContain('American English');
    expect(html).toContain('British English');
  });

  it('shows dynamic siteTitle, Studio nav link for selfhost owners, language filter, and locale/logout controls', () => {
    const html = render('TopNav', {
      active: 'studio',
      auth: ownerAuth,
      sync,
      siteConfig: { ...selfHostConfig, siteTitle: 'My Lab' },
      availableLangs: ['de', 'ja', 'en'],
      activeLang: 'ja',
      onSelectLang: vi.fn(),
      onLogout: vi.fn(),
    });
    const [header, tabs] = html.split('</header>');
    const nav = header.split('<nav')[1].split('</nav>')[0];
    expect(header).toContain('aria-label="My Lab"');
    expect(header).toContain('font-target-cjk');
    expect(header).toContain('>My Lab<');
    expect(header).not.toMatch(/<i\b/);
    expect(nav.match(/<a /g)).toHaveLength(5);
    expect(nav).toContain('href="/studio" aria-current="page"');
    expect(tabs).toContain('grid grid-cols-5 border-t border-[var(--ink-primary)]');
    expect(header).toContain('全部');
    expect(header).toContain('>JA<');
    expect(header).toContain('aria-pressed="true"');
    expect(header).toContain('flex items-center self-stretch md:h-full');
    expect(header).toContain('flex items-stretch self-stretch md:h-full');
    const [edition, locale] = header.match(/<select\b[^>]*>/g) ?? [];
    expect(edition).toContain('self-stretch md:self-center');
    expect(edition).not.toContain('h-full');
    expect(locale).toContain('h-[34px] md:h-[26px]');
    const selector = header.match(/<select [^>]*aria-label="界面语言"[^>]*>(.*?)<\/select>/)?.[1] ?? '';
    expect([...selector.matchAll(/<option [^>]*>([^<]+)<\/option>/g)].map(match => match[1]))
      .toEqual(['中文', 'EN', '日本語', 'FR', 'ES', 'DE']);
    expect(selector).toMatch(/value="zh"[^>]*selected/);
    expect(header).not.toMatch(/duration-\[80ms\]|hover:opacity|rgba\(/);
    for (const [, list] of header.matchAll(/class="([^"]*transition-[^"]*)"/g)) {
      expect(list).toContain('duration-[var(--motion-mechanical)] ease-linear');
    }
  });

  it('hides Studio for selfhost members and on MoEngine even for owner role', () => {
    const memberHtml = render('TopNav', {
      active: 'today',
      auth: { ...ownerAuth, role: 'member' },
      sync,
      siteConfig: selfHostConfig,
    });
    expect(memberHtml).not.toContain('href="/studio"');
    expect(memberHtml).toContain('grid grid-cols-4');

    const moeOwnerHtml = render('TopNav', {
      active: 'today',
      auth: { ...auth, role: 'owner' },
      sync,
      siteConfig: { ...selfHostConfig, mode: 'moengine', siteTitle: 'Deutsch Lab' },
    });
    expect(moeOwnerHtml).not.toContain('href="/studio"');
    expect(moeOwnerHtml).toContain('aria-label="Deutsch Lab"');
  });

  it('renders SETUP and SIGN IN states on SyncBadge for English self-hosted instances', () => {
    const setupHtml = render('SyncBadge', {
      uiLocale: 'en',
      auth: { ...guest, backendMode: 'selfhost', needsSetup: true, loginUrl: '/login?mode=setup' },
      sync,
    });
    expect(setupHtml).toContain('SETUP');
    expect(setupHtml).toContain('href="/login?mode=setup"');
    expect(setupHtml).not.toContain('READ-ONLY');

    const privateHtml = render('SyncBadge', {
      uiLocale: 'en',
      auth: { ...guest, backendMode: 'selfhost', needsSetup: false, publicRead: false, loginUrl: '/login?return_to=%2F' },
      sync,
    });
    expect(privateHtml).toContain('SIGN IN');
    expect(privateHtml).toContain('href="/login?return_to=%2F"');
    expect(privateHtml).not.toContain('READ-ONLY');
  });

  it('ignores interrupted audio plays but reports blocked playback and allows a retry', async () => {
    const blocked = new DOMException('Gesture needed', 'NotAllowedError');
    const play = vi.fn()
      .mockRejectedValueOnce(new DOMException('Paused', 'AbortError'))
      .mockRejectedValueOnce(blocked)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(blocked);
    const onPlaybackError = vi.fn();
    const audio = {
      play, pause: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), removeAttribute: vi.fn(),
    };
    const handle = ui.createAudioPlayerAdapter(audio as unknown as HTMLAudioElement, { onPlaybackError });
    handle.playVideo();
    await Promise.resolve();
    expect(onPlaybackError).not.toHaveBeenCalled();
    handle.playVideo();
    await Promise.resolve();
    expect(onPlaybackError).toHaveBeenCalledExactlyOnceWith(blocked);
    handle.playVideo();
    await Promise.resolve();
    handle.playVideo();
    handle.destroy();
    await Promise.resolve();
    expect(play).toHaveBeenCalledTimes(4);
    expect(onPlaybackError).toHaveBeenCalledOnce();
  });

  it('wraps HTML5 <audio> in the unified Listening Player adapter with queued seek and lifecycle events', () => {
    const listeners = new Map<string, Set<() => void>>();
    const mockAudio = {
      readyState: 0,
      currentTime: 0,
      playbackRate: 1,
      src: '/api/audio/sample.mp3',
      play: vi.fn(() => Promise.resolve()),
      pause: vi.fn(),
      load: vi.fn(),
      removeAttribute: vi.fn(),
      addEventListener(type: string, fn: () => void) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn);
      },
      emit(type: string) {
        for (const fn of listeners.get(type) ?? []) fn();
      },
    };

    const onReady = vi.fn();
    const onStateChange = vi.fn();
    const onPlaybackRateChange = vi.fn();
    const onError = vi.fn();

    const handle = ui.createAudioPlayerAdapter(mockAudio as unknown as HTMLAudioElement, {
      initialStartSec: 12.5,
      initialRate: 0.9,
      onReady,
      onStateChange,
      onPlaybackRateChange,
      onError,
    });

    expect(onReady).toHaveBeenCalledWith(handle);
    expect(handle.getCurrentTime()).toBe(12.5);

    // Seeking before metadata settles queues the position until loadedmetadata fires.
    handle.seekTo(24, true);
    expect(handle.getCurrentTime()).toBe(24);
    mockAudio.readyState = 1;
    mockAudio.emit('loadedmetadata');
    expect(mockAudio.currentTime).toBe(24);
    expect(mockAudio.playbackRate).toBe(0.9);

    handle.setPlaybackRate(1.15);
    expect(mockAudio.playbackRate).toBe(1.15);
    expect(onPlaybackRateChange).toHaveBeenCalledWith(1.15);

    handle.playVideo();
    expect(mockAudio.play).toHaveBeenCalledOnce();
    mockAudio.emit('play');
    expect(onStateChange).toHaveBeenCalledWith(1);

    handle.pauseVideo();
    expect(mockAudio.pause).toHaveBeenCalledOnce();
    mockAudio.emit('pause');
    expect(onStateChange).toHaveBeenCalledWith(2);

    mockAudio.emit('ended');
    expect(onStateChange).toHaveBeenCalledWith(0);

    mockAudio.emit('error');
    expect(onError).toHaveBeenCalledOnce();

    handle.destroy();
    expect(mockAudio.removeAttribute).toHaveBeenCalledWith('src');
    expect(mockAudio.load).toHaveBeenCalledOnce();
    mockAudio.emit('play');
    expect(onStateChange).toHaveBeenCalledTimes(3);
  });
});

describe('self-hosted interface languages', () => {
  it.each(UI_LOCALES)('renders navigation, sync and shortcuts in $nativeName', ({ code, htmlLang }) => {
    const localGuest = { ...guest, backendMode: 'selfhost', loginUrl: '/login' };
    const chrome = getTargetLanguageChrome('de', 'selfhost', code);
    const html = render('TopNav', {
      active: 'today', auth: ownerAuth, sync, siteConfig: selfHostConfig, uiLocale: code,
      availableLangs: ['de', 'es'], onSelectLang: vi.fn(), onLogout: vi.fn(),
    });
    const [header, tabs] = html.split('</header>');
    expect(header).toContain(`aria-label="${t('common.uiLanguage', code)}"`);
    expect(header).toContain(`aria-label="${t('common.languageFilter', code)}"`);
    expect(header).toContain(`aria-label="${t('auth.logout', code)}"`);
    expect(header).toContain(`>${t('auth.logoutShort', code)}<`);
    expect(header).toContain(`>${chrome.nav.vocabulary}<`);
    expect(tabs).toContain(`>${chrome.nav.vocabShort}<`);
    expect(tabs).toContain(`lang="${htmlLang}"`);
    const cjkUi = code === 'zh' || code === 'ja';
    const navs = html.match(/<nav\b[^>]*>/g) ?? [];
    expect(navs).toHaveLength(2);
    for (const nav of navs) {
      expect(nav).toContain(cjkUi ? 'font-ui-serif' : 'font-de');
      expect(nav).not.toContain('font-zh-ui');
    }
    if (cjkUi) {
      expect(header.match(/<select[^>]*font-zh-ui/g)).toHaveLength(2);
      expect(header).toMatch(/<button[^>]*value="ALL"[^>]*font-zh-ui/);
      expect(header).toMatch(/<button[^>]*value="de"[^>]*font-mono-tab/);
      const logout = header.match(/<button[^>]*>/g)?.find(tag => tag.includes(t('auth.logout', code)));
      expect(logout).toContain('font-zh-ui');
    }
    expect(header).toMatch(new RegExp(`<option value="${code}"[^>]*selected`));
    const readOnly = render('SyncBadge', { auth: localGuest, sync, uiLocale: code });
    expect(readOnly).toContain(`title="${t('sync.guestTitle', code)}"`);
    expect(readOnly).toContain(chrome.sync.readOnly);
    expect(readOnly.includes('font-zh-ui')).toBe(cjkUi);
    expect(readOnly).not.toContain('font-ui-serif');
    const error = render('SyncBadge', { auth: ownerAuth, sync: { status: 'error' }, uiLocale: code });
    expect(error).toContain(`title="${t('sync.retryTitle', code)}"`);
    const modal = render('ShortcutModal', { open: true, auth: localGuest, uiLocale: code, onClose: vi.fn() });
    for (const key of ['common.shortcuts', 'shortcuts.subtitle', 'shortcuts.reading', 'shortcuts.listening',
      'shortcuts.export', 'shortcuts.login', 'furigana.toggle'] as const) {
      expect(modal).toContain(t(key, code));
    }
    expect(modal).toContain('>G</dt>');
    expect(modal).not.toContain('>A</dt>');
    expect(modal).not.toContain('KEYBOARD INSTRUMENT MAP');
    expect(html + error + modal).not.toMatch(/hover:opacity|rgba\(/);
  });

  it('defaults to the live locale for self-hosted shortcuts and isolates MoEngine from overrides', () => {
    ui.configureUiLocale({ ...selfHostConfig, defaultNativeLang: 'fr-CA' });
    try {
      const props = { open: true, auth: ownerAuth, onClose: vi.fn() };
      expect(render('ShortcutModal', props)).toContain('Raccourcis clavier');
      const legacy = render('ShortcutModal', { ...props, auth: guest, uiLocale: 'ja' });
      expect(legacy).toContain('KEYBOARD INSTRUMENT MAP');
      expect(legacy).toContain('登录同步个人进度 →');
      expect(legacy).not.toMatch(/>[GA]<\/dt>/);
      const nav = render('TopNav', { active: 'today', auth: guest, sync, uiLocale: 'es' });
      expect(nav).not.toContain('<select');
      expect(nav).toContain('READ-ONLY');
      expect(nav).toContain(t('sync.guestTitle', 'zh'));
    } finally {
      ui.configureUiLocale(selfHostConfig);
    }
  });
});

describe('target-language publication controls', () => {
  const siteConfig: SiteConfig = {
    ...selfHostConfig, defaultTargetLang: 'ja', siteTitle: '日本語ラボ', siteSubtitle: 'Stale subtitle',
  };
  const setupGuest: MoeAuthState = {
    ...guest, backendMode: 'selfhost', needsSetup: true, loginUrl: '/login?mode=setup',
  };

  it('renders an upright Japanese nameplate and localized desktop and mobile tabs', () => {
    const html = render('TopNav', {
      active: 'today', siteConfig, auth: ownerAuth, sync, availableLangs: ['ja', 'fr'], onSelectLang: vi.fn(),
    });
    const [header, tabs] = html.split('</header>');
    expect(header).toContain('aria-label="日本語ラボ"');
    expect(header).toContain('lang="ja"');
    expect(header).toContain('font-target-cjk');
    expect(header).not.toContain('<i ');
    expect(header).toContain('已同步');
    expect(header).toMatch(/<nav[^>]*lang="zh-CN"[^>]*font-ui-serif/);
    expect(tabs).toMatch(/<nav[^>]*lang="zh-CN"[^>]*font-ui-serif/);
    expect(header).toContain('全部');
    for (const tab of ['今日', '词库', '语法', '归档', '管理']) {
      expect(header).toContain(tab);
      expect(tabs).toContain(tab);
    }
    const setup = render('TopNav', { active: 'today', auth: setupGuest, sync, siteConfig: { ...siteConfig, needsSetup: true } });
    expect(setup).toContain('初始设置');
    expect(setup).not.toContain('READ-ONLY');
  });

  it.each([
    ['de', 'Deutsch Lab'], ['fr', 'Français Lab'], ['es', 'Español Lab'],
  ])('keeps Chinese controls when switching to the %s edition', (activeLang, title) => {
    const [header, mobile] = render('TopNav', { active: 'archive', auth: ownerAuth, sync, siteConfig, activeLang }).split('</header>');
    for (const label of ['今日', '词库', '语法', '归档', '管理']) {
      expect(header).toContain(label);
      expect(mobile).toContain(label);
    }
    expect(header).toContain('已同步');
    expect(header).toContain(`aria-label="${title}"`);
    expect(header).not.toMatch(/Heute|Wortschatz|日本語ラボ/);
  });

  it('renders an English UI with a Japanese masthead for English-speaking learners', () => {
    const config = { ...siteConfig, defaultNativeLang: 'en' };
    ui.configureUiLocale(config);
    try {
      const [header, mobile] = render('TopNav', { active: 'today', auth: ownerAuth, sync, siteConfig: config }).split('</header>');
      expect(header).toContain('aria-label="日本語ラボ"');
      expect(header).toMatch(/<nav[^>]*lang="en"[^>]*font-de/);
      for (const label of ['Today', 'Vocabulary', 'Grammar', 'Archive', 'Studio', 'Sync']) expect(header).toContain(label);
      expect(mobile).toContain('Vocab');
      expect(header).not.toContain('词库');
      const today = setupFrontPage(true, true, config);
      for (const label of ['第001号', '日本語精読・精聴ジャーナル', 'READING', 'LISTENING', 'STUDY LOG · 14 DAYS', 'SETUP']) {
        expect(today).toContain(label);
      }
    } finally {
      ui.configureUiLocale(siteConfig);
    }
  });

  it('localizes every Chinese sync state and preserves the pending count and setup link', () => {
    const labels = getTargetLanguageChrome('ja', 'selfhost').sync;
    const setup = render('SyncBadge', { auth: setupGuest, sync, labels });
    expect(setup).toContain('初始设置');
    expect(setup).toContain('href="/login?mode=setup"');
    expect(render('SyncBadge', { auth: guest, sync, labels })).toContain('只读');
    expect(render('SyncBadge', { auth: { ...guest, publicRead: false }, sync, labels })).toContain('登录');
    for (const [status, expected] of Object.entries({ idle: '已同步', syncing: '同步中', pending: '待同步 (7)', error: '同步失败' })) {
      expect(render('SyncBadge', { auth, labels, sync: { status, pendingCount: 7 } })).toContain(expected);
    }
  });

  it('ignores custom branding and active filters for MoEngine', () => {
    const config = { ...siteConfig, mode: 'moengine' as const };
    const html = render('TopNav', {
      active: 'today', siteConfig: config, auth: guest, sync, activeLang: 'ja',
    });
    expect(html).toContain('aria-label="Deutsch Lab"');
    expect(html).toContain('Today');
    expect(html).toContain('READ-ONLY');
    expect(html).not.toContain('日本語ラボ');
    const today = setupFrontPage(true, true, config, 'ja');
    for (const label of ['aria-label="Deutsch Lab"', 'Issue 001', 'Sprachjournal', 'DI, 01. DEZ 2026', 'READ-ONLY']) {
      expect(today).toContain(label);
    }
    expect(today).not.toMatch(/日本語ラボ|第001号|Ausgabe|href="\/studio"/);
  });

  function setupFrontPage(publicRead: boolean, populated: boolean, config = siteConfig, activeLang: string | null = null) {
    const store = ui.getLabStore();
    const snapshot = store.getSnapshot();
    const date = '2026-12-01';
    const lesson = {
      date, targetLang: 'ja', sourceName: '新聞', sourcePlatform: 'Web' as const, topic: '日常', isExample: true,
    };
    const mock = vi.spyOn(store, 'getSnapshot').mockReturnValue({
      ...snapshot, initialized: true, activeLang, auth: config.mode === 'selfhost' ? setupGuest : guest,
      siteConfig: { ...config, needsSetup: config.mode === 'selfhost', publicRead },
      contentIndex: {
        ...snapshot.contentIndex, currentIssue: { number: 1, date },
        lessons: populated ? [
          { ...lesson, type: 'reading', id: 'R1', title: '東京の朝', leadText: '東京の朝。朝日が昇る。' },
          { ...lesson, type: 'listening', id: 'L1', title: '京都の夜', leadText: '星が輝く。' },
        ] : [],
      },
    });
    try {
      return ui.render(ui.TodayPage, { props: {} }).body;
    } finally {
      mock.mockRestore();
    }
  }

  it('keeps both public starter lessons and the lower deck below the compact setup strip', () => {
    const html = setupFrontPage(true, true);
    for (const label of ['日本語ラボ', '第001号', '日本語精読・精聴ジャーナル', '初始设置', '创建站长账号', '東京の朝', '京都の夜',
      '精读', '精听', '词库复习', '语法聚焦', '学习记录 · 14天', '最近课程']) expect(html).toContain(label);
    expect(html).not.toContain('星が輝く。');
    expect(html).toContain('mode=dictate');
    expect(html).toContain(t('today.tryDictation', 'zh'));
    expect(html).not.toContain('Stale subtitle');
    expect(html).toMatch(/folio-date[^>]*lang="zh-CN"[^>]*>2026年/);
    expect(html.indexOf('setup-strip')).toBeGreaterThan(html.indexOf('class="double'));
    expect(html.indexOf('東京の朝')).toBeGreaterThan(html.indexOf('setup-strip'));
    expect(html).not.toContain('notice-card');
    expect(html).not.toContain('Full Archive');
  });

  it.each(['zh-CN', 'ja'])('sets Today editorial text in serif and keeps %s controls compact', defaultNativeLang => {
    const config = { ...selfHostConfig, defaultNativeLang };
    ui.configureUiLocale(config);
    try {
      const html = setupFrontPage(true, true, config);
      const root = html.match(/<div[^>]*today zeitung[^>]*>/)?.[0];
      expect(root).toContain('lang="' + defaultNativeLang + '"');
      expect(root).not.toContain('font-zh-ui');
      expect(html.match(/<nav[^>]*font-ui-serif/g)).toHaveLength(2);
      expect(html.match(/<h3[^>]*font-ui-serif/g)).toHaveLength(4);
      expect(html.match(/<p[^>]*\bkicker\b[^>]*font-ui-serif/g)).toHaveLength(2);
      expect(html).toMatch(/ear-right[^>]*>\s*<b[^>]*font-ui-serif/);
      expect(html).toMatch(/<a href="\/archive"[^>]*font-ui-serif/);
      expect(html).toMatch(/<select[^>]*font-zh-ui/);
      expect(html.match(/<select\b[^>]*>/)?.[0]).toContain('h-[34px] md:h-[26px]');
      expect(html).toContain('log font-mono-tab');
      expect(html).toMatch(/Deutsch\s+<i[^>]*>Lab<\/i>/);
    } finally {
      ui.configureUiLocale(selfHostConfig);
    }
  });

  it.each([
    ['fr', 'Français'], ['en', 'English'], ['es', 'Español'], ['de', 'Deutsch'], ['ru', 'Русский'],
  ])('italicizes only Lab on the %s front page and running header', (lang, nativeName) => {
    const profiles = [{ ...getLanguageProfile(lang), nativeName }];
    const config = { ...selfHostConfig, defaultTargetLang: lang, profiles };
    const today = setupFrontPage(true, true, config);
    const topNav = render('TopNav', { active: 'archive', siteConfig: config, auth: ownerAuth, sync });
    for (const html of [today, topNav]) {
      expect(html).toContain('aria-label="' + nativeName + ' Lab"');
      expect(html).toMatch(new RegExp(nativeName + '\\s+<i\\b[^>]*>Lab</i>'));
    }
  });

  it('renders upright Arabic publication text independently of the Chinese UI on every folio', () => {
    const profiles = [{ ...getLanguageProfile('ar'), nativeName: 'العربية' }];
    const config = { ...selfHostConfig, defaultTargetLang: 'ar', profiles };
    const today = setupFrontPage(true, true, config);
    expect(today).toMatch(/ear-left[^>]*font-target-rtl[^>]*dir="rtl"/);
    expect(today).toMatch(/folio-date[^>]*lang="zh-CN"/);
    expect(today).toMatch(/<nav[^>]*lang="zh-CN"[^>]*font-ui-serif/);
    const topNav = render('TopNav', { active: 'today', siteConfig: config, auth: ownerAuth, sync });
    const store = ui.getLabStore();
    const snapshot = { ...store.getSnapshot(), siteConfig: config, activeLang: 'ar' };
    const mock = vi.spyOn(store, 'getSnapshot').mockReturnValue(snapshot);
    try {
      const reading = ui.render(ui.ReadingPage, { props: {} }).body;
      const listening = ui.render(ui.ListeningPage, { props: {} }).body;
      for (const html of [today, topNav, reading, listening]) {
        const brand = html.match(/<[^>]*publication-title[^>]*>/)?.[0];
        expect(brand).toContain('font-target-rtl');
        expect(brand).toContain('dir="rtl"');
        expect(brand).toContain('lang="ar"');
        expect(html.split('</header>')[0]).not.toMatch(/<i\b/);
        expect(html).toContain('العربية Lab');
      }
      expect(reading).toMatch(/center-folio[^>]*font-ui-serif/);
      expect(listening).toMatch(/folio-brand[^>]*>[\s\S]*?<span[^>]*font-ui-serif/);
      for (const html of [reading, listening]) expect(html).toMatch(/back-link[^>]*font-ui-serif/);
    } finally {
      mock.mockRestore();
    }
  });

  it('switches publication branding but keeps dates and navigation in the UI language', () => {
    const config = { ...selfHostConfig, siteTitle: 'Deutsch Lab' };
    const de = setupFrontPage(true, true, config);
    const ja = setupFrontPage(true, true, config, 'ja');
    for (const label of ['aria-label="Deutsch Lab"', 'SPRACHJOURNAL', 'Ausgabe 001', '2026年']) {
      expect(de).toContain(label);
    }
    for (const label of ['aria-label="日本語ラボ"', '日本語精読・精聴ジャーナル', '第001号', '2026年']) {
      expect(ja).toContain(label);
    }
    for (const html of [de, ja]) {
      expect(html).toMatch(/<nav[^>]*lang="zh-CN"[^>]*>[^]*?今日[^]*?词库[^]*?语法[^]*?归档/);
      expect(html).not.toMatch(/Heute|Wortschatz/);
    }
    const branded = setupFrontPage(true, true, { ...config, siteTitle: 'My Paper' }, 'ja');
    expect(branded).toContain('aria-label="My Paper"');
    expect(branded).toContain('日本語精読・精聴ジャーナル');
  });

  it('shows the full setup card alone for an empty library or a locked instance', () => {
    for (const html of [setupFrontPage(true, false), setupFrontPage(false, true)]) {
      expect(html).toContain('notice-card');
      expect(html).not.toContain('setup-strip');
      expect(html).not.toContain('東京の朝');
      expect(html).not.toContain('最近课程');
    }
  });
});
