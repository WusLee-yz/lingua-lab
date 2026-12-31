<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import { exerciseCharacters, exerciseProof } from './ListeningPage.svelte';
  import CharInputBar from '../shared/CharInputBar.svelte';
  import EmptyState, { privateSitePrompt } from '../shared/EmptyState.svelte';
  import M1Spoiler from '../shared/M1Spoiler.svelte';
  import ProofDiff from '../shared/ProofDiff.svelte';
  import ShortcutModal from '../shared/ShortcutModal.svelte';
  import SyncBadge from '../shared/SyncBadge.svelte';
  import TopNav from '../shared/TopNav.svelte';
  import { computeProofDiff, type ProofDiffResult } from '../../lib/diff';
  import { formatPair, segmentTextWithHighlight } from '../../lib/format';
  import { buildDrillCorpus, clozeIndex } from '../../lib/grammar-drills';
  import { t, type TranslationKey } from '../../lib/i18n';
  import { getGrammarCategoryLabel, getGrammarCategoryMap, getLanguageProfile, getPublication, languageTag, uiLocaleStore } from '../../lib/languages';
  import { buildLoginUrl } from '../../lib/moe-client';
  import {
    buildLessonUrl, createListViewGuard, listLanguage, loadListViewState, saveListViewState, viewIdentityKey,
  } from '../../lib/navigation';
  import { getTargetLang } from '../../lib/schema-compat';
  import { canFireSingleKey, insertCharAtCursor, isAltHCombo, isProtectedUmlautCombo } from '../../lib/shortcuts';
  import { getLabStore } from '../../lib/sync-store';
  import type { GrammarMastery, GrammarOccurrence, GrammarRule } from '../../lib/types';

  type Drill = {
    before: string;
    target: string;
    after: string;
    translation: string;
    hint?: string;
    source?: string;
    mistake?: boolean;
  };

  function label(key: TranslationKey, legacy: string) {
    return isSelfHost ? t(key, uiLocale) : legacy;
  }

  const store = getLabStore();
  const identityKey = $derived(viewIdentityKey($store.auth));
  let loginUrl = $state(buildLoginUrl());
  const auth = $derived($store.siteConfig.mode === 'selfhost' ? $store.auth : { ...$store.auth, loginUrl });
  const mobile = new MediaQuery('(width < 768px)');
  const searchId = $props.id();
  const options = ['unmastered', 'watch', 'mastered'] as const;
  const uiLocale = $derived($uiLocaleStore);
  const accessPrompt = $derived(privateSitePrompt($store, uiLocale));
  const shortLabels = $derived(uiLocale === 'de' && isSelfHost
    ? { unmastered: 'Offen', watch: 'Üben', mastered: 'Gelernt' }
    : labels);
  let category = $state('all');
  let mastery = $state('all');
  let query = $state('');
  let requestedId = $state('');
  let selectedId = $state('');
  let shortcuts = $state(false);
  let peekHeld = $state(false);
  let selectedOccId = $state<string | null>(null);
  let revealed = $state<Record<string, boolean>>({});
  let search = $state<HTMLInputElement>();
  let categories = $state<HTMLDivElement>();
  let list = $state<HTMLElement>();
  let detail = $state<HTMLElement>();
  let scroll: { list: number; detail: number; categories: number } | undefined;

  let ready = $state(false);
  const allRules = $derived($store.grammarRules.rules);
  const availableLangs = $derived([
    ...new Set([
      ...$store.contentIndex.lessons.map((lesson) => getTargetLang(lesson)),
      ...allRules.map((item) => getTargetLang(item)),
    ]),
  ]);
  let languageChosen = $state(false);
  const activeLang = $derived(listLanguage(
    $store.activeLang, availableLangs,
    !languageChosen && selectedId ? allRules.find(item => item.id === selectedId) : undefined,
  ));
  const { chrome, pageTitle, chromeLang, isCjkUi, isSelfHost } = $derived(getPublication($store.siteConfig, activeLang, uiLocale));

  const labels = $derived({
    unmastered: label('grammar.unmastered', '未掌握'),
    watch: label('grammar.watch', '易错关注'),
    mastered: label('grammar.mastered', '已稳固'),
  });
  $effect(() => {
    document.title = pageTitle(chrome.nav.grammar);
  });

  const rules = $derived(
    activeLang ? allRules.filter(item => getTargetLang(item) === activeLang) : allRules,
  );
  // Built-in profiles only ship Chinese and English category names. Respect
  // custom translations from getGrammarCategoryMap and localize its English defaults.
  const categoryDefaults = new Map([
    ['Verbs & Tenses', { ja: '動詞と時制', fr: 'Verbes et temps', es: 'Verbos y tiempos', de: 'Verben und Zeiten' }],
    ['Syntax & Clauses', { ja: '構文と節', fr: 'Syntaxe et propositions', es: 'Sintaxis y oraciones', de: 'Syntax und Satzbau' }],
    ['Passive & Alternatives', { ja: '受動態と代替表現', fr: 'Passif et alternatives', es: 'Pasiva y alternativas', de: 'Passiv und Ersatzformen' }],
    ['Subjunctive', { ja: '接続法', fr: 'Subjonctif', es: 'Subjuntivo', de: 'Konjunktiv' }],
    ['Prepositions & Case', { ja: '前置詞と格', fr: 'Prépositions et cas', es: 'Preposiciones y casos', de: 'Präpositionen und Kasus' }],
    ['Particles', { ja: '助詞', fr: 'Particules', es: 'Partículas', de: 'Partikeln' }],
    ['Verb Conjugation', { ja: '動詞の活用', fr: 'Conjugaison', es: 'Conjugación', de: 'Konjugation' }],
    ['Honorifics & Register', { ja: '敬語と文体', fr: 'Politesse et registre', es: 'Cortesía y registro', de: 'Höflichkeit und Sprachstil' }],
    ['Clauses & Connectors', { ja: '節と接続表現', fr: 'Propositions et connecteurs', es: 'Oraciones y conectores', de: 'Sätze und Konnektoren' }],
    ['Expressions & Nuance', { ja: '表現とニュアンス', fr: 'Expressions et nuances', es: 'Expresiones y matices', de: 'Ausdrücke und Nuancen' }],
    ['Pronouns & Syntax', { ja: '代名詞と構文', fr: 'Pronoms et syntaxe', es: 'Pronombres y sintaxis', de: 'Pronomen und Syntax' }],
    ['Subjunctive & Mood', { ja: '接続法と法', fr: 'Subjonctif et modes', es: 'Subjuntivo y modos', de: 'Konjunktiv und Modus' }],
    ['Prepositions & Articles', { ja: '前置詞と冠詞', fr: 'Prépositions et articles', es: 'Preposiciones y artículos', de: 'Präpositionen und Artikel' }],
    ['Idioms & Nuance', { ja: '慣用句とニュアンス', fr: 'Locutions et nuances', es: 'Modismos y matices', de: 'Redewendungen und Nuancen' }],
    ['Ser vs. Estar & Por vs. Para', { ja: 'Ser と Estar・Por と Para', fr: 'Ser et estar · por et para', es: 'Ser y estar · por y para', de: 'Ser und estar · por und para' }],
    ['Pronouns & Clauses', { ja: '代名詞と節', fr: 'Pronoms et propositions', es: 'Pronombres y oraciones', de: 'Pronomen und Satzbau' }],
    ['Prepositions & Idioms', { ja: '前置詞と慣用句', fr: 'Prépositions et locutions', es: 'Preposiciones y modismos', de: 'Präpositionen und Redewendungen' }],
    ['Clauses & Syntax', { ja: '節と構文', fr: 'Propositions et syntaxe', es: 'Oraciones y sintaxis', de: 'Satzbau und Syntax' }],
    ['Phrasal Verbs & Collocations', { ja: '句動詞と連語', fr: 'Verbes à particule et collocations', es: 'Verbos frasales y colocaciones', de: 'Partikelverben und Kollokationen' }],
    ['Conditionals & Modals', { ja: '条件文と助動詞', fr: 'Conditionnelles et verbes modaux', es: 'Condicionales y verbos modales', de: 'Bedingungssätze und Modalverben' }],
  ]);

  function categoryName(name: string) {
    if (!isSelfHost || uiLocale === 'zh' || uiLocale === 'en') return name;
    return categoryDefaults.get(name)?.[uiLocale] ?? name;
  }

  const categoryLabels = $derived.by(() => {
    const profiles = $store.siteConfig.profiles;
    if (activeLang) {
      return getGrammarCategoryMap(activeLang, uiLocale, profiles);
    }
    if (availableLangs.length <= 1) {
      return getGrammarCategoryMap(
        availableLangs[0] ?? $store.siteConfig.defaultTargetLang ?? 'de',
        uiLocale,
        profiles,
      );
    }
    const map: Record<string, string> = { all: t('common.all', uiLocale) };
    for (const item of rules) {
      if (!Object.hasOwn(map, item.category)) {
        map[item.category] = getGrammarCategoryLabel(item.category, getTargetLang(item), uiLocale, profiles);
      }
    }
    if (Object.keys(map).length === 1) {
      for (const langCode of availableLangs) {
        Object.assign(map, getGrammarCategoryMap(langCode, uiLocale, profiles));
      }
    }
    return map;
  });

  $effect(() => {
    if (category !== 'all' && !Object.hasOwn(categoryLabels, category)) {
      category = 'all';
    }
  });

  const missingRule = $derived(requestedId && !allRules.some(item => item.id === requestedId));
  const mobileDetailOpen = $derived(mobile.current && !!requestedId && (!ready || !missingRule));
  const filtered = $derived.by(() => {
    const term = query.trim().toLowerCase();
    return rules.filter(item =>
      (category === 'all' || item.category === category) &&
      (mastery === 'all' || getMastery(item.id) === mastery) &&
      (!term || [item.title, item.summary ?? item.summaryZh, item.formula, item.id]
        .some(field => field.toLowerCase().includes(term)))
    );
  });
  // A mastery edit can remove the open rule from the filtered index.
  const rule = $derived(missingRule ? undefined : mobileDetailOpen
    ? allRules.find(item => item.id === selectedId)
    : filtered.find(item => item.id === selectedId) ?? filtered[0]);
  const activeId = $derived(rule?.id);
  const selectedRuleLang = $derived(
    rule ? getTargetLang(rule) : (activeLang ?? $store.siteConfig.defaultTargetLang ?? 'de'),
  );
  const selectedProfile = $derived(getLanguageProfile(selectedRuleLang, $store.siteConfig.profiles));
  const selectedFontClass = $derived(fontClassForLang(selectedRuleLang));

  function fontClassForLang(langCode: string): string {
    const family = getLanguageProfile(langCode, $store.siteConfig.profiles).fontFamily;
    if (family === 'serif-cjk') return 'font-target font-target-cjk';
    if (family === 'serif-rtl') return 'font-target font-target-rtl';
    return 'font-de';
  }

  function ruleSummary(item: GrammarRule): string {
    return item.summary ?? item.summaryZh;
  }

  function rulePoints(item: GrammarRule): string[] {
    return item.points ?? item.pointsZh ?? [];
  }

  function rulePitfalls(item: GrammarRule): string[] {
    return item.pitfalls ?? item.pitfallsZh ?? [];
  }

  function getMastery(id: string): GrammarMastery {
    return $store.grammarState.mastery[id] ?? 'unmastered';
  }

  function setMastery(id: string, value: GrammarMastery) {
    if (!$store.auth.canWrite || getMastery(id) === value) return;
    store.updateGrammarState(prev => ({ ...prev, mastery: { ...prev.mastery, [id]: value } }));
  }

  function clearFilters() {
    category = mastery = 'all';
    query = '';
  }

  function readRoute() {
    const params = new URLSearchParams(location.search);
    requestedId = params.get('select') || params.get('item') || '';
    loginUrl = buildLoginUrl();
  }

  function captureScroll() {
    return {
      list: list?.scrollTop ?? scroll?.list ?? 0,
      categories: categories?.scrollLeft ?? scroll?.categories ?? 0,
      detail: detail?.scrollTop ?? 0,
    };
  }

  function selectRule(id: string) {
    selectedId = id;
    if (!mobile.current) return;
    scroll = captureScroll();
    const url = new URL(location.href);
    url.searchParams.set('select', id);
    history.pushState({ grammarDetail: true }, '', url);
    readRoute();
  }

  function returnToIndex() {
    if (history.state?.grammarDetail) {
      history.back();
      return;
    }
    // A direct link or a lesson breadcrumb has no local index entry to pop.
    const url = new URL(location.href);
    for (const key of ['select', 'item', 'restore']) url.searchParams.delete(key);
    history.replaceState(history.state, '', url);
    readRoute();
  }

  function onHistoryChange() {
    readRoute();
    if (session) end();
    if (requestedId) {
      if (list) scroll = captureScroll();
      selectedId = requestedId;
    }
  }

  const viewGuard = createListViewGuard({
    capture: () => ({ category, mastery, query, selectedId }),
    restore: saved => { ({ category, mastery, query, selectedId } = saved); },
    clear() {
      clearFilters();
      selectedId = requestedId;
    },
    onAccountChange() {
      scroll = undefined;
      selectedOccId = null;
      end();
    },
  });
  $effect.pre(() => viewGuard.update(identityKey, $store.auth.checked));

  onMount(async () => {
    try { sessionStorage.setItem('dvl:app-entered', '1'); } catch { /* Storage may be disabled. */ }
    readRoute();
    selectedId = requestedId;
    await store.bootstrap();
    if (!$store.initialized) return;
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const back = navigation?.type === 'back_forward';
    const restore = back || new URLSearchParams(location.search).get('restore') === '1';
    const saved = restore ? loadListViewState('grammar', identityKey) : null;
    if (saved) {
      category = saved.filters?.category ?? 'all';
      mastery = saved.filters?.mastery ?? 'all';
      query = saved.filters?.query ?? '';
      selectedId = (!mobile.current && back && saved.selectedId) || selectedId || saved.selectedId || '';
      scroll = {
        list: saved.scrollY ?? 0, detail: Number(saved.filters?.detailScroll) || 0,
        categories: Number(saved.filters?.categoryScroll) || 0,
      };
    }
    if (selectedId && activeId !== selectedId && rules.some(item => item.id === selectedId)) clearFilters();
    // Resolve saved filters before the selection effect consumes the scroll offsets.
    ready = true;
  });

  function remember(id: string) {
    if (!$store.initialized || !viewGuard.isCurrent(identityKey)) return;
    const position = captureScroll();
    saveListViewState('grammar', {
      path: '/grammar', selectedId: id, scrollY: position.list,
      filters: { category, mastery, query, detailScroll: String(position.detail), categoryScroll: String(position.categories) },
    }, identityKey);
  }

  const errors = $derived($store.grammarState.dictationErrors.filter(error => error.ruleId === activeId));
  const corpus = $derived(buildDrillCorpus(rule?.occurrences ?? [], errors, $store.lessons));

  // Do not refetch missing lessons on unrelated store emissions.
  const attemptedLessonIds = new Set<string>();
  let attemptedRevision = -1;
  $effect(() => {
    if (!ready || !$store.auth.checked || $store.loading) return;
    if (attemptedRevision !== $store.contentRevision) {
      attemptedRevision = $store.contentRevision;
      attemptedLessonIds.clear();
    }
    const loaded = store.getSnapshot().lessons;
    for (const { lessonId: id } of errors) {
      if (!id || loaded[id] || attemptedLessonIds.has(id)) continue;
      attemptedLessonIds.add(id);
      void store.loadLesson(id);
    }
  });

  function sourceName(occ: Pick<GrammarOccurrence, 'lessonId' | 'segmentIndex'>) {
    return occ.lessonId + (occ.segmentIndex ? (isSelfHost ? ' · # ' : ' · SEG ') + String(occ.segmentIndex).padStart(2, '0') : '');
  }

  const drillItems = $derived.by(() => {
    const items: Drill[] = [];
    for (const occ of corpus) {
      const target = occ.clozeTarget?.trim();
      if (!target) continue;
      const sentence = occ.sentence ?? occ.sentenceDe;
      const index = clozeIndex(sentence, target, occ.highlightSpan, selectedProfile.wordSegmentation);
      items.push({
        before: index < 0 ? '' : sentence.slice(0, index),
        target: index < 0 ? sentence.trim() || target : sentence.slice(index, index + target.length),
        after: index < 0 ? '' : sentence.slice(index + target.length),
        hint: occ.clozeHint ?? occ.clozeHintZh,
        translation: occ.translation ?? occ.translationZh,
        source: sourceName(occ),
        mistake: occ.mistake,
      });
    }
    for (const drill of rule?.drills ?? []) {
      const answer = drill.answer ?? drill.answerDe;
      if (!answer.trim()) continue;
      items.push({
        before: drill.promptBefore,
        target: answer,
        after: drill.promptAfter,
        hint: drill.hint ?? drill.hintZh,
        translation: drill.translation ?? drill.translationZh,
      });
    }
    return items;
  });

  let activeSession = $state.raw<{
    owner: string; ruleId: string; title: string; lang: string; items: Drill[];
  } | null>(null);
  const drillOwner = $derived(JSON.stringify([$store.siteConfig.mode, $store.siteConfig.instanceId, identityKey]));
  const verified = $derived($store.auth.checked && !$store.loading);
  const canDrill = $derived(verified && $store.auth.authStatus !== 'unknown'
    && ($store.siteConfig.publicRead || $store.auth.canWrite));
  // Keep the cursor and input while checking, but expose no question until
  // the same account still has access to this rule.
  const session = $derived(canDrill && activeSession?.owner === drillOwner
    && allRules.some(item => item.id === activeSession?.ruleId) ? activeSession : null);
  $effect.pre(() => {
    if (verified && activeSession && (activeSession.owner !== drillOwner || !canDrill)) end();
  });
  let index = $state(0);
  let input = $state('');
  let blank = $state<HTMLInputElement | HTMLTextAreaElement>();
  let diff = $state.raw<ProofDiffResult | null>(null);
  const question = $derived(session?.items[index]);
  const sessionProfile = $derived(
    getLanguageProfile(session?.lang ?? selectedRuleLang, $store.siteConfig.profiles),
  );
  const sessionFontClass = $derived(fontClassForLang(session?.lang ?? selectedRuleLang));

  $effect(() => {
    if (!ready || activeSession) return;
    if (mobile.current && !mobileDetailOpen) {
      if (list && categories && scroll) {
        list.scrollTop = scroll.list;
        categories.scrollLeft = scroll.categories;
        scroll = undefined;
      }
      return;
    }
    if (!activeId || !detail) return;
    revealed = {};
    selectedOccId = null;
    detail.scrollTop = scroll?.detail ?? 0;
    if (mobileDetailOpen || !list) return;
    if (scroll) {
      list.scrollTop = scroll.list;
      scroll = undefined;
    } else {
      list.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    }
  });

  $effect(() => { if (!mobile.current) blank?.focus(); });

  // Some mobile browsers shrink only the visual viewport when the keyboard opens.
  let keyboardHeight = $state(0);
  $effect(() => {
    if (!mobile.current || !session || !window.visualViewport) return;
    const viewport = window.visualViewport;
    function resize() {
      keyboardHeight = Math.max(0, window.innerHeight - viewport.height);
      if (blank && document.activeElement === blank) centerBlank();
    }
    resize();
    viewport.addEventListener('resize', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      keyboardHeight = 0;
    };
  });

  function centerBlank() {
    if (mobile.current) requestAnimationFrame(() => blank?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  }

  function grow(node: HTMLTextAreaElement, _value: string) {
    function resize() {
      node.style.height = 'auto';
      node.style.height = node.scrollHeight + 1 + 'px';
    }
    resize();
    return { update: resize };
  }

  function retry() {
    input = '';
    diff = null;
    revealed = {};
    peekHeld = false;
  }

  function start() {
    if (!canDrill || !rule || !drillItems.length || !detail) return;
    scroll = captureScroll();
    activeSession = {
      owner: drillOwner, ruleId: rule.id, title: rule.title, lang: getTargetLang(rule), items: drillItems,
    };
    index = 0;
    retry();
  }

  function end() {
    activeSession = null;
    retry();
  }

  function submit() {
    if (!question) return end();
    if (!diff) {
      diff = computeProofDiff(question.target, input, {
        lang: sessionProfile.code,
        wordSegmentation: sessionProfile.wordSegmentation,
        caseSensitive: sessionProfile.caseSensitiveDictation,
      });
    } else {
      index++;
      retry();
    }
  }

  function keydown(event: KeyboardEvent) {
    if (event.isComposing || event.defaultPrevented || isProtectedUmlautCombo(event)) return;
    const { key } = event;
    if (key === 'Escape') {
      if (shortcuts) shortcuts = false;
      else if (session) end();
      else if (search && event.target === search) {
        query = '';
        search.blur();
      }
      return;
    }
    if (!shortcuts && session) {
      if (isAltHCombo(event)) {
        event.preventDefault();
        peekHeld = true;
        return;
      }
      if (key === 'Enter' && !event.altKey && !event.metaKey && !event.ctrlKey &&
        !(event.target instanceof HTMLButtonElement || event.target instanceof HTMLAnchorElement)) {
        event.preventDefault();
        if (!event.repeat) submit();
        return;
      }
    }
    if (!canFireSingleKey(event)) return;
    if (key === '?' && !event.repeat) shortcuts = !shortcuts;
    if (shortcuts) return;
    if (key.toLowerCase() === 'h') {
      if (session || (selectedOccId !== null && corpus.some(item => item.id === selectedOccId))) {
        peekHeld = true;
      }
    }
    if (session || mobileDetailOpen) return;
    if (key === '/') {
      event.preventDefault();
      search?.focus();
    } else if (rule && (key === 'ArrowUp' || key === 'ArrowDown')) {
      event.preventDefault();
      const item = filtered[filtered.indexOf(rule) + (key === 'ArrowDown' ? 1 : -1)];
      if (item) {
        selectedId = item.id;
        void tick().then(() => list?.querySelector<HTMLButtonElement>('[data-selected="true"]')?.focus({ preventScroll: true }));
      }
    }
  }

  function keyup(event: KeyboardEvent) {
    if (event.code === 'KeyH' || event.key.toLowerCase() === 'h' || event.key === 'Alt') peekHeld = false;
  }
</script>

<svelte:window onkeydown={keydown} onkeyup={keyup} onblur={() => peekHeld = false} onpopstate={onHistoryChange} />

{#snippet translation(id: string, text: string, canPeek = true)}
  {#if text}
    {#if mobile.current || isSelfHost}
      <div class="translation-heading flex items-center justify-between text-[11px] text-[var(--ink-secondary)]">
        {label('reading.translation', '中文译文')}
        <button class="font-mono-tab min-h-[44px] min-w-[44px]" aria-expanded={!!revealed[id]}
          onclick={event => { event.stopPropagation(); if (!session) selectedOccId = id; revealed[id] = !revealed[id]; }}>{isSelfHost ? (mobile.current ? '' : session ? 'Alt + H · ' : 'H · ') + t(revealed[id] ? 'reading.hideTranslation' : 'reading.showTranslation', uiLocale) : revealed[id] ? 'HIDE' : 'PEEK'}</button>
      </div>
    {/if}
    <M1Spoiler showHeader={!mobile.current && !isSelfHost} title={session ? '中文译文 · Alt + H' : '中文译文'} revealed={!!revealed[id]} peekActive={canPeek && peekHeld}
      onToggle={() => { if (!session) selectedOccId = id; revealed[id] = !revealed[id]; }}
      barWidths={Array.from({ length: Math.ceil(text.length / 20) }, (_, i) =>
        'clamp(0px, ' + text.length * 14 + 'px - ' + i * 100 + '%, 100%)')}>
      <p class="font-zh-editorial text-[14px] leading-[20px]">{text}</p>
    </M1Spoiler>
  {/if}
{/snippet}

{#snippet sourceLabel(source: string, mistake?: boolean)}
  <div class="flex items-center gap-2 max-md:min-w-0 md:gap-3 text-[11px]">
    <span class="font-mono-tab tracking-[0.05em] max-md:truncate">{source}</span>
    {#if mistake}
      <span class="font-zh-ui max-md:shrink-0 border border-[var(--ink-primary)] text-[var(--ink-primary)] px-1.5 py-0.5">{label('grammar.mistakes', '听写错题')}</span>
    {/if}
  </div>
{/snippet}

{#snippet languagePill(itemLang: string)}
  {#if availableLangs.length > 1 && !activeLang}
    <span class="font-mono-tab text-[10px] min-w-[2ch] text-[var(--ink-secondary)] shrink-0">{languageTag(itemLang)}</span>
  {/if}
{/snippet}

{#snippet masteryToggle(id: string)}
  <div class="tabs mastery text-[12px]" role="group" aria-label={label('grammar.mastery', '标记掌握状态')}
    title={$store.auth.canWrite ? undefined : label('auth.required', '只读 · 登录后可标记')}>
    {#each options as value}
      <button disabled={!$store.auth.canWrite} aria-pressed={getMastery(id) === value}
        onclick={() => setMastery(id, value)}>{labels[value]}</button>
    {/each}
  </div>
{/snippet}

{#snippet drillButton()}
  {#if drillItems.length}
    <button class="solid px-4 py-2 text-[13px] max-md:w-full max-md:min-h-[44px] max-md:mt-3" disabled={!ready} onclick={start}
      title={isSelfHost ? t('grammar.drills', uiLocale) : undefined}>
      {label('grammar.practice', '挖空重练')} <span class="font-mono-tab">({drillItems.length}{isSelfHost ? '' : ' 句'})</span>
    </button>
  {/if}
{/snippet}

<div lang={isSelfHost ? chromeLang : undefined} class:font-zh-ui={!isSelfHost || isCjkUi} class:selfhost={isSelfHost} class="grammar max-md:flex max-md:flex-col max-md:h-[100dvh] max-md:overflow-hidden" inert={shortcuts}>
  {#if !session && !mobileDetailOpen}
    <TopNav
      active="grammar"
      {uiLocale}
      {auth}
      sync={$store.sync}
      siteConfig={$store.siteConfig}
      {availableLangs}
      {activeLang}
      onSelectLang={(lang) => { languageChosen = true; store.setActiveLang(lang); }}
      onLogout={() => void store.logout()}
      onRetrySync={() => store.retrySync()}
    />
  {:else if !session}
    <header class="flex shrink-0 justify-between min-h-[calc(44px+env(safe-area-inset-top,0px))] pt-[env(safe-area-inset-top,0px)] border-b border-[var(--ink-primary)]">
      <button class:font-mono-tab={!isCjkUi} class="text-[13px] px-4 min-h-[44px]" onclick={returnToIndex} lang={chromeLang} class:font-zh-ui={isCjkUi}>← {chrome.nav.grammar}</button>
      <div class="flex">
        <SyncBadge {uiLocale} labels={chrome.sync} {auth} sync={$store.sync} compact onRetry={() => store.retrySync()} />
      </div>
    </header>
  {/if}
  {#if accessPrompt}
    <main><EmptyState {...accessPrompt} /></main>
  {:else if session}
    <main class="h-[100dvh] flex flex-col max-md:overflow-hidden md:h-screen" style:padding-bottom={keyboardHeight ? keyboardHeight + 'px' : undefined}>
      <div class="max-md:min-h-[calc(44px+env(safe-area-inset-top,0px))] max-md:pt-[env(safe-area-inset-top,0px)] md:h-[var(--topbar-h)] md:px-5 shrink-0 grid grid-cols-[1fr_auto_1fr] items-center bg-[var(--bg-paper)] border-b border-[var(--ink-primary)]">
        <button class="justify-self-start px-4 max-md:min-h-[44px] md:px-0 text-[14px] font-medium truncate max-w-full hover:underline underline-offset-4" onclick={end}>
          ← {label('common.back', '结束重练')}<span class="hidden md:inline"> · <span class="font-de">{session.title}</span></span>
        </button>
        <span class="font-mono-tab text-[12px] tracking-[0.06em] self-center">
          {formatPair(Math.min(index + 1, session.items.length), session.items.length).replace('/', ' / ')}
        </span>
        <div class="flex justify-self-end h-full items-center max-md:border-l max-md:border-[var(--ink-primary)]">
          <SyncBadge {uiLocale} labels={chrome.sync} {auth} sync={$store.sync} compact={true} onRetry={() => store.retrySync()} />
        </div>
      </div>
      <div class="h-[2px] shrink-0 bg-[var(--ink-primary)]" style:width={100 * Math.min(index + Number(mobile.current || !!diff), session.items.length) / session.items.length + '%'}></div>
      {#if question}
        {#key index}
          <div class="flex-1 min-h-0 overflow-y-auto flex flex-col px-4 md:px-6">
            <div class="w-full max-w-[680px] mx-auto my-auto max-md:shrink-0 max-md:flex max-md:flex-col pt-6 pb-[calc(24px+env(safe-area-inset-bottom,0px))] md:py-10">
              {@render sourceLabel(question.source ?? label('grammar.drills', '变式练习'), question.mistake)}
              <div class={`prompt ${sessionFontClass} text-[18px] md:text-[22px] leading-[2.15] mt-4`} lang={sessionProfile.code} dir={sessionProfile.direction} data-font={sessionProfile.fontFamily}>
                {question.before}{#if diff}
                  {#if isSelfHost}
                    {@render exerciseProof(diff, uiLocale, 'text-[18px] md:text-[22px]')}
                  {:else}
                    <ProofDiff {diff} fontSizeClass="text-[18px] md:text-[22px]" />
                  {/if}
                {:else if mobile.current || question.target.length > 36}<textarea
                    aria-label={label('grammar.drills', '填入语法结构')} lang={sessionProfile.code} dir={sessionProfile.direction} rows="1" spellcheck="false" autocapitalize="off" autocomplete="off"
                    bind:this={blank} bind:value={input} use:grow={input} onfocus={centerBlank}
                    class="blank w-full resize-none overflow-hidden max-md:min-h-[44px] max-md:text-[16px]"
                  ></textarea>{:else}<input
                    aria-label={label('grammar.drills', '填入语法结构')} lang={sessionProfile.code} dir={sessionProfile.direction} autocomplete="off" autocapitalize="off" spellcheck="false"
                    bind:this={blank} bind:value={input} class="blank"
                    style:width={Math.max(10, question.target.length + 3, input.length + 2) + 'ch'}
                  />{/if}{question.after}
              </div>
              {#if question.hint && isSelfHost}
                <details class="text-[14px] text-[var(--ink-secondary)] mt-3 max-md:order-last">
                  <summary class="cursor-pointer">{t('grammar.hint', uiLocale)}</summary>
                  <p>{question.hint}</p>
                </details>
              {:else if question.hint}
                <p class="font-zh-editorial text-[14px] text-[var(--ink-secondary)] mt-3 max-md:order-last">{question.hint}</p>
              {/if}
              <div class="mt-3 max-md:order-last md:mt-6">{@render translation('cloze', question.translation)}</div>
              <div class="drill-actions flex max-md:flex-col items-center justify-between gap-3 mt-3 md:gap-5 md:mt-7 md:pt-5 md:border-t border-[var(--ink-primary)] text-[13px]">
                {#if diff}
                  <span class="font-zh-ui" role="status">{diff.passed ? label('common.correct', '回答正确') : label('common.incorrect', '请检查标出的部分')}</span>
                  <div class="flex max-md:w-full max-md:flex-col items-center gap-1 md:gap-5">
                    <button class="hover:underline max-md:min-h-[44px]" onclick={retry}>{label('grammar.retry', '重练本题')}</button>
                    <button class="solid px-5 py-2.5 max-md:w-full max-md:min-h-[44px]" onclick={submit}>
                      {label('grammar.next', '下一题')} → <span class="font-mono-tab text-[11px] hidden md:inline">(Enter)</span>
                    </button>
                  </div>
                {:else}
                  {@const insert = (char: string) => insertCharAtCursor(blank ?? null, char, value => input = value)}
                  {#if isSelfHost}
                    {@render exerciseCharacters(sessionProfile, uiLocale, insert)}
                  {:else}
                    <CharInputBar lang={session?.lang ?? selectedRuleLang} profiles={$store.siteConfig.profiles} onInsert={insert} />
                  {/if}
                  <button class="solid px-5 py-2.5 max-md:w-full max-md:min-h-[44px] ml-auto" onclick={submit}>
                    {label('grammar.check', '提交校验')} <span class="font-mono-tab text-[11px] hidden md:inline">(Enter)</span>
                  </button>
                {/if}
              </div>
            </div>
          </div>
        {/key}
      {:else}
        <div class="m-auto text-center">
          <h1 class="font-zh-editorial text-[24px] font-medium">{label('common.done', '本组重练已完成')}</h1>
          <button class="solid mt-7 px-7 py-2.5 max-md:min-h-[44px]" onclick={end}>{label('grammar.rules', '返回语法库')}</button>
        </div>
      {/if}
    </main>
  {:else if ready && missingRule}
    <main class="overflow-y-auto max-md:pb-[calc(72px+env(safe-area-inset-bottom,0px))]">
      <EmptyState message={(isSelfHost ? t('empty.search', uiLocale) + ' · ' : '未找到语法条目：') + requestedId} actionLabel={label('grammar.rules', '显示全部语法')} actionHref="/grammar" />
    </main>
  {:else}
    {#if !mobileDetailOpen}
      <div class="toolbar shrink-0 grid grid-cols-[minmax(0,1fr)_auto] bg-[var(--bg-inset)] border-b border-[var(--ink-primary)] md:h-[44px] md:px-5 md:py-2 md:flex md:items-center md:gap-3 text-[12px] whitespace-nowrap">
        <div class="tabs categories" bind:this={categories} role="group" aria-label={label('grammar.category', '语法分类')}>
          {#each Object.entries(categoryLabels) as [value, label]}
            <button aria-pressed={category === value} onclick={() => category = value}>{categoryName(label)}</button>
          {/each}
        </div>
        {#if mobile.current}
          <select class="row-start-1 col-start-2 h-[44px] pl-3 pr-8 text-[16px] border-l border-[var(--ink-primary)]" aria-label={label('grammar.mastery', '掌握状态筛选')} bind:value={mastery}>
            <option value="all">{label('common.all', '全部状态')}</option>
            {#each options as value}
              <option {value}>{shortLabels[value]}</option>
            {/each}
          </select>
        {:else}
          <div class="tabs" role="group" aria-label={label('grammar.mastery', '掌握状态筛选')}>
            {#each Object.entries({ all: label('common.all', '全部'), ...labels }) as [value, title]}
              <button aria-pressed={mastery === value} onclick={() => mastery = value}>{title}</button>
            {/each}
          </div>
        {/if}
        <label for={searchId} class="row-start-1 flex items-center h-[44px] px-4 gap-2 min-w-0 md:ml-auto md:h-[27px] md:px-2 md:w-[24%]">
          <input id={searchId} bind:this={search} bind:value={query} class="min-w-0 flex-1 max-md:text-[16px]"
            aria-label={label('grammar.search', '搜索语法')} placeholder={mobile.current && isSelfHost ? t('common.search', uiLocale) : label('grammar.search', '搜索语法、结构或释义')} />
          <span class="font-mono-tab text-[11px] hidden md:inline" aria-hidden="true">/</span>
        </label>
      </div>
    {/if}

    <main class="min-h-0 flex-1 md:h-[calc(100vh-var(--topbar-h)-44px)] md:grid md:grid-cols-[38%_62%]">
      {#if !mobileDetailOpen}
        <section class="overflow-y-auto max-md:h-full max-md:pb-[calc(72px+env(safe-area-inset-bottom,0px))]" bind:this={list} aria-label={label('grammar.rules', '语法索引')}>
          {#each filtered as item (item.id)}
            {@const itemLang = getTargetLang(item)}
            {@const summary = ruleSummary(item)}
            <button class="rule list-row-selectable w-full text-left border-b border-[var(--rule-soft)] max-md:flex max-md:items-center max-md:gap-3 max-md:min-h-[56px]"
              data-selected={!mobile.current && item.id === activeId} aria-pressed={mobile.current ? undefined : item.id === activeId}
              onclick={() => selectRule(item.id)}>
              {#if mobile.current}
                <span class="min-w-0 flex-1">
                  <span class="flex items-baseline gap-2">
                    {@render languagePill(itemLang)}
                    <span class={`${fontClassForLang(itemLang)} text-[14.5px] font-medium`} lang={itemLang}>{item.title}</span>
                  </span>
                  <span class="block mt-1 text-[12px] text-[var(--ink-secondary)] truncate">{summary}</span>
                </span>
                <span class="shrink-0 text-right">
                  <span class="block font-mono-tab text-[12px]">×{item.occurrences.length}</span>
                  {#if getMastery(item.id) !== 'unmastered'}
                    <span class="block mt-1 text-[11px]">{shortLabels[getMastery(item.id)]}</span>
                  {:else}
                    <span class="sr-only">{labels.unmastered}</span>
                  {/if}
                </span>
              {:else}
                <span class="flex items-baseline justify-between gap-3">
                  <span class="flex items-baseline gap-2 min-w-0">
                    {@render languagePill(itemLang)}
                    <span class={`${fontClassForLang(itemLang)} text-[17px] font-medium truncate`} lang={itemLang} title={item.title}>{item.title}</span>
                  </span>
                  <span class="font-mono-tab text-[12px] shrink-0 whitespace-nowrap">×{item.occurrences.length}</span>
                </span>
                <span class="mt-1.5 flex items-baseline justify-between gap-3">
                  <span class="font-zh-ui text-[13px] text-[var(--ink-secondary)] truncate" title={summary}>{summary}</span>
                  <span class="font-zh-ui text-[11px] shrink-0">{labels[getMastery(item.id)]}</span>
                </span>
              {/if}
            </button>
          {:else}
            {#if !ready && !(isSelfHost && $store.initialized)}
              <EmptyState message={label('common.loading', '正在加载语法库…')} />
            {:else if !rules.length}
              <EmptyState message={label('empty.grammar', '语法库暂无条目')} actionLabel={label('archive.all', '浏览课程')} actionHref="/archive" />
            {:else}
              <EmptyState message={label('empty.search', '没有匹配的语法条目')} actionLabel={label('common.clear', '清除筛选')} onAction={clearFilters} />
            {/if}
          {/each}
        </section>
      {/if}

      {#if !mobile.current || mobileDetailOpen}
        <aside bind:this={detail}
          class:md:bg-[var(--bg-focus)]={Boolean(rule)} class:md:bg-[var(--bg-paper)]={!rule}
          class="max-md:h-full md:border-l border-[var(--ink-primary)] overflow-y-auto">
          {#if rule}
            <div class="px-4 pt-5 pb-[calc(24px+env(safe-area-inset-bottom,0px))] md:p-6">
              <div class="flex items-center justify-between gap-4 flex-wrap">
                <h1 class={`${selectedFontClass} text-[24px] font-medium max-md:min-w-0`} lang={selectedRuleLang} dir={selectedProfile.direction}>{rule.title}</h1>
                {#if !mobile.current}{@render masteryToggle(rule.id)}{/if}
              </div>
              <div class="my-5 px-4 py-3 bg-[var(--bg-inset)] md:bg-[var(--bg-paper)] flex gap-4 items-baseline">
                <span class="font-mono-tab text-[11px] shrink-0 tracking-[0.06em]">{isSelfHost ? t('grammar.formula', uiLocale) : selectedRuleLang === 'de' ? 'STRUKTUR' : 'PATTERN'}</span>
                <p class={`${selectedFontClass} text-[16px] leading-[1.7] max-md:min-w-0`} lang={selectedRuleLang} dir={selectedProfile.direction}>
                  {#each rule.formula.split('+') as part, i}
                    {#if i}<span class="font-mono-tab text-[14px] mx-1.5">+</span>{/if}{part.trim()}
                  {/each}
                </p>
              </div>
              <h2>{label('grammar.points', '用法要点')}</h2>
              <ul class="font-zh-editorial text-[14px] leading-[1.8] space-y-1.5">
                {#each rulePoints(rule) as point, i}
                  <li class="flex items-baseline gap-3">
                    <span class="font-mono-tab text-[11px] text-[var(--ink-secondary)] shrink-0 whitespace-nowrap">{String(i + 1).padStart(2, '0')}</span>
                    <span>{point}</span>
                  </li>
                {/each}
              </ul>
              {#if rulePitfalls(rule).length}
                <section class="mt-4">
                  <h2>{label('grammar.pitfalls', '易错对比')}</h2>
                  <ul class="font-zh-editorial text-[14px] leading-[1.8] space-y-1">
                    {#each rulePitfalls(rule) as point}
                      <li class="flex items-baseline gap-3"><span class="font-mono-tab text-[12px] shrink-0 whitespace-nowrap">—</span><span>{point}</span></li>
                    {/each}
                  </ul>
                </section>
              {/if}

              {#if mobile.current}
                {@render masteryToggle(rule.id)}
                {@render drillButton()}
              {/if}
              <section class="mt-6 border-t border-[var(--ink-primary)]">
                <div class="flex justify-between items-center py-3 gap-3">
                  <div class="flex items-baseline gap-3 min-w-0">
                    <h2 class="corpus-title">{label('grammar.examples', '来源原句')} <span class="font-mono-tab ml-1">({corpus.length})</span></h2>
                    {#if !mobile.current && corpus.length}
                      <span class="font-zh-ui text-[11px] text-[var(--ink-secondary)] truncate">{#if isSelfHost}H · {t('reading.peek', uiLocale)}{:else}点击选中原句 · 按住 <span class="font-mono-tab">H</span> 仅偷看该条{/if}</span>
                    {/if}
                  </div>
                  {#if !mobile.current}{@render drillButton()}{/if}
                </div>
                {#each corpus as occ (occ.id)}
                  {@const isSelected = selectedOccId === occ.id}
                  {@const occSentence = occ.sentence ?? occ.sentenceDe}
                  <!-- svelte-ignore a11y_click_events_have_key_events -->
                  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
                  <article class="corpus-item md:pt-4 pb-5 border-t border-[var(--rule-soft)]"
                    data-selected={isSelected ? 'true' : 'false'}
                    onclick={() => selectedOccId = occ.id}>
                    <div class="flex items-center justify-between gap-3 md:mb-2.5" class:flex-wrap={isSelfHost}>
                      {@render sourceLabel(sourceName(occ), occ.mistake)}
                      <a class="font-zh-ui text-[11px] hover:underline underline-offset-4 max-md:shrink-0 max-md:flex max-md:items-center max-md:min-h-[44px]" onclick={event => { event.stopPropagation(); remember(rule.id); }}
                        href={buildLessonUrl({ type: occ.lessonType, id: occ.lessonId, seg: occ.segmentIndex,
                          from: 'grammar', fromLabel: rule.title, fromId: rule.id })}>↗ {label('common.source', '查看原课')}</a>
                    </div>
                    <p class={`${selectedFontClass} text-[17px] leading-[1.65] md:mb-3`} lang={selectedRuleLang} dir={selectedProfile.direction}>
                      {#each segmentTextWithHighlight(occSentence, occ.highlightSpan) as chunk}{#if chunk.highlight}<strong class="text-[var(--ink-primary)] underline decoration-solid underline-offset-4">{chunk.text}</strong>{:else}{chunk.text}{/if}{/each}
                    </p>
                    {@render translation(occ.id, occ.translationZh, isSelected)}
                  </article>
                {:else}
                  <EmptyState message={label('empty.examples', '暂无关联原句')} actionLabel={label('archive.all', '浏览课程')} actionHref="/archive" />
                {/each}
              </section>
            </div>
          {:else if !ready && mobileDetailOpen}
            <EmptyState message={label('common.loading', '正在加载语法库…')} />
          {/if}
        </aside>
      {/if}
    </main>
  {/if}
</div>
<ShortcutModal {uiLocale} open={shortcuts} {auth} onClose={() => shortcuts = false} />

<style>
  .grammar { overflow-wrap: anywhere; }
  .grammar :global(:focus-visible) { outline: 1px solid var(--ink-primary); outline-offset: -2px; }
  .grammar :global(.m1-dot-bar) { flex-shrink: 0; }
  @media (width >= 768px) {
    .selfhost .categories { overflow-x: auto; min-width: 100px; scrollbar-width: none; }
    .selfhost .categories::-webkit-scrollbar { display: none; }
    .selfhost .toolbar label { min-width: 132px; }
  }
  .tabs { display: flex; }
  .tabs button { height: 27px; padding: 0 11px; }
  .tabs + .tabs { border-left: 1px solid var(--rule-soft); padding-left: 10px; }
  .toolbar button:hover { background: var(--bg-focus); }
  .tabs button[aria-pressed="true"], .solid {
    background: var(--ink-primary);
    color: var(--bg-paper);
    outline-color: var(--bg-paper);
  }
  .solid:disabled { color: var(--ink-primary); background: var(--bg-paper); cursor: not-allowed; }
  .mastery { border: 1px solid var(--ink-primary); }
  .mastery button + button { border-left: 1px solid var(--ink-primary); }
  .mastery button:enabled:hover:not([aria-pressed="true"]) { background: var(--bg-inset); }
  .toolbar label { background: var(--bg-paper); border: 1px solid var(--rule-soft); }
  .toolbar label:focus-within { background: var(--bg-focus); border-color: var(--ink-primary); }
  .toolbar input:focus, .rule[data-selected="true"]:focus-visible { outline: none; }
  .rule { padding: 15px 1.25rem 15px calc(1.25rem - 3px); }
  h2 { font-size: 12px; font-weight: 500; color: var(--ink-secondary); margin-bottom: 6px; }
  .corpus-title { color: var(--ink-primary); margin-bottom: 0; }
  .corpus-item {
    border-left: 3px solid transparent;
    padding-left: 13px;
    padding-right: 12px;
    margin-inline: -16px;
    cursor: pointer;
    transition: background-color var(--motion-mechanical) linear, border-color var(--motion-mechanical) linear;
  }
  .corpus-item:hover:not([data-selected="true"]) {
    border-left-color: var(--rule-soft);
  }
  .corpus-item[data-selected="true"] {
    border-left-color: var(--ink-primary);
    background: var(--bg-paper);
  }
  .prompt .blank {
    vertical-align: baseline;
    padding: 1px 5px;
    background: var(--bg-focus);
    border-bottom: 1px solid var(--ink-primary);
    max-width: 100%;
    line-height: 1.6;
    outline: none;
  }
  .prompt .blank:focus { outline: none; }
  .prompt textarea.blank { vertical-align: middle; }
  .prompt :global(.proof-diff-line) { display: inline; }
  .prompt :global(.proof-diff-line > .inline-block),
  .prompt :global(.proof-caret-word) {
    max-width: 100%;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .prompt :global(.proof-caret-slot) { max-width: calc(100% - 0.36em); }

  @media (width < 48rem) {
    .grammar [lang="de"] { hyphens: auto; overflow-wrap: break-word; }
    .toolbar label { border: 0; }
    .toolbar select { max-width: 38vw; min-width: 0; }
    .rule { overflow-wrap: anywhere; }
    .categories {
      grid-column: 1 / -1;
      overflow-x: auto;
      scrollbar-width: none;
      border-top: 1px solid var(--ink-primary);
    }
    .categories::-webkit-scrollbar { display: none; }
    .categories button { flex: 1 0 auto; }
    .tabs button { min-height: 44px; }
    .rule { padding: 7px 1rem; border-left: 0; }
    .corpus-item {
      margin-inline: -16px;
      padding: 4px 16px 18px 13px;
    }
    .corpus-item[data-selected="true"] {
      background: var(--bg-focus);
    }
    .mastery { margin-top: 1.25rem; }
    .mastery button { flex: 1; padding: 0; }
    .translation-heading button {
      transition: color var(--motion-fast) var(--ease-fast);
    }
    .translation-heading button:active,
    .translation-heading:has(+ :global(div .m1-spoiler-wrap:active)) button {
      color: var(--signal-red);
      transition-duration: 0ms;
    }
    .grammar :global(.m1-spoiler-wrap) { min-height: 44px; }
    .drill-actions :global([role="group"]) {
      width: 100%;
      gap: 0;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .drill-actions :global([role="group"] > span) { display: none; }
    .drill-actions :global([role="group"] button) {
      flex: 1 0 44px;
      height: 44px;
      font-size: 15px;
    }
    .drill-actions :global([role="group"] button + button) { border-left: 0; }
  }
</style>
