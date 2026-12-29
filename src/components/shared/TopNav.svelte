<script lang="ts">
  import { isUiLocale, setUiLocale, t, UI_LOCALES } from '../../lib/i18n';
  import { getLanguageProfile, getPublication, uiLocaleStore } from '../../lib/languages';
  import type { MoeAuthState, SiteConfig, SyncIndicatorState, UiLocale } from '../../lib/types';
  import SyncBadge from './SyncBadge.svelte';

  export interface Props {
    active: 'today' | 'vocabulary' | 'grammar' | 'archive' | 'studio';
    auth: MoeAuthState;
    sync: SyncIndicatorState;
    onRetrySync?: () => void;
    onOpenShortcuts?: () => void;
    showMobileTabBar?: boolean;
    siteConfig?: SiteConfig;
    uiLocale?: UiLocale;
    availableLangs?: string[];
    activeLang?: string | null;
    onSelectLang?: (lang: string | null) => void;
    onLogout?: () => void;
  }

  let {
    active,
    auth,
    sync,
    onRetrySync,
    showMobileTabBar = true,
    siteConfig,
    uiLocale: localeOverride,
    availableLangs,
    activeLang = null,
    onSelectLang,
    onLogout,
  }: Props = $props();

  const uiLocale = $derived(localeOverride ?? $uiLocaleStore);
  const {
    chrome, chromeLang, displayLang, displayDir, isSelfHost, isCjkUi,
    siteTitle, titleParts, cjkMasthead, rtlMasthead, uprightMasthead,
  } = $derived(getPublication(siteConfig, activeLang, uiLocale));
  const showStudio = $derived(isSelfHost && auth.role === 'owner');

  const navItems = $derived.by(() => {
    const base: Array<{ id: Props['active']; label: string; href: string }> = [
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

  const showLangSwitcher = $derived(Boolean(availableLangs && availableLangs.length > 1 && onSelectLang));

  const languageFilterLabel = $derived(
    isSelfHost ? t('common.languageFilter', uiLocale) : uiLocale === 'en' ? 'Language filter' : '语言筛选',
  );

  function langLabel(code: string): string {
    return code.split('-')[0].toUpperCase();
  }

  function langTitle(code: string): string {
    const profile = getLanguageProfile(code, siteConfig?.profiles);
    return `${profile.nativeName} (${profile.code.toUpperCase()})`;
  }
</script>

<header
  class:selfhost-header={isSelfHost}
  class="w-full sticky top-0 z-30 min-h-[calc(44px+env(safe-area-inset-top,0px))] pt-[env(safe-area-inset-top,0px)] md:static md:z-auto md:min-h-0 md:h-[var(--topbar-h)] md:pt-0 md:px-5 bg-[var(--bg-paper)] border-b border-[var(--ink-primary)] flex items-stretch justify-between md:grid md:grid-cols-[1fr_auto_1fr] md:items-center select-none"
>
  <!-- Left: Running folio publication masthead matching Today's broadsheet nameplate -->
  <a
    href="/"
    aria-label={siteTitle}
    lang={isSelfHost ? displayLang : 'en'}
    dir={displayDir}
    class:font-target-cjk={cjkMasthead}
    class:font-target-rtl={rtlMasthead}
    class="publication-title font-de font-bold text-[18px] md:text-[22px] tracking-[-0.03em] leading-none px-4 md:px-0 flex items-center md:justify-self-start text-[var(--ink-primary)] hover:underline underline-offset-4 decoration-1 transition-colors duration-[var(--motion-mechanical)] ease-linear"
  >
    {#if uprightMasthead || !titleParts.italic}
      {siteTitle}
    {:else}
      {titleParts.prefix}&nbsp;<i class="font-normal italic">{titleParts.italic}</i>
    {/if}
  </a>

  <!-- Center: Centered serif folio navigation (0px horizontal shift vs Today front page on any screen width) -->
  <nav
    aria-label={isSelfHost ? t('nav.primary', uiLocale) : 'Primary Navigation'}
    lang={chromeLang}
    class:font-ui-serif={isCjkUi}
    class:font-de={!isCjkUi}
    class="hidden md:flex items-center gap-[30px] justify-self-center text-[15px]"
    class:compact-nav={isSelfHost}
  >
    {#each navItems as item (item.id)}
      {@const isActive = active === item.id}
      <a
        href={item.href}
        aria-current={isActive ? 'page' : undefined}
        class="leading-none py-1 transition-colors duration-[var(--motion-mechanical)] ease-linear hover:text-[var(--ink-primary)] hover:underline underline-offset-[5px] decoration-1"
        class:font-bold={isActive}
        class:text-[var(--ink-primary)]={isActive}
        class:underline={isActive}
        class:decoration-2={isActive}
        class:text-[var(--ink-secondary)]={!isActive}
      >
        {item.label}
      </a>
    {/each}
  </nav>

  <!-- Right: Optional multi-language filter, self-hosted utilities, and hardware Sync cell -->
  <div class="border-l border-[var(--ink-primary)] md:border-l-0 flex items-center self-stretch md:h-full md:justify-self-end">
    {#if showLangSwitcher && availableLangs && onSelectLang}
      <div
        class="hidden md:inline-flex items-center border border-[var(--rule-soft)] mr-2.5 h-[26px]"
        class:edition-buttons={isSelfHost}
        role="group"
        aria-label={languageFilterLabel}
      >
        <button
          type="button"
          value="ALL"
          lang={chromeLang}
          class:font-zh-ui={isCjkUi}
          aria-pressed={!activeLang}
          onclick={() => onSelectLang(null)}
          class:font-mono-tab={!isCjkUi}
          class="text-[10.5px] tracking-[0.04em] h-full px-2 transition-colors duration-[var(--motion-mechanical)] ease-linear"
          class:bg-[var(--ink-primary)]={!activeLang}
          class:text-[var(--bg-paper)]={!activeLang}
          class:text-[var(--ink-secondary)]={!!activeLang}
          class:hover:text-[var(--ink-primary)]={!!activeLang}
        >
          {chrome.sections.all}
        </button>
        {#each availableLangs as code (code)}
          {@const selected = activeLang === code}
          <button
            type="button"
            value={code}
            aria-pressed={selected}
            title={langTitle(code)}
            onclick={() => onSelectLang(selected ? null : code)}
            class="font-mono-tab text-[10.5px] tracking-[0.04em] h-full px-2 border-l border-[var(--rule-soft)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
            class:bg-[var(--ink-primary)]={selected}
            class:text-[var(--bg-paper)]={selected}
            class:text-[var(--ink-secondary)]={!selected}
            class:hover:text-[var(--ink-primary)]={!selected}
          >
            {langLabel(code)}
          </button>
        {/each}
      </div>
      <select
        class:edition-select={isSelfHost}
        lang={chromeLang}
        class:font-zh-ui={isCjkUi}
        aria-label={languageFilterLabel}
        value={activeLang ?? ''}
        onchange={(e) => onSelectLang(e.currentTarget.value || null)}
        class:font-mono-tab={!isCjkUi}
        class="select-compact md:hidden text-[11px] self-stretch md:self-center pl-2 pr-6 border-r border-[var(--rule-soft)] text-[var(--ink-primary)] bg-[var(--bg-paper)]"
      >
        <option value="">{chrome.sections.all}</option>
        {#each availableLangs as code (code)}
          <option value={code}>{langLabel(code)}</option>
        {/each}
      </select>
    {/if}

    {#if isSelfHost}
      <select
        lang={chromeLang}
        aria-label={t('common.uiLanguage', uiLocale)}
        title={t('common.uiLanguage', uiLocale)}
        value={uiLocale}
        onchange={(e) => {
          const locale = e.currentTarget.value;
          if (isUiLocale(locale)) setUiLocale(locale);
        }}
        class:font-zh-ui={isCjkUi}
        class:font-mono-tab={!isCjkUi}
        class="self-center select-compact h-[34px] md:h-[26px] pl-2 pr-6 mx-2 md:ml-0 border border-[var(--rule-soft)] text-[11px] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:border-[var(--ink-primary)] hover:bg-[var(--bg-inset)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
      >
        {#each UI_LOCALES as locale (locale.code)}
          <option value={locale.code} lang={locale.htmlLang} title={locale.nativeName}>{locale.shortLabel}</option>
        {/each}
      </select>

      {#if auth.canWrite && onLogout}
        <button
          type="button"
          lang={chromeLang}
          title={t('auth.logout', uiLocale)}
          aria-label={t('auth.logout', uiLocale)}
          class:font-zh-ui={isCjkUi}
          class:font-mono-tab={!isCjkUi}
          onclick={() => onLogout()}
          class="hidden md:inline-flex text-[10.5px] tracking-[0.04em] h-[26px] px-2 mr-2 border border-[var(--rule-soft)] items-center justify-center text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:border-[var(--ink-primary)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
        >
          {t('auth.logoutShort', uiLocale)}
        </button>
      {/if}
    {/if}

    <div class="flex items-stretch self-stretch md:h-full" lang={chromeLang}>
      <SyncBadge {uiLocale} labels={chrome.sync} {auth} {sync} compact={true} onRetry={onRetrySync} />
    </div>
  </div>
</header>

{#if showMobileTabBar}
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
        {@const isActive = active === item.id}
        <a
          href={item.href}
          aria-current={isActive ? 'page' : undefined}
          class:font-mono-tab={!isSelfHost}
          class="text-[12px] flex items-center justify-center min-h-[calc(var(--mobile-tabbar-h)+var(--safe-bottom))] pb-[env(safe-area-inset-bottom,0px)] border-r border-[var(--ink-primary)] last:border-r-0"
          class:bg-[var(--ink-primary)]={isActive}
          class:text-[var(--bg-paper)]={isActive}
          class:text-[var(--ink-primary)]={!isActive}
        >
          {item.id === 'vocabulary' ? chrome.nav.vocabShort : item.label}
        </a>
      {/each}
    </div>
  </nav>
{/if}

<style>
  .selfhost-header .publication-title {
    min-width: 0;
    max-width: 100%;
    flex-wrap: wrap;
    overflow-wrap: anywhere;
  }

  @media (width < 440px) {
    .selfhost-header .publication-title {
      padding-inline: 8px;
      font-size: 16px;
    }

    .selfhost-header select {
      padding-left: 6px;
      padding-right: 20px;
      margin-inline: 3px;
    }

    .selfhost-header select:dir(rtl) {
      padding-left: 20px;
      padding-right: 6px;
    }
  }

  @media (width >= 768px) {
    .selfhost-header {
      grid-template-columns: minmax(0, 1fr) auto minmax(max-content, 1fr);
      column-gap: 12px;
    }
  }

  /* Reserve room for full navigation labels and the account controls on tablets. */
  @media (768px <= width < 1200px) {
    .edition-buttons { display: none; }
    .edition-select {
      display: block;
      height: 26px;
      border: 1px solid var(--rule-soft);
      margin-right: 8px;
    }
  }

  @media (768px <= width < 980px) {
    .compact-nav { gap: 12px; font-size: 13px; }
    .selfhost-header { padding-inline: 12px; }
    .selfhost-header .publication-title { font-size: 18px; }
  }
</style>
