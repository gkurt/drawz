/** Where a sample of the pointer is on the page, as a surface reads it off an event. */
export interface PointerSample {
  clientX: number;
  clientY: number;
  pressure: number;
}

/**
 * The samples a browser merged into this move before its own, oldest first: a pen or a fast
 * mouse reports several a frame, and the browser hands the page one move a frame carrying the
 * rest (`getCoalescedEvents`). Empty where the browser merges none or cannot say.
 */
export function mergedBefore(e: {
  getCoalescedEvents?: () => PointerSample[];
}): PointerSample[] {
  const all = e.getCoalescedEvents?.() ?? [];
  return all.slice(0, -1);
}
