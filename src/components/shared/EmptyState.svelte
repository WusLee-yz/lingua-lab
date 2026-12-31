<script module lang="ts">
  import { t } from '../../lib/i18n';
  import type { LabSnapshot } from '../../lib/sync-store';
  import type { UiLocale } from '../../lib/types';

  export function privateSitePrompt({ siteConfig, auth }: LabSnapshot, locale: UiLocale) {
    if (siteConfig.mode !== 'selfhost' || siteConfig.publicRead || !auth.checked || auth.authStatus !== 'guest') return null;
    return {
      message: t(siteConfig.needsSetup ? 'sync.setupTitle' : 'sync.signInTitle', locale),
      actionLabel: t(siteConfig.needsSetup ? 'auth.setup' : 'auth.login', locale),
      actionHref: auth.loginUrl,
    };
  }
</script>

<script lang="ts">
  export interface Props {
    message: string;
    actionLabel?: string;
    actionHref?: string;
    onAction?: () => void;
  }

  let { message, actionLabel, actionHref, onAction }: Props = $props();
</script>

<!-- §4.7 Rule 2: Zero illustrations, zero motivational copy; single mono line + single action -->
<div class="py-6 px-4 flex flex-wrap items-center justify-between gap-4">
  <span class="font-mono-tab text-[12px] text-[var(--ink-secondary)] tracking-[0.02em]">
    {message}
  </span>
  {#if actionLabel && actionHref}
    <a
      href={actionHref}
      class="font-mono-tab text-[11px] uppercase tracking-[0.05em] text-[var(--ink-primary)] inline-flex items-center underline underline-offset-4 decoration-[var(--ink-primary)] hover:text-[var(--ink-secondary)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
    >
      {actionLabel}
    </a>
  {:else if actionLabel && onAction}
    <button
      type="button"
      onclick={onAction}
      class="font-mono-tab text-[11px] uppercase tracking-[0.05em] text-[var(--ink-primary)] inline-flex items-center underline underline-offset-4 decoration-[var(--ink-primary)] hover:text-[var(--ink-secondary)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
    >
      {actionLabel}
    </button>
  {/if}
</div>
