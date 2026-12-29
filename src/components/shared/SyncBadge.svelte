<script lang="ts">
  import { t, uiHtmlLang } from '../../lib/i18n';
  import { getTargetLanguageChrome, uiLocaleStore, type TargetLanguageChrome } from '../../lib/languages';
  import type { MoeAuthState, SyncIndicatorState, UiLocale } from '../../lib/types';

  export interface Props {
    auth: MoeAuthState;
    sync: SyncIndicatorState;
    labels?: TargetLanguageChrome['sync'];
    uiLocale?: UiLocale;
    compact?: boolean;
    onRetry?: () => void;
  }

  let { auth, sync, labels: suppliedLabels, uiLocale: localeOverride, compact = false, onRetry }: Props = $props();

  const uiLocale = $derived(localeOverride ?? $uiLocaleStore);
  const labels = $derived(suppliedLabels ?? getTargetLanguageChrome('de', auth.backendMode, uiLocale).sync);
  const isSelfHost = $derived(auth.backendMode === 'selfhost');
  const isCjkUi = $derived(isSelfHost && (uiLocale === 'zh' || uiLocale === 'ja'));
  const language = $derived(isSelfHost ? uiHtmlLang(uiLocale) : undefined);
  const badgeFont = $derived(isCjkUi ? 'font-zh-ui' : 'font-mono-tab');
  const tooltipLocale = $derived(isSelfHost ? uiLocale : 'zh');
  const needsSetup = $derived(isSelfHost && auth.needsSetup === true && !auth.canWrite);
  const signInRequired = $derived(!auth.canWrite && auth.publicRead === false);
  const guestTitle = $derived(sync.errorMessage ?? t(
    needsSetup ? 'sync.setupTitle' : signInRequired ? 'sync.signInTitle' : 'sync.guestTitle', tooltipLocale,
  ));
</script>

{#if !auth.checked}
  <span
    lang={language}
    class="{badgeFont} inline-flex items-center justify-center h-full select-none text-[var(--ink-secondary)]"
    class:px-3={!compact}
    class:px-2.5={compact}
    class:text-[11px]={compact}
    class:text-[12px]={!compact}
  >
    <span class="led-dot inline-block w-[5px] h-[5px] bg-[var(--sync-idle)] mr-1.5"></span>
    <span>{labels.sync}</span>
  </span>
{:else if !auth.canWrite}
  <a
    href={auth.loginUrl}
    title={guestTitle}
    lang={language}
    class="{badgeFont} inline-flex items-center justify-center h-full select-none transition-colors duration-[var(--motion-mechanical)] ease-linear"
    class:text-[var(--ink-secondary)]={sync.status !== 'error' && !needsSetup}
    class:text-[var(--ink-primary)]={sync.status !== 'error' && needsSetup}
    class:font-semibold={sync.status !== 'error' && needsSetup}
    class:hover:text-[var(--ink-primary)]={sync.status !== 'error'}
    class:hover:bg-[var(--bg-inset)]={sync.status !== 'error'}
    class:bg-[var(--signal-red)]={sync.status === 'error'}
    class:text-[var(--bg-paper)]={sync.status === 'error'}
    class:hover:bg-[var(--ink-primary)]={sync.status === 'error'}
    class:px-3={!compact}
    class:px-2.5={compact}
    class:text-[11px]={compact}
    class:text-[12px]={!compact}
  >
    {#if sync.status === 'error'}
      <span class="led-dot inline-block w-[5px] h-[5px] bg-[var(--bg-paper)] mr-1.5"></span>
      <span>{labels.syncError}</span>
    {:else if needsSetup}
      <span class="led-dot inline-block w-[5px] h-[5px] bg-[var(--signal-red)] mr-1.5"></span>
      <span>{labels.setup}</span>
    {:else if signInRequired}
      {labels.signIn}
    {:else}
      {labels.readOnly}
    {/if}
  </a>
{:else if sync.status === 'error'}
  <button
    type="button"
    onclick={() => onRetry?.()}
    title={sync.errorMessage ?? t('sync.retryTitle', tooltipLocale)}
    lang={language}
    class="{badgeFont} inline-flex items-center justify-center h-full bg-[var(--signal-red)] text-[var(--bg-paper)] hover:bg-[var(--ink-primary)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
    class:px-3={!compact}
    class:px-2.5={compact}
    class:text-[11px]={compact}
    class:text-[12px]={!compact}
  >
    <span class="led-dot inline-block w-[5px] h-[5px] bg-[var(--bg-paper)] mr-1.5"></span>
    <span>{labels.syncError}</span>
  </button>
{:else if sync.status === 'syncing'}
  <span
    aria-live="polite"
    lang={language}
    class="{badgeFont} inline-flex items-center justify-center h-full select-none cursor-default text-[var(--ink-primary)]"
    class:px-3={!compact}
    class:px-2.5={compact}
    class:text-[11px]={compact}
    class:text-[12px]={!compact}
  >
    <span class="led-dot sync-led-pulsing inline-block w-[6px] h-[6px] bg-[var(--signal-red)] mr-1.5"></span>
    <span>{labels.syncing}</span>
  </span>
{:else if sync.status === 'pending'}
  <span
    aria-live="polite"
    lang={language}
    class="{badgeFont} inline-flex items-center justify-center h-full select-none cursor-default text-[var(--signal-red)]"
    class:px-3={!compact}
    class:px-2.5={compact}
    class:text-[11px]={compact}
    class:text-[12px]={!compact}
  >
    <span class="led-dot inline-block w-[6px] h-[6px] bg-[var(--signal-red)] mr-1.5"></span>
    <span>{labels.syncPending(sync.pendingCount)}</span>
  </span>
{:else}
  <span
    aria-live="polite"
    lang={language}
    class="{badgeFont} inline-flex items-center justify-center h-full select-none cursor-default text-[var(--ink-primary)]"
    class:px-3={!compact}
    class:px-2.5={compact}
    class:text-[11px]={compact}
    class:text-[12px]={!compact}
  >
    <span class="led-dot inline-block w-[5px] h-[5px] bg-[var(--sync-idle)] mr-1.5"></span>
    <span>{labels.sync}</span>
  </span>
{/if}
