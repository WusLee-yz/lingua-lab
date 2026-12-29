<script lang="ts">
  import type { ProofDiffResult } from '../../lib/diff';

  export interface Props {
    diff: ProofDiffResult;
    fontSizeClass?: string;
  }

  let { diff, fontSizeClass = 'text-[18px]' }: Props = $props();
</script>

<div class={`proof-diff-line ${fontSizeClass}`} role="region" aria-label="校对结果">
  {#each diff.ops as op, idx (idx)}
    {#if op.type === 'correct'}
      <span class="text-[var(--ink-primary)]">{op.word}</span>{' '}
    {:else if op.type === 'accent'}
      <span class="inline-block max-w-full break-words">
        <span class="proof-token-accent">{op.userWord}</span>{' '}<span class="proof-accent-hint">[{op.expectedWord}]</span>
      </span>{' '}
    {:else if op.type === 'wrong'}
      <span class="inline-block max-w-full break-words">
        <span class="proof-token-wrong">{op.userWord}</span><span class="proof-token-correction">{op.expectedWord}</span>
      </span>{' '}
    {:else if op.type === 'missing'}
      <span class="proof-caret-slot" title={`漏词：${op.expectedWords.join(' ')}`}>
        <span class="proof-caret-word">{op.expectedWords.join(' ')}</span>
        <svg
          class="proof-caret-svg"
          viewBox="0 0 10 7"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <path d="M1 6L5 1.2L9 6" stroke="currentColor" stroke-width="1.35" stroke-linecap="square" />
        </svg>
      </span>{' '}
    {:else if op.type === 'extra'}
      <span class="proof-token-wrong" title={`多词：${op.userWord}`}>{op.userWord}</span>{' '}
    {/if}
  {/each}
</div>
