import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canFireSingleKey, dictationAction, insertCharAtCursor, isAltHCombo, isEditableElement, isProtectedUmlautCombo } from '../src/lib/shortcuts';

class TestElement extends EventTarget {
  constructor(
    readonly tagName: string,
    readonly type = '',
    readonly isContentEditable = false,
  ) {
    super();
  }
}

function keyboardEvent(overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    key: 'h',
    code: 'KeyH',
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    defaultPrevented: false,
    target: new TestElement('DIV'),
    composedPath: () => [],
    ...overrides,
  } as KeyboardEvent;
}

beforeEach(() => vi.stubGlobal('HTMLElement', TestElement));
afterEach(() => vi.unstubAllGlobals());

describe('dictation editor', () => {
  it('replays with Ctrl+Enter and submits with Enter', () => {
    expect(dictationAction(keyboardEvent({ key: 'Enter', ctrlKey: true }))).toBe('replay');
    expect(dictationAction(keyboardEvent({ key: 'Enter' }))).toBe('submit');
  });

  it.each([
    { key: 'Tab' }, { key: 'Tab', shiftKey: true }, { key: 'Enter', shiftKey: true },
    { key: 'Enter', isComposing: true }, { key: 'Enter', ctrlKey: true, isComposing: true },
    { key: 'Enter', defaultPrevented: true }, { key: 'Enter', metaKey: true },
    { key: 'Enter', ctrlKey: true, altKey: true },
  ])('preserves browser input for %o', (event) => {
    expect(dictationAction(keyboardEvent(event))).toBeNull();
  });
});

describe('shortcut focus and modifier guards', () => {
  it.each([
    new TestElement('INPUT', 'text'),
    new TestElement('INPUT', 'search'),
    new TestElement('INPUT', 'password'),
    ...['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'file', 'date', 'number']
      .map(type => new TestElement('INPUT', type)),
    new TestElement('TEXTAREA'),
    new TestElement('SELECT'),
    new TestElement('SPAN', '', true),
  ])('guards editable focus (%s)', (target) => {
    expect(isEditableElement(target)).toBe(true);
    expect(canFireSingleKey(keyboardEvent({ target }))).toBe(false);
  });

  it.each([' ', 'Enter'])('leaves %j to focused buttons and links', (key) => {
    const target = new TestElement('BUTTON');
    expect(canFireSingleKey(keyboardEvent({ key, target }))).toBe(false);
    expect(canFireSingleKey(keyboardEvent({ key, composedPath: () => [new TestElement('A')] }))).toBe(false);
    expect(canFireSingleKey(keyboardEvent({ key }))).toBe(true);
    expect(canFireSingleKey(keyboardEvent({ key: 'r', target }))).toBe(true);
  });

  it('guards an input inside a shadow root and tolerates a missing DOM', () => {
    const input = new TestElement('INPUT', 'text');
    expect(canFireSingleKey(keyboardEvent({ composedPath: () => [input] }))).toBe(false);
    vi.stubGlobal('HTMLElement', undefined);
    expect(isEditableElement(null)).toBe(false);
    expect(canFireSingleKey(keyboardEvent({ target: null }))).toBe(true);
  });

  it('allows plain letters outside editors, including Shift for the global ? shortcut', () => {
    expect(canFireSingleKey(keyboardEvent())).toBe(true);
    expect(canFireSingleKey(keyboardEvent({ key: '?', code: 'Slash', shiftKey: true }))).toBe(true);
  });

  it.each(['altKey', 'ctrlKey', 'metaKey', 'isComposing', 'defaultPrevented'] as const)(
    'leaves the normal handler alone when %s is set',
    (modifier) => expect(canFireSingleKey(keyboardEvent({ [modifier]: true }))).toBe(false),
  );

  it.each(['a', 'o', 'u', 's', 'Ä', 'Ö', 'Ü', 'ß'])('protects the Alt-produced character %s', (key) => {
    const event = keyboardEvent({ altKey: true, key, code: '' });
    expect(isProtectedUmlautCombo(event)).toBe(true);
    expect(canFireSingleKey(event)).toBe(false);
    expect(isAltHCombo(event)).toBe(false);
  });

  it.each(['KeyA', 'KeyO', 'KeyU', 'KeyS'])('protects physical %s on an Option dead key', (code) => {
    const event = keyboardEvent({ altKey: true, key: 'Dead', code, shiftKey: true });
    expect(isProtectedUmlautCombo(event)).toBe(true);
    expect(canFireSingleKey(event)).toBe(false);
  });

  it.each([['˙', 'KeyH'], ['H', '']])('allows the dedicated Alt+H peek inside an input (%s)', (key, code) => {
    const target = new TestElement('TEXTAREA');
    const event = keyboardEvent({ key, code, target, altKey: true });
    expect(isAltHCombo(event)).toBe(true);
    expect(canFireSingleKey(event)).toBe(false);
  });

  it('ignores plain H, other modifiers and active text composition for the Alt+H handler', () => {
    expect(isAltHCombo(keyboardEvent())).toBe(false);
    for (const modifier of ['ctrlKey', 'metaKey', 'isComposing']) {
      expect(isAltHCombo(keyboardEvent({ altKey: true, [modifier]: true }))).toBe(false);
    }
  });
});

describe('German character buttons', () => {
  it('replaces selected text and restores the caret after rendering', () => {
    const focus = vi.fn();
    const setSelectionRange = vi.fn();
    const input = { value: 'Grusse', selectionStart: 2, selectionEnd: 5, focus, setSelectionRange };
    let render: FrameRequestCallback | undefined;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { render = callback; });
    const update = vi.fn();

    insertCharAtCursor(input as unknown as HTMLInputElement, 'üß', update);
    expect(update).toHaveBeenCalledWith('Grüße');
    expect(focus).not.toHaveBeenCalled();
    render?.(0);
    expect(focus).toHaveBeenCalledOnce();
    expect(setSelectionRange).toHaveBeenCalledWith(4, 4);
  });

  it('does nothing without an active field', () => {
    const update = vi.fn();
    insertCharAtCursor(null, 'ä', update);
    expect(update).not.toHaveBeenCalled();
  });
});
