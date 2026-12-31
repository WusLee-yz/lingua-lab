<script module lang="ts">
  import type { VocabEntry, VocabState } from '../../lib/types';

  // The store reconciles other tabs immediately before invoking this updater.
  export function editExistingCard(id: string, changes: Pick<Partial<VocabEntry>, 'note' | 'fsrs'>) {
    return (prev: VocabState): VocabState => {
      if (!Object.hasOwn(prev.items, id)) return prev;
      const item = prev.items[id];
      const fsrs = item?.fsrs;
      if (!fsrs || !['new', 'learning', 'review', 'relearning'].includes(fsrs.state)
        || !Number.isFinite(Date.parse(fsrs.due))
        || ![fsrs.stability, fsrs.difficulty, fsrs.elapsedDays, fsrs.scheduledDays, fsrs.reps, fsrs.lapses]
          .every(Number.isFinite)) return prev;
      return {
        ...prev,
        items: { ...prev.items, [id]: { ...item, ...changes, updatedAt: new Date().toISOString() } },
      };
    };
  }
</script>

<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import { genderBadge, readingSurface } from './ListeningPage.svelte';
  import EmptyState, { privateSitePrompt } from '../shared/EmptyState.svelte';
  import M1Spoiler from '../shared/M1Spoiler.svelte';
  import ShortcutModal from '../shared/ShortcutModal.svelte';
  import SyncBadge from '../shared/SyncBadge.svelte';
  import TopNav from '../shared/TopNav.svelte';
  import { formatPair, segmentTextWithHighlight, toLocalYmd, vocabStorageKey } from '../../lib/format';
  import {
    classifyVocabStatus, createInitialFsrsCard, formatDueShort, formatDueShortZh, formatFsrsInterval,
    isCardDue, previewFsrsRatings, scheduleFsrsCard,
  } from '../../lib/fsrs';
  import { t, type TranslationKey } from '../../lib/i18n';
  import { getLanguageProfile, getPublication, languageTag, uiLocaleStore } from '../../lib/languages';
  import {
    buildLessonUrl, createListViewGuard, listLanguage, loadListViewState, saveListViewState, viewIdentityKey,
  } from '../../lib/navigation';
  import { getCollocationPair, getTargetLang } from '../../lib/schema-compat';
  import { canFireSingleKey, isProtectedUmlautCombo } from '../../lib/shortcuts';
  import {
    articleMaskStore, buildVocabTsv, detectArticleGender, furiganaStore, getDictionaryLinks,
    getReadingAidMeta, hasKanji, maskLeadingArticle, setArticleMaskEnabled, setFuriganaEnabled,
  } from '../../lib/study-tools';
  import { getLabStore } from '../../lib/sync-store';
  import type { FsrsCardData, FsrsRating, VocabSourceRef } from '../../lib/types';

  function label(key: TranslationKey, legacy: string) {
    return isSelfHost ? t(key, uiLocale) : legacy;
  }

  const store = getLabStore();
  const uiLocale = $derived($uiLocaleStore);
  const accessPrompt = $derived(privateSitePrompt($store, uiLocale));
  const identityKey = $derived(viewIdentityKey($store.auth));
  const mobile = new MediaQuery('(width < 768px)');
  const noteId = $props.id();
  let now = $state(new Date());
  let status = $state('all');
  let source = $state('all');
  let query = $state('');
  let selectedId = $state('');
  let detailRequested = $state(false);
  const mobileDetailOpen = $derived(mobile.current && detailRequested && Object.hasOwn($store.vocab.items, selectedId));
  let shortcuts = $state(false);
  let confirmation = $state<'reset' | 'remove' | null>(null);
  let list = $state<HTMLDivElement>();
  let filters = $state<HTMLDivElement>();
  let inspector = $state<HTMLElement>();
  let search = $state<HTMLInputElement>();
  let scroll: { list: number; detail: number; filters: number } | undefined;

  let ready = $state(false);
  const allEntries = $derived(Object.values($store.vocab.items));
  const availableLangs = $derived([
    ...new Set([
      ...$store.contentIndex.lessons.map((lesson) => getTargetLang(lesson)),
      ...allEntries.map((item) => getTargetLang(item)),
    ]),
  ]);
  let languageChosen = $state(false);
  const activeLang = $derived(listLanguage(
    $store.activeLang, availableLangs,
    !languageChosen && selectedId ? $store.vocab.items[selectedId] : undefined,
  ));
  const { chrome, pageTitle, chromeLang, isCjkUi, isSelfHost } = $derived(getPublication($store.siteConfig, activeLang, uiLocale));
  const showReadingAid = $derived(isSelfHost && $furiganaStore);
  const statuses = $derived({
    all: label('common.all', '全部'), due: label('vocab.dueNow', '今日到期'),
    learning: label('vocab.learning', '学习中'), mastered: label('vocab.mastered', '已稳固'),
  });
  const memory = $derived({
    new: label('vocab.new', '新词'), learning: statuses.learning, review: label('vocab.review', '复习中'),
    relearning: { zh: '重新学习', en: 'Relearning', ja: '再学習', fr: 'Réapprentissage', es: 'Reaprendizaje', de: 'Erneut lernen' }[isSelfHost ? uiLocale : 'zh'],
  });
  const stats = $derived({
    zh: ['间隔', '复习次数', '遗忘次数'], en: ['Interval', 'Reviews', 'Lapses'], ja: ['間隔', '復習回数', '忘却回数'],
    fr: ['Intervalle', 'Révisions', 'Oublis'], es: ['Intervalo', 'Repasos', 'Olvidos'], de: ['Intervall', 'Wiederholungen', 'Vergessen'],
  }[isSelfHost ? uiLocale : 'zh']);
  const ratings = [1, 2, 3, 4] as const;
  const labels = $derived({
    1: label('fsrs.again', '忘记'), 2: label('fsrs.hard', '困难'),
    3: label('fsrs.good', '良好'), 4: label('fsrs.easy', '简单'),
  });

  const sources = $derived({ all: isSelfHost ? chrome.sections.all : '全部', ...chrome.dispatchType });

  $effect(() => {
    document.title = pageTitle(chrome.nav.vocabulary);
  });

  const entries = $derived(
    activeLang ? allEntries.filter(item => getTargetLang(item) === activeLang) : allEntries,
  );
  const due = $derived(entries.filter(item => isCardDue(item.fsrs, now)));
  const filtered = $derived.by(() => {
    const term = query.trim().toLowerCase();
    return entries.filter(item =>
      (status === 'all' || classifyVocabStatus(item.fsrs, now) === status) &&
      (source === 'all' || item.sources.some(ref => ref.lessonType === source)) &&
      (!term || [item.lemma, item.reading, item.meaning ?? item.meaningZh, item.pos, item.note, ...item.sources.map(ref => ref.lessonId)]
        .some(field => field?.toLowerCase().includes(term)))
    );
  });
  // A note edit or FSRS reset can move the open word outside the list's filters.
  const entry = $derived(mobileDetailOpen ? $store.vocab.items[selectedId]
    : filtered.find(item => item.id === selectedId) ?? filtered[0]);
  const activeId = $derived(entry?.id);

  function nativeAttributes(item: VocabEntry) {
    const nativeLang = item.nativeLang || $store.siteConfig.defaultNativeLang || 'zh-CN';
    const nativeDir = getLanguageProfile(nativeLang, $store.siteConfig.profiles).direction;
    return { nativeLang, nativeDir };
  }

  function profileFor(item: VocabEntry) {
    return getLanguageProfile(getTargetLang(item), $store.siteConfig.profiles);
  }

  function fontClassFor(item: VocabEntry): string {
    const family = profileFor(item).fontFamily;
    if (family === 'serif-cjk') return 'font-target font-target-cjk';
    if (family === 'serif-rtl') return 'font-target font-target-rtl';
    return 'font-de';
  }

  function itemMeaning(item: VocabEntry): string {
    return item.meaning ?? item.meaningZh;
  }

  function refSentence(ref: VocabSourceRef): string {
    return ref.sentence ?? ref.sentenceDe;
  }

  function refTranslation(ref: VocabSourceRef): string {
    return ref.translation ?? ref.translationZh;
  }

  let queue = $state<string[] | null>(null);
  let reviewed = $state(0);
  let context = $state(false);
  let answer = $state(false);
  let peekHeld = $state(false);
  let revealed = $state(false);
  let canvas = $state<HTMLDivElement>();
  // Another tab may delete the current or an upcoming card. A session
  // check also hides all vocabulary temporarily, so wait for verification.
  function skipDeletedCards() {
    if (!queue || !$store.auth.checked || $store.loading) return;
    while (reviewed < queue.length && !Object.hasOwn($store.vocab.items, queue[reviewed])) {
      reviewed++;
      context = answer = peekHeld = revealed = false;
    }
  }
  $effect.pre(skipDeletedCards);

  const card = $derived(queue && $store.vocab.items[queue[reviewed]]);
  const currentItem = $derived(queue ? card : entry);
  const targetLang = $derived(currentItem ? getTargetLang(currentItem) : activeLang ?? $store.siteConfig.defaultTargetLang);
  const profile = $derived(getLanguageProfile(targetLang, $store.siteConfig.profiles));

  function readingAidFor(item: VocabEntry) {
    return isSelfHost && item.reading?.trim() ? getReadingAidMeta(profileFor(item), uiLocale) : null;
  }

  const readingAid = $derived(currentItem ? readingAidFor(currentItem) : null);
  const showRuby = $derived(showReadingAid && !!readingAid);

  // A mixed list may include annotated words even when the selected word has none.
  const toolbarAid = $derived.by(() => {
    if (!isSelfHost || queue || mobileDetailOpen || readingAid) return readingAid;
    for (const item of filtered) {
      const aid = readingAidFor(item);
      if (aid) return aid;
    }
    return null;
  });

  const maskArticle = $derived($articleMaskStore);
  const hasGenderQuizCards = $derived(isSelfHost && card && queue?.some((id, position) => {
    const item = $store.vocab.items[id];
    return position >= reviewed && item && detectArticleGender(item.lemma, profileFor(item), uiLocale);
  }));
  const cardMask = $derived(isSelfHost && card && !answer && maskArticle
    ? maskLeadingArticle(card.lemma, profile) : null);
  const contextSource = $derived(mobile.current ? card?.sources.find(ref => refSentence(ref).trim()) : card?.sources[0]);
  const intervals = $derived(card && answer ? previewFsrsRatings(card.fsrs, now) : null);

  let exportResult = $state<number | 'failed' | null>(null);
  let exportTimer: ReturnType<typeof setTimeout>;

  function exportAnki() {
    if (!filtered.length) return;
    try {
      const blob = new Blob([buildVocabTsv(filtered)], { type: 'text/tab-separated-values;charset=utf-8' });
      const link = document.createElement('a');
      link.download = `lingualab-vocab-${activeLang || 'all'}-${toLocalYmd(new Date())}.tsv`;
      link.href = URL.createObjectURL(blob);
      try {
        document.body.appendChild(link);
        link.click();
        exportResult = filtered.length;
      } finally {
        link.remove();
        URL.revokeObjectURL(link.href);
      }
    } catch {
      exportResult = 'failed';
    }
    clearTimeout(exportTimer);
    exportTimer = setTimeout(() => exportResult = null, 2500);
  }

  function targetWord() {
    const params = new URLSearchParams(location.search);
    const hash = location.hash.slice(1);
    const fragment = new URLSearchParams(hash);
    const id = params.get('select') || params.get('id') || fragment.get('select') || fragment.get('id');
    if (id) return id;
    try { return decodeURIComponent(hash); } catch { return ''; }
  }

  onMount(() => {
    try { sessionStorage.setItem('dvl:app-entered', '1'); } catch { /* Storage may be disabled. */ }
    const params = new URLSearchParams(location.search);
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const back = navigation?.type === 'back_forward';
    const target = mobile.current ? targetWord() : params.get('select');
    detailRequested = !!target;
    selectedId = target || '';
    void store.bootstrap().then(() => {
      if (!$store.initialized) return;
      const saved = back || params.get('restore') === '1' ? loadListViewState('vocabulary', identityKey) : null;
      if (saved) {
        status = saved.filters?.status ?? 'all';
        source = saved.filters?.source ?? 'all';
        query = saved.filters?.query ?? '';
        selectedId = (mobile.current && selectedId) || (back && saved.selectedId) || selectedId || saved.selectedId || '';
        scroll = {
          list: saved.scrollY ?? 0, detail: Number(saved.filters?.detailScroll) || 0,
          filters: Number(saved.filters?.filterScroll) || 0,
        };
      }
      now = new Date();
      if (!mobile.current && selectedId && $store.vocab.items[selectedId] && activeId !== selectedId) clearFilters();
      // Resolve saved filters before the selection effect consumes the scroll offsets.
      ready = true;
      if (!back && !mobileDetailOpen && params.get('review') === '1') startReview();
    });
    const timer = setInterval(() => now = new Date(), 30_000);
    return () => {
      clearInterval(timer);
      clearTimeout(exportTimer);
      flushNote();
    };
  });

  $effect(() => {
    if (queue || !ready || !list || !inspector) return;
    if (mobile.current) {
      confirmation = null;
      if (mobileDetailOpen) {
        inspector.scrollTop = scroll?.detail ?? 0;
      } else if (scroll) {
        list.scrollTop = scroll.list;
        if (filters) filters.scrollLeft = scroll.filters;
        scroll = undefined;
      }
      return;
    }
    if (!activeId) return;
    confirmation = null;
    inspector.scrollTop = scroll?.detail ?? 0;
    if (scroll) {
      list.scrollTop = scroll.list;
      scroll = undefined;
    } else {
      list.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    }
  });

  function positions() {
    return { list: list?.scrollTop ?? 0, detail: inspector?.scrollTop ?? 0, filters: filters?.scrollLeft ?? 0 };
  }

  function selectWord(id: string) {
    selectedId = id;
    if (!mobile.current) return;
    scroll = { ...positions(), detail: 0 };
    detailRequested = true;
    const url = new URL(location.href);
    url.hash = '';
    url.searchParams.delete('review');
    url.searchParams.set('select', id);
    history.pushState({ vocabDetail: true }, '', url);
  }

  function followHistory() {
    if (!mobile.current) return;
    flushNote();
    const id = targetWord();
    if (id) {
      scroll ??= { ...positions(), detail: 0 };
      selectedId = id;
    }
    detailRequested = !!id;
  }

  function closeDetail() {
    flushNote();
    if (history.state?.vocabDetail) {
      history.back();
      return;
    }
    // A breadcrumb or direct link has no preceding list entry in this tab.
    const url = new URL(location.href);
    url.hash = '';
    url.searchParams.delete('select');
    url.searchParams.delete('id');
    history.replaceState(history.state, '', url);
    detailRequested = false;
  }

  function focusNote(event: FocusEvent & { currentTarget: HTMLTextAreaElement }) {
    if (!mobile.current || event.currentTarget.readOnly) return;
    const note = event.currentTarget;
    const center = () => note.scrollIntoView({ block: 'center' });
    center();
    window.visualViewport?.addEventListener('resize', center);
    note.addEventListener('blur', () => window.visualViewport?.removeEventListener('resize', center), { once: true });
  }

  function clearFilters() {
    status = source = 'all';
    query = '';
  }

  function intervalLabel(value: string) {
    if (!isSelfHost) return value;
    const units = { m: 'minute', h: 'hour', d: 'day', mo: 'month', y: 'year' } as const;
    const match = /^([\d.]+)(mo|m|h|d|y)$/.exec(value);
    if (!match) return value;
    return new Intl.NumberFormat(uiLocale, {
      style: 'unit', unit: units[match[2] as keyof typeof units], unitDisplay: 'short',
    }).format(Number(match[1]));
  }

  function interval(card: FsrsCardData) {
    if (card.scheduledDays > 0) return formatFsrsInterval(card.scheduledDays * 86_400_000);
    return card.lastReview ? formatFsrsInterval(Date.parse(card.due) - Date.parse(card.lastReview)) : '—';
  }

  function updateEntry(id: string, changes: Pick<Partial<VocabEntry>, 'note' | 'fsrs'>) {
    store.updateVocab(editExistingCard(id, changes));
  }

  let draft: { owner: string; id: string; note: string } | null = null;
  let noteTimer: ReturnType<typeof setTimeout>;

  const viewGuard = createListViewGuard({
    capture: () => ({ status, source, query, draft }),
    restore(saved) {
      ({ status, source, query, draft } = saved);
      flushNote();
    },
    clear() {
      clearTimeout(noteTimer);
      draft = null;
      clearFilters();
    },
    onAccountChange() {
      selectedId = '';
      detailRequested = false;
      confirmation = null;
      scroll = undefined;
      endReview();
    },
  });
  $effect.pre(() => viewGuard.update(identityKey, $store.auth.checked));

  function editNote(id: string, note: string) {
    if (!$store.auth.canWrite || !viewGuard.isCurrent(identityKey)) return;
    if (draft?.id !== id) flushNote();
    draft = { owner: identityKey, id, note };
    clearTimeout(noteTimer);
    noteTimer = setTimeout(flushNote, 600);
  }

  function flushNote() {
    clearTimeout(noteTimer);
    if (!draft) return;
    const { owner, id, note } = draft;
    draft = null;
    if (owner === identityKey && $store.auth.canWrite && $store.vocab.items[id]) updateEntry(id, { note });
  }

  function confirm(action: 'reset' | 'remove') {
    if (!entry || !$store.auth.canWrite) return;
    if (confirmation !== action) {
      confirmation = action;
      return;
    }
    confirmation = null;
    const id = vocabStorageKey(entry.id, entry.targetLang);
    if (action === 'reset') {
      now = new Date();
      updateEntry(id, { fsrs: createInitialFsrsCard(now) });
    } else {
      if (mobileDetailOpen) closeDetail();
      else {
        const index = filtered.indexOf(entry);
        selectedId = (filtered[index + 1] ?? filtered[index - 1])?.id ?? '';
      }
      store.updateVocab(prev => {
        const items = { ...prev.items };
        delete items[id];
        return { ...prev, items };
      });
    }
  }

  function remember(id: string) {
    flushNote();
    if (!$store.initialized || !viewGuard.isCurrent(identityKey)) return;
    const view = mobile.current && scroll ? { ...scroll, detail: inspector?.scrollTop ?? 0 } : positions();
    saveListViewState('vocabulary', {
      path: '/vocabulary', selectedId: id, scrollY: mobile.current ? view.list : list?.scrollTop ?? scroll?.list ?? 0,
      filters: { status, source, query, detailScroll: String(view.detail), filterScroll: String(view.filters) },
    }, identityKey);
  }

  function startReview() {
    if (!$store.initialized || !due.length) return;
    flushNote();
    scroll ??= positions();
    reviewed = 0;
    context = answer = peekHeld = revealed = false;
    queue = due.map(item => vocabStorageKey(item.id, item.targetLang));
  }

  function endReview() {
    queue = null;
    peekHeld = false;
  }

  function showAnswer() {
    if (mobile.current && canvas) canvas.scrollTop = 0;
    answer = true;
  }

  function rate(rating: FsrsRating) {
    if (!queue || !card || !answer) return;
    now = new Date();
    const id = vocabStorageKey(card.id, card.targetLang);
    const fsrs = scheduleFsrsCard(card.fsrs, rating, now).card;
    updateEntry(id, { fsrs });
    const date = toLocalYmd(now);
    store.updateProgress(prev => ({
      ...prev,
      studyLog: {
        ...prev.studyLog,
        [date]: { ...(prev.studyLog[date] ?? { date, r: false, l: false }), v: true },
      },
    }));
    reviewed++;
    context = answer = peekHeld = revealed = false;
  }

  function keydown(event: KeyboardEvent) {
    if (event.isComposing || event.defaultPrevented || isProtectedUmlautCombo(event)) return;
    const { key } = event;
    if (key === 'Escape') {
      if (shortcuts) shortcuts = false;
      else if (queue) endReview();
      else if (search && event.target === search) {
        query = '';
        search.blur();
      } else if (event.target instanceof HTMLTextAreaElement) event.target.blur();
      else confirmation = null;
      return;
    }
    if (!canFireSingleKey(event)) return;
    if (key === '?' && !event.repeat) shortcuts = !shortcuts;
    if (shortcuts) return;
    if (toolbarAid && key.toLowerCase() === 'g' && !event.repeat) {
      event.preventDefault();
      setFuriganaEnabled(!showReadingAid);
      return;
    }
    if (queue) {
      if (!card) return;
      if (hasGenderQuizCards && key.toLowerCase() === 'm' && !event.repeat) {
        event.preventDefault();
        setArticleMaskEnabled(!maskArticle);
      } else if (key === ' ' && !answer) {
        event.preventDefault();
        if (!event.repeat) showAnswer();
      } else if (key.toLowerCase() === 'c') context = true;
      else if (key.toLowerCase() === 'h' && context) peekHeld = true;
      else if (!event.repeat && /^[1-4]$/.test(key)) rate(Number(key) as FsrsRating);
      return;
    }
    if (mobileDetailOpen) return;
    if (key === '/') {
      event.preventDefault();
      search?.focus();
    } else if (entry && (key === 'ArrowUp' || key === 'ArrowDown')) {
      event.preventDefault();
      const item = filtered[filtered.indexOf(entry) + (key === 'ArrowDown' ? 1 : -1)];
      if (item) {
        selectedId = item.id;
        void tick().then(() => list?.querySelector<HTMLButtonElement>('[data-selected="true"]')?.focus({ preventScroll: true }));
      }
    }
  }
