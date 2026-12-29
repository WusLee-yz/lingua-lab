import { build } from 'esbuild';
import { compile } from 'svelte/compiler';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const { readFileSync } = await vi.importActual<{
  readFileSync(path: URL | string, encoding: 'utf8'): string;
}>('node:fs');

const grammarSource = readFileSync(new URL('../src/components/pages/GrammarPage.svelte', import.meta.url), 'utf8');
const listeningSource = readFileSync(new URL('../src/components/pages/ListeningPage.svelte', import.meta.url), 'utf8');

describe('Listening sentence boundaries', () => {
  let computeSegmentStopTime: (
    seg: { startSec: number; endSec: number },
    nextSeg: { startSec: number } | null | undefined,
    opts: { isAudioOnly: boolean; playbackRate?: number },
  ) => number;

  // Load the actual module export in Node without mounting a player.
  beforeAll(async () => {
    const { fileURLToPath } = await vi.importActual<{ fileURLToPath(url: URL): string }>('node:url');
    const result = await build({
      stdin: {
        resolveDir: fileURLToPath(new URL('../src/components/pages', import.meta.url)),
        contents: "export { computeSegmentStopTime } from './ListeningPage.svelte';",
      },
      write: false, bundle: true, platform: 'node', format: 'esm',
      plugins: [{
        name: 'listening-module',
        setup(builder) {
          builder.onLoad({ filter: /\.svelte$/ }, ({ path }) => ({
            contents: compile(readFileSync(path, 'utf8'), { filename: path, generate: 'server' }).js.code,
          }));
        },
      }],
    });
    const code = encodeURIComponent(result.outputFiles[0].text);
    ({ computeSegmentStopTime } = await import(/* @vite-ignore */ 'data:text/javascript,' + code));
  });

  const seg = { startSec: 1, endSec: 4 };
  const youtube = { isAudioOnly: false };

  it.each([
    [4, 3.82], [4.1, 3.92], [3.9, 3.72], [4.34, 4],
  ])('anticipates adjacent or overlapping YouTube speech at %ss without extending the cue', (startSec, expected) => {
    expect(computeSegmentStopTime(seg, { startSec }, youtube)).toBeCloseTo(expected, 6);
  });

  it('uses the small lead after a clean pause and on the last YouTube segment', () => {
    const first = { startSec: 0, endSec: 0.25 };
    expect(computeSegmentStopTime(first, { startSec: 0.6 }, youtube)).toBeCloseTo(0.225, 6);
    for (const next of [{ startSec: 5 }, null, undefined]) {
      expect(computeSegmentStopTime(seg, next, { ...youtube, playbackRate: 2 })).toBeCloseTo(3.96, 6);
    }
  });

  it.each([
    [0, 3.82], [0.25, 3.91], [0.75, 3.865], [1.25, 3.775], [2, 3.64], [3, 3.64],
  ])('scales and bounds the YouTube lead at %sx', (playbackRate, expected) => {
    expect(computeSegmentStopTime(seg, { startSec: 4 }, { ...youtube, playbackRate })).toBeCloseTo(expected, 6);
  });

  it('keeps the exact HTML5 audio endpoint at any rate, even for overlapping cues', () => {
    for (const next of [{ startSec: 3.95 }, { startSec: 4 }, null]) {
      expect(computeSegmentStopTime(seg, next, { isAudioOnly: true, playbackRate: 2 })).toBe(seg.endSec);
    }
  });

  it('bounds the lead for short clips and preserves a minimum window for overlaps', () => {
    const short = { startSec: 1, endSec: 1.1 };
    expect(computeSegmentStopTime(short, { startSec: 1.1 }, { ...youtube, playbackRate: 2 })).toBeCloseTo(1.085, 6);
    expect(computeSegmentStopTime(short, null, youtube)).toBeCloseTo(1.09, 6);
    expect(computeSegmentStopTime(short, { startSec: 1.01 }, youtube)).toBeCloseTo(1.05, 6);
    expect(computeSegmentStopTime(seg, { startSec: 1 }, youtube)).toBeCloseTo(1.1, 6);
    expect(computeSegmentStopTime({ startSec: 1, endSec: 1 }, null, youtube)).toBe(1);
  });
});

describe('strict single-item H peek isolation', () => {
  it('GrammarPage strictly scopes H peek to the explicitly clicked corpus sentence', () => {
    expect(grammarSource).toContain('let selectedOccId = $state<string | null>(null);');
    expect(grammarSource).toContain('selectedOccId !== null && corpus.some(item => item.id === selectedOccId)');
    expect(grammarSource).toContain('peekActive={canPeek && peekHeld}');
    expect(grammarSource).toContain('{@render translation(occ.id, occ.translationZh, isSelected)}');
    expect(grammarSource).toContain('data-selected={isSelected ? \'true\' : \'false\'}');
    // Must not reveal on mouseenter/hover.
    expect(grammarSource).not.toContain('onmouseenter');
    expect(grammarSource).not.toContain('onpointerenter');
  });

  it('ListeningPage splits stage and analysis peek state so blind H never opens both panels', () => {
    expect(listeningSource).toContain("let focusedPeekZone = $state<PeekZone>('stage');");
    expect(listeningSource).toContain('let stagePeekPinned = $state(false);');
    expect(listeningSource).toContain('let analysisPeekPinned = $state(false);');
    expect(listeningSource).toContain("const listenStagePeekActive = $derived(blind && focusedPeekZone === 'stage' && peekHeld);");
    expect(listeningSource).toContain("const listenAnalysisPeekActive = $derived(blind && focusedPeekZone === 'analysis' && peekHeld);");
  });
});

