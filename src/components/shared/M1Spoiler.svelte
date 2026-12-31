<script module lang="ts">
  interface TextLine {
    left: number;
    right: number;
    center: number;
  }

  // Ranging over a block also returns the full boxes of its child elements.
  // Range only the text nodes, joining inline fragments on the same baseline.
  export function observeLines(node: HTMLElement, update: (lines: TextLine[]) => void) {
    const doc = node.ownerDocument;
    const range = doc.createRange?.();
    if (!range?.getClientRects) return;

    function measure() {
      const origin = node.getBoundingClientRect();
      const walker = doc.createTreeWalker(node, doc.defaultView?.NodeFilter.SHOW_TEXT ?? 4);
      const lines: TextLine[] = [];
      while (walker.nextNode()) {
        range.selectNodeContents(walker.currentNode);
        for (const rect of Array.from(range.getClientRects())) {
          if (!rect.width || !rect.height) continue;
          const left = rect.left - origin.left;
          const right = left + rect.width;
          const center = rect.top - origin.top + rect.height / 2;
          const last = lines.at(-1);
          if (last && Math.abs(center - last.center) < rect.height / 2) {
            last.left = Math.min(last.left, left);
            last.right = Math.max(last.right, right);
          } else {
            lines.push({ left, right, center });
          }
        }
      }
      update(lines);
    }

    measure();
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    resize?.observe(node);
    const mutations = typeof MutationObserver !== 'undefined' ? new MutationObserver(measure) : null;
    mutations?.observe(node, { subtree: true, childList: true, characterData: true });
    doc.fonts?.addEventListener?.('loadingdone', measure);
    return {
      destroy() {
        resize?.disconnect();
        mutations?.disconnect();
        doc.fonts?.removeEventListener?.('loadingdone', measure);
      },
    };
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';

  export interface Props {
    revealed: boolean;
    peekActive?: boolean;
    title?: string;
    barWidths?: string[];
    showHeader?: boolean;
    onToggle?: () => void;
    children: Snippet;
  }

  let {
    revealed,
    peekActive = false,
    title,
    barWidths = ['96%', '91%', '84%', '62%'],
    showHeader = true,
    onToggle,
    children,
  }: Props = $props();

  const isVisible = $derived(revealed || peekActive);
  let lines = $state.raw<TextLine[]>([]);
</script>

<div class="m1-spoiler block">
  {#if showHeader}
    <div class="flex items-center justify-between gap-2 mb-2 min-h-[44px] md:min-h-0">
      {#if title}
        <span class="font-zh-ui text-[11px] uppercase tracking-[0.06em] text-[var(--ink-secondary)]">
          {title}
        </span>
      {:else}
        <span></span>
      {/if}
      <button
        type="button"
        class="peek-trigger min-h-[32px] min-w-[44px] md:min-h-0 md:min-w-0 max-md:active:text-[var(--signal-red)] max-md:active:border-[var(--signal-red)]"
        data-active={peekActive ? 'true' : 'false'}
        aria-expanded={isVisible}
        onclick={() => onToggle?.()}
      >
        <span class="hidden md:inline" title="按住 H 或点击切换偷看译文（120ms 快门）">H · PEEK</span>
        <span class="md:hidden">{isVisible ? 'HIDE' : 'PEEK'}</span>
      </button>
    </div>
  {/if}

  <!-- Clickable spoiler container: M1 staggered soft dot-matrix bars + 120ms horizontal shutter -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="m1-spoiler-wrap cursor-pointer min-h-[44px] md:min-h-0"
    data-revealed={isVisible ? 'true' : 'false'}
    onclick={() => onToggle?.()}
  >
    <div class="m1-spoiler-content" aria-hidden={!isVisible} inert={!isVisible} use:observeLines={measured => lines = measured}>
      {@render children()}
    </div>
    <div class="m1-spoiler-mask" aria-hidden="true">
      {#each lines as line}
        <div
          class="m1-dot-bar absolute -translate-y-1/2"
          style:left={line.left + 'px'}
          style:top={line.center + 'px'}
          style:width={line.right - line.left + 'px'}
        ></div>
      {:else}
        {#each barWidths as width}
          <div class="m1-dot-bar" style:width={width}></div>
        {/each}
      {/each}
    </div>
  </div>
</div>
