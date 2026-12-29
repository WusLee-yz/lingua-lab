<script lang="ts">
  import { onMount, tick } from 'svelte';
  import EmptyState from '../shared/EmptyState.svelte';
  import ShortcutModal from '../shared/ShortcutModal.svelte';
  import TopNav from '../shared/TopNav.svelte';
  import { formatMonthDay, formatMonthGroup, formatPair } from '../../lib/format';
  import { t, type TranslationKey } from '../../lib/i18n';
  import { getLanguageProfile, getPublication, uiLocaleStore } from '../../lib/languages';
  import {
    buildLessonUrl, createListViewGuard, loadListViewState, saveListViewState, viewIdentityKey,
  } from '../../lib/navigation';
  import { getTargetLang } from '../../lib/schema-compat';
  import { canFireSingleKey, isProtectedUmlautCombo } from '../../lib/shortcuts';
  import { getLabStore } from '../../lib/sync-store';
  import type { LessonSummary } from '../../lib/types';

  function label(key: TranslationKey, legacy: string) {
    return isSelfHost ? t(key, uiLocale) : legacy;
  }

  const store = getLabStore();
  const uiLocale = $derived($uiLocaleStore);
  const identityKey = $derived(viewIdentityKey($store.auth));
  const searchId = $props.id();

  let type = $state('all');
  let status = $state('all');
  let topic = $state('');
  let query = $state('');
  let filtersOpen = $state(false);
  const filterCount = $derived(Number(status !== 'all') + Number(!!topic));
  let shortcuts = $state(false);
  let search: HTMLInputElement;
  let table = $state<HTMLTableElement>();
  let bodyLoad = $state.raw<Promise<void> | null>(null);

  const ready = $derived($store.initialized);
  const term = $derived(query.trim().toLowerCase());
  const searching = $derived(!!term);
  const allLessons = $derived($store.contentIndex.lessons);
  const availableLangs = $derived([...new Set(allLessons.map(lesson => getTargetLang(lesson)))]);
  const activeLang = $derived(
    $store.activeLang && availableLangs.includes($store.activeLang) ? $store.activeLang : null,
  );
  const { chrome, pageTitle, chromeLang, isCjkUi, displayLang, isSelfHost } = $derived(getPublication($store.siteConfig, activeLang, uiLocale));
  const statuses = $derived({
    all: label('common.all', '全部状态'),
    unfinished: isSelfHost ? {
      zh: '未完成', en: 'Unfinished', ja: '未完了', fr: 'Inachevé', es: 'Sin terminar', de: 'Offen',
    }[uiLocale] : '未完成',
    completed: label('archive.completed', '已完成'),
    starred: isSelfHost ? t('listening.starred', uiLocale) + ' ★' : '含收藏 ★',
  });
  const columns = $derived(isSelfHost
    ? [t('common.date', uiLocale), 'ID', t('studio.lessonTitle', uiLocale), t('studio.topic', uiLocale), t('common.status', uiLocale)]
    : ['日期', '编号', '首句', '主题', '状态']);
  const types = $derived({ all: isSelfHost ? chrome.sections.all : '全部', ...chrome.dispatchType });

  $effect(() => {
    document.title = pageTitle(chrome.nav.archive);
  });

  const lessons = $derived(
    activeLang ? allLessons.filter(lesson => getTargetLang(lesson) === activeLang) : allLessons,
  );
  const chronological = $derived([...lessons].sort((a, b) => b.date.localeCompare(a.date)));
  const topics = $derived([...new Set(lessons.map(lesson => lesson.topic).filter(Boolean))].sort());
  function langShort(code: string): string {
    return code.split('-')[0].toUpperCase();
  }

  function fontClassFor(lesson: LessonSummary): string {
    const family = getLanguageProfile(getTargetLang(lesson), $store.siteConfig.profiles).fontFamily;
    if (family === 'serif-cjk') return 'font-target font-target-cjk';
    if (family === 'serif-rtl') return 'font-target font-target-rtl';
    return 'font-de';
  }

  function mediaSourceBadge(lesson: LessonSummary): string {
    if (isSelfHost) {
      if (lesson.sourcePlatform === 'Podcast') return t('studio.podcast', uiLocale);
      if (lesson.mediaKind === 'audio' || lesson.sourcePlatform === 'Audio') return t('studio.audio', uiLocale);
      if (lesson.sourcePlatform === 'Web') return t('studio.web', uiLocale);
      if (lesson.sourcePlatform === 'Text') return t('studio.text', uiLocale);
    }
    if (lesson.mediaKind === 'audio' && lesson.sourcePlatform === 'Podcast') return 'PODCAST';
    if (lesson.mediaKind === 'audio' || lesson.sourcePlatform === 'Audio') return 'AUDIO';
    if (lesson.sourcePlatform === 'YouTube') return 'YT';
    return lesson.sourcePlatform.toUpperCase();
  }

  // Load the index in bounded batches while the search field has text.
  $effect(() => {
    if (!ready || !searching) return;
    const loaded = store.getSnapshot().lessons;
    const ids = [...new Set(lessons.map(lesson => lesson.id))].filter(id => !loaded[id]);
    let cancelled = false;
    async function loadBodies() {
      for (let i = 0; !cancelled && i < ids.length; i += 4) {
        await Promise.all(ids.slice(i, i + 4).map(id => store.loadLesson(id)));
      }
    }
    bodyLoad = loadBodies().finally(() => { if (!cancelled) bodyLoad = null; });
    return () => { cancelled = true; };
  });

  function matchesSearch(lesson: LessonSummary) {
    const fields = [lesson.id, lesson.title, lesson.leadText, lesson.topic, lesson.sourceName,
      (lesson as { searchText?: string }).searchText];
    if (fields.some(field => field?.toLowerCase().includes(term))) return true;
    const body = $store.lessons[lesson.id];
    if (!body) return false;
    const text = body.type === 'reading'
      ? (body.text ?? body.textDe)
      : body.segments.map(segment => segment.text ?? segment.textDe).join(' ');
    return text.toLowerCase().includes(term);
  }

  const months = $derived.by(() => {
    const groups = new Map<string, LessonSummary[]>();
    for (const lesson of chronological) {
      const progress = $store.progress.lessons[lesson.id];
      if (type !== 'all' && lesson.type !== type) continue;
      if (topic && lesson.topic !== topic) continue;
      if (status === 'completed' && !progress?.completed) continue;
      if (status === 'unfinished' && progress?.completed) continue;
      if (status === 'starred' && !progress?.bookmarkedSegments?.length) continue;
      if (term && !matchesSearch(lesson)) continue;

      const month = formatMonthGroup(lesson.date, isSelfHost ? uiLocale : displayLang);
      if (!groups.has(month)) groups.set(month, []);
      groups.get(month)!.push(lesson);
    }
    return [...groups];
  });

  const viewGuard = createListViewGuard({
    capture: () => ({ type, status, topic, query, filtersOpen }),
    restore: saved => { ({ type, status, topic, query, filtersOpen } = saved); },
    clear() {
      clearFilters();
      filtersOpen = false;
    },
  });
  $effect.pre(() => viewGuard.update(identityKey, $store.auth.checked));

  onMount(async () => {
    try { sessionStorage.setItem('dvl:app-entered', '1'); } catch { /* Storage may be disabled. */ }
    await store.bootstrap();
    if (!ready) return;
    const owner = identityKey;
    const params = new URLSearchParams(location.search);
    const selectedId = params.get('select');
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const restore = params.get('restore') === '1' || navigation?.type === 'back_forward';
    const saved = restore && !selectedId ? loadListViewState('archive', identityKey) : null;
    if (saved?.filters) {
      type = saved.filters.type ?? 'all';
      status = saved.filters.status ?? 'all';
      topic = saved.filters.topic ?? '';
      query = saved.filters.query ?? '';
      filtersOpen = saved.filters.filtersOpen === '1';
    }
    if (topic && !topics.includes(topic)) topic = '';
    if (saved || selectedId) {
      await tick();
      if (saved && bodyLoad) {
        await bodyLoad;
        await tick();
      }
      if (owner !== identityKey) return;
      if (saved) window.scrollTo(0, saved.scrollY ?? 0);
      const targetId = selectedId || saved?.selectedId;
      const link = table && [...table.querySelectorAll('a')].find(row => row.dataset.id === targetId);
      link?.focus({ preventScroll: true });
      if (selectedId) link?.closest('tr')?.scrollIntoView({ block: 'nearest' });
    }
  });

  function remember(selectedId: string) {
    if (!ready || !viewGuard.isCurrent(identityKey)) return;
    saveListViewState('archive', {
      path: '/archive', selectedId, scrollY: window.scrollY,
      filters: { type, status, topic, query, filtersOpen: filtersOpen ? '1' : '0' },
    }, identityKey);
  }

  function clearFilters() {
    type = status = 'all';
    topic = query = '';
  }

  function keydown(event: KeyboardEvent) {
    if (event.isComposing || event.defaultPrevented || isProtectedUmlautCombo(event)) return;
    const { key } = event;
    if (key === 'Escape') {
      if (shortcuts) shortcuts = false;
      else if (event.target === search) {
        query = '';
        search.blur();
      } else if (event.target instanceof HTMLSelectElement) event.target.blur();
      return;
    }
    if (!canFireSingleKey(event)) return;
    if (key === '?' && !event.repeat) shortcuts = !shortcuts;
    if (shortcuts) return;
    if (key === '/') {
      event.preventDefault();
      search.focus();
    } else if (table && (key === 'ArrowUp' || key === 'ArrowDown')) {
      event.preventDefault();
      const links = [...table.querySelectorAll('a')];
      const index = links.findIndex(link => link === document.activeElement);
      const next = Math.max(0, Math.min(links.length - 1, index + (key === 'ArrowDown' ? 1 : -1)));
      links[next]?.focus({ preventScroll: true });
      links[next]?.closest('tr')?.scrollIntoView({ block: 'nearest' });
    }
  }