describe('Listening 4 independent training modules (desktop + mobile)', () => {
  it('keeps a unified 38% / 62% desktop split across all 4 modes so switching never shifts layout', () => {
    expect(listeningSource).toContain('grid-template-columns: 38% 62%;');
    expect(listeningSource).not.toContain('main[data-mode="DICTATE"]');
    expect(listeningSource).not.toContain('main[data-mode="SHADOW"]');
    expect(listeningSource).not.toContain('main[data-mode="RETELL"]');
  });

  it('gives SHADOW a flat speed strip and unmasked muted grey Chinese translation', () => {
    expect(listeningSource).toContain('const shadowRates = [0.75, 0.9, 1, 1.15];');
    expect(listeningSource).toContain('class="font-zh-editorial teleprompter-zh">{seg.translationZh}</p>');
    expect(listeningSource).toContain('class="shadow-speeds font-mono-tab"');
    // SHADOW must not be masked by M1 in either desktop or mobile.
    const shadowBlock = listeningSource.split('MODULE 3: SHADOW')[1].split('MODULE 4: RETELL')[0];
    expect(shadowBlock).not.toContain('M1Spoiler');
  });

  it('gives RETELL a focused recall card without a hide-skeleton toggle and without left analysis mask', () => {
    const retellBlock = listeningSource.split('MODULE 4: RETELL')[1].split('</section>')[0];
    expect(retellBlock).toContain('class="font-zh-editorial recall-zh"');
    expect(retellBlock).toContain('aria-label="德语骨架词"');
    expect(retellBlock).toContain('本句重点词汇');
    expect(retellBlock).toContain('本句语法注');
    expect(retellBlock).not.toContain('隐藏骨架词');
    expect(listeningSource).not.toContain('隐藏骨架词');
  });

  it('gives DICTATE a left segment matrix tab and a focused single-sentence proofreading stage', () => {
    expect(listeningSource).toContain('aria-label="听写句序矩阵"');
    expect(listeningSource).toContain('PREV · SEG');
    expect(listeningSource).toContain('NEXT · SEG');
    expect(listeningSource).toContain('class="focus-stage dictate-stage"');
  });

  it('supports both vertical (ArrowUp/ArrowDown) and horizontal (ArrowLeft/ArrowRight) segment navigation', () => {
    expect(listeningSource).toContain("['arrowleft', 'arrowright', 'arrowup', 'arrowdown']");
    expect(listeningSource).toContain("case 'arrowup':");
    expect(listeningSource).toContain("case 'arrowdown':");
  });

  it('places the 4 mode controls in the centered warm-paper folio bar above a pure NTS audio console', () => {
    expect(listeningSource).toContain('class="folio-bar"');
    expect(listeningSource).toContain('class="folio-modes font-de"');
    const consoleMarkup = listeningSource.split('Pure 40px NTS Black Audio Transport Console')[1].split('</header>')[0];
    expect(consoleMarkup).not.toContain('role="group" aria-label="训练模式"');
    expect(consoleMarkup).toContain('class="transport"');
  });
});

describe('TodayPage Zeitung broadsheet layout', () => {
  const todaySource = readFileSync(new URL('../src/components/pages/TodayPage.svelte', import.meta.url), 'utf8');

  it('renders the broadsheet plate with ears, folio bar, double rule, subgrid twin leads, and 3-column lower deck', () => {
    expect(todaySource).toContain('Deutsch <i>Lab</i>');
    expect(todaySource).toContain('class="ear ear-left"');
    expect(todaySource).toContain('class="ear ear-right"');
    expect(todaySource).toContain('class="folio"');
    expect(todaySource).toContain('class="double"');
    expect(todaySource).toContain('grid-template-rows: subgrid;');
    expect(todaySource).toContain('initial-letter: 2;');
    expect(todaySource).toContain('grid-template-columns: 1fr 1fr 1fr;');
    expect(todaySource).toContain('border-bottom: 2px dotted var(--sync-idle);');
  });

  it('supports dynamic self-hosted masthead, multi-language edition switcher, and owner Studio navigation', () => {
    expect(todaySource).toContain('formatMastheadDate(');
    expect(todaySource).toContain('class="edition-bar font-mono-tab"');
    expect(todaySource).toContain("href: '/studio'");
    expect(todaySource).toContain('/login?mode=setup');
  });
});

describe('multi-language & HTML5 audio upgrades across study pages', () => {
  it('ListeningPage mounts HTML5 <audio> via createAudioPlayerAdapter and uses CharInputBar + language diff options', () => {
    expect(listeningSource).toContain('export function createAudioPlayerAdapter(');
    expect(listeningSource).toContain('getLessonMedia(lesson)');
    expect(listeningSource).toContain('use:mountAudioPlayer={media.audioUrl}');
    expect(listeningSource).toContain('<CharInputBar');
    expect(listeningSource).toContain('computeProofDiff(segText(seg), attempt.lastInput, diffOptions)');
    expect(listeningSource).toContain('segmentTextWithVocab(segText(line), line.vocab ?? [], vocabSegOptions)');
  });

  it('GrammarPage uses dynamic language grammar categories and CharInputBar in cloze drills', () => {
    expect(grammarSource).toContain('getGrammarCategoryMap(');
    expect(grammarSource).toContain('<CharInputBar');
    expect(grammarSource).not.toContain('GRAMMAR_CATEGORY_LABELS');
    expect(grammarSource).not.toContain('<UmlautBar');
  });
});
