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
<div class="py-10 px-4 flex items-center justify-between gap-4 border-t border-b border-[var(--rule-soft)]">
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
