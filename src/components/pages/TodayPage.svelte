<script lang="ts">
  import { MediaQuery } from 'svelte/reactivity';
  import EmptyState from '../shared/EmptyState.svelte';
  import ShortcutModal from '../shared/ShortcutModal.svelte';
  import SyncBadge from '../shared/SyncBadge.svelte';
  import {
    buildLast14Days, formatMastheadDate, formatMonthDay, toLocalYmd,
  } from '../../lib/format';
  import { isCardDue } from '../../lib/fsrs';
  import { isUiLocale, setUiLocale, t, UI_LOCALES } from '../../lib/i18n';
  import { getLanguageProfile, getPublication, languageFilterName, languageTag, uiLocaleStore } from '../../lib/languages';
  import { buildLessonUrl } from '../../lib/navigation';
  import { getTargetLang } from '../../lib/schema-compat';
  import { canFireSingleKey } from '../../lib/shortcuts';
  import { getReadingAidMeta } from '../../lib/study-tools';
  import { getLabStore } from '../../lib/sync-store';
  import type { LessonSummary } from '../../lib/types';

  let { recentLimit = 4 }: { recentLimit?: number } = $props();

  const store = getLabStore();
  const mobile = new MediaQuery('(width < 768px)');
  const tracks = ['r', 'l', 'v'] as const;

  let snapshot = $state.raw(store.getSnapshot());
  const uiLocale = $derived($uiLocaleStore);
  let now = $state.raw(new Date());
  let shortcutsOpen = $state(false);
  let entering = $state(isColdStart());
  let exporting = $state(false);
  let exportNote = $state('');

  function isColdStart() {
    try {
      if (sessionStorage.getItem('dvl:app-entered')) return false;
      sessionStorage.setItem('dvl:app-entered', '1');
      return !document.referrer || new URL(document.referrer).origin !== window.location.origin;
    } catch {
      return false;
    }
  }

  $effect(() => {
    const unsubscribe = store.subscribe((next) => { snapshot = next; });
    void store.bootstrap();
    const timer = window.setInterval(() => { now = new Date(); }, 60_000);
    return () => {
      unsubscribe();
      window.clearInterval(timer);
    };
  });

  function interruptEntrance() {
    entering = false;
  }

  $effect(() => {
    if (mobile.current) shortcutsOpen = false;
  });

  function handleKey(event: KeyboardEvent) {
    interruptEntrance();
    if (mobile.current || event.repeat || event.isComposing) return;
    if (event.key === 'Escape') shortcutsOpen = false;
    if (event.key === '?' && canFireSingleKey(event)) {
      event.preventDefault();
      shortcutsOpen = !shortcutsOpen;
    }
  }

  async function exportBackup() {
    if (exporting) return;
    exporting = true;
    exportNote = '';
    try {
      const backup = await store.buildFullBackupExport();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
      link.download = `${backup.app === 'lingua-lab' ? 'lingua-lab' : 'deutsch-lab'}-backup-${backup.exportedAt.slice(0, 10)}.json`;
      document.body.appendChild(link);
      try {
        link.click();
        exportNote = isSelfHost ? t('shortcuts.exported', uiLocale, { date: backup.exportedAt.slice(0, 10) }) : '已导出';
      } finally {
        link.remove();
        URL.revokeObjectURL(link.href);
      }
    } catch {
      exportNote = isSelfHost ? t('shortcuts.exportFailed', uiLocale) : '导出失败，请重试';
    } finally {
      exporting = false;
    }
  }

  const siteConfig = $derived(snapshot.siteConfig);
  const issue = $derived(snapshot.contentIndex.currentIssue);
  const allLessons = $derived([...snapshot.contentIndex.lessons].sort((a, b) => b.date.localeCompare(a.date)));
  const availableLangs = $derived([...new Set(allLessons.map((lesson) => getTargetLang(lesson)))]);
  const activeLang = $derived(
    snapshot.activeLang && availableLangs.includes(snapshot.activeLang) ? snapshot.activeLang : null,
  );
  const {
    displayLang, displayDir, chromeLang, chrome, isSelfHost, isCjk, isRtl, isCjkUi,
    siteTitle, siteSubtitle, titleParts, cjkMasthead, rtlMasthead, uprightMasthead, pageTitle,
  } = $derived(getPublication(siteConfig, activeLang, uiLocale));
  const studyLocale = $derived(isSelfHost ? uiLocale : 'zh');
  const separator = $derived(isSelfHost ? ' · ' : '，');
  const segmentsLabel = $derived({
    zh: '段', en: 'Segments', ja: '区間', fr: 'Segments', es: 'Segmentos', de: 'Abschnitte',
  }[studyLocale]);
  const setupCopy = $derived({
    zh: '创建站长账号后，就能配置学习语言、模型和转写服务，导入首批精读与精听课程。',
    en: 'Choose your study languages, connect your AI and transcription services, and import your first lessons.',
    ja: '学習言語と AI・文字起こしサービスを設定して、最初の教材を取り込めます。',
    fr: 'Choisissez vos langues, configurez les services d’IA et de transcription, puis importez vos premiers cours.',
    es: 'Elige tus idiomas, configura los servicios de IA y transcripción e importa tus primeras lecciones.',
    de: 'Wähle deine Lernsprachen, richte KI und Transkription ein und importiere deine ersten Lektionen.',
  }[uiLocale]);
  const privateCopy = $derived({
    zh: '本站已设为私有阅读空间。登录后即可浏览课程、复习词汇并同步学习进度。',
    en: 'This site is private. Sign in to access lessons, review vocabulary and sync your progress.',
    ja: 'このサイトは非公開です。ログインすると、教材の閲覧や単語の復習、学習記録の同期ができます。',
    fr: 'Ce site est privé. Connectez-vous pour accéder aux cours, réviser le lexique et synchroniser vos progrès.',
    es: 'Este sitio es privado. Inicia sesión para acceder a las lecciones, repasar vocabulario y sincronizar tu progreso.',
    de: 'Diese Seite ist privat. Melde dich an, um Lektionen zu öffnen, Vokabeln zu üben und deinen Fortschritt zu synchronisieren.',
  }[uiLocale]);
  const showStudio = $derived(isSelfHost && snapshot.auth.role === 'owner');

  $effect(() => {
    document.title = pageTitle();
  });

  const navItems = $derived.by(() => {
    const base: Array<{ id: string; label: string; href: string }> = [
      { id: 'today', label: chrome.nav.today, href: '/' },
      { id: 'vocabulary', label: chrome.nav.vocabulary, href: '/vocabulary' },
      { id: 'grammar', label: chrome.nav.grammar, href: '/grammar' },
      { id: 'archive', label: chrome.nav.archive, href: '/archive' },
    ];
    if (showStudio) {
      base.push({ id: 'studio', label: chrome.nav.studio, href: '/studio' });
    }
    return base;
  });

  const lessons = $derived(
    activeLang ? allLessons.filter((lesson) => getTargetLang(lesson) === activeLang) : allLessons,
  );
  const progress = $derived(snapshot.progress.lessons);
  const trackNames = $derived({ r: chrome.dispatchType.reading, l: chrome.dispatchType.listening, v: chrome.nav.vocabulary });
  const trackInitials = $derived({ r: chrome.dispatchShort.reading, l: chrome.dispatchShort.listening, v: chrome.vocabTrack });
  const days = $derived(buildLast14Days(snapshot.progress.studyLog, now));
  const completed = $derived(tracks.filter((track) => days.at(-1)?.[track]).length);

  const needsSetup = $derived(isSelfHost && siteConfig.needsSetup);
  const privateLocked = $derived(isSelfHost && !siteConfig.publicRead && !snapshot.auth.canWrite && snapshot.auth.checked);
  const ownerEmptyLibrary = $derived(
    isSelfHost && snapshot.auth.role === 'owner' && snapshot.initialized && !needsSetup && allLessons.length === 0,
  );

  function lessonProfile(item: unknown) {
    return getLanguageProfile(getTargetLang(item), siteConfig.profiles);
  }

  function targetFontClass(item: unknown): string {
    const family = lessonProfile(item).fontFamily;
    if (family === 'serif-cjk') return 'font-target font-target-cjk';
    if (family === 'serif-rtl') return 'font-target font-target-rtl';
    return 'font-de';
  }

  function featured(type: LessonSummary['type'], id?: string) {
    return lessons.find((entry) => entry.type === type && entry.id === id)
      ?? lessons.find((entry) => entry.type === type);
  }

  const reading = $derived(featured('reading', issue?.readingId));
  const listening = $derived(featured('listening', issue?.listeningId));
  const unfinished = $derived(lessons.filter(({ id, type }) =>
    type === 'listening' && !progress[id]?.completed && (progress[id]?.lastSegmentIndex ?? 0) > 0
  ).sort((a, b) => Date.parse(progress[b.id].updatedAt) - Date.parse(progress[a.id].updatedAt))[0]);

  function cleanTitle(lesson: LessonSummary) {
    const raw = (lesson.title || lesson.leadText).trim();
    const withoutExample = lesson.isExample ? raw.replace(/^\[示例\]\s*/, '') : raw;
    return withoutExample.replace(/[.。]\s*$/, '');
  }

  function splitReadingLead(lesson: LessonSummary) {
    const headline = cleanTitle(lesson);
    const rawLead = (lesson.leadText || '').trim();
    const cleanedLead = lesson.isExample ? rawLead.replace(/^\[示例\]\s*/, '') : rawLead;
    if (!cleanedLead) return { headline, copy: '' };
    const headlineWithPeriod = headline + '.';
    if (cleanedLead.startsWith(headlineWithPeriod)) {
      return { headline, copy: cleanedLead.slice(headlineWithPeriod.length).trim() };
    }
    if (cleanedLead.startsWith(headline)) {
      return { headline, copy: cleanedLead.slice(headline.length).replace(/^[.。!?\s]+/, '').trim() };
    }
    return { headline, copy: cleanedLead };
  }

  function listeningLeadCopy(lesson: LessonSummary) {
    const loaded = snapshot.lessons[lesson.id];
    const seg = progress[lesson.id]?.lastSegmentIndex;
    if (loaded?.type === 'listening' && loaded.segments.length) {
      const target = seg ? loaded.segments.find((s) => s.index === seg) : loaded.segments[0];
      const text = (target?.text ?? target?.textDe)?.trim();
      if (text) return text;
    }
    const lead = lesson.leadText?.trim();
    const title = cleanTitle(lesson);
    return lead && lead !== title ? lead : '';
  }

  function formatDuration(sec?: number) {
    if (!sec || sec <= 0) return '';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function formatSourceAuthor(name: string) {
    const trimmed = name.trim();
    if (!trimmed) return '';
    // Convert ALL CAPS author strings (e.g. "EXAMPLE AUTHOR") to editorial title case, preserving short acronyms like "DW".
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

  function platformLabel(lesson: LessonSummary) {
    const platform = lesson.sourcePlatform;
    if (!isSelfHost) return platform;
    if (platform === 'Web') return t('studio.web', uiLocale);
    if (platform === 'Text') return t('studio.text', uiLocale);
    if (platform === 'Podcast') return t('studio.podcast', uiLocale);
    if (platform === 'Audio') return t('studio.audio', uiLocale);
    return platform;
  }

  function formatReadingByline(lesson: LessonSummary) {
    const author = formatSourceAuthor(lesson.sourceName);
    const lang = getTargetLang(lesson);
    const authorPart = author ? (lang === 'de' ? `Von ${author}` : lang === 'en' ? `By ${author}` : author) : '';
    const parts = [authorPart, platformLabel(lesson)].filter(Boolean);
    return parts.join(', ');
  }

  function formatListeningByline(lesson: LessonSummary) {
    const source = formatSourceAuthor(lesson.sourceName);
    const parts = [source, platformLabel(lesson)].filter(Boolean);
    return parts.join(', ');
  }

  function formatKeywordCount(n: number) {
    return {
      zh: `${n} 个重点词`, en: `${n} key terms`, ja: `重要単語 ${n}語`,
      fr: `${n} mots clés`, es: `${n} palabras clave`, de: `${n} Schlüsselwörter`,
    }[uiLocale];
  }

  function formatSegmentCount(n: number) {
    return {
      zh: `${n} 段`, en: `${n} segments`, ja: `${n}区間`,
      fr: `${n} segments`, es: `${n} segmentos`, de: `${n} Abschnitte`,
    }[uiLocale];
  }

  function formatReadingMeta(lesson: LessonSummary) {
    const parts: string[] = [];
    const read = progress[lesson.id]?.completed;
    if (isSelfHost) {
      if (lesson.wordCount != null) parts.push(t('reading.words', uiLocale, { count: lesson.wordCount }));
      if (lesson.keywordCount != null) parts.push(formatKeywordCount(lesson.keywordCount));
      parts.push(t(read ? 'reading.read' : 'reading.unread', uiLocale));
      return parts.join(separator);
    }
    if (lesson.wordCount != null) parts.push(`${lesson.wordCount} 词`);
    if (lesson.keywordCount != null) parts.push(`${lesson.keywordCount} 个关键词`);
    parts.push(read ? '已读' : '未读');
    return parts.join('，');
  }

  function formatListeningMeta(lesson: LessonSummary) {
    const parts: string[] = [];
    const duration = formatDuration(lesson.durationSec);
    if (duration) parts.push(duration);
    const entry = progress[lesson.id];
    const index = entry?.lastSegmentIndex;
    if (isSelfHost && index && !entry.completed && lesson.segmentCount) {
      parts.push(t('listening.segment', uiLocale, { index, total: lesson.segmentCount }));
    } else {
      if (lesson.segmentCount != null) parts.push(isSelfHost ? formatSegmentCount(lesson.segmentCount) : `共 ${lesson.segmentCount} 段`);
      if (entry?.completed) parts.push(t('archive.completed', studyLocale));
      else if (index) parts.push(isSelfHost ? `${t('archive.inProgress', uiLocale)} · ${index}` : `听到第 ${index} 段`);
      else parts.push(t('archive.notStarted', studyLocale));
    }
    return parts.join(separator);
  }

  function formatDispatchMeta(entry: LessonSummary) {
    const done = progress[entry.id]?.completed;
    const seg = entry.type === 'listening' ? progress[entry.id]?.lastSegmentIndex ?? 0 : 0;
    const typeLabel = chrome.dispatchType[entry.type];
    let stateLabel = t(done ? 'archive.completed' : 'archive.notStarted', studyLocale);
    if (!done && seg > 0) {
      const position = entry.segmentCount ? `${seg}/${entry.segmentCount}` : String(seg);
      stateLabel = isSelfHost ? `${segmentsLabel} · ${position}` : `第 ${position} 段`;
    }
    const langTag = availableLangs.length > 1 ? `${languageTag(getTargetLang(entry))} · ` : '';
    return langTag + [formatMonthDay(entry.date, isSelfHost ? uiLocale : undefined), typeLabel, stateLabel].join(separator);
  }

  function listeningHref(lesson: LessonSummary) {
    const seg = progress[lesson.id]?.lastSegmentIndex;
    if (seg && seg > 0 && !progress[lesson.id]?.completed) {
      return buildLessonUrl({ type: 'listening', id: lesson.id, seg });
    }
    return buildLessonUrl(lesson);
  }

  const allVocabulary = $derived(Object.values(snapshot.vocab.items));
  const vocabulary = $derived(
    activeLang ? allVocabulary.filter((item) => getTargetLang(item) === activeLang) : allVocabulary,
  );
  const due = $derived(vocabulary.filter((item) => isCardDue(item.fsrs, now))
    .sort((a, b) => Date.parse(a.fsrs.due) - Date.parse(b.fsrs.due)));
  const newCount = $derived(due.filter((item) => item.fsrs.state === 'new').length);
  const reviewDueCount = $derived(Math.max(0, due.length - newCount));
  const preview = $derived.by(() => {
    if (due.length >= 3) return due.slice(0, 3);
    const recent = vocabulary.filter((entry) => !due.includes(entry))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return [...due, ...recent.slice(0, 3 - due.length)];
  });

  const grammar = $derived.by(() => {
    const dates = new Map(allLessons.map((lesson) => [lesson.id, lesson.date]));
    const rules = activeLang
      ? snapshot.grammarRules.rules.filter((rule) => getTargetLang(rule) === activeLang)
      : snapshot.grammarRules.rules;
    return rules.map((rule) => {
      const latest = rule.occurrences.reduce((last, occurrence) => {
        const date = dates.get(occurrence.lessonId) ?? '';
        return date > last ? date : last;
      }, '');
      return { rule, latest, count: rule.occurrences.length };
    }).sort((a, b) => b.latest.localeCompare(a.latest) || b.count - a.count).slice(0, 3);
  });

  const issueLabel = $derived(chrome.formatIssue(issue?.number));
  const mastheadDate = $derived(formatMastheadDate(issue?.date ?? lessons[0]?.date ?? toLocalYmd(now), isSelfHost ? uiLocale : displayLang));
</script>

<svelte:window
  onkeydown={handleKey}
  onpointerdown={interruptEntrance}
  onwheel={interruptEntrance}
  onfocus={() => { now = new Date(); }}
/>

<div class="today zeitung" lang={isSelfHost ? chromeLang : undefined} class:selfhost={isSelfHost} inert={shortcutsOpen}>
  <div class="sheet" class:editorial-cold-start={entering} onanimationend={interruptEntrance}>
    <!-- Broadsheet Newspaper Masthead -->
    <header class="masthead-wrap">
      <div class="plate">
        <div class="ear ear-left" class:font-target-cjk={isCjk} class:font-target-rtl={isRtl}
          lang={displayLang} dir={isRtl ? 'rtl' : undefined}>
          <b>{issueLabel}</b>
          <span>{siteSubtitle}</span>
        </div>

        <h1 class="nameplate publication-title font-de" class:font-target-cjk={cjkMasthead}
          class:font-target-rtl={rtlMasthead} lang={isSelfHost ? displayLang : 'en'} dir={displayDir}>
          <a href="/" aria-label={siteTitle}>
            {#if !isSelfHost}
              Deutsch <i>Lab</i>
            {:else if uprightMasthead || !titleParts.italic}
              {siteTitle}
            {:else}
              {titleParts.prefix} <i>{titleParts.italic}</i>
            {/if}
          </a>
        </h1>

        <div class="ear ear-right">
          <b lang={isSelfHost ? chromeLang : undefined} class:font-ui-serif={isCjkUi}>{isSelfHost ? chrome.nav.today : '今日'} {completed}/3</b>
          <span>{t('vocab.due', studyLocale, { count: due.length })}</span>
        </div>
      </div>

      <div class="folio">
        <span class="folio-date font-de" class:font-ui-serif={isCjkUi}
          title={isSelfHost && issue?.date ? t('today.issueDate', uiLocale) : undefined}
          lang={isSelfHost ? chromeLang : displayLang}>{mastheadDate}</span>

        <nav
          aria-label={isSelfHost ? t('nav.primary', uiLocale) : 'Primary Navigation'}
          lang={chromeLang}
          class="folio-nav"
          class:font-ui-serif={isCjkUi}
          class:font-de={!isCjkUi}
        >
          {#each navItems as item (item.id)}
            <a href={item.href} aria-current={item.id === 'today' ? 'page' : undefined}>{item.label}</a>
          {/each}
        </nav>

        <div class="folio-sync">
          {#if isSelfHost}
            <select
              lang={chromeLang}
              title={t('common.uiLanguage', uiLocale)}
              aria-label={t('common.uiLanguage', uiLocale)}
              value={uiLocale}
              onchange={(e) => {
                const locale = e.currentTarget.value;
                if (isUiLocale(locale)) setUiLocale(locale);
              }}
              class:font-zh-ui={isCjkUi}
              class:font-mono-tab={!isCjkUi}
              class="select-compact h-[34px] md:h-[26px] pl-2 pr-6 text-[11px] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-inset)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
            >
              {#each UI_LOCALES as locale (locale.code)}
                <option value={locale.code} lang={locale.htmlLang} title={locale.nativeName}>{locale.shortLabel}</option>
              {/each}
            </select>
            {#if snapshot.auth.canWrite}
              <button
                type="button"
                class="folio-util font-mono-tab hidden md:inline-flex"
                class:font-zh-ui={isCjkUi}
                title={t('auth.logout', uiLocale)}
                aria-label={t('auth.logout', uiLocale)}
                onclick={() => void store.logout()}
              >
                {t('auth.logoutShort', uiLocale)}
              </button>
            {/if}
          {/if}
          <SyncBadge
            {uiLocale}
            labels={chrome.sync}
            auth={snapshot.auth}
            sync={snapshot.sync}
            compact={true}
            onRetry={() => store.retrySync()}
          />
        </div>
      </div>

      <div class="double" aria-hidden="true"></div>

      {#if needsSetup && lessons.length > 0 && !privateLocked}
        <aside class="setup-strip">
          <strong lang={chromeLang} class="font-mono-tab" class:font-zh-ui={isCjkUi}>{chrome.sections.setupKicker}</strong>
          <span class="font-zh-ui">{t('sync.setupTitle', uiLocale)}</span>
          <a class="owner-cta font-zh-ui" href="/login?mode=setup">{t('auth.setup', uiLocale)} →</a>
        </aside>
      {/if}

      {#if availableLangs.length > 1 && !privateLocked}
        <div class="edition-bar font-mono-tab" lang={chromeLang} class:font-zh-ui={isCjkUi} role="group" aria-label={isSelfHost ? t('common.languageFilter', uiLocale) : '语言版本'}>
          <span class="edition-label">{chrome.sections.edition}</span>
          <div class="edition-tabs">
            <button type="button" aria-pressed={!activeLang} onclick={() => store.setActiveLang(null)}>{chrome.sections.all}</button>
            {#each availableLangs as code (code)}
              {@const name = languageFilterName(code, uiLocale, siteConfig.profiles)}
              <button
                type="button"
                aria-pressed={activeLang === code}
                aria-label={name}
                title={name}
                onclick={() => store.setActiveLang(activeLang === code ? null : code)}
              >
                {languageTag(code)}
              </button>
            {/each}
          </div>
        </div>
      {/if}
    </header>

    {#if !snapshot.initialized && !lessons.length && !needsSetup && !privateLocked}
      <main aria-busy="true">
        <span role="status" class="sr-only">{isSelfHost ? t('common.loading', uiLocale) : 'LOADING…'}</span>
        <div class="leads" aria-hidden="true">
          {#each [0, 1] as _}
            <div class="lead-col loading-lead"><i></i><i></i><i></i><i></i></div>
          {/each}
        </div>
      </main>
    {:else if needsSetup && (!lessons.length || privateLocked)}
      <main>
        <section class="notice-card" aria-label={chrome.sync.setup}>
          <p class="notice-kicker font-mono-tab" class:font-zh-ui={isCjkUi} lang={chromeLang}>{chrome.sections.setupKicker}</p>
          <h2 class="font-zh-editorial">{t('sync.setupTitle', uiLocale)}</h2>
          <p class="font-zh-ui notice-copy">
            {setupCopy}
          </p>
          <a class="notice-cta font-zh-ui" href="/login?mode=setup">
            {t('auth.setup', uiLocale)} →
          </a>
        </section>
      </main>
    {:else if privateLocked}
      <main>
        <section class="notice-card" aria-label={chrome.sync.signIn}>
          <p class="notice-kicker font-mono-tab" class:font-zh-ui={isCjkUi} lang={chromeLang}>{chrome.sync.signIn}</p>
          <h2 class="font-zh-editorial">{t('sync.signInTitle', uiLocale)}</h2>
          <p class="font-zh-ui notice-copy">
            {privateCopy}
          </p>
          <a class="notice-cta font-zh-ui" href={snapshot.auth.loginUrl}>
            {t('auth.login', uiLocale)} →
          </a>
        </section>
      </main>
    {:else if isSelfHost && !lessons.length}
      <main>
        {#if ownerEmptyLibrary}
          <section class="owner-banner" aria-label={chrome.nav.studio}>
            <div class="owner-banner-text">
              <span class="font-mono-tab owner-kicker" lang={chromeLang} class:font-zh-ui={isCjkUi}>{chrome.nav.studio}</span>
              <span class="font-zh-ui">
                {t('empty.lessons', uiLocale)} · {t('studio.import', uiLocale)} / {t('studio.seed', uiLocale)}
              </span>
            </div>
            <a class="owner-cta font-zh-ui" href="/studio">
              {chrome.nav.studio} →
            </a>
          </section>
        {:else}
          <EmptyState message={t('empty.lessons', uiLocale)} />
        {/if}
      </main>
    {:else}
      <main>
        <!-- Twin Broadsheet Front-Page Leads (subgrid keeps kicker, headline, byline, copy & jump aligned) -->
        <section class="leads" aria-label={t('today.featured', studyLocale)}>
          <article class="lead-col">
            <p class="kicker" class:font-ui-serif={isCjkUi} lang={chromeLang}>{isSelfHost ? chrome.sections.reading : 'Reading'}</p>
            {#if reading}
              {@const split = splitReadingLead(reading)}
              {@const rLang = getTargetLang(reading)}
              {@const rProf = lessonProfile(reading)}
              {@const rFont = targetFontClass(reading)}
              <h2 class={rFont} lang={rLang} dir={rProf.direction}>
                <a href={buildLessonUrl(reading)}>{split.headline}</a>
              </h2>
              <p class="by" class:font-target-cjk={rProf.fontFamily === 'serif-cjk'}
                class:not-italic={rProf.fontFamily === 'serif-cjk' || isCjkUi} lang={rLang}>{formatReadingByline(reading)}</p>
              {#if split.copy}
                <p class={`copy ${rFont}`} class:no-dropcap={rProf.fontFamily === 'serif-cjk'} lang={rLang} dir={rProf.direction}>{split.copy}</p>
              {:else}
                <p class="copy empty-copy" aria-hidden="true"></p>
              {/if}
              <p class="jump">
                <span>{formatReadingMeta(reading)}</span>
                <a href={buildLessonUrl(reading)}>{t('today.startReading', studyLocale)} →</a>
              </p>
            {:else}
              <div class="lead-empty">
                <EmptyState
                  message={isSelfHost ? t('empty.reading', uiLocale) : '暂无精读课程'}
                  actionLabel={(showStudio ? chrome.nav.studio : chrome.nav.archive) + ' →'}
                  actionHref={showStudio ? '/studio' : '/archive'}
                />
              </div>
            {/if}
          </article>

          <article class="lead-col">
            <p class="kicker" class:font-ui-serif={isCjkUi} lang={chromeLang}>{isSelfHost ? chrome.sections.listening : 'Listening'}</p>
            {#if listening}
              {@const showExercise = isSelfHost && listening.isExample}
              {@const copy = showExercise ? '' : listeningLeadCopy(listening)}
              {@const lLang = getTargetLang(listening)}
              {@const lProf = lessonProfile(listening)}
              {@const lFont = targetFontClass(listening)}
              <h2 class={lFont} lang={lLang} dir={lProf.direction}>
                <a href={listeningHref(listening)}>{cleanTitle(listening)}</a>
              </h2>
              <p class="by" class:font-target-cjk={lProf.fontFamily === 'serif-cjk'}
                class:not-italic={lProf.fontFamily === 'serif-cjk' || isCjkUi} lang={lLang}>{formatListeningByline(listening)}</p>
              {#if showExercise}
                <p class="copy no-dropcap" class:font-ui-serif={isCjkUi} lang={chromeLang}>
                  {t('today.tryDictation', uiLocale)}
                  <a class="underline underline-offset-4" href={listeningHref(listening) + '&mode=dictate'}>{t('listening.dictation', uiLocale)} →</a>
                </p>
              {:else if copy}
                <p class={`copy ${lFont}`} class:no-dropcap={lProf.fontFamily === 'serif-cjk'} lang={lLang} dir={lProf.direction}>{copy}</p>
              {:else}
                <p class="copy empty-copy" aria-hidden="true"></p>
              {/if}
              <p class="jump">
                <span>
                  {formatListeningMeta(listening)}
                  {#if unfinished && unfinished.id !== listening.id}
                    · <a class="resume-link" href={buildLessonUrl({ type: 'listening', id: unfinished.id, seg: progress[unfinished.id].lastSegmentIndex! })}>
                      {t('today.resume', studyLocale)} {unfinished.id}
                    </a>
                  {/if}
                </span>
                <a href={listeningHref(listening)}>{t('today.startListening', studyLocale)} →</a>
              </p>
            {:else}
              <div class="lead-empty">
                <EmptyState
                  message={isSelfHost ? t('empty.listening', uiLocale) : '暂无精听课程'}
                  actionLabel={(showStudio ? chrome.nav.studio : chrome.nav.archive) + ' →'}
                  actionHref={showStudio ? '/studio' : '/archive'}
                />
              </div>
            {/if}
          </article>
        </section>

        <!-- Three-Column Lower Broadsheet -->
        <section class="lower" aria-label={t('today.reviewAndArchive', studyLocale)}>
          <!-- Column 1: Vocabulary Review -->
          <div class="lower-col">
            <h3 class:font-ui-serif={isCjkUi} lang={chromeLang}>{isSelfHost ? chrome.sections.vocabulary : 'Vocabulary Review'}</h3>
            {#if due.length}
              <p class="sub">{t('today.reviewCounts', studyLocale, { due: reviewDueCount, new: newCount })}</p>
              <ul class="dict">
                {#each preview as entry (entry.id)}
                  {@const vLang = getTargetLang(entry)}
                  {@const vProf = lessonProfile(entry)}
                  <li>
                    <b class={targetFontClass(entry)} lang={vLang} dir={vProf.direction}>{entry.lemma}</b>
                    {#if entry.reading && (!isSelfHost || getReadingAidMeta(vProf, uiLocale))}<span class="muted text-[13px] ml-1">{entry.reading}</span>{/if}　<span>{entry.meaning ?? entry.meaningZh}</span>
                  </li>
                {/each}
              </ul>
              <a class="start" href="/vocabulary?review=1">
                <span>{t('today.startReview', studyLocale)}</span>
                <span>{due.length} →</span>
              </a>
            {:else if !vocabulary.length && isSelfHost}
              <EmptyState message={t('empty.vocab', uiLocale)} actionLabel={t('archive.all', uiLocale)} actionHref="/archive" />
            {:else}
              <EmptyState message={isSelfHost ? t('vocab.reviewComplete', uiLocale) : '今日词条已全部复习'} actionLabel={isSelfHost ? chrome.nav.vocabulary + ' →' : '前往词库 →'} actionHref="/vocabulary" />
            {/if}
          </div>

          <!-- Column 2: Study Log + Grammar Focus -->
          <div class="lower-col">
            <h3 class:font-ui-serif={isCjkUi} lang={chromeLang}>{isSelfHost ? chrome.sections.studyLog : 'Study Log'}</h3>
            {#if !isSelfHost}<p class="sub">近 14 天</p>{/if}
            <div class="log font-mono-tab" role="img" aria-label={isSelfHost ? chrome.sections.studyLog : '近 14 天学习记录'}>
              {#each tracks as track}
                <span lang={chromeLang} title={trackNames[track]}>{trackInitials[track]}</span>
                {#each days as day (day.date)}
                  {@const status = day[track] ? t('archive.completed', studyLocale) : isSelfHost ? t('archive.notStarted', uiLocale) : '未完成'}
                  <i
                    class="study-dot"
                    class:on={day[track]}
                    title={day.date + ' · ' + (isSelfHost ? trackNames[track] : track.toUpperCase()) + ' · ' + status}
                  ></i>
                {/each}
              {/each}
            </div>

            <div class="grammar">
              <h3 class:font-ui-serif={isCjkUi} lang={chromeLang}>{isSelfHost ? chrome.sections.grammar : 'Grammar Focus'}</h3>
              {#each grammar as { rule, count } (rule.id)}
                {@const id = encodeURIComponent(rule.id)}
                <a class="lead-row" href={mobile.current ? `/grammar?item=${id}&select=${id}` : `/grammar?select=${id}`}>
                  <span class={`lead-title ${targetFontClass(rule)}`} lang={getTargetLang(rule)}>{rule.title}</span>
                  <s aria-hidden="true"></s>
                  <span class="lead-count font-mono-tab">×{count}</span>
                </a>
              {:else}
                <EmptyState message={isSelfHost ? t('empty.grammar', uiLocale) : '暂无语法条目'} actionLabel={chrome.nav.grammar + ' →'} actionHref="/grammar" />
              {/each}
            </div>
          </div>

          <!-- Column 3: Recent Dispatches -->
          <div class="lower-col news">
            <h3 class:font-ui-serif={isCjkUi} lang={chromeLang}>{isSelfHost ? chrome.sections.recent : 'Recent Dispatches'}</h3>
            {#if !isSelfHost}<p class="sub">最近内容</p>{/if}
            {#if lessons.length}
              <ul>
                {#each lessons.slice(0, recentLimit) as entry (entry.id)}
                  {@const eLang = getTargetLang(entry)}
                  {@const eProf = lessonProfile(entry)}
                  <li>
                    <a href={buildLessonUrl(entry)} class="dispatch-link">
                      <p>{formatDispatchMeta(entry)}</p>
                      <span class={targetFontClass(entry)} lang={eLang} dir={eProf.direction}>{cleanTitle(entry)}</span>
                    </a>
                  </li>
                {/each}
              </ul>
              <p class="all"><a href="/archive" lang={chromeLang} class:font-ui-serif={isCjkUi}>{isSelfHost ? chrome.nav.archive : 'Full Archive'} →</a></p>
            {:else}
              <EmptyState message={isSelfHost ? t('empty.archive', uiLocale) : '暂无历史课程'} actionLabel={chrome.nav.archive + ' →'} actionHref="/archive" />
            {/if}
          </div>
        </section>

        <!-- Mobile-only JSON backup export & self-hosted sign-out row -->
        <footer class="mobile-export font-mono-tab muted flex items-center justify-between md:hidden">
          <button type="button" class="min-h-[44px]" disabled={exporting} onclick={exportBackup}>
            {#if isSelfHost}
              {t(exporting ? 'shortcuts.exporting' : 'shortcuts.export', uiLocale)}
            {:else}
              {exporting ? 'Exporting…' : 'Export Backup JSON'}
            {/if}
          </button>
          <div class="flex items-center gap-3">
            <span role="status">{exportNote}</span>
            {#if isSelfHost && snapshot.auth.canWrite}
              <button type="button" class="min-h-[44px] text-[var(--ink-primary)]" onclick={() => void store.logout()}>
                {t('auth.logout', uiLocale)}
              </button>
            {/if}
          </div>
        </footer>
      </main>
    {/if}
  </div>

  <!-- Mobile Bottom Tab Bar (consistent with Vocabulary / Grammar / Archive on < 768px) -->
  <nav
    aria-label={isSelfHost ? t('nav.mobile', uiLocale) : 'Mobile Navigation'}
    lang={chromeLang}
    class:font-ui-serif={isCjkUi}
    class:font-de={!isCjkUi}
    class="mobile-tabbar fixed bottom-0 left-0 right-0 z-40 md:hidden"
  >
    <div class="h-[4px] w-full bg-[var(--bg-paper)]" aria-hidden="true"></div>
    <div class={`grid ${showStudio ? 'grid-cols-5' : 'grid-cols-4'} border-t border-[var(--ink-primary)] bg-[var(--bg-paper)]`}>
      {#each navItems as item (item.id)}
        {@const isActive = item.id === 'today'}
        <a
          href={item.href}
          aria-current={isActive ? 'page' : undefined}
          class:font-mono-tab={!isSelfHost}
          class="text-[12px] flex items-center justify-center min-h-[calc(var(--mobile-tabbar-h)+var(--safe-bottom))] pb-[env(safe-area-inset-bottom,0px)] text-center [overflow-wrap:anywhere]"
          class:bg-[var(--ink-primary)]={isActive}
          class:text-[var(--bg-paper)]={isActive}
          class:text-[var(--ink-primary)]={!isActive}
        >
          {item.id === 'vocabulary' ? chrome.nav.vocabShort : item.label}
        </a>
      {/each}
    </div>
  </nav>
</div>

<ShortcutModal {uiLocale} open={shortcutsOpen} auth={snapshot.auth} onClose={() => { shortcutsOpen = false; }} />

<style>
  .zeitung {
    --serif: var(--font-serif-de), var(--font-serif-zh), serif;
    font-family: var(--serif);
    font-size: 15px;
    line-height: 1.5;
    color: var(--ink-primary);
    background: var(--bg-paper);
    min-height: 100vh;
  }

  .zeitung:lang(ja) {
    --serif: var(--font-serif-de), var(--font-serif-cjk), serif;
  }

  .zeitung :global(:focus-visible) {
    outline: 2px solid var(--ink-primary);
    outline-offset: 3px;
  }

  .font-mono-tab.font-zh-ui {
    font-family: var(--font-sans-zh);
  }

  .sheet {
    max-width: 1360px;
    margin: 0 auto;
    padding: 22px clamp(20px, 3vw, 44px) 56px;
  }

  .zeitung a:hover {
    text-decoration: underline;
    text-underline-offset: 4px;
    text-decoration-thickness: 1px;
  }

  .muted { color: var(--ink-secondary); }

  /* ==================== Masthead Plate + Ears + Folio ==================== */
  .plate {
    display: grid;
    grid-template-columns: clamp(160px, 15.5vw, 210px) 1fr clamp(160px, 15.5vw, 210px);
    align-items: center;
    gap: 16px;
    padding-bottom: 16px;
  }

  .nameplate {
    text-align: center;
    font-size: clamp(44px, 6.2vw, 88px);
    line-height: 1.15;
    font-weight: 700;
    letter-spacing: -0.035em;
    padding-bottom: 0;
    padding-block: 4px;
    min-width: 0;
    overflow-wrap: break-word;
    text-wrap: balance;
  }

  @media (768px <= width < 980px) {
    .selfhost .folio-nav { gap: 12px; }
    .selfhost .folio-sync { gap: 4px; }
    .selfhost .folio-date { min-width: 0; }
    .selfhost .folio { font-size: 13px; }
  }

  @media (width >= 768px) {
    .selfhost .folio { grid-template-columns: minmax(0, 1fr) auto minmax(max-content, 1fr); }
    .selfhost .folio-date { max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
    .selfhost .jump { flex-wrap: wrap; }
    .nameplate.font-target-cjk,
    .nameplate.font-target-rtl {
      font-size: clamp(40px, 5vw, 72px);
    }
  }

  .nameplate a:hover { text-decoration: none; }
  .nameplate i { font-weight: 400; font-style: italic; }

  .ear {
    padding: 9px 0 10px;
    text-align: center;
    font-size: 14px;
    line-height: 1.45;
  }

  .ear.font-target-cjk { word-break: auto-phrase; }

  .ear b {
    display: block;
    font-size: 17px;
    font-weight: 600;
  }

  .folio {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    border-top: 1px solid var(--ink-primary);
    border-bottom: 1px solid var(--ink-primary);
    min-height: 38px;
    font-size: 15px;
  }

  .folio-nav {
    display: flex;
    gap: 30px;
    justify-self: center;
    padding-block: 7px;
  }

  .folio-nav a {
    color: var(--ink-secondary);
    transition: color var(--motion-mechanical) linear;
  }

  .folio-nav a:hover {
    color: var(--ink-primary);
  }

  .folio-nav [aria-current="page"] {
    color: var(--ink-primary);
    font-weight: 700;
    text-decoration: underline;
    text-decoration-thickness: 2px;
    text-underline-offset: 5px;
  }

  .folio-date {
    justify-self: start;
    white-space: nowrap;
  }

  .folio-sync {
    justify-self: end;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 100%;
  }

  .folio-sync :global(> :last-child) {
    padding-right: 0;
  }

  .folio-util {
    font-size: 10.5px;
    letter-spacing: 0.04em;
    height: 24px;
    padding: 0 7px;
    border: 1px solid var(--rule-soft);
    color: var(--ink-secondary);
    display: inline-flex;
    align-items: center;
    gap: 2px;
    transition: color var(--motion-mechanical) linear, border-color var(--motion-mechanical) linear, background-color var(--motion-mechanical) linear;
  }

  .folio-util:hover {
    color: var(--ink-primary);
    border-color: var(--ink-primary);
    background: var(--bg-inset);
  }

  .double {
    border-bottom: 4px solid var(--ink-primary);
    height: 3px;
  }

  /* ==================== Edition Language Switcher & Self-Hosted Notices ==================== */
  .edition-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 7px 0;
    border-bottom: 1px solid var(--rule-soft);
    font-size: 11px;
    letter-spacing: 0.06em;
  }

  @media (width < 480px) {
    .edition-label { display: none; }
    .edition-tabs { width: 100%; justify-content: space-between; }
    .edition-tabs button { flex: 1 0 auto; }
    .edition-bar { padding-block: 3px; }
  }

  .edition-label {
    color: var(--ink-secondary);
  }

  .edition-tabs {
    display: inline-flex;
    flex-wrap: wrap;
  }

  .edition-tabs button {
    min-width: 36px;
    min-height: 36px;
    padding-inline: 8px;
    color: var(--ink-secondary);
  }

  .edition-tabs button:hover {
    color: var(--ink-primary);
    background: var(--bg-inset);
  }

  .edition-tabs button[aria-pressed="true"] {
    text-decoration: underline 2px;
    text-underline-offset: 4px;
    color: var(--ink-primary);
    font-weight: 600;
  }

  .setup-strip {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 16px;
    padding: 9px 0;
    border-bottom: 1px solid var(--rule-soft);
    font-size: 13px;
    color: var(--ink-secondary);
  }

  .setup-strip strong {
    font-size: 12px;
    letter-spacing: 0.06em;
    color: var(--ink-primary);
  }

  .setup-strip a { margin-left: auto; }

  .notice-card {
    max-width: 640px;
    margin: 48px auto;
    padding: 32px 36px;
    background: var(--bg-focus);
    border: 1px solid var(--ink-primary);
    border-top: 3px solid var(--ink-primary);
    text-align: center;
  }

  .notice-kicker {
    font-size: 11px;
    letter-spacing: 0.08em;
    color: var(--ink-secondary);
    margin-bottom: 12px;
  }

  .notice-card h2 {
    font-size: 26px;
    font-weight: 700;
    line-height: 1.3;
    margin-bottom: 12px;
  }

  .notice-copy {
    font-size: 14px;
    line-height: 1.75;
    color: var(--ink-secondary);
    margin-bottom: 24px;
  }

  .notice-cta {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 10px 24px;
    font-size: 13px;
    font-weight: 600;
    background: var(--ink-primary);
    color: var(--bg-paper);
    transition: background-color var(--motion-mechanical) linear;
  }

  .notice-cta:hover {
    text-decoration: none;
    background: var(--signal-red);
  }

  .owner-banner {
    margin-top: 18px;
    padding: 12px 16px;
    background: var(--bg-focus);
    border: 1px solid var(--ink-primary);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
  }

  .owner-banner-text {
    display: flex;
    align-items: baseline;
    gap: 10px;
    font-size: 13px;
    color: var(--ink-primary);
  }

  .owner-kicker {
    font-size: 10.5px;
    letter-spacing: 0.08em;
    padding: 2px 6px;
    border: 1px solid var(--ink-primary);
    font-weight: 600;
  }

  .owner-cta {
    font-size: 12.5px;
    font-weight: 600;
    padding: 6px 14px;
    background: var(--ink-primary);
    color: var(--bg-paper);
    white-space: nowrap;
    transition: background-color var(--motion-mechanical) linear;
  }

  .owner-cta:hover {
    text-decoration: none;
    background: var(--signal-red);
  }

  /* ==================== Twin Front-Page Leads (Subgrid) ==================== */
  .leads {
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-template-rows: repeat(5, auto);
    column-gap: clamp(32px, 4vw, 56px);
    position: relative;
    padding: 22px 0 24px;
  }

  .loading-lead { min-height: 340px; }
  .loading-lead i { display: block; height: 1em; background: var(--bg-focus); }
  .loading-lead i:first-child { width: 25%; margin: 0 auto 22px; }
  .loading-lead i:nth-child(2) { width: 85%; height: 4.5em; margin: 0 auto 28px; }
  .loading-lead i:nth-child(3) { height: 6em; margin-bottom: 24px; }
  .loading-lead i:last-child { width: 45%; }

  .leads::before {
    content: "";
    position: absolute;
    left: 50%;
    top: 22px;
    bottom: 24px;
    border-left: 1px solid var(--ink-primary);
  }

  .lead-col {
    display: grid;
    grid-row: span 5;
    grid-template-rows: subgrid;
    min-width: 0;
  }

  .kicker {
    text-align: center;
    font-size: 16px;
    font-weight: 600;
    letter-spacing: 0.02em;
  }

  .leads h2 {
    text-align: center;
    align-self: start;
    font-size: clamp(30px, 3.15vw, 45px);
    line-height: 1.1;
    font-weight: 700;
    letter-spacing: -0.026em;
    padding: 10px 0 16px;
    text-wrap: balance;
    hyphens: none;
  }

  .leads h2.font-target-cjk {
    line-height: 1.35;
    letter-spacing: 0.02em;
    word-break: auto-phrase;
  }

  .by.not-italic { font-style: normal; }

  .by {
    text-align: center;
    font-style: italic;
    color: var(--ink-secondary);
  }

  .by::after {
    content: "";
    display: block;
    width: 84px;
    border-top: 1px solid var(--ink-primary);
    margin: 14px auto 16px;
  }

  .copy {
    font-size: clamp(19px, 1.6vw, 23px);
    line-height: 1.48;
    text-align: justify;
    hyphens: manual;
  }

  .copy.empty-copy { min-height: 0; }

  @supports (initial-letter: 2) or (-webkit-initial-letter: 2) {
    .copy:not(.empty-copy):not(.no-dropcap)::first-letter {
      -webkit-initial-letter: 2;
      initial-letter: 2;
      font-weight: 700;
      margin-right: 4px;
    }
  }

  @supports not ((initial-letter: 2) or (-webkit-initial-letter: 2)) {
    .copy:not(.empty-copy):not(.no-dropcap)::first-letter {
      float: left;
      font-size: 56px;
      line-height: 0.8;
      font-weight: 700;
      padding: 3px 4px 0 0;
    }
  }

  .jump {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 12px;
    margin-top: 20px;
    clear: both;
  }

  .jump > a {
    font-weight: 600;
    font-size: 17px;
    white-space: nowrap;
  }

  .jump > span {
    color: var(--ink-secondary);
  }

  .resume-link {
    color: var(--ink-primary);
    font-weight: 600;
  }

  .lead-empty {
    grid-row: span 4;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  /* ==================== Three-Column Lower Broadsheet ==================== */
  .lower {
    display: grid;
    grid-template-columns: 1fr 1fr 1fr;
    border-top: 3px solid var(--ink-primary);
  }

  .lower-col {
    padding: 0 28px 4px;
    margin-top: 20px;
    border-left: 1px solid var(--ink-primary);
    min-width: 0;
  }

  .lower-col:first-child {
    padding-left: 0;
    border-left: 0;
  }

  .lower-col:last-child {
    padding-right: 0;
  }

  .lower h3 {
    text-align: center;
    font-size: 25px;
    line-height: 1.2;
    font-weight: 700;
    letter-spacing: -0.015em;
  }

  .selfhost .lower h3:not(.font-ui-serif) {
    font-size: clamp(18px, 1.65vw, 22px);
    overflow-wrap: anywhere;
    text-wrap: balance;
  }

  .lower h3:has(+ .log), .news h3:has(+ ul) {
    padding-bottom: 9px;
    border-bottom: 1px solid var(--ink-primary);
    margin-bottom: 8px;
  }

  .sub {
    text-align: center;
    font-size: 14px;
    color: var(--ink-secondary);
    padding: 4px 0 9px;
    border-bottom: 1px solid var(--ink-primary);
    margin-bottom: 8px;
  }

  .dict {
    list-style: none;
    padding: 0;
    margin: 0;
  }

  .dict li {
    padding: 7px 0;
    font-size: 18px;
    line-height: 1.45;
  }

  .dict b { font-weight: 700; }
  .dict span { font-size: 15px; }

  .start {
    display: flex;
    justify-content: space-between;
    align-items: center;
    border: 1.5px solid var(--ink-primary);
    background: var(--bg-focus);
    padding: 9px 14px;
    margin-top: 12px;
    font-weight: 600;
    transition: background-color var(--motion-mechanical) linear, color var(--motion-mechanical) linear;
  }

  .start:hover {
    text-decoration: none;
    background: var(--ink-primary);
    color: var(--bg-paper);
  }

  .log {
    display: grid;
    grid-template-columns: 24px repeat(14, 1fr);
    gap: 11px 0;
    align-items: center;
    padding: 8px 0 20px;
    font-size: 13px;
  }

  .log span { line-height: 1; }

  .log .study-dot {
    justify-self: end;
    width: 10px;
    height: 10px;
    border: 1px solid var(--ink-secondary);
  }

  .log .study-dot.on {
    background: var(--ink-primary);
    border-color: var(--ink-primary);
  }

  .grammar {
    border-top: 1px solid var(--ink-primary);
    padding-top: 14px;
  }

  .grammar h3 { margin-bottom: 6px; }

  .lead-row {
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding: 5px 0;
    font-size: 17px;
  }

  .lead-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .lead-row s {
    flex: 1;
    min-width: 16px;
    border-bottom: 2px dotted var(--sync-idle);
    text-decoration: none;
  }

  .lead-count {
    flex: none;
    font-size: 13px;
  }

  .news ul {
    list-style: none;
    padding: 0;
    margin: 0;
  }

  .news li + li {
    border-top: 1px solid var(--rule-soft);
  }

  .news li a {
    display: block;
    font-size: 19px;
    line-height: 1.32;
    font-weight: 600;
    text-wrap: pretty;
    hyphens: manual;
  }

  .news li span.font-target-cjk {
    word-break: auto-phrase;
    hyphens: none;
  }

  .news li p {
    font-size: 14px;
    color: var(--ink-secondary);
    margin-bottom: 2px;
  }

  .news .dispatch-link { display: block; padding-block: 10px; min-height: 44px; }
  .news .dispatch-link:hover span { text-decoration: underline; text-underline-offset: 3px; }

  .news .all {
    text-align: right;
    color: var(--ink-primary);
    margin: 0;
    font-weight: 600;
    border-top: 1px solid var(--ink-primary);
    padding-top: 9px;
  }

  .mobile-export {
    margin-top: 18px;
    border-top: 1px solid var(--rule-soft);
    padding-top: 6px;
    font-size: 11px;
  }

  /* ==================== Mobile Responsive (< 768px) ==================== */
  @media (width < 768px) {
    .zeitung {
      min-height: 100dvh;
      overflow-x: clip;
    }

    .sheet {
      padding: calc(12px + env(safe-area-inset-top, 0px)) 1rem 24px;
    }

    .plate {
      grid-template-columns: 1fr 1fr;
      row-gap: 10px;
      column-gap: 8px;
      padding-bottom: 10px;
    }

    .nameplate {
      grid-column: 1 / -1;
      grid-row: 1;
      font-size: clamp(34px, 10vw, 48px);
      line-height: 1.15;
      padding-bottom: 4px;
    }

    .ear {
      padding: 0;
      font-size: 12px;
    }

    .ear b { font-size: 14px; }

    .folio {
      grid-template-columns: 1fr auto;
      font-size: 13px;
    }

    .folio-nav { display: none; }
    .selfhost .folio-util.hidden { display: none; }
    .selfhost .folio-date { max-width: 100%; }
    .selfhost .folio { grid-template-columns: minmax(0, 1fr) auto; }

    .folio-date {
      text-align: left;
      padding-inline: 0;
      padding-block: 7px;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .leads {
      grid-template-columns: 1fr;
      grid-template-rows: auto;
      padding: 18px 0 8px;
      gap: 22px;
    }

    .leads::before { display: none; }

    .lead-col {
      display: block;
      grid-row: auto;
      padding-bottom: 20px;
      border-bottom: 1px solid var(--ink-primary);
    }

    .lead-col:last-child {
      border-bottom: 0;
      padding-bottom: 12px;
    }

    .kicker { font-size: 13px; }

    .leads h2 {
      font-size: 28px;
      line-height: 1.18;
      padding: 8px 0 12px;
      hyphens: auto;
    }

    .copy {
      font-size: 18px;
      line-height: 1.55;
      text-align: left;
      hyphens: auto;
    }

    .jump {
      flex-wrap: wrap;
      margin-top: 14px;
      font-size: 13px;
    }

    .jump > a {
      font-size: 15px;
      min-height: 44px;
      display: inline-flex;
      align-items: center;
    }

    .lower {
      grid-template-columns: 1fr;
      gap: 0;
    }

    .lower-col {
      padding: 18px 0;
      margin-top: 0;
      border-left: 0;
      border-bottom: 1px solid var(--ink-primary);
    }

    .lower-col:last-child { border-bottom: 0; }

    .lower h3 { font-size: 22px; }

    .start {
      min-height: 48px;
      background: var(--ink-primary);
      color: var(--bg-paper);
    }

    .log {
      grid-template-columns: 20px repeat(14, minmax(0, 1fr));
      gap: 8px 0;
    }

    .log .study-dot {
      justify-self: center;
      width: 8px;
      height: 8px;
    }

    .lead-row, .news li a, .news .all a {
      min-height: 44px;
      display: flex;
      align-items: center;
    }

    .news .all a {
      justify-content: flex-end;
    }
  }
</style>
