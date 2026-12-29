<script lang="ts">
  import { getLanguageProfile } from '../../lib/languages';
  import type { LanguageProfile } from '../../lib/types';

  export interface Props {
    lang?: string;
    profiles?: readonly LanguageProfile[];
    onInsert: (char: string) => void;
  }

  let { lang = 'de', profiles, onInsert }: Props = $props();

  const profile = $derived(getLanguageProfile(lang ?? 'de', profiles));
  const lowerChars = $derived(profile.specialChars?.lower ?? []);
  const upperChars = $derived(profile.specialChars?.upper ?? []);
  const hasChars = $derived(lowerChars.length > 0 || upperChars.length > 0);
  const groupLabel = $derived(
    profile.code === 'de' ? '德语特殊字符输入' : `${profile.nativeName}特殊字符输入`,
  );
</script>

{#if hasChars}
  <div class="inline-flex flex-wrap max-md:flex-nowrap items-center gap-1 select-none" role="group" aria-label={groupLabel}>
    {#each lowerChars as ch (ch)}
      <button
        type="button"
        onmousedown={(e) => e.preventDefault()}
        onclick={() => onInsert(ch)}
        class="font-de text-[13px] w-[26px] h-[26px] border border-[var(--ink-primary)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--ink-primary)] hover:text-[var(--bg-paper)] transition-colors duration-[var(--motion-mechanical)] ease-linear flex items-center justify-center"
      >
        {ch}
      </button>
    {/each}
    {#if lowerChars.length > 0 && upperChars.length > 0}
      <span class="mx-1 h-4 w-[1px] bg-[var(--rule-soft)]"></span>
    {/if}
    {#each upperChars as ch (ch)}
      <button
        type="button"
        onmousedown={(e) => e.preventDefault()}
        onclick={() => onInsert(ch)}
        class="font-de text-[13px] w-[26px] h-[26px] border border-[var(--rule-soft)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:border-[var(--ink-primary)] hover:bg-[var(--ink-primary)] hover:text-[var(--bg-paper)] transition-colors duration-[var(--motion-mechanical)] ease-linear flex items-center justify-center"
      >
        {ch}
      </button>
    {/each}
  </div>
{/if}
