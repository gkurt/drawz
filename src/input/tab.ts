/** The part of a text node's editor {@link typeTab} writes into: a `<textarea>`. */
export interface TabTarget {
  readonly selectionStart: number;
  readonly selectionEnd: number;
  setRangeText(replacement: string, start: number, end: number, selectionMode: 'end'): void;
  dispatchEvent(event: Event): boolean;
}

/**
 * Tab in a text node's editor writes a tab, as in any editor of writing, rather than taking
 * the caret out of the box mid-sentence. Shift+Tab and every chord are left alone, so the
 * keyboard can still leave. The `input` it raises is the one typing raises, so the node
 * follows as it does for any other character. Returns whether it took the key.
 */
export function typeTab(
  e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing' | 'preventDefault'>,
  ta: TabTarget,
): boolean {
  if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return false;
  e.preventDefault();
  ta.setRangeText('\t', ta.selectionStart, ta.selectionEnd, 'end');
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}