</script>

<svelte:window onkeydown={keydown} onkeyup={event => { if (event.code === 'KeyH' || event.key.toLowerCase() === 'h') peekHeld = false; }}
  onblur={() => peekHeld = false} onpagehide={flushNote} onpopstate={followHistory} onhashchange={followHistory} />
<svelte:document onvisibilitychange={() => { if (document.hidden) flushNote(); else now = new Date(); }} />

{#snippet sentence(ref: VocabSourceRef, item: VocabEntry)}
  {@const itemLang = getTargetLang(item)}
  {@const prof = profileFor(item)}
  <p lang={itemLang} dir={prof.direction} class={`${fontClassFor(item)} text-[16px] leading-[1.65]`}>
    {#each segmentTextWithHighlight(refSentence(ref), ref.matchedTerm || (mobile.current ? item.lemma : undefined)) as chunk}
      {#if chunk.highlight}<strong class="underline decoration-solid underline-offset-4 text-[var(--ink-primary)] max-md:font-bold">{chunk.text}</strong>{:else}{chunk.text}{/if}
    {/each}
  </p>
{/snippet}

{#snippet provenance(item: VocabEntry, ref: VocabSourceRef, compact = false)}
  {@const { nativeLang, nativeDir } = nativeAttributes(item)}
  <div class="flex items-center justify-between gap-2 text-[11px] mb-2">
    <span class="font-mono-tab tracking-[0.04em]">
      {ref.lessonId}{ref.segmentIndex ? (isSelfHost ? ' · # ' : ' · SEG ') + String(ref.segmentIndex).padStart(2, '0') : ''}
    </span>
    <a class="hover:underline underline-offset-4 max-md:inline-flex max-md:items-center max-md:min-h-[44px] max-md:shrink-0" onclick={() => remember(item.id)}
      href={buildLessonUrl({ type: ref.lessonType, id: ref.lessonId, seg: ref.segmentIndex,
        from: 'vocabulary', fromLabel: item.lemma, fromId: item.id })}>
      {isSelfHost ? '↗ ' + t('common.source', uiLocale) : compact ? (mobile.current ? '↗ 查看原课' : '↗ 原课') : '↗ 跳至原片段'}
    </a>
  </div>
  {@render sentence(ref, item)}
  <p lang={nativeLang} dir={nativeDir} class="font-zh-editorial text-[14px] leading-[1.75] mt-2 text-[var(--ink-secondary)]">{refTranslation(ref)}</p>
{/snippet}

{#snippet definition(item: VocabEntry)}
  {@const { nativeLang, nativeDir } = nativeAttributes(item)}
  {@const itemLang = getTargetLang(item)}
  {@const prof = profileFor(item)}
  <p lang={nativeLang} dir={nativeDir} class="font-zh-ui text-[16px] font-medium">{itemMeaning(item)}</p>
  {#if item.collocations?.length}
    <section class="mt-5">
      <h2>{label('vocab.collocations', '固定搭配')}</h2>
      <ul class="space-y-1.5">
        {#each item.collocations as pair}
          {@const col = getCollocationPair(pair)}
          <li>
            <span lang={itemLang} dir={prof.direction} class={`${fontClassFor(item)} text-[14.5px] mr-2`}>{col.target}</span>
            <span lang={nativeLang} dir={nativeDir} class="font-zh-ui text-[13px] text-[var(--ink-secondary)]">{col.native}</span>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
{/snippet}

{#snippet readingAidToggle()}
  {#if toolbarAid}
    <button type="button"
      class={['aid-toggle border border-[var(--rule-soft)] px-2 py-1 text-[11px] hover:bg-[var(--bg-inset)] hover:border-[var(--ink-primary)] transition-colors duration-[var(--motion-mechanical)] ease-linear',
        queue && 'self-center min-h-[34px] max-md:my-1']}
      aria-pressed={showReadingAid}
      aria-keyshortcuts="G" aria-label={toolbarAid.label} title={t('readingAid.toggle', uiLocale)}
      onclick={() => setFuriganaEnabled(!showReadingAid)}>
      <kbd class="font-mono-tab max-md:hidden">G</kbd> <span>{toolbarAid.label}</span>
    </button>
  {/if}
{/snippet}

{#snippet studyTools()}
  {#if isSelfHost}
    <div class="flex items-center gap-2">
      {@render readingAidToggle()}
      <button type="button" class="border border-[var(--rule-soft)] px-2 py-1 text-[11px] hover:bg-[var(--bg-inset)] hover:border-[var(--ink-primary)] transition-colors duration-[var(--motion-mechanical)] ease-linear disabled:text-[var(--ink-secondary)]"
        disabled={!filtered.length} onclick={exportAnki}>{t('vocab.exportAnki', uiLocale)}</button>
      <span role="status" class="text-[11px]">
        {#if exportResult !== null}
          <span class="fixed bottom-20 left-1/2 -translate-x-1/2 z-40 bg-[var(--ink-primary)] text-[var(--bg-paper)] px-3 py-2">
            {exportResult === 'failed' ? t('vocab.exportError', uiLocale) : t('vocab.exported', uiLocale, { count: exportResult })}
          </span>
        {/if}
      </span>
    </div>
  {/if}
{/snippet}

{#snippet wordTools(review = false)}
  {#if isSelfHost && currentItem && (!review || answer)}
    <div class="flex flex-wrap gap-1.5 mt-3" class:justify-center={review}>
      {#each getDictionaryLinks(currentItem.lemma, targetLang, profile) as link (link.id)}
        <a class="border border-[var(--rule-soft)] px-2 py-1 text-[11px] hover:bg-[var(--bg-inset)] hover:border-[var(--ink-primary)] transition-colors duration-[var(--motion-mechanical)] ease-linear" href={link.href} target="_blank" rel="noopener noreferrer">↗ {link.label}</a>
      {/each}
    </div>
  {/if}
{/snippet}

{#snippet listHeadword(item: VocabEntry, hasAid: boolean)}
  {@const itemLang = getTargetLang(item)}
  {@const prof = profileFor(item)}
  {@const ruby = showReadingAid && hasAid}
  {#if availableLangs.length > 1 && !activeLang}
    <span class="font-mono-tab text-[10px] min-w-[2ch] text-[var(--ink-secondary)] shrink-0">{languageTag(itemLang)}</span>
  {/if}
  <span lang={itemLang} class={`${fontClassFor(item)} text-[15px] md:text-[14.5px] truncate`}>{@render readingSurface(item.lemma, ruby ? item : undefined, itemLang)}</span>
  {#if isSelfHost}{@render genderBadge(item.lemma, prof, uiLocale)}{/if}
  {#if mobile.current && item.reading && (!isSelfHost || (hasAid && (!ruby || !hasKanji(item.lemma))))}
    <span class="font-zh-ui text-[11px] text-[var(--ink-secondary)] shrink-0 max-w-[30%] truncate">{item.reading}</span>
  {/if}
{/snippet}

{#snippet filterTabs()}
  <div class="tabs" role="group" aria-label={label('common.status', '复习状态')}>
    {#each Object.entries(statuses) as [value, label]}
      <button aria-pressed={status === value} onclick={() => status = value}>{label}</button>
    {/each}
  </div>
  <div class="tabs" lang={chromeLang} class:font-zh-ui={isCjkUi} role="group" aria-label={label('common.source', '来源')}>
    {#each Object.entries(sources) as [value, label]}
      <button aria-pressed={source === value} aria-label={label} onclick={() => source = value}>
        {mobile.current && value !== 'all' && !isCjkUi ? label[0] : label}
      </button>
    {/each}
  </div>
{/snippet}

{#snippet searchField()}
  <label class="search flex items-center min-h-[44px] md:min-h-0 md:h-[27px] px-2 gap-2 md:w-[240px] min-w-0">
    <input bind:this={search} bind:value={query} class="min-w-0 flex-1 max-md:text-[16px] max-md:h-[42px]"
      aria-label={label('vocab.search', '搜索词库')} placeholder={label('vocab.search', '搜索词条、释义或笔记')} />
    {#if !mobile.current}<span class="font-mono-tab text-[11px]" aria-hidden="true">/</span>{/if}
  </label>
{/snippet}

{#snippet reviewButton()}
  <button class="solid start-review min-h-[48px] w-full md:min-h-0 md:h-[28px] md:w-auto px-4"
    disabled={!ready || !due.length} onclick={startReview}>
    {label('vocab.startReview', '开始今日复习')} <span class="font-mono-tab">({due.length})</span>
  </button>
{/snippet}

<div lang={isSelfHost ? chromeLang : undefined} class:font-zh-ui={!isSelfHost || isCjkUi} class:selfhost={isSelfHost} class="vocabulary max-md:h-[100dvh] max-md:flex max-md:flex-col max-md:overflow-hidden" inert={shortcuts}>
  {#if queue}
    <main class="h-[100dvh] flex flex-col max-md:overflow-hidden max-md:bg-[var(--bg-paper)] md:h-screen">
      <div class="return-bar md:h-[var(--topbar-h)] md:px-5 shrink-0 grid grid-cols-[1fr_auto_1fr] items-center bg-[var(--bg-paper)] border-b border-[var(--ink-primary)]">
        <button class="justify-self-start px-[16px] md:px-0 text-[14px] font-medium hover:underline underline-offset-4" onclick={endReview}>{isSelfHost ? '← ' + t('vocab.endReview', uiLocale) : mobile.current ? '← 结束' : '← 结束复习'}</button>
        <span class="font-mono-tab text-[12px] tracking-[0.06em] self-center">
          {formatPair(Math.min(reviewed + 1, queue.length), queue.length).replace('/', ' / ')}
        </span>
        <div class="review-tools flex justify-self-end h-full items-center max-md:border-l max-md:border-[var(--ink-primary)]">
          {@render readingAidToggle()}
          {#if hasGenderQuizCards}
            <button type="button" class="aid-toggle self-center min-h-[34px] max-md:my-1 border border-[var(--rule-soft)] px-2 py-1 text-[11px] hover:border-[var(--ink-primary)]"
              aria-keyshortcuts="M" aria-pressed={maskArticle} title={t('gender.maskHint', uiLocale)}
              onclick={() => setArticleMaskEnabled(!maskArticle)}>
              <kbd class="font-mono-tab max-md:hidden">M</kbd><span class="max-md:hidden">{' · '}</span>{t('gender.maskArticles', uiLocale)}
            </button>
          {/if}
          <SyncBadge {uiLocale} labels={chrome.sync} auth={$store.auth} sync={$store.sync} compact={true} onRetry={() => store.retrySync()} />
        </div>
      </div>
      <div class="h-[2px] shrink-0 bg-[var(--ink-primary)]"
        style:width={100 * (mobile.current ? Math.min(reviewed + 1, queue.length) : reviewed) / queue.length + '%'}></div>

      {#if card}
        {#key reviewed}
          <div bind:this={canvas} class="flex-1 overflow-y-auto flex flex-col px-[16px] py-6 md:px-6 md:py-0">
            <div class="w-full max-w-[680px] mx-auto my-auto md:py-12" class:answer>
              <div class="text-center">
                <h1 lang={targetLang} dir={profile.direction} class={`${fontClassFor(card)} text-[28px] sm:text-[30px] md:text-[32px] leading-[1.45] font-medium inline`}>{@render readingSurface(cardMask?.masked ?? card.lemma, showRuby ? card : undefined, targetLang)}</h1>
                {#if isSelfHost && !cardMask?.hasArticle}
                  {@render genderBadge(card.lemma, profile, uiLocale)}
                {/if}
                <span class="font-de text-[12px] align-top ml-2 text-[var(--ink-secondary)]">{card.pos}</span>
                {#if card.reading && (!isSelfHost || (readingAid && (answer || showRuby && !hasKanji(card.lemma))))}
                  <p class="font-zh-ui text-[14px] text-[var(--ink-secondary)] mt-1">{card.reading}</p>
                {/if}
                {@render wordTools(true)}
              </div>
              {#if answer}
                <div class="answer-body mt-7 pt-5 border-t border-[var(--ink-primary)]">
                  {@render definition(card)}
                  {#if card.note}
                    <section class="mt-5">
                      <h2>{label('vocab.note', '个人笔记')}</h2>
                      <p class="text-[13px] whitespace-pre-wrap">{card.note}</p>
                    </section>
                  {/if}
                  {#each card.sources as ref}
                    <article class="mt-5 pt-4 border-t border-[var(--rule-soft)]">
                      {@render provenance(card, ref, true)}
                    </article>
                  {/each}
                </div>
              {:else if contextSource}
                {@const ref = contextSource}
                {#if context}
                  {@const ctxTrans = refTranslation(ref)}
                  {@const { nativeLang, nativeDir } = nativeAttributes(card)}
                  <div class="mt-7 pt-5 border-t border-[var(--rule-soft)]">
                    {@render sentence(ref, card)}
                    <div class="mt-4">
                      {#if mobile.current || isSelfHost}
                        <div class="flex items-center justify-between text-[11px] text-[var(--ink-secondary)]">
                          <span>{label('reading.translation', '中文译文')}</span>
                          <button class="font-mono-tab min-h-[44px] min-w-[44px]" aria-pressed={revealed}
                            onclick={() => revealed = !revealed}>{isSelfHost ? (mobile.current ? '' : 'H · ') + t(revealed ? 'reading.hideTranslation' : 'reading.showTranslation', uiLocale) : revealed ? 'HIDE' : 'PEEK'}</button>
                        </div>
                      {/if}
                      <M1Spoiler title={label('reading.translation', '中文译文')} showHeader={!mobile.current && !isSelfHost} {revealed} peekActive={peekHeld} onToggle={() => revealed = !revealed}
                        barWidths={Array.from({ length: Math.max(1, Math.ceil(ctxTrans.length / 20)) }, (_, i) =>
                          'clamp(0px, ' + ctxTrans.length * 14 + 'px - ' + i * 100 + '%, 100%)')}>
                        <p lang={nativeLang} dir={nativeDir} class="font-zh-editorial text-[14px] leading-[20px]">{ctxTrans}</p>
                      </M1Spoiler>
                    </div>
                  </div>
                {:else if !mobile.current}
                  <button class="block mx-auto mt-5 text-[12px] text-[var(--ink-secondary)] hover:underline underline-offset-4"
                    onclick={() => context = true}><span class="font-mono-tab">C · </span>{label('vocab.showContext', '显示原句语境')}</button>
                {/if}
              {/if}
            </div>
          </div>
          <div class="flex-none w-full mx-auto max-md:border-t max-md:border-[var(--ink-primary)] max-md:bg-[var(--bg-paper)] pb-[env(safe-area-inset-bottom,0px)] md:max-w-[680px] md:pb-[7vh] md:pt-4">
            {#if answer && intervals}
              <div class="rating-deck grid grid-cols-4 min-h-[58px]" role="group" aria-label={label('vocab.review', '记忆熟练度评分')}>
                {#each ratings as rating}
                  <button type="button" class="rating" class:again={rating === 1} onclick={() => rate(rating)}>
                    <span class="rating-head">
                      <span class="rating-label font-zh-editorial">{labels[rating]}</span>
                      {#if !mobile.current}<span class="rating-key font-mono-tab">{rating}</span>{/if}
                    </span>
                    <span class="rating-int font-mono-tab">{intervalLabel(intervals[rating].label)}</span>
                  </button>
                {/each}
              </div>
            {:else}
              <div class="max-md:grid max-md:gap-2 max-md:px-[16px] max-md:py-3">
                {#if mobile.current && contextSource}
                  <button class="min-h-[44px] text-[13px]" aria-expanded={context}
                    onclick={() => { context = !context; revealed = false; }}>
                    <span class="flex items-center justify-center min-h-[40px] border border-[var(--ink-primary)]">
                      {isSelfHost ? t(context ? 'common.close' : 'vocab.showContext', uiLocale) : context ? '收起原句语境' : '显示原句语境'}
                    </span>
                  </button>
                {/if}
                <button class="solid w-full min-h-[52px] md:min-h-0 md:h-[48px]" onclick={showAnswer}>
                  {#if !mobile.current}<span class="font-mono-tab">Space · </span>{/if}{label('vocab.showAnswer', '显示答案')}
                </button>
              </div>
            {/if}
          </div>
        {/key}
      {:else if reviewed < queue.length}
        <EmptyState message={label('common.loading', '正在加载词库…')} />
      {:else}
        <div class="m-auto text-center max-md:px-[16px] max-md:overflow-y-auto max-md:pb-[env(safe-area-inset-bottom,0px)]">
          <h1 class="font-zh-editorial text-[24px] font-medium">{label('vocab.reviewComplete', '今日到期词条已全部复习完成')}</h1>
          <button class="solid mt-7 px-7 py-2.5 max-md:min-h-[44px]" onclick={endReview}>{label('nav.vocabulary', '返回词库')}</button>
        </div>
      {/if}
    </main>
  {:else}
    {#if mobileDetailOpen}
      <header class="return-bar flex shrink-0 justify-between border-b border-[var(--ink-primary)] text-[12px]">
        <button class:font-mono-tab={!isCjkUi} class="px-[16px]" onclick={closeDetail} lang={chromeLang} class:font-zh-ui={isCjkUi}>← {chrome.nav.vocabulary}</button>
        <div class="flex border-l border-[var(--ink-primary)]">
          {@render readingAidToggle()}
          <SyncBadge {uiLocale} labels={chrome.sync} auth={$store.auth} sync={$store.sync} compact onRetry={() => store.retrySync()} />
        </div>
      </header>
    {:else}
      <TopNav
        active="vocabulary"
        {uiLocale}
        auth={$store.auth}
        sync={$store.sync}
        siteConfig={$store.siteConfig}
        {availableLangs}
        {activeLang}
        onSelectLang={(lang) => { languageChosen = true; store.setActiveLang(lang); }}
        onLogout={() => void store.logout()}
        onRetrySync={() => store.retrySync()}
      />
    {/if}

    {#if !mobile.current && entries.length}
      <div class="toolbar h-[44px] bg-[var(--bg-inset)] border-b border-[var(--ink-primary)] px-5 py-2 flex items-center justify-between gap-3 text-[12px] whitespace-nowrap">
        <div class="flex items-center gap-3 flex-1 min-w-0">
          {@render filterTabs()}
          {@render searchField()}
        </div>
        {@render studyTools()}
        {@render reviewButton()}
      </div>
    {/if}

    <main class:empty-list={!filtered.length} class:no-entries={!entries.length} class="grid max-md:flex-1 max-md:min-h-0 max-md:grid-cols-1 max-md:grid-rows-1 md:h-[calc(100vh-var(--topbar-h)-44px)] md:grid-cols-[60%_40%]">
      <section class="min-h-0 flex-col" class:flex={!mobileDetailOpen} class:hidden={mobileDetailOpen} aria-label={label('vocab.title', '词库索引')}>
        {#if !mobile.current && filtered.length}
          <div class="columns shrink-0 h-[32px] bg-[var(--bg-inset)] border-b border-[var(--ink-primary)] font-zh-ui text-[11px]">
            <span>{isSelfHost ? t('vocab.title', uiLocale) : activeLang === 'de' || (availableLangs.length <= 1 && (availableLangs[0] ?? 'de') === 'de') ? '德语词条' : '词条'}</span><span>{label('vocab.meaning', '释义')}</span><span>{label('vocab.nextReview', '下次复习')}</span><span>{label('common.source', '来源')}</span>
          </div>
        {/if}
        <div class="flex-1 overflow-y-auto pb-[calc(72px+env(safe-area-inset-bottom,0px))] md:pb-0" bind:this={list}>
          {#if mobile.current && entries.length}
            <div class="px-4 pt-3 grid grid-cols-1 gap-2">
              {#if filtered.length || exportResult !== null}{@render studyTools()}{/if}
              {#if due.length}{@render reviewButton()}{/if}
              {@render searchField()}
            </div>
            <div bind:this={filters} class="flex gap-2 overflow-x-auto whitespace-nowrap px-4 py-2 text-[12px] border-b border-[var(--ink-primary)]">
              {@render filterTabs()}
            </div>
          {/if}
          {#each filtered as item (item.id)}
            {@const hasAid = !!readingAidFor(item)}
            {@const meaning = itemMeaning(item)}
            {@const dueLabel = formatDueShort(item.fsrs, now, isSelfHost ? uiLocale : 'zh')}
            {@const { nativeLang, nativeDir } = nativeAttributes(item)}
            {#if mobile.current}
              {@const today = isCardDue(item.fsrs, now)}
              <button class="list-row-selectable flex items-center gap-3 w-full min-h-[52px] pl-[calc(1rem-3px)] pr-4 text-left border-b border-[var(--rule-soft)]"
                data-selected={item.id === selectedId} onclick={() => selectWord(item.id)}>
                <span class="min-w-0 flex-1">
                  <span class="flex items-baseline gap-2">
                    {@render listHeadword(item, hasAid)}
                    <span class="font-de text-[11px] text-[var(--ink-secondary)] shrink-0 max-w-[30%] truncate">{item.pos}</span>
                  </span>
                  <span lang={nativeLang} dir={nativeDir} class="block text-[12.5px] font-zh-ui text-[var(--ink-secondary)] truncate">{meaning}</span>
                </span>
                <span class="shrink-0 flex items-center gap-2 text-[12px]">
                  {#if isSelfHost}
                    <span class:today={today}>{dueLabel.text}</span>
                  {:else if today}
                    <span class="font-bold text-[var(--ink-primary)]">今日</span>
                  {:else}
                    <span class="font-mono-tab text-[var(--ink-secondary)]">{formatFsrsInterval(Date.parse(item.fsrs.due) - now.getTime())}</span>
                  {/if}
                  {#each new Set(item.sources.map(ref => ref.lessonType)) as type}
                    <span class="font-mono-tab text-center text-[11px] w-[18px] text-[var(--ink-secondary)]">{chrome.dispatchShort[type]}</span>
                  {/each}
                </span>
              </button>
            {:else}
              {@const ids = [...new Set(item.sources.map(ref => ref.lessonId))].join(' · ')}
              <button class="columns list-row-selectable w-full text-left h-[36px] border-b border-[var(--rule-soft)]"
                data-selected={item.id === activeId} aria-pressed={item.id === activeId} onclick={() => selectedId = item.id}>
                <span class="flex items-baseline gap-2 min-w-0" title={item.lemma + (item.reading && (!isSelfHost || (hasAid && showReadingAid)) ? ' (' + item.reading + ')' : '') + ' · ' + item.pos}>
                  {@render listHeadword(item, hasAid)}
                  <span class="font-de text-[11px] text-[var(--ink-secondary)] truncate">{item.pos}</span>
                </span>
                <span lang={nativeLang} dir={nativeDir} class="font-zh-ui text-[13px] truncate" title={meaning}>{meaning}</span>
                <span class="text-[12px] font-zh-ui" class:today={isCardDue(item.fsrs, now)}>{isSelfHost ? dueLabel.text : formatDueShortZh(item.fsrs, now).text}</span>
                <span class="font-mono-tab text-[11px] truncate" title={ids}>{ids}</span>
              </button>
            {/if}
          {:else}
            <div class="empty">
              {#if accessPrompt}
                <EmptyState {...accessPrompt} />
              {:else if !ready && !(isSelfHost && $store.initialized)}
                <EmptyState message={label('common.loading', '正在加载词库…')} />
              {:else if !entries.length}
                <EmptyState message={label('empty.vocab', '词库暂无词条')} actionLabel={label('archive.all', '浏览课程')} actionHref="/archive" />
              {:else}
                <EmptyState message={label('empty.search', '没有匹配的词条')} actionLabel={label('common.clear', '清除筛选')} onAction={clearFilters} />
              {/if}
            </div>
          {/each}
        </div>
      </section>

      <aside bind:this={inspector} class:hidden={mobile.current ? !mobileDetailOpen : !filtered.length}
        class:bg-[var(--bg-focus)]={Boolean(entry)} class:bg-[var(--bg-paper)]={!entry}
        class="md:border-l border-[var(--ink-primary)] overflow-y-auto px-[16px] pt-6 pb-[calc(24px+env(safe-area-inset-bottom,0px))] md:p-6">
        {#if entry && (!mobile.current || mobileDetailOpen)}
          {#key JSON.stringify([identityKey, entry.id])}
            <div class="flex flex-wrap items-baseline gap-x-3">
              <h1 lang={targetLang} dir={profile.direction} class={`${fontClassFor(entry)} text-[26px] md:text-[24px] font-medium max-md:min-w-0`}>{@render readingSurface(entry.lemma, showRuby ? entry : undefined, targetLang)}</h1>
              {#if isSelfHost}{@render genderBadge(entry.lemma, profile, uiLocale)}{/if}
              {#if entry.reading && (!isSelfHost || (readingAid && (!showRuby || !hasKanji(entry.lemma))))}
                <span class="font-zh-ui text-[13px] text-[var(--ink-secondary)]">{entry.reading}</span>
              {/if}
              <span class="font-de text-[12px] text-[var(--ink-secondary)]">{entry.pos}</span>
            </div>
            {@render wordTools()}
            {@const morphology = entry.morphology?.trim()}
            {#if morphology}
              <p lang={targetLang} dir={profile.direction} class={`${fontClassFor(entry)} text-[13px] text-[var(--ink-secondary)] mt-1`}>{morphology}</p>
            {/if}
            <dl class="grid grid-cols-4 my-5 py-3 border-y border-[var(--ink-primary)]">
              <div><dt>{label('common.status', '状态')}</dt><dd>{memory[entry.fsrs.state]}</dd></div>
              <div><dt>{stats[0]}</dt><dd class="font-mono-tab">{intervalLabel(interval(entry.fsrs))}</dd></div>
              <div><dt>{stats[1]}</dt><dd class="font-mono-tab">{entry.fsrs.reps}</dd></div>
              <div><dt>{stats[2]}</dt><dd class="font-mono-tab">{entry.fsrs.lapses}</dd></div>
            </dl>
            {@render definition(entry)}

            <section class="my-5">
              <h2>
                <label for={noteId}>{label('vocab.note', '个人笔记')}</label>
                {#if !$store.auth.canWrite}<span class="ml-2">{label('auth.required', '只读 · 登录后可编辑')}</span>{/if}
              </h2>
              <textarea id={noteId} class="block font-zh-ui text-[16px] md:text-[13px] w-full resize-y border-0 bg-[var(--bg-paper)] p-3"
                rows="2" readonly={!$store.auth.canWrite} placeholder={$store.auth.canWrite ? label('vocab.note', '添加笔记…') : ''}
                value={entry.note ?? ''} onfocus={focusNote} oninput={event => editNote(entry.id, event.currentTarget.value)} onblur={flushNote}></textarea>
            </section>
            {#if entry.sources.length}
              <section class="border-t border-[var(--ink-primary)] pt-4">
                <h2>{label('vocab.context', '来源原句')}</h2>
                {#each entry.sources as ref}
                  <article class="pt-2 pb-4 mb-2 border-b border-[var(--rule-soft)]">
                    {@render provenance(entry, ref)}
                  </article>
                {/each}
              </section>
            {/if}
            <div class="actions flex items-center gap-3 pt-2 text-[12px] text-[var(--ink-secondary)]">
              <button disabled={!$store.auth.canWrite} onclick={() => confirm('reset')} class="enabled:hover:underline">
                {isSelfHost ? (confirmation === 'reset' ? t('common.confirm', uiLocale) + ' · ' : '') + t('common.reset', uiLocale) + ' FSRS' : confirmation === 'reset' ? '确认重置进度？' : '重置 FSRS 进度'}
              </button>
              <span aria-hidden="true">|</span>
              <button disabled={!$store.auth.canWrite} onclick={() => confirm('remove')} class="enabled:hover:underline">
                {isSelfHost ? (confirmation === 'remove' ? t('common.confirm', uiLocale) + ' · ' : '') + t('vocab.remove', uiLocale) : confirmation === 'remove' ? '确认移出词库？' : '移出词库'}
              </button>
              {#if confirmation}<button class="underline" onclick={() => confirmation = null}>{label('common.cancel', '取消')}</button>{/if}
            </div>
          {/key}
        {/if}
      </aside>
    </main>
  {/if}
</div>
<ShortcutModal {uiLocale} open={shortcuts} auth={$store.auth} onClose={() => shortcuts = false} />

<style>
  .vocabulary { overflow-wrap: anywhere; }
  .vocabulary :global(:focus-visible) { outline: 1px solid var(--ink-primary); outline-offset: -2px; }
  .vocabulary :global(.m1-dot-bar) { flex-shrink: 0; }
  .aid-toggle[aria-pressed="true"] { background: var(--ink-primary); color: var(--bg-paper); }
  .selfhost .review-tools { gap: 5px; }
  main.empty-list { grid-template-columns: minmax(0, 1fr); }
  @media (width >= 768px) {
    main.no-entries { height: calc(100vh - var(--topbar-h)); }
  }
  .selfhost .toolbar { overflow-x: auto; }
  .selfhost .toolbar > div:first-child { overflow-x: auto; padding-block: 2px; }
  .selfhost .toolbar .search { flex-shrink: 0; width: clamp(128px, 14vw, 240px); }
  .selfhost .toolbar .tabs button { padding-inline: 7px; }
  .selfhost .columns:has(:global(ruby)) { min-height: 44px; }
  .selfhost .truncate:has(:global(ruby)) { padding-block: 5px; }
  @media (width < 768px) {
    .return-bar .aid-toggle { padding-inline: 8px; min-width: 32px; }
    .selfhost .return-bar:has([aria-keyshortcuts="M"]) { grid-template-columns: 1fr auto; padding-right: 12px; }
    .selfhost .return-bar:has([aria-keyshortcuts="M"]) .review-tools {
      grid-column: 1 / -1;
      justify-self: stretch;
      justify-content: flex-end;
      border-left: 0;
      border-top: 1px solid var(--rule-soft);
    }
  }
  .tabs { display: flex; }
  .tabs button { height: 27px; padding: 0 11px; }
  .tabs + .tabs { border-left: 1px solid var(--rule-soft); padding-left: 10px; }
  .tabs button:hover { background: var(--bg-focus); }
  .tabs button[aria-pressed="true"], .solid {
    background: var(--ink-primary);
    color: var(--bg-paper);
    outline-color: var(--bg-paper);
  }
  .solid:disabled { color: var(--ink-primary); background: var(--bg-paper); cursor: not-allowed; }
  .search { background: var(--bg-paper); border: 1px solid var(--rule-soft); }
  .search:focus-within { background: var(--bg-focus); border-color: var(--ink-primary); }
  .search input:focus, .columns:focus-visible { outline: none; }
  .columns {
    display: grid;
    grid-template-columns: minmax(0, 4fr) minmax(0, 3fr) minmax(72px, 1.3fr) minmax(66px, 1.25fr);
    align-items: center;
    gap: 12px;
    padding: 0 1.25rem;
  }
  button.columns { padding-left: calc(1.25rem - 3px); }
  .columns:focus-visible:not([data-selected="true"]) { outline: 1px solid var(--ink-primary); }
  .today { font-weight: 600; color: var(--ink-primary); }
  h2, dt { color: var(--ink-secondary); font-size: 11px; font-weight: 500; margin-bottom: 6px; }
  dd { font-size: 12px; }
  .rating-deck {
    border-top: 1.5px solid var(--ink-primary);
    border-bottom: 1px solid var(--rule-soft);
  }
  .rating {
    position: relative;
    padding: 13px 16px 12px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    text-align: left;
    transition: color var(--motion-mechanical) linear, background-color var(--motion-mechanical) linear;
  }
  .rating + .rating { border-left: 1px solid var(--rule-soft); }
  .rating::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: -1.5px;
    height: 3px;
    background: transparent;
    transition: background-color var(--motion-mechanical) linear;
  }
  .rating-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
  }
  .rating-label { font-size: 16px; font-weight: 600; line-height: 1.3; }
  .rating-key { font-size: 11px; color: var(--sync-idle); }
  .rating-int { font-size: 11.5px; color: var(--ink-secondary); }
  .rating:is(:hover, :active) { background: var(--bg-focus); }
  .rating:not(.again):is(:hover, :active)::before { background: var(--ink-primary); }
  .again:active,
  .again:active .rating-key,
  .again:active .rating-int { color: var(--signal-red); }
  .again:active::before { background: var(--signal-red); }
  @media (hover: hover), (width >= 768px) {
    .again:hover,
    .again:hover .rating-key,
    .again:hover .rating-int { color: var(--signal-red); }
    .again:hover::before { background: var(--signal-red); }
  }

  @keyframes show-answer {
    from { opacity: 0; }
    to { opacity: 1; }
  }

  @media (width < 768px) {
    .vocabulary .font-de:not(.truncate) { overflow-wrap: break-word; hyphens: auto; }
    .return-bar {
      min-height: calc(44px + env(safe-area-inset-top, 0px));
      padding-top: env(safe-area-inset-top, 0px);
    }
    .return-bar > button, .return-bar > div { min-height: 44px; }
    .return-bar :global(a), .return-bar :global(button:not(.aid-toggle)) { min-height: 44px; }
    .search { border: 0; border-bottom: 1px solid var(--rule-soft); padding-inline: 0; }
    .search:focus-within { border-color: var(--ink-primary); }
    .start-review:disabled {
      border: 1px solid var(--rule-soft);
      background: var(--bg-paper);
      color: var(--ink-secondary);
    }
    .tabs { flex-shrink: 0; }
    .tabs button { min-width: 44px; height: 44px; padding: 0 6px; }
    .tabs + .tabs { padding-left: 7px; }
    .empty :global(a), .empty :global(button), .actions button {
      min-width: 44px;
      min-height: 44px;
    }
    .actions { flex-wrap: wrap; }
    .answer { margin-block: 0; }
    .answer-body { animation: show-answer var(--motion-mechanical) linear; }
    .rating-deck { border-top: 0; border-bottom: 0; }
    .rating { padding: 10px 4px; align-items: center; text-align: center; gap: 3px; }
    .rating-head { justify-content: center; }
    .rating-label { font-size: 15px; }
    .rating::before { top: -1px; }
  }
</style>