</script>

<svelte:window onkeydown={keydown} />

<div class="archive" class:selfhost={isSelfHost} lang={isSelfHost ? chromeLang : undefined} class:font-zh-ui={!isSelfHost || isCjkUi} inert={shortcuts}>
  <div class="sticky top-0 z-10">
    <TopNav
      active="archive"
      {uiLocale}
      auth={$store.auth}
      sync={$store.sync}
      siteConfig={$store.siteConfig}
      {availableLangs}
      {activeLang}
      onSelectLang={(lang) => store.setActiveLang(lang)}
      onLogout={() => void store.logout()}
      onRetrySync={() => store.retrySync()}
    />

    <div class="toolbar grid grid-cols-[minmax(0,1fr)_auto] md:h-[44px] md:px-5 md:py-2 md:flex md:items-center md:gap-3 whitespace-nowrap text-[12px]">
      <div class="tabs types" lang={chromeLang} class:font-zh-ui={isCjkUi} role="group" aria-label={label('archive.type', '课程类型')}>
        {#each Object.entries(types) as [value, label]}
          <button aria-pressed={type === value} onclick={() => type = value}>{label}</button>
        {/each}
      </div>
      <div class="tabs statuses" role="group" aria-label={label('common.status', '课程状态')}>
        {#each Object.entries(statuses) as [value, label]}
          <button class:starred={value === 'starred'} aria-pressed={status === value} onclick={() => status = value}>{label}</button>
        {/each}
      </div>
      <div id={searchId + '-filters'} class="col-span-full grid-cols-2 md:contents {filtersOpen ? 'grid' : 'hidden'}">
        <select aria-label={label('common.status', '课程状态')} bind:value={status} class="md:hidden min-w-0 h-[44px] pl-3 pr-8">
          {#each Object.entries(statuses) as [value, label]}
            <option {value}>{label}</option>
          {/each}
        </select>
        <select aria-label={label('studio.topic', '主题')} bind:value={topic} class="h-[44px] max-md:min-w-0 pl-3 pr-8 md:h-[27px] md:max-w-[210px] md:pl-2 md:pr-7 md:bg-[position:right_6px_center] md:bg-[size:8px_5px]">
          <option value="">{isSelfHost ? t('studio.topic', uiLocale) + ' · ' + t('common.all', uiLocale) : '全部主题'}</option>
          {#each topics as item}
            <option value={item}>{item}</option>
          {/each}
        </select>
      </div>
      <label for={searchId} class="row-start-1 flex items-center h-[44px] px-4 gap-2 min-w-0 md:ml-auto md:h-[27px] md:px-2 md:w-[24%]">
        <input id={searchId} bind:this={search} bind:value={query} class="min-w-0 flex-1 max-md:text-[16px]"
          aria-label={label('archive.search', '搜索归档')} placeholder={label('archive.search', '搜索标题、正文、编号或主题')} />
        <span class="font-mono-tab text-[11px] hidden md:inline" aria-hidden="true">/</span>
      </label>
      <button class="filter-toggle md:hidden row-start-1 col-start-2 px-4 min-h-[44px]"
        class:active={filterCount > 0} aria-expanded={filtersOpen} aria-controls={searchId + '-filters'}
        onclick={() => filtersOpen = !filtersOpen}>
        {label('common.filter', '筛选')}{filterCount ? ' (' + filterCount + ')' : ''} <span aria-hidden="true">{filtersOpen ? '▴' : '▾'}</span>
      </button>
    </div>
  </div>

  <main class="max-md:pb-4" class:expanded={filtersOpen}>
    {#if months.length}
      <table bind:this={table} class="w-full table-fixed border-separate border-spacing-0" aria-label={label('archive.all', '历史课程')}>
        <colgroup>
          <col class="w-[9%]" /><col class="w-[10%]" /><col /><col class="w-[17%]" /><col class="w-[17%]" />
        </colgroup>
        <thead class="font-zh-ui text-[11px]">
          <tr>
            {#each columns as title}
              <th scope="col">{title}</th>
            {/each}
          </tr>
        </thead>
        {#each months as [month, rows] (month)}
          <tbody>
            <tr>
              <th colspan="5" scope="rowgroup" class="month font-mono-tab text-[12px] tracking-[0.08em] uppercase">
                <div class="flex items-baseline justify-between">
                  <span>{month}</span>
                  <span>{String(rows.length).padStart(2, '0')}</span>
                </div>
              </th>
            </tr>
            {#each rows as lesson (lesson.id)}
              {@const progress = $store.progress.lessons[lesson.id]}
              {@const total = lesson.segmentCount ?? 0}
              {@const position = Math.min(total, progress?.lastSegmentIndex ?? progress?.completedSegments?.length ?? 0)}
              {@const partial = lesson.type === 'listening' && position > 0}
              {@const lessonLang = getTargetLang(lesson)}
              {@const lessonProf = getLanguageProfile(lessonLang, $store.siteConfig.profiles)}
              {@const sourceBadge = mediaSourceBadge(lesson)}
              <tr class="lesson max-md:min-h-[62px] max-md:px-4 max-md:py-3 max-md:text-[10.5px]">
                <td class="font-mono-tab text-[12px]">
                  <time datetime={lesson.date}>{formatMonthDay(lesson.date)}</time>
                </td>
                <td class="identifier font-mono-tab text-[12px]">{lesson.id}</td>
                <td class="headline">
                  <a class="flex items-center gap-2" data-id={lesson.id}
                    href={buildLessonUrl({ type: lesson.type, id: lesson.id, from: 'archive' })}
                    onclick={() => remember(lesson.id)}>
                    {#if availableLangs.length > 1}
                      <span class="lang-pill font-mono-tab text-[10px] shrink-0">{langShort(lessonLang)}</span>
                    {/if}
                    <span class={`${fontClassFor(lesson)} max-md:text-[14.5px] max-md:leading-[1.45] max-md:line-clamp-2 md:text-[15px] md:truncate`} lang={lessonLang} dir={lessonProf.direction} title={lesson.title || lesson.leadText}>
                      {lesson.title || lesson.leadText}
                    </span>
                    {#if sourceBadge && (lesson.mediaKind === 'audio' || !['YT', 'X'].includes(sourceBadge))}
                      <span class="source-pill font-mono-tab text-[10px] hidden md:inline shrink-0">{sourceBadge}</span>
                    {/if}
                    {#if lesson.isExample}
                      <span class="example font-mono-tab text-[11px] hidden md:inline shrink-0">[{label('common.example', 'EXAMPLE')}]</span>
                    {/if}
                  </a>
                </td>
                <td class="topic font-de text-[13px] truncate" title={lesson.topic}>{lesson.topic}</td>
                <td>
                  <div class="status flex items-center gap-2 whitespace-nowrap md:text-[12px]">
                    <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
                      <circle cx="4" cy="4" r="3.5" stroke="currentColor" fill={progress?.completed ? 'currentColor' : 'none'} />
                      {#if !progress?.completed && partial}
                        <path d="M4 0.5a3.5 3.5 0 0 0 0 7Z" fill="currentColor" />
                      {/if}
                    </svg>
                    {#if progress?.completed}
                      {statuses.completed}
                    {:else if partial}
                      <span class="font-mono-tab md:text-[11px]" title={isSelfHost ? t('archive.inProgress', uiLocale) : undefined}>{formatPair(position, total)}{#if !isSelfHost}<span class="hidden md:inline"> SEGS</span>{/if}</span>
                    {:else}
                      {label('archive.notStarted', '未开始')}
                    {/if}
                    {#if progress?.bookmarkedSegments?.length}
                      <span class="star text-[11px] text-[var(--ink-primary)]" title={label('listening.starred', '含收藏')}>★</span>
                    {/if}
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        {/each}
      </table>
    {:else if !ready || (searching && bodyLoad)}
      <EmptyState message={label('common.loading', '正在加载归档…')} />
    {:else if !lessons.length}
      <EmptyState message={label('empty.archive', '暂无历史课程')} actionLabel={isSelfHost ? chrome.nav.today : '返回 Today'} actionHref="/" />
    {:else}
      <EmptyState message={label('empty.search', '没有匹配的课程')} actionLabel={label('common.clear', '清除筛选')} onAction={clearFilters} />
    {/if}
  </main>
</div>
<ShortcutModal {uiLocale} open={shortcuts} auth={$store.auth} onClose={() => shortcuts = false} />

<style>
  .archive :global(:focus-visible) { outline: 1px solid var(--ink-primary); outline-offset: -2px; }
  .toolbar {
    background: var(--bg-inset);
    border-bottom: 1px solid var(--ink-primary);
  }
  @media (width >= 768px) {
    .selfhost .toolbar { overflow-x: auto; }
    .selfhost .toolbar label { min-width: 145px; }
    .selfhost .toolbar select { min-width: 96px; }
  }
  .tabs { display: flex; }
  .tabs button {
    height: 27px;
    padding: 0 11px;
    transition: background-color var(--motion-mechanical) linear;
  }
  .tabs button:hover { background: var(--bg-focus); }
  .tabs button[aria-pressed="true"] {
    background: var(--ink-primary);
    color: var(--bg-paper);
    outline-color: var(--bg-paper);
  }
  .tabs button.starred[aria-pressed="true"] {
    color: var(--ink-primary);
    background: var(--bg-focus);
    font-weight: 600;
    box-shadow: inset 0 -2px var(--ink-primary);
    outline-color: var(--ink-primary);
  }
  .tabs + .tabs { border-left: 1px solid var(--rule-soft); padding-left: 10px; }
  label, select { background-color: var(--bg-paper); border: 1px solid var(--rule-soft); }
  label:focus-within, select:focus { background-color: var(--bg-focus); border-color: var(--ink-primary); }
  .toolbar input:focus { outline: none; }
  th, td { padding: 0 10px; text-align: left; }
  th:first-child, td:first-child { padding-left: 1.25rem; }
  th:last-child, td:last-child { padding-right: 1.25rem; }
  thead th {
    position: sticky;
    z-index: 1;
    top: calc(var(--topbar-h) + 44px);
    height: 32px;
    color: var(--ink-secondary);
    font-weight: 500;
    background: var(--bg-paper);
  }
  .month {
    height: 34px;
    background: var(--bg-inset);
    border-block: 1px solid var(--ink-primary);
    font-weight: 600;
  }
  .lesson {
    position: relative;
    scroll-margin-top: calc(var(--topbar-h) + 76px);
    transition: background-color var(--motion-mechanical) var(--ease-mechanical);
  }
  .lesson:hover, .lesson:focus-within { background: var(--bg-focus); }
  .lesson:focus-within td:first-child { box-shadow: inset 3px 0 var(--ink-primary); }
  .lesson:not(:last-child) td { border-bottom: 1px solid var(--rule-soft); }
  .lesson td { height: 46px; }
  .lesson a::after { content: ''; position: absolute; inset: 0; }
  .lesson a:focus-visible { outline: none; }
  .lesson a:focus-visible::after { outline: 1px solid var(--ink-primary); outline-offset: -1px; }
  .example { color: var(--ink-secondary); }
  .lang-pill, .source-pill {
    padding: 1px 5px;
    border: 1px solid var(--rule-soft);
    color: var(--ink-secondary);
    letter-spacing: 0.04em;
    line-height: 1.3;
  }
  .lang-pill {
    border-color: var(--ink-primary);
    color: var(--ink-primary);
    font-weight: 600;
  }

  @media (width < 48rem) {
    .toolbar label { border: 0; }
    .toolbar select { font-size: 16px; }
    .filter-toggle { border-left: 1px solid var(--ink-primary); }
    .filter-toggle.active { background: var(--ink-primary); color: var(--bg-paper); }
    .statuses, colgroup, thead { display: none; }
    .types {
      grid-column: 1 / -1;
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      border-top: 1px solid var(--ink-primary);
    }
    .types button { min-height: 44px; padding: 0; }
    .types button + button { border-left: 1px solid var(--ink-primary); }
    table, tbody, tbody tr:first-child { display: block; }
    th.month:first-child:last-child {
      display: grid;
      align-items: center;
      padding-inline: 1rem;
    }
    .lesson {
      display: grid;
      grid-template-columns: auto fit-content(32%) minmax(0, 1fr) auto;
      align-items: center;
      gap: 4px 6px;
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      border-bottom: 1px solid var(--rule-soft);
      scroll-margin-block: calc(134px + env(safe-area-inset-top, 0px)) calc(72px + env(safe-area-inset-bottom, 0px));
    }
    .expanded .lesson { scroll-margin-top: calc(178px + env(safe-area-inset-top, 0px)); }
    .lesson td, .lesson:not(:last-child) td {
      height: auto;
      min-width: 0;
      padding: 0;
      border: 0;
      font-size: inherit;
    }
    .identifier { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .identifier::before, .topic:not(:empty)::before { content: '· '; }
    .lesson .topic { text-transform: uppercase; font-family: inherit; }
    .status { gap: 5px; }
    .status svg { order: 1; }
    .status .star { order: 2; }
    .headline { grid-area: 2 / 1 / 3 / -1; }
    .headline [lang="de"] { min-width: 0; overflow-wrap: break-word; hyphens: auto; }
  }
</style>
