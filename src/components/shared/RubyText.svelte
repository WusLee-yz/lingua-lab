<script lang="ts">
  import { buildRubyRuns } from '../../lib/study-tools';

  export interface Props {
    text: string;
    reading?: string | null;
    lemma?: string | null;
    showRuby?: boolean;
  }

  let { text, reading, lemma, showRuby = true }: Props = $props();
</script>

{#if showRuby && reading}
  {#each buildRubyRuns(text, reading, lemma) as run}
    {#if run.ruby}<ruby>{run.text}<rp>(</rp><rt>{run.ruby}</rt><rp>)</rp></ruby>{:else}{run.text}{/if}
  {/each}
{:else}
  {text}
{/if}
