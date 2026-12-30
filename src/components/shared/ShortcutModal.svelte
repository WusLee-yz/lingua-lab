<script module lang="ts">
  export function focusDialog(node: HTMLElement) {
    const previous = node.ownerDocument.activeElement;
    node.focus({ preventScroll: true });
    return {
      destroy() {
        // Let the parent clear inert before returning focus.
        if (previous instanceof HTMLElement) queueMicrotask(() => previous.focus({ preventScroll: true }));
      },
    };
  }
</script>

<script lang="ts">
  import { t, uiHtmlLang, type TranslationKey } from '../../lib/i18n';
  import { uiLocaleStore } from '../../lib/languages';
  import { getLabStore } from '../../lib/sync-store';
  import type { MoeAuthState, UiLocale } from '../../lib/types';

  export interface Props {
    open: boolean;
    auth: MoeAuthState;
    uiLocale?: UiLocale;
    onClose: () => void;
  }

  let { open, auth, onClose, uiLocale: localeOverride }: Props = $props();
  const isSelfHost = $derived(auth.backendMode === 'selfhost');
  const uiLocale = $derived<UiLocale>(isSelfHost ? localeOverride ?? $uiLocaleStore : 'zh');
  let exporting = $state(false);
  let exportResult = $state<{ date: string } | 'failed' | null>(null);
  const exportNote = $derived(exportResult === 'failed' ? t('shortcuts.exportFailed', uiLocale)
    : exportResult ? t('shortcuts.exported', uiLocale, exportResult) : '');

  function shortcut(key: TranslationKey, legacy: string) {
    return isSelfHost ? t(key, uiLocale) : legacy;
  }

  const holdH = $derived(t('shortcuts.holdH', uiLocale));
  const sections = $derived([
    {
      title: shortcut('shortcuts.global', '全局'),
      items: [
        { key: '?', desc: shortcut('shortcuts.toggle', '打开 / 关闭本快捷键浮层（非输入态）') },
        { key: 'Esc', desc: shortcut('shortcuts.escape', '退出浮层、搜索框、专注纯读或沉浸复习') },
      ],
    },
    {
      title: shortcut('shortcuts.reading', 'Reading 精读'),
      items: [
        { key: holdH, desc: shortcut('shortcuts.peekTranslation', '120ms 横向快门偷看中文译文（松开即合）') },
        ...(isSelfHost ? [{ key: 'G', desc: t('furigana.toggle', uiLocale) }] : []),
        { key: 'F', desc: shortcut('shortcuts.focus', '切换专注纯读模式（居中单栏）') },
        { key: '⌘ / Ctrl + Enter', desc: shortcut('shortcuts.read', '切换当前推文已读状态') },
      ],
    },
    {
      title: shortcut('shortcuts.listening', 'Listening 精听'),
      items: [
        { key: holdH, desc: shortcut('shortcuts.peekTranscript', '非输入态偷看原文或解析（仅当前聚焦区），松开即合') },
        { key: 'Space / R', desc: shortcut('shortcuts.play', '播放暂停 / 重播当前句（非输入态）') },
        { key: '↑ / ↓ · ← / →', desc: shortcut('shortcuts.segments', '切换上一句 / 下一句（非输入态）') },
        { key: '- / =', desc: shortcut('shortcuts.speed', '减慢 / 加快播放倍速一档（0.75x – 1.25x）') },
        { key: 'L / S', desc: shortcut('shortcuts.loop', '单句循环开关 / 收藏当前句 ★') },
        { key: '1 – 4', desc: shortcut('shortcuts.modes', '切换 LISTEN / DICTATE / SHADOW / RETELL') },
        { key: 'Ctrl+Enter / Enter', desc: shortcut('shortcuts.dictation', '听写输入态：Ctrl+Enter 重听当前句 · Enter 提交校验 / 进下一句') },
        { key: 'Alt + H', desc: shortcut('shortcuts.analysis', '听写输入态偷看解析（不拦截 Option/Alt + a/o/u/s）') },
      ],
    },
    {
      title: shortcut('shortcuts.study', 'Vocabulary / FSRS / Grammar / Archive'),
      items: [
        { key: '↑ / ↓ · /', desc: shortcut('shortcuts.browse', '80ms 快速扫词或切换语法条 · 聚焦搜索框') },
        { key: 'C · Space · 1–4', desc: shortcut('shortcuts.review', 'FSRS 复习：C 显原句语境 · Space 翻面 · 1–4 评分进下一词') },
        { key: holdH, desc: shortcut('shortcuts.peekGrammar', 'Grammar 浏览时严格仅偷看点击选中的原句译文，松开即合') },
        { key: 'Enter · Alt + H', desc: shortcut('shortcuts.drills', 'Grammar 挖空重练：提交校验/下一题 · 偷看译文') },
      ],
    },
  ]);

  async function handleExportJson() {
    if (exporting) return;
    exporting = true;
    exportResult = null;
    try {
      const store = getLabStore();
      const backup = await store.buildFullBackupExport();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `${backup.app === 'lingua-lab' ? 'lingua-lab' : 'deutsch-lab'}-backup-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      exportResult = { date: stamp };
    } catch {
      exportResult = 'failed';
    } finally {
      exporting = false;
    }
  }
</script>

{#if open}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-50 bg-[var(--bg-inset)] flex items-center justify-center p-6"
    onclick={(e) => {
      if (e.target === e.currentTarget) onClose();
    }}
  >
    <div
      role="dialog"
      tabindex="-1"
      use:focusDialog
      aria-modal="true"
      aria-label={t('shortcuts.dialog', uiLocale)}
      lang={isSelfHost ? uiHtmlLang(uiLocale) : undefined}
      class:selfhost-dialog={isSelfHost}
      class="w-full max-w-[740px] bg-[var(--bg-paper)] border border-[var(--ink-primary)] flex flex-col max-h-[85vh]"
    >
      <!-- Header -->
      <div class:dialog-header={isSelfHost} class="h-[40px] px-5 bg-[var(--bg-inset)] border-b border-[var(--ink-primary)] flex items-center justify-between">
        <div class="flex items-center gap-3">
          <span class="font-mono-tab text-[12px] font-semibold tracking-[0.06em] uppercase">
            {shortcut('common.shortcuts', 'KEYBOARD INSTRUMENT MAP')}
          </span>
          <span class="font-zh-ui text-[12px] text-[var(--ink-secondary)]">
            {shortcut('shortcuts.subtitle', '输入态自动禁用单字母键 · 完整保留 macOS Option + a/o/u/s 变音输入')}
          </span>
        </div>
        <button
          type="button"
          onclick={onClose}
          aria-label={isSelfHost ? t('common.close', uiLocale) : undefined}
          class="font-mono-tab text-[11px] px-2 py-0.5 border border-[var(--ink-primary)] hover:bg-[var(--ink-primary)] hover:text-[var(--bg-paper)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
        >
          ESC
        </button>
      </div>

      <!-- Body -->
      <div class:dialog-body={isSelfHost} class="p-5 overflow-y-auto grid grid-cols-2 gap-5">
        {#each sections as sec (sec.title)}
          <div class="border-t border-[var(--ink-primary)] pt-2.5">
            <h3 class="font-zh-ui text-[11px] uppercase tracking-[0.06em] text-[var(--ink-secondary)] mb-2.5">
              {sec.title}
            </h3>
            <dl class="space-y-2">
              {#each sec.items as row (row.key)}
                <div class="flex items-baseline justify-between gap-3 text-[12.5px]">
                  <dt class="font-mono-tab text-[11px] px-1.5 py-0.5 bg-[var(--bg-focus)] border border-[var(--rule-soft)] whitespace-nowrap text-[var(--ink-primary)]">
                    {row.key}
                  </dt>
                  <dd class="font-zh-ui text-[12.5px] text-[var(--ink-secondary)] text-right">
                    {row.desc}
                  </dd>
                </div>
              {/each}
            </dl>
          </div>
        {/each}
      </div>

      <!-- Footer: One-click JSON export + Auth state -->
      <div class:dialog-footer={isSelfHost} class="px-5 py-3 bg-[var(--bg-inset)] border-t border-[var(--ink-primary)] flex items-center justify-between gap-4">
        <div class="flex items-center gap-3">
          {#if !auth.canWrite}
            <a
              href={auth.loginUrl}
              class="font-zh-ui text-[11px] px-3 py-1.5 border border-[var(--ink-primary)] bg-[var(--bg-focus)] hover:bg-[var(--ink-primary)] hover:text-[var(--bg-paper)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
            >
              {t('shortcuts.login', uiLocale)}
            </a>
          {:else}
            <span class="font-mono-tab text-[11px] text-[var(--ink-secondary)]">
              {auth.username?.toUpperCase() || shortcut('shortcuts.signedIn', 'SIGNED IN')} · {shortcut('shortcuts.privateSync', 'PRIVATE SYNC ACTIVE')}
            </span>
          {/if}
          {#if exportNote}
            <span class="font-zh-ui text-[12px] text-[var(--ink-primary)]">{exportNote}</span>
          {/if}
        </div>

        <button
          type="button"
          disabled={exporting}
          onclick={handleExportJson}
          class="font-zh-ui text-[12px] font-medium px-3.5 py-1.5 bg-[var(--ink-primary)] text-[var(--bg-paper)] enabled:hover:bg-[var(--signal-red)] disabled:bg-[var(--bg-focus)] disabled:text-[var(--ink-primary)] disabled:cursor-not-allowed transition-colors duration-[var(--motion-mechanical)] ease-linear"
        >
          {t(exporting ? 'shortcuts.exporting' : 'shortcuts.export', uiLocale)}
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .selfhost-dialog {
    overflow-wrap: anywhere;
  }
  .dialog-header {
    height: auto;
    min-height: 40px;
    padding-block: 8px;
    gap: 12px;
  }
  .dialog-header, .dialog-footer {
    flex-shrink: 0;
  }
  @media (width < 720px) {
    .dialog-body {
      grid-template-columns: 1fr;
    }
    .dialog-header > div, .dialog-footer {
      flex-direction: column;
      align-items: flex-start;
      gap: 6px;
    }
  }
</style>
