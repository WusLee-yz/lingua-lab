import { describe, expect, it, vi } from 'vitest';
import { parse } from 'postcss';

// Vitest stubs stylesheet imports. Read the original rules for PostCSS.
const { readFileSync } = await vi.importActual<{
  readFileSync(path: URL, encoding: 'utf8'): string;
  readFileSync(path: URL): Uint8Array;
}>('node:fs');
const globalStyles = readFileSync(new URL('../src/styles/global.css', import.meta.url), 'utf8');
const tokens = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../src/layouts/BaseLayout.astro', import.meta.url), 'utf8');

function declarations(selector: string, source = globalStyles) {
  const result: Record<string, string> = {};
  parse(source).walkRules(rule => {
    if (!rule.selectors.includes(selector)) return;
    rule.walkDecls(decl => {
      result[decl.prop] = decl.value + (decl.important ? ' !important' : '');
    });
  });
  return result;
}

function mediaStyles(query: string, source = globalStyles) {
  const rules: string[] = [];
  parse(source).walkAtRules('media', rule => {
    if (rule.params === query) rules.push(rule.toString());
  });
  return rules.join('\n');
}

describe('shared design tokens and motion', () => {
  it('keeps the publication to its four original inks, including embedded SVG controls', () => {
    const inks = ['#141414', '#C81E1E', '#F4F1EA', '#FFFFFF'];
    const source = [tokens, globalStyles, ...['Today', 'Listening', 'Studio', 'Reading', 'Grammar', 'Vocabulary', 'Archive', 'Login'].map(pageStyles)].join('\n');
    const colors = Array.from(source.matchAll(/(?:#|%23)([\da-f]{3,8})\b/gi), m => '#' + m[1].toUpperCase());
    expect([...new Set(colors)].sort()).toEqual(inks);
    expect(source).not.toMatch(/\b(?:rgba?|hsla?|oklch|color-mix)\(/i);
    expect(declarations('::placeholder')).toMatchObject({ color: 'var(--ink-primary)', opacity: '1' });
  });

  it('loads the optical-size and weight axes in both Literata styles and all four Japanese serif weights', () => {
    expect(globalStyles).toContain('@import "@fontsource-variable/literata/standard.css";');
    expect(globalStyles).toContain('@import "@fontsource-variable/literata/standard-italic.css";');
    expect(globalStyles).not.toContain('@import "@fontsource-variable/literata";');
    expect(layout).toContain('Noto+Serif+JP:wght@400;500;600;700');
  });

  it('uses Noto Sans SC after IBM Plex Mono and keeps the mechanical duration token', () => {
    const mono = declarations(':root', tokens)['--font-mono'];
    expect(mono).toMatch(/'IBM Plex Mono'.*'Noto Sans SC'/);
    expect(mono).not.toContain('PingFang SC');
    expect(mono).not.toContain('Playfair Numerals');
    expect(declarations(':root', tokens)['--font-serif-de']).toMatch(/^'Playfair Numerals'/);
    expect(declarations(':root', tokens)['--font-serif-zh']).toMatch(/^'Playfair Numerals'/);
    expect(globalStyles).toContain("font-family: 'Playfair Numerals'");
    expect(globalStyles).toContain('unicode-range: U+0030-0039;');
    expect(tokens).toContain('--motion-mechanical: 80ms');
  });

  it('disables both kinds of motion for all elements and pseudo-elements', () => {
    const reduced = mediaStyles('(prefers-reduced-motion: reduce)');
    for (const selector of ['*', '*::before', '*::after']) {
      expect(declarations(selector, reduced)).toMatchObject({
        'transition-duration': '0ms !important', 'animation-duration': '0ms !important',
      });
    }
  });

  it('uses solid unreached bars and plain peek triggers with red hover and hold states', () => {
    const bar = declarations('.unreached-bar');
    expect(bar['background-color']).toBe('var(--bg-focus)');
    expect(bar).not.toHaveProperty('opacity');
    expect(declarations('.peek-trigger').color).toBe('var(--ink-secondary)');
    expect(declarations('.peek-trigger:hover').color).toBe('var(--signal-red)');
    expect(declarations('.peek-trigger[data-active="true"]').color).toBe('var(--signal-red)');
  });

  it('centers caret text and allows long corrections and wrong words to wrap', () => {
    expect(declarations('.proof-caret-word')['text-align']).toBe('center');
    for (const selector of ['.proof-token-wrong', '.proof-token-correction']) {
      expect(declarations(selector)).toMatchObject({ 'overflow-wrap': 'anywhere', 'max-width': '100%' });
    }
  });

  it('defines multi-language CJK serif fallback, .font-target utility, and RTL direction rules', () => {
    expect(declarations(':root', tokens)['--font-serif-cjk']).toContain('Noto Serif JP');
    expect(declarations('.font-target')['font-family']).toBe('var(--font-serif-de)');
    expect(declarations('.font-target-cjk')['font-family']).toBe('var(--font-serif-cjk)');
    expect(declarations('.font-target-cjk').hyphens).toBe('none');
    expect(declarations('[dir="rtl"]')).toMatchObject({ direction: 'rtl', 'unicode-bidi': 'isolate' });
  });

  it('selects Chinese and Korean glyphs for both ways of specifying a CJK target', () => {
    expect(declarations(':root', tokens)['--font-serif-kr'])
      .toBe("'Noto Serif KR', 'AppleMyungjo', 'Batang', 'Noto Serif JP', 'Noto Serif SC', serif");
    for (const selector of ['.font-target-cjk', '.font-target[data-font="serif-cjk"]']) {
      expect(declarations(selector + ':lang(zh)')['font-family']).toBe('var(--font-serif-zh)');
      expect(declarations(selector + ':lang(ko)')['font-family']).toBe('var(--font-serif-kr)');
    }
  });

  it('uses localized editorial serifs and keeps compact controls sans serif', () => {
    expect(declarations('.font-ui-serif')['font-family']).toBe('var(--font-serif-zh)');
    expect(declarations('.font-ui-serif:lang(ja)')['font-family']).toBe("'Playfair Numerals', var(--font-serif-cjk)");
    expect(declarations('.font-zh-editorial:lang(ja)')['font-family']).toBe('var(--font-serif-cjk)');
    expect(declarations('.font-zh-ui')['font-family']).toBe('var(--font-sans-zh)');
  });

  it('sets upright CJK and RTL mastheads and avoids tracking in connected scripts', () => {
    expect(declarations(':root', tokens)['--font-serif-rtl'])
      .toBe("'Amiri', 'Noto Naskh Arabic', 'Geeza Pro', Georgia, 'Times New Roman', serif");
    expect(declarations('.font-target-rtl')['font-family']).toBe('var(--font-serif-rtl)');
    expect(declarations('.publication-title.font-target-cjk[lang]')).toMatchObject({
      'font-style': 'normal', 'font-weight': '700', 'word-break': 'auto-phrase',
    });
    expect(declarations('.publication-title.font-target-rtl[lang]')).toMatchObject({
      'font-style': 'normal', 'font-weight': '700', 'letter-spacing': '0',
    });
  });
});

function pageStyles(page: string) {
  const file = new URL(`../src/components/pages/${page}Page.svelte`, import.meta.url);
  return readFileSync(file, 'utf8').split('<style>')[1].split('</style>')[0];
}

describe('broadsheet and lesson titles', () => {
  const today = pageStyles('Today');

  it('centers the nameplate and ears above a shared gap at both breakpoints', () => {
    const base = parse(today);
    base.walkAtRules('media', rule => { rule.remove(); });
    expect(declarations('.plate', base.toString())).toMatchObject({
      'align-items': 'center', 'padding-bottom': '16px',
    });
    expect(declarations('.nameplate', base.toString())).toMatchObject({
      'font-size': 'clamp(44px, 6.2vw, 88px)', 'line-height': '1.15', 'padding-block': '4px',
      'min-width': '0', 'overflow-wrap': 'break-word', 'text-wrap': 'balance',
    });
    expect(declarations('.nameplate i', today)).toMatchObject({ 'font-weight': '400', 'font-style': 'italic' });
    const desktop = mediaStyles('(width >= 768px)', today);
    for (const selector of ['.nameplate.font-target-cjk', '.nameplate.font-target-rtl']) {
      expect(declarations(selector, desktop)['font-size']).toBe('clamp(40px, 5vw, 72px)');
    }
    const mobile = mediaStyles('(width < 768px)', today);
    expect(declarations('.plate', mobile)['padding-bottom']).toBe('10px');
    expect(declarations('.nameplate', mobile)['font-size']).toBe('clamp(34px, 10vw, 48px)');
  });

  it('keeps the drop cap gap consistent with its fallback and allows upright bylines', () => {
    const cap = declarations('.copy:not(.empty-copy):not(.no-dropcap)::first-letter', today);
    expect(cap).toMatchObject({ 'margin-right': '4px', padding: '3px 4px 0 0' });
    expect(declarations('.by', today)['font-style']).toBe('italic');
    expect(declarations('.by.not-italic', today)['font-style']).toBe('normal');
  });

  it('wraps CJK ears, leads, dispatches and lesson titles by phrase', () => {
    expect(declarations('.ear.font-target-cjk', today)['word-break']).toBe('auto-phrase');
    expect(declarations('.leads h2.font-target-cjk', today)['word-break']).toBe('auto-phrase');
    expect(declarations('.news li span.font-target-cjk', today)['word-break']).toBe('auto-phrase');
    expect(declarations('h1.font-target-cjk', pageStyles('Reading'))['word-break']).toBe('auto-phrase');
    expect(declarations('.audio-deck-title.font-target-cjk', pageStyles('Listening'))['word-break']).toBe('auto-phrase');
  });
});

describe('page controls', () => {
  it('keeps the two levels of listening controls free of adjacent solid fills', () => {
    const css = pageStyles('Listening');
    expect(declarations('.audio-deck', css).background).toBe('var(--bg-focus)');
    const mode = declarations('.mobile-modes button[aria-pressed="true"]', css);
    const display = declarations('.submodes button[aria-pressed="true"]', css);
    expect(mode['text-decoration']).toBe('underline');
    expect(display.color).toBe('var(--signal-red)');
    for (const styles of [mode, display]) {
      expect(styles).not.toHaveProperty('background');
      expect(styles).not.toHaveProperty('background-color');
    }
  });

  it('replaces the native select arrow with an inset SVG and omits it for disabled controls', () => {
    expect(declarations('select')).toMatchObject({
      appearance: 'none', '-webkit-appearance': 'none',
      'background-image': expect.stringMatching(/data:image\/svg\+xml,.*stroke='%23141414'/),
      'background-repeat': 'no-repeat', 'background-position': 'right 10px center',
      'background-size': '10px 6px', 'padding-right': '30px',
    });
    expect(declarations('select:disabled')['background-image']).toBe('none');
    expect(declarations('.select-compact')).toMatchObject({
      'background-position': 'right 6px center', 'background-size': '8px 5px', 'padding-right': '22px',
    });
  });

  it('mirrors select clearance for inherited and explicit RTL direction', () => {
    for (const selector of ['[dir="rtl"] select', 'select[dir="rtl"]']) {
      expect(declarations(selector)).toMatchObject({
        'background-position': 'left 10px center', 'padding-left': '30px', 'padding-right': '10px',
      });
    }
    for (const selector of ['[dir="rtl"] select.select-compact', 'select.select-compact[dir="rtl"]']) {
      expect(declarations(selector)).toMatchObject({
        'background-position': 'left 6px center', 'padding-left': '22px', 'padding-right': '6px',
      });
    }
  });

  it('keeps field padding and focus backgrounds from covering the arrow', () => {
    for (const [page, selector] of [['Studio', 'select.studio-input'], ['Login', 'select.auth-field']]) {
      const styles = pageStyles(page);
      expect(declarations(selector, styles)).toMatchObject({
        'padding-right': '34px', 'background-position': 'right 12px center',
      });
      expect(declarations(selector + ':dir(rtl)', styles)).toMatchObject({
        'padding-left': '34px', 'background-position': 'left 12px center',
      });
    }
    for (const selector of ['select', 'select:focus']) {
      expect(declarations(selector, pageStyles('Archive'))).not.toHaveProperty('background');
    }
    const nav = readFileSync(new URL('../src/components/shared/TopNav.svelte', import.meta.url), 'utf8');
    const narrow = mediaStyles('(width < 440px)', nav.split('<style>')[1].split('</style>')[0]);
    expect(declarations('.selfhost-header select', narrow)).toMatchObject({
      'padding-left': '6px', 'padding-right': '20px',
    });
  });

  it('keeps tablet categories scrollable without a scrollbar taking up toolbar height', () => {
    const desktop = mediaStyles('(width >= 768px)', pageStyles('Grammar'));
    expect(declarations('.selfhost .categories', desktop)).toMatchObject({
      'overflow-x': 'auto', 'scrollbar-width': 'none',
    });
    expect(declarations('.selfhost .categories::-webkit-scrollbar', desktop).display).toBe('none');
  });

  it('gives mobile review toggles space', () => {
    const mobile = mediaStyles('(width < 768px)', pageStyles('Vocabulary'));
    expect(declarations('.return-bar .aid-toggle', mobile)['padding-inline']).toBe('8px');
  });

  it('preserves mixed case in Studio labels', () => {
    expect(declarations('.studio-label', pageStyles('Studio'))['text-transform']).toBeUndefined();
  });
});

describe('mobile layout', () => {
  const mobile = mediaStyles('(max-width: 767px)');

  it('accounts for the safe areas, tabs, single rule and paper strip', () => {
    expect(declarations(':root', tokens)).toMatchObject({
      '--topbar-h': '48px',
      '--safe-top': 'env(safe-area-inset-top, 0px)',
      '--safe-bottom': 'env(safe-area-inset-bottom, 0px)',
      '--mobile-tabbar-h': '50px',
    });
    expect(declarations('body', mobile)['min-height']).toBe('100dvh');
    expect(declarations('body:has(.mobile-tabbar)', mobile)['padding-bottom'])
      .toBe('calc(var(--mobile-tabbar-h) + 5px + var(--safe-bottom))');
    expect(declarations('body:has(.vocabulary)', mobile)['padding-bottom']).toBe('0');
    expect(declarations('body:has(.grammar)', mobile)['padding-bottom']).toBe('0');
  });

  it('clips horizontal overflow, wraps German compounds and prevents iOS focus zoom', () => {
    for (const selector of ['html', 'body']) {
      expect(declarations(selector)['overflow-x']).toBe('clip');
    }
    for (const selector of ['.font-de', '[lang="de"]']) {
      expect(declarations(selector)).toMatchObject({ 'overflow-wrap': 'break-word', hyphens: 'auto' });
    }
    for (const control of ['input', 'textarea', 'select']) {
      expect(declarations(control, mobile)['font-size']).toBe('max(16px, 1em)');
    }
  });

  it('gives mask presses the same fast feedback as the mobile trigger', () => {
    expect(tokens).toContain('--motion-fast: 120ms');
    expect(declarations('.m1-spoiler .peek-trigger', mobile)['transition-duration']).toBe('var(--motion-fast)');
    expect(declarations('.m1-spoiler:has(> .m1-spoiler-wrap:active) .peek-trigger', mobile)).toMatchObject({
      color: 'var(--signal-red)', 'border-color': 'var(--signal-red)',
    });
  });
});

describe('home screen installation', () => {
  it('links the standalone manifest and icons from the shared layout', () => {
    for (const [name, content] of Object.entries({
      viewport: 'width=device-width, initial-scale=1.0, viewport-fit=cover',
      'theme-color': '#F4F1EA',
      'apple-mobile-web-app-capable': 'yes',
      'apple-mobile-web-app-status-bar-style': 'default',
      'apple-mobile-web-app-title': 'Lingua Lab',
    })) {
      expect(layout).toContain(`name="${name}" content="${content}"`);
    }
    expect(layout).toContain('rel="manifest" href="/manifest.webmanifest"');
    expect(layout).toContain('rel="apple-touch-icon" href="/icons/apple-touch-icon.png"');
    expect(layout).toContain('rel="icon" type="image/svg+xml" href="/icons/icon.svg"');

    const manifest = JSON.parse(readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));
    expect(manifest).toMatchObject({
      name: 'Lingua Lab', short_name: 'Lingua Lab', start_url: '/', display: 'standalone',
      background_color: '#F4F1EA', theme_color: '#F4F1EA',
      icons: expect.arrayContaining([
        { src: '/icons/icon.svg', sizes: 'any', type: 'image/svg+xml' },
        { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      ]),
    });
    const svg = readFileSync(new URL('../public/icons/icon.svg', import.meta.url), 'utf8');
    expect(svg).toContain('<svg');
    for (const color of ['#F4F1EA', '#141414', '#C81E1E']) expect(svg).toContain(color);
  });

  it.each([
    ['apple-touch-icon.png', 180], ['icon-192.png', 192], ['icon-512.png', 512],
  ])('ships %s as a square %ipx PNG', (file, size) => {
    const bytes = readFileSync(new URL(`../public/icons/${file}`, import.meta.url));
    expect(Array.from(bytes.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(header.getUint32(16)).toBe(size);
    expect(header.getUint32(20)).toBe(size);
  });
});
