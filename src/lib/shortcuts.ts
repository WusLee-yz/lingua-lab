// ============================================================================
// Global Keyboard Shortcut & Input Focus Guard (设计方案.md §4.7)
// Ironclad rules:
// 1. When focus is inside ANY input / textarea / select / contenteditable, ALL
//    single-letter shortcuts are strictly disabled.
// 2. NEVER hijack Option/Alt + a/o/u/s (must remain compatible with user's
//    macOS umlaut / ß input plugin).
// 3. Alt + H is permitted inside dictation/cloze inputs for H · PEEK.
// ============================================================================

const PROTECTED_UMLAUT_KEYS = new Set(['a', 'o', 'u', 's', 'ä', 'ö', 'ü', 'ß']);

export function isEditableElement(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * Returns true if the keyboard event belongs to macOS Option/Alt + a/o/u/s
 * umlaut input and MUST NEVER be intercepted or prevented.
 */
export function isProtectedUmlautCombo(e: KeyboardEvent): boolean {
  if (!e.altKey || e.ctrlKey || e.metaKey) return false;
  const key = e.key.toLowerCase();
  const code = e.code;
  if (PROTECTED_UMLAUT_KEYS.has(key)) return true;
  return code === 'KeyA' || code === 'KeyO' || code === 'KeyU' || code === 'KeyS';
}

/**
 * Checks whether an event is Alt+H (for peeking while inside an input).
 * Uses e.code === 'KeyH' because on macOS Option+H produces '˙'.
 */
export function isAltHCombo(e: KeyboardEvent): boolean {
  return !e.isComposing && !e.defaultPrevented && !isProtectedUmlautCombo(e)
    && e.altKey && !e.ctrlKey && !e.metaKey && (e.code === 'KeyH' || e.key.toLowerCase() === 'h');
}

/** Leave Tab navigation, Shift+Enter line breaks and IME confirmation to the editor. */
export function dictationAction(e: KeyboardEvent): 'replay' | 'submit' | null {
  if (e.key !== 'Enter' || e.isComposing || e.defaultPrevented || e.altKey || e.metaKey || e.shiftKey) return null;
  return e.ctrlKey ? 'replay' : 'submit';
}

/**
 * Helper to check if a single-key shortcut should fire (not in input, no modifiers).
 */
export function canFireSingleKey(e: KeyboardEvent): boolean {
  if (e.isComposing || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return false;
  const activation = e.key === ' ' || e.key === 'Enter';
  const reserved = (target: EventTarget | null) => isEditableElement(target) || (
    activation && typeof HTMLElement !== 'undefined' && target instanceof HTMLElement
    && (target.tagName === 'BUTTON' || target.tagName === 'A' || target.tagName === 'SUMMARY')
  );
  return !reserved(e.target) && !e.composedPath().some(reserved);
}

/**
 * Insert a German special character at the active cursor position of an input/textarea.
 */
export function insertCharAtCursor(
  el: HTMLInputElement | HTMLTextAreaElement | null,
  char: string,
  onUpdate: (nextValue: string) => void,
): void {
  if (!el) return;
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  const next = el.value.slice(0, start) + char + el.value.slice(end);
  onUpdate(next);
  requestAnimationFrame(() => {
    el.focus();
    const pos = start + char.length;
    el.setSelectionRange(pos, pos);
  });
}
