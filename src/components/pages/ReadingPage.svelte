<script lang="ts">
  import { onDestroy } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import { genderBadge, readingSurface } from './ListeningPage.svelte';
  import EmptyState, { privateSitePrompt } from '../shared/EmptyState.svelte';
  import M1Spoiler from '../shared/M1Spoiler.svelte';
  import ShortcutModal from '../shared/ShortcutModal.svelte';
  import SyncBadge from '../shared/SyncBadge.svelte';
  import {
    createVocabEntryFromLesson, formatDotDate, segmentTextWithVocab, toLocalYmd, vocabStorageKey, type TextSegmentChunk,
  } from '../../lib/format';
  import { t, type TranslationKey } from '../../lib/i18n';
  import { getLanguageProfile, getPublication, uiLocaleStore } from '../../lib/languages';
  import { resolveBreadcrumbFromSearch } from '../../lib/navigation';
  import { getCollocationPair, getTargetLang } from '../../lib/schema-compat';
  import { canFireSingleKey } from '../../lib/shortcuts';
  import {
    furiganaStore, getDictionaryLinks, getReadingAidMeta, hasKanji, setFuriganaEnabled,
  } from '../../lib/study-tools';
  import { getLabStore, lessonLoadKey } from '../../lib/sync-store';
  import type { LessonVocabItem, SourcePlatform, VocabSourceRef } from '../../lib/types';

  const locationSearch = typeof window === 'undefined' ? '' : window.location.search;
  const uid = $props.id();
  const mobile = new MediaQuery('(width < 768px)');
  const lessonId = new URLSearchParams(locationSearch).get('id')?.trim() ?? '';

  function label(key: TranslationKey, legacy: string) {
    return isSelfHost ? t(key, uiLocale) : legacy;
  }

  const store = getLabStore();
  const uiLocale = $derived($uiLocaleStore);
  let snapshot = $state.raw(store.getSnapshot());
  const accessPrompt = $derived(privateSitePrompt(snapshot, uiLocale));
  let loading = $state(Boolean(lessonId));
  let shortcutsOpen = $state(false);
  let focused = $state(false);
  let peekHeld = $state(false);
  let peekFlash = $state(false);
  let peekTimer: number;
  let translationPinned = $state(false);
  let linkedWord = $state.raw<TextSegmentChunk | null>(null);
  let linkTimer: number;
  let barWidths = $state.raw<string[]>();
  let specimen = $state<HTMLParagraphElement>();

  $effect(() => {
    try { sessionStorage.setItem('dvl:app-entered', '1'); } catch { /* Storage may be disabled. */ }
    const unsubscribe = store.subscribe((next) => { snapshot = next; });
    void store.bootstrap();
    return unsubscribe;
  });

  const loadKey = $derived(lessonLoadKey(snapshot));
  $effect(() => {
    if (!lessonId || !loadKey) return;
    let cancelled = false;
    loading = true;
    void store.loadLesson(lessonId).finally(() => {
      if (!cancelled) loading = false;
    });
    return () => { cancelled = true; };
  });

  const lesson = $derived.by(() => {
    const content = snapshot.lessons[lessonId];
    return content?.type === 'reading' && content.id === lessonId ? content : null;
  });
  const {
    chrome, chromeLang, displayLang, displayDir, isSelfHost, isCjkUi,
    siteTitle, titleParts, cjkMasthead, rtlMasthead, uprightMasthead, pageTitle,
  } = $derived(
    getPublication(snapshot.siteConfig, lesson ? getTargetLang(lesson) : snapshot.activeLang, uiLocale),
  );
  const breadcrumb = $derived(resolveBreadcrumbFromSearch(locationSearch, chrome.nav));
  const section = $derived(isSelfHost ? chrome.sections.reading : chrome.dispatchType.reading);
  const targetLang = $derived(lesson ? getTargetLang(lesson) : 'de');
  const nativeLang = $derived(lesson?.nativeLang || snapshot.siteConfig.defaultNativeLang || 'zh-CN');
  const nativeDir = $derived(getLanguageProfile(nativeLang, snapshot.siteConfig.profiles).direction);
  const profile = $derived(getLanguageProfile(targetLang, snapshot.siteConfig.profiles));
  const targetFontClass = $derived(
    profile.fontFamily === 'serif-cjk'
      ? 'font-target font-target-cjk'
      : profile.fontFamily === 'serif-rtl'
        ? 'font-target font-target-rtl'
        : 'font-de',
  );
  const lessonText = $derived(lesson ? (lesson.text ?? lesson.textDe) : '');
  const hasRubyContent = $derived(lesson?.vocab.some(item => item.reading?.trim()));
  const readingAid = $derived(isSelfHost && hasRubyContent ? getReadingAidMeta(profile, uiLocale) : null);
  const showRuby = $derived(!!readingAid && $furiganaStore);
  const vocabById = $derived(showRuby ? new Map(lesson?.vocab.map(item => [item.id, item])) : null);
  const lessonTranslation = $derived(lesson ? (lesson.translation ?? lesson.translationZh) : '');
  const showArticleTitle = $derived(
    Boolean(lesson?.title?.trim() && !lessonText.trim().startsWith(lesson.title.trim())),
  );
  const wordUnit = $derived(
    targetLang === 'de' ? 'WÖRTER' : profile.wordSegmentation === 'segmenter' ? 'CHARS' : 'WORDS',
  );
  const chunks = $derived(
    lesson
      ? segmentTextWithVocab(lessonText, lesson.vocab, {
          lang: targetLang,
          wordSegmentation: profile.wordSegmentation,
          stripArticlePattern: profile.stripArticlePattern,
        })
      : [],
  );
  const read = $derived(snapshot.progress.lessons[lessonId]?.completed ?? false);
  const sheetItem = $derived(mobile.current && linkedWord
    ? lesson?.vocab.find((item) => item.id === linkedWord?.vocabId)
    : null);

  $effect(() => {
    document.title = pageTitle(isSelfHost ? section : lesson?.title?.trim() || section);
  });

  function toggleRead() {
    if (!lesson) return;
    const now = new Date();
    const date = toLocalYmd(now);
    const timestamp = now.toISOString();
    store.updateProgress((prev) => {
      const current = prev.lessons[lessonId];
      const completed = !current?.completed;
      const today = prev.studyLog[date] ?? { date, l: false, v: false };
      return {
        ...prev,
        lessons: {
          ...prev.lessons,
          [lessonId]: {
            ...current, lessonId, type: 'reading', completed, updatedAt: timestamp,
            completedAt: completed ? timestamp : undefined,
          },
        },
        studyLog: completed ? { ...prev.studyLog, [date]: { ...today, r: true } } : prev.studyLog,
      };
    });
  }

  function sentences(text: string, language: string) {
    try {
      const segmenter = new Intl.Segmenter(language, { granularity: 'sentence' });
      return Array.from(segmenter.segment(text), ({ segment }) => segment.trim());
    } catch {
      return text.split(/(?<=[.!?。！？])\s+/).map((part) => part.trim()).filter(Boolean);
    }
  }

  function formatPlatformLabel(platform: SourcePlatform, mobileView = false): string {
    if (isSelfHost) {
      switch (platform) {
        case 'YouTube': return t('studio.youtube', uiLocale);
        case 'Web': return t('studio.web', uiLocale);
        case 'Text': return t('studio.text', uiLocale);
        case 'Podcast': return t('studio.podcast', uiLocale);
        case 'Audio': return t('studio.audio', uiLocale);
        default: return platform;
      }
    }
    switch (platform) {
      case 'YouTube': return mobileView ? 'YouTube 视频简介' : 'YouTube 视频原文';
      case 'X': return 'X 原创推文';
      case 'Web': return 'Web 网页文章';
      case 'RSS': return 'RSS 订阅文章';
      case 'Text': return '自定义文本';
      case 'Podcast': return 'Podcast 播客文稿';
      case 'Audio': return 'Audio 音频文稿';
      default: return platform;
    }
  }

  function collect(item: LessonVocabItem) {
    if (!lesson) return;
    const id = vocabStorageKey(item.id, targetLang);

    const matchedTerm = chunks.find((chunk) => chunk.vocabId === item.id)?.text;
    const targetLines = sentences(lessonText, targetLang);
    const nativeLines = sentences(lessonTranslation, nativeLang);
    const index = matchedTerm ? targetLines.findIndex((line) => line.includes(matchedTerm)) : -1;
    const sentence = targetLines[index] ?? lessonText;
    const translation = targetLines.length === nativeLines.length && index >= 0
      ? nativeLines[index]
      : lessonTranslation;
    const source: VocabSourceRef = {
      lessonId,
      lessonType: 'reading',
      matchedTerm,
      sentence,
      sentenceDe: sentence,
      translation,
      translationZh: translation,
    };

    const isExample = lesson.isExample;
    store.updateVocab(prev => {
      const existing = prev.items[id];
      if (existing?.sources.some(ref => ref.lessonId === lessonId)) return prev;
      const entry = existing
        ? { ...existing, sources: [...existing.sources, source], updatedAt: new Date().toISOString() }
        : { ...createVocabEntryFromLesson(item, source, new Date(), { targetLang, nativeLang }), isExample };
      return { ...prev, items: { ...prev.items, [id]: entry } };
    });
  }

  function cardId(id: string) {
    return uid + '-vocab-' + id;
  }

  function clearLink() {
    clearTimeout(linkTimer);
    linkedWord = null;
  }

  onDestroy(() => {
    clearLink();
    clearTimeout(peekTimer);
  });

  // A desktop highlight expires, while a mobile card stays open until dismissed.
  $effect(() => {
    if (mobile.current) {
      focused = false;
      shortcutsOpen = false;
    }
    peekHeld = false;
    clearLink();
  });

  function clearOutside(event: MouseEvent) {
    if (mobile.current && event.target instanceof Element && event.target.closest('.word, .word-sheet')) return;
    clearLink();
  }

  function closeSheet() {
    specimen?.querySelector<HTMLButtonElement>('[data-linked="true"]')?.focus({ preventScroll: true });
    clearLink();
  }

  function linkWord(chunk: TextSegmentChunk) {
    if (focused || !chunk.vocabId) return;
    if (mobile.current) {
      linkedWord = linkedWord === chunk ? null : chunk;
      return;
    }
    linkedWord = chunk;
    linkTimer = window.setTimeout(clearLink, 2400);
    document.getElementById(cardId(chunk.vocabId))?.scrollIntoView({ block: 'nearest' });
  }

  function showWord(id: string) {
    specimen?.querySelector('[aria-controls="' + CSS.escape(cardId(id)) + '"]')
      ?.scrollIntoView({ block: 'nearest' });
  }

  // Match the shutter to real translation line lengths as the column reflows.
  function measureLines(node: HTMLParagraphElement) {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const range = document.createRange();
      range.selectNodeContents(node);
      barWidths = Array.from(range.getClientRects(), (rect) => rect.width + 'px');
    });
    observer.observe(node);
    return { destroy: () => observer.disconnect() };
  }

  function toggleFocus() {
    clearLink();
    peekHeld = false;
    focused = !focused;
  }

  function toggleTranslation() {
    translationPinned = !translationPinned;
    if (mobile.current) {
      peekFlash = true;
      clearTimeout(peekTimer);
      peekTimer = window.setTimeout(() => { peekFlash = false; }, 120);
    }
  }

  function toggleShortcuts() {
    clearLink();
    peekHeld = false;
    shortcutsOpen = !shortcutsOpen;
  }

  function handleKey(event: KeyboardEvent) {
    if (event.isComposing || event.defaultPrevented || event.repeat) return;
    if (event.key === 'Escape') {
      if (shortcutsOpen) shortcutsOpen = false;
      else if (focused) toggleFocus();
      else if (sheetItem) closeSheet();
      else clearLink();
      return;
    }
    if (readingAid && !shortcutsOpen && event.key.toLowerCase() === 'g' && canFireSingleKey(event)) {
      event.preventDefault();
      setFuriganaEnabled(!showRuby);
      return;
    }
    if (mobile.current) return;
    if (event.key === '?' && canFireSingleKey(event)) {
      event.preventDefault();
      toggleShortcuts();
      return;
    }
    if (shortcutsOpen || !lesson) return;
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.altKey) {
      event.preventDefault();
      toggleRead();
    } else if (canFireSingleKey(event)) {
      const key = event.key.toLowerCase();
      if (key === 'f') toggleFocus();
      if (key === 'h' && !focused) peekHeld = true;
    }
  }

  function formatSourceAuthor(name: string) {
    const trimmed = name.trim();
    if (!trimmed) return '';
    if (trimmed === trimmed.toUpperCase() && trimmed.length > 3) {
      return trimmed
        .split('·')[0]
        .trim()
        .split(/\s+/)
        .map((part) => (part.length <= 2 ? part : part[0] + part.slice(1).toLowerCase()))
        .join(' ');
    }
    return trimmed;
  }

  function releasePeek(event: KeyboardEvent) {
    if (event.key.toLowerCase() === 'h' || event.code === 'KeyH') peekHeld = false;
  }
</script>

<svelte:window
  onkeydown={handleKey}
  onkeyup={releasePeek}
  onpointerdowncapture={() => { if (!mobile.current) clearLink(); }}
  onclickcapture={clearOutside}
  onblur={() => { peekHeld = false; clearLink(); }}
/>

{#snippet definition(item: LessonVocabItem, compact = false)}
  {@const morphology = item.morphology?.trim()}
  <span class="headword flex flex-wrap items-baseline gap-x-3">
    <span class={`lemma ${targetFontClass}`} lang={targetLang} dir={profile.direction}>{@render readingSurface(item.lemma, showRuby ? item : undefined, targetLang)}</span>
    {#if isSelfHost}{@render genderBadge(item.lemma, profile, uiLocale)}{/if}
    {#if item.reading && (!isSelfHost || (readingAid && (!showRuby || !hasKanji(item.lemma))))}
      <span class="reading font-zh-ui muted">{item.reading}</span>
    {/if}
    <span class="pos font-mono-tab muted">{item.pos}</span>
  </span>
  {#if !compact && morphology}
    <span class={`morphology ${targetFontClass} muted`} lang={targetLang} dir={profile.direction}>{morphology}</span>
  {/if}
  <span lang={nativeLang} dir={nativeDir} class="meaning">{item.meaning ?? item.meaningZh}</span>
  {#if item.collocations?.length}
    <span class="collocations">
      {#each compact ? item.collocations.slice(0, 2) : item.collocations as phrase}
        {@const pair = getCollocationPair(phrase)}
        <span class="phrase">
          <span class={targetFontClass} lang={targetLang} dir={profile.direction}>{pair.target}</span>
          <span lang={nativeLang} dir={nativeDir} class="font-zh-ui muted">{pair.native}</span>
        </span>
      {/each}
    </span>
  {/if}
{/snippet}

{#snippet collectButton(item: LessonVocabItem)}
  {@const existing = snapshot.vocab.items[vocabStorageKey(item.id, targetLang)]}
  {@const saved = existing?.sources.some((ref) => ref.lessonId === lessonId) ?? false}
  <button
    type="button"
    class="collect font-zh-ui"
    disabled={saved}
    title={existing && !saved ? label('vocab.add', '将本课例句添加到已有词条') : undefined}
    onclick={() => collect(item)}
  >{saved ? '✓ ' + label('vocab.saved', '已收录') : '+ ' + label('vocab.add', '收录')}</button>
  {#if isSelfHost}
    <div class="word-tools flex flex-wrap gap-1.5" role="group" aria-label={t('common.dictionaries', uiLocale)}>
      {#each getDictionaryLinks(item.lemma, targetLang, profile) as link (link.id)}
        <a class="inline-flex items-center min-h-[32px] mr-2 text-[12px] text-[var(--ink-secondary)] hover:underline underline-offset-4" href={link.href} target="_blank" rel="noopener noreferrer">↗ {link.label}</a>
      {/each}
    </div>
  {/if}
{/snippet}

<div class="reader" class:selfhost={isSelfHost} class:font-zh-ui={isCjkUi} lang={isSelfHost ? chromeLang : undefined} inert={shortcutsOpen}>
  <header class="folio-bar">
    <a class="back-link font-de truncate" lang={chromeLang} class:font-ui-serif={isCjkUi} href={breadcrumb.href} title={breadcrumb.label}>{breadcrumb.label}</a>

    <div class="center-folio font-de" lang={chromeLang} class:font-ui-serif={isCjkUi} aria-label={siteTitle + ' · ' + section}>
      <a href="/" class="center-brand publication-title font-de" lang={isSelfHost ? displayLang : 'en'} dir={displayDir}
        class:font-target-cjk={cjkMasthead} class:font-target-rtl={rtlMasthead}>
        {#if uprightMasthead || !titleParts.italic}{siteTitle}{:else}{titleParts.prefix}&nbsp;<i>{titleParts.italic}</i>{/if}
      </a>
      {#if lesson || isSelfHost}
        <span class="center-sep" aria-hidden="true">{isSelfHost ? '·' : '/'}</span>
        <span class="center-sec">{section}{#if lesson}{isSelfHost ? ' · ' : '· '}<span class="font-mono-tab">{lesson.id}</span>{/if}</span>
      {/if}
    </div>

    <div class="tools flex items-center shrink-0">
      {#if lesson}
        {#if readingAid}
          <button type="button" class="tool-btn study-btn" aria-keyshortcuts="G" aria-pressed={showRuby}
            title={t('readingAid.toggle', uiLocale)} aria-label={readingAid.label}
            onclick={() => setFuriganaEnabled(!showRuby)}>
            <kbd class="kbd font-mono-tab max-md:hidden">G</kbd> <span>{readingAid.label}</span>
          </button>
        {/if}
        <button type="button" class="tool-btn font-zh-ui" aria-pressed={focused} onclick={toggleFocus}
          aria-label={isSelfHost ? t(focused ? 'reading.exitFocus' : 'reading.focus', uiLocale) : undefined}
          title={isSelfHost ? t(focused ? 'reading.exitFocus' : 'reading.focus', uiLocale) : undefined}>
          <span class="kbd font-mono-tab">F</span> <span class="tool-label">{isSelfHost ? t(focused ? 'reading.exitFocus' : 'reading.focus', uiLocale) : '专注'}</span>
        </button>
      {/if}
      <button type="button" class="tool-btn font-zh-ui" onclick={toggleShortcuts}
        aria-label={isSelfHost ? t('common.shortcuts', uiLocale) : undefined} title={isSelfHost ? t('common.shortcuts', uiLocale) : undefined}>
        <span class="kbd font-mono-tab">?</span> <span class="tool-label">{label('common.shortcuts', '快捷键')}</span>
      </button>
      <div class="sync flex h-full">
        <SyncBadge {uiLocale} labels={chrome.sync} auth={snapshot.auth} sync={snapshot.sync} compact={true} onRetry={() => store.retrySync()} />
      </div>
    </div>
  </header>

  {#if accessPrompt}
    <main><EmptyState {...accessPrompt} /></main>
  {:else if lesson}
    <main class="workspace grid" class:focused>
      <article class="specimen flex min-w-0 min-h-0 flex-col">
        <div class="scroll-pane flex-1 min-h-0 overflow-y-auto">
          <div class="metadata flex items-baseline justify-between gap-4">
            <div class="font-mono-tab muted min-w-0">
              {#if mobile.current}
                {@const source = lesson.sourceLabel || formatPlatformLabel(lesson.sourcePlatform, true)}
                <div class="flex gap-2">
                  <span class="font-zh-ui truncate" title={source}>{source}</span>
                  <span class="shrink-0">· {formatDotDate(lesson.date, isSelfHost ? uiLocale : undefined)}</span>
                </div>
                <div class="truncate" title={lesson.topic}>{isSelfHost ? t('reading.words', uiLocale, { count: lesson.wordCount }) : `${lesson.wordCount} ${wordUnit}`} · {lesson.topic.toUpperCase()}</div>
              {:else}
                <span class="font-de italic text-[var(--ink-primary)]">{formatSourceAuthor(lesson.sourceName)}</span>
                · <span class="font-zh-ui">{lesson.sourceLabel || formatPlatformLabel(lesson.sourcePlatform, false)}</span>
                · {formatDotDate(lesson.date, isSelfHost ? uiLocale : undefined)} · {isSelfHost ? t('reading.words', uiLocale, { count: lesson.wordCount }) : `${lesson.wordCount} ${wordUnit}`} · {lesson.topic.toUpperCase()}
              {/if}
            </div>
            {#if lesson.sourceUrl}
              <a class="font-zh-ui shrink-0" href={lesson.sourceUrl} target="_blank" rel="noopener noreferrer">↗ {label('reading.source', '查看原文')}</a>
            {/if}
          </div>
          {#if showArticleTitle && lesson.title}
            <h1 class={`article-title ${targetFontClass}`} lang={targetLang} dir={profile.direction}>{lesson.title}</h1>
          {/if}
          <p class={`text ${targetFontClass}`} class:with-title={showArticleTitle} class:long={lesson.wordCount > 80} lang={targetLang} dir={profile.direction} bind:this={specimen}>
            {#each chunks as chunk}
              {@const id = chunk.vocabId}
              {#if id}
                <button
                  type="button"
                  class="word"
                  aria-controls={mobile.current && linkedWord === chunk ? uid + '-sheet' : cardId(id)}
                  aria-expanded={mobile.current ? linkedWord === chunk : undefined}
                  data-linked={linkedWord === chunk}
                  onclick={() => linkWord(chunk)}
                >{@render readingSurface(chunk.text, vocabById?.get(id), targetLang)}</button>
              {:else}
                {chunk.text}
              {/if}
            {/each}
          </p>
        </div>

        <footer class="status font-zh-ui flex items-center justify-between shrink-0" inert={!!sheetItem}>
          <button type="button" aria-pressed={read} onclick={toggleRead}>
            ✓ {read ? label('reading.markUnread', '已读 · 取消标记') : label('reading.complete', '标记为已读')}
          </button>
          <span aria-live="polite">{isSelfHost ? t('common.status', uiLocale) + ' · ' + t(read ? 'reading.read' : 'reading.unread', uiLocale) : '状态：' + (read ? '已读' : '未读')}</span>
        </footer>
      </article>

      <aside hidden={focused} class="min-w-0 min-h-0 overflow-y-auto">
        <section class="translation">
          <div class="heading flex items-center justify-between">
            <h2 class="font-zh-ui">{label('reading.translation', '中文译文')}</h2>
            <button
              type="button"
              class="peek-trigger"
              data-active={mobile.current ? peekFlash : peekHeld}
              aria-pressed={translationPinned}
              onclick={toggleTranslation}
            >{isSelfHost ? (mobile.current ? '' : 'H · ') + t(translationPinned ? 'reading.hideTranslation' : 'reading.showTranslation', uiLocale) : mobile.current ? (translationPinned ? 'HIDE' : 'PEEK') : 'H · PEEK'}</button>
          </div>
          <M1Spoiler revealed={translationPinned} peekActive={peekHeld} {barWidths} showHeader={false} onToggle={toggleTranslation}>
            <p lang={nativeLang} dir={nativeDir} class="translation-text font-zh-editorial" use:measureLines aria-hidden={!translationPinned && !peekHeld}>{lessonTranslation}</p>
          </M1Spoiler>
        </section>

        <section>
          <div class="heading"><h2 class="font-zh-ui">{label('reading.vocabulary', '重点词汇与搭配')}</h2></div>
          {#each lesson.vocab as item (item.id)}
            <div id={cardId(item.id)} class="vocab" data-linked={!mobile.current && linkedWord?.vocabId === item.id}>
              <button
                type="button"
                class="definition font-zh-ui"
                onclick={() => showWord(item.id)}
              >
                {@render definition(item)}
              </button>
              {@render collectButton(item)}
            </div>
          {/each}
        </section>

        {#if lesson.grammarNotes?.length}
          <section class="grammar">
            <div class="heading"><h2 class="font-zh-ui">{label('reading.grammar', '语法注')}</h2></div>
            {#each lesson.grammarNotes as note}
              {@const id = encodeURIComponent(note.ruleId)}
              <div class="note">
                <div class="flex justify-between items-baseline gap-3">
                  <h3 class={targetFontClass} lang={targetLang} dir={profile.direction}>{note.title}</h3>
                  <a class="font-zh-ui shrink-0" href={mobile.current ? `/grammar?item=${id}&select=${id}` : `/grammar?select=${id}`}>↗ {label('grammar.rules', '语法库')}</a>
                </div>
                <p lang={nativeLang} dir={nativeDir} class="font-zh-editorial">{note.explanation ?? note.explanationZh}</p>
              </div>
            {/each}
          </section>
        {/if}
      </aside>
    </main>
    {#if sheetItem}
      <div
        id={uid + '-sheet'}
        class="word-sheet font-zh-ui fixed bottom-0 left-0 right-0 z-50 md:hidden"
        role="dialog"
        aria-label={sheetItem.lemma}
        aria-live="polite"
      >
        <button class="close" type="button" aria-label={label('common.close', '关闭词卡')} onclick={closeSheet}>×</button>
        {@render definition(sheetItem, true)}
        {@render collectButton(sheetItem)}
      </div>
    {/if}
  {:else if loading}
    <p class="font-mono-tab muted p-6" role="status">{isSelfHost ? t('common.loading', uiLocale) : 'LOADING…'}</p>
  {:else}
    <main class="p-6">
      <EmptyState message={isSelfHost ? t('empty.reading', uiLocale) : lessonId ? '未找到精读课程' : '未指定精读课程'} actionLabel={'← ' + chrome.nav.today} actionHref="/" />
    </main>
  {/if}
</div>

<ShortcutModal {uiLocale} open={shortcutsOpen} auth={snapshot.auth} onClose={() => { shortcutsOpen = false; }} />

<style>
  .reader {
    --rule: 1px solid var(--ink-primary);
    --soft-rule: 1px solid var(--rule-soft);
    --gutter: clamp(28px, 3.5vw, 64px);
    --note-gutter: clamp(20px, 2vw, 36px);
    --fast: var(--motion-fast) var(--ease-fast);
    --mechanical: var(--motion-mechanical) var(--ease-mechanical);
    font-size: var(--text-mono-nav);
  }
  .reader :global(:focus-visible) { outline: 2px solid var(--ink-primary); outline-offset: -2px; }
  .reader ::selection { background: var(--ink-primary); color: var(--bg-paper); }
  .muted { color: var(--ink-secondary); }
  .folio-bar {
    height: var(--topbar-h);
    padding-inline: 20px;
    background: var(--bg-paper);
    border-bottom: var(--rule);
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    gap: 12px;
    white-space: nowrap;
  }
  .back-link {
    justify-self: start;
    max-width: 100%;
    font-size: 14.5px;
    font-weight: 500;
    color: var(--ink-primary);
  }
  .center-folio {
    justify-self: center;
    display: inline-flex;
    align-items: baseline;
    gap: 10px;
  }
  .center-brand {
    font-size: 19px;
    font-weight: 700;
    letter-spacing: -.03em;
    line-height: 1;
  }
  .center-brand i { font-weight: 400; font-style: italic; }
  .center-sep { color: var(--sync-idle); font-size: 12px; }
  .center-sec { font-size: 14px; color: var(--ink-secondary); }
  .center-sec .font-mono-tab { font-size: 12px; }
  a:hover { text-decoration: underline; text-underline-offset: 4px; }
  .tools {
    justify-self: end;
    height: 100%;
    gap: 14px;
  }
  .tool-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 8px;
    font-size: 12px;
    color: var(--ink-primary);
    transition: color var(--mechanical), background-color var(--mechanical);
  }
  .selfhost .tools { gap: 5px; }
  .selfhost .center-folio { max-width: 30vw; overflow: hidden; }
  .selfhost .center-sec { text-overflow: ellipsis; overflow: hidden; }
  .selfhost .tool-btn { border: 0; }
  .selfhost .vocab .headword { padding-right: 0; }
  .selfhost .collect { position: static; margin: 0 var(--note-gutter) 10px; }
  .selfhost .word-sheet .collect { margin-inline: 0; }
  .vocab .word-tools { margin: 0 var(--note-gutter) 14px; }
  @media (width < 1320px) {
    .selfhost .tool-label { display: none; }
  }
  @media (width < 920px) {
    .selfhost .center-brand, .selfhost .center-sep { display: none; }
    .selfhost .center-folio { min-width: 0; overflow: hidden; }
  }
  .tool-btn .kbd { font-size: 11px; color: var(--ink-secondary); }
  .tool-btn:hover { background: var(--bg-inset); }
  .tool-btn[aria-pressed="true"] { background: var(--ink-primary); color: var(--bg-paper); }
  .tool-btn[aria-pressed="true"] .kbd { color: var(--bg-paper); }
  .sync {
    align-items: center;
    padding-left: 10px;
    border-left: var(--soft-rule);
  }
  .sync :global(> *) { padding-right: 0; }

  .workspace { grid-template-columns: 60% 40%; height: calc(100vh - var(--topbar-h)); }
  .workspace.focused { grid-template-columns: 100%; max-width: 740px; margin-inline: auto; }
  .focused .specimen { --gutter: 12px; }
  .scroll-pane { padding: 32px var(--gutter) 48px; }
  .metadata { font-size: var(--text-mono-meta); letter-spacing: .04em; }
  .metadata a, .note a { font-size: 12px; font-weight: 500; }
  .article-title {
    margin-top: clamp(22px, 3.6vh, 42px);
    font-size: clamp(26px, 2.6vw, 34px);
    line-height: 1.22;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: var(--ink-primary);
  }
  h1.font-target-cjk { word-break: auto-phrase; }
  .text {
    margin-top: clamp(28px, 5vh, 64px);
    white-space: pre-wrap;
    overflow-wrap: break-word;
    hyphens: manual;
    font-size: var(--text-reading-short);
    line-height: var(--leading-reading-short);
  }
  .text.with-title {
    margin-top: 20px;
  }
  .text.long {
    font-size: var(--text-reading-long);
    line-height: var(--leading-reading-long);
  }
  .word {
    font: inherit;
    max-width: 100%;
    text-align: left;
    text-decoration: underline dotted var(--ink-primary) 1px;
    text-underline-offset: .2em;
    transition: text-decoration-color var(--fast), text-decoration-thickness var(--fast);
  }
  .word:hover { text-decoration-style: solid; }
  .word[data-linked="true"] { text-decoration: underline solid var(--signal-red) 2px; }
  .focused .word { transition: none; }
  .status {
    position: sticky;
    bottom: 0;
    height: 44px;
    padding-inline: var(--gutter);
    border-top: var(--rule);
    background: var(--bg-paper);
  }
  .status button {
    background: var(--ink-primary);
    color: var(--bg-paper);
    padding: 5px 14px;
    font-weight: 500;
    transition: background-color var(--mechanical);
  }
  .status button:hover { background: var(--signal-red); }

  aside { border-left: var(--rule); overflow-wrap: anywhere; }
  section + section { border-top: var(--rule); }
  .heading {
    padding: 16px var(--note-gutter);
    font-size: 13px;
    letter-spacing: .055em;
    font-weight: 600;
  }
  .translation { padding: 0 var(--note-gutter) 20px; }
  .translation .heading { padding: 16px 0 10px; }
  .translation-text { font-size: 16px; line-height: 28px; white-space: pre-line; }
  .translation :global(.m1-spoiler-mask) { gap: 16px; padding-top: 8px; }

  .vocab, .note { border-top: var(--soft-rule); }
  .vocab {
    position: relative;
    transition: background-color var(--fast);
  }
  .vocab[data-linked="true"] { background: var(--bg-focus); }
  .definition {
    display: block;
    width: 100%;
    padding: 14px var(--note-gutter) 16px var(--note-gutter);
    text-align: left;
  }
  .headword { padding-right: 78px; }
  .lemma, h3 { font-size: 17px; font-weight: 550; }
  .reading { font-size: 12.5px; }
  .pos { font-size: var(--text-mono-meta); }
  .morphology, .meaning, .collocations, .phrase { display: block; }
  .morphology { margin-top: 3px; font-size: 12px; }
  .meaning { margin-top: 6px; font-size: var(--text-vocab-zh); }
  .collocations { margin-top: 8px; font-size: 13px; line-height: 1.75; }
  .phrase .font-zh-ui { font-size: 12px; margin-left: 8px; }
  .collect {
    position: absolute;
    top: 15px;
    right: var(--note-gutter);
    min-width: 66px;
    padding: 3px 8px;
    font-size: 11px;
    border: var(--rule);
    transition: background-color var(--fast), color var(--fast), border-color var(--fast);
  }
  .collect:hover:enabled { background: var(--ink-primary); color: var(--bg-paper); }
  .collect:disabled { border-color: var(--rule-soft); color: var(--ink-secondary); }
  .note { padding: 16px var(--note-gutter) 20px; }
  .note p { margin-top: 8px; font-size: 15px; line-height: 1.8; }

  @media (width < 768px) {
    .reader {
      --gutter: 1rem;
      --note-gutter: 1rem;
      --top-height: calc(44px + env(safe-area-inset-top, 0px));
      --status-height: calc(52px + env(safe-area-inset-bottom, 0px));
      overflow-x: clip;
    }
    .folio-bar {
      position: sticky;
      top: 0;
      z-index: 20;
      display: flex;
      justify-content: space-between;
      height: var(--top-height);
      padding-top: env(safe-area-inset-top, 0px);
      padding-inline: var(--gutter) 0;
      gap: 8px;
    }
    .back-link { flex: 1; min-width: 0; line-height: 44px; font-size: 14px; }
    .center-folio { flex: none; }
    .center-brand, .center-sep { display: none; }
    .center-sec { font-size: 12px; }
    .tools { gap: 0; }
    .tool-btn { display: none; }
    .tool-btn.study-btn { display: inline-flex; justify-content: center; min-width: 32px; min-height: 32px; }
    .selfhost .center-folio { flex: 0 1 auto; max-width: 26vw; }
    .sync { height: 44px; padding-left: 0; border-left: 0; }
    .sync :global(> *) { padding-inline: 10px; }

    .workspace {
      display: block;
      height: auto;
      padding-bottom: calc(var(--status-height) + 16px);
    }
    .scroll-pane, aside { overflow: visible; }
    .scroll-pane { padding: 12px var(--gutter) 24px; }
    .metadata { align-items: center; gap: 10px; line-height: 1.85; }
    .metadata a, .note a { display: inline-flex; align-items: center; min-height: 44px; }
    .text {
      margin-top: 14px;
      font-size: 20px;
      line-height: 1.6;
      overflow-wrap: break-word;
      hyphens: auto;
    }
    .text.long { font-size: 18px; line-height: 1.65; }
    .word {
      position: relative;
      overflow-wrap: break-word;
      hyphens: auto;
      scroll-margin-block: var(--top-height) var(--status-height);
    }
    /* Expand the hit area without changing the specimen's line spacing. */
    .word::before {
      content: '';
      position: absolute;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      width: 100%;
      height: 100%;
      min-width: 44px;
      min-height: 44px;
    }
    .word:not([data-linked="true"]):hover { text-decoration-color: var(--ink-primary); }

    aside { border-left: 0; border-top: var(--rule); }
    .translation .heading { padding: 8px 0; }
    .translation-text { font-size: 15.5px; line-height: 1.75; }
    .translation :global(.m1-spoiler-wrap) { min-height: 44px; }
    .peek-trigger { min-width: 54px; min-height: 44px; border: 0; }
    .peek-trigger[data-active="false"]:hover { color: var(--ink-secondary); border-color: var(--rule-soft); }
    .vocab { border-left: 0; }
    .definition { padding: 12px var(--note-gutter) 16px; }
    .headword { min-height: 44px; align-content: center; padding-right: 88px; }
    .lemma, .pos, h3 { min-width: 0; }
    .lemma, .phrase .font-de, h3 { hyphens: auto; }
    .meaning { font-size: 14px; }
    .collect { top: 12px; min-width: 76px; min-height: 44px; font-size: 13px; }
    .note { padding-block: 8px 18px; }
    .note p { margin-top: 4px; }

    .status {
      position: fixed;
      inset-inline: 0;
      z-index: 30;
      min-height: var(--status-height);
      padding-bottom: env(safe-area-inset-bottom, 0px);
    }
    .status::before {
      content: '';
      position: absolute;
      inset: -5px 0 auto;
      height: 4px;
      background: var(--bg-paper);
    }
    .status button { min-height: 44px; font-size: 14px; border: var(--rule); }
    .status button[aria-pressed="true"] { background: var(--bg-paper); color: var(--ink-primary); }

    .word-sheet {
      max-height: 75dvh;
      overflow-y: auto;
      overscroll-behavior: contain;
      overflow-wrap: anywhere;
      padding: 8px var(--gutter) calc(14px + env(safe-area-inset-bottom, 0px));
      border: var(--rule);
      background: var(--bg-focus);
      animation: sheet-in var(--fast);
    }
    .word-sheet .close {
      position: absolute;
      top: 8px;
      right: 8px;
      min-width: 44px;
      min-height: 44px;
      font-size: 22px;
    }
    .word-sheet .headword { padding-right: 44px; }
    .word-sheet .lemma { font-size: 19px; }
    .word-sheet .meaning { margin-top: 2px; }
    .word-sheet .collect { position: static; width: 100%; margin-top: 14px; }
  }

  @keyframes sheet-in {
    from { transform: translateY(100%); }
    to { transform: translateY(0); }
  }
</style>
