import { type Controller, parseDocument, type Point, type SceneDocument } from '#src/index.ts';

const SVG_TYPE = 'image/svg+xml';

/** What came into the drawing from outside it, by a paste or a drop: pictures, and words. */
export interface Arrival {
  images: Blob[];
  text: string;
}

/** Puts a picture down at `at`, in `box` or at its own proportions, and answers the id it
 *  landed as, or null for one that would not decode. */
export type PlaceImage = (file: Blob, at: Point, box: { w: number; h: number } | null) => Promise<string | null>;

/** How things from outside land on a surface. */
export interface ArrivalOptions {
  /**
   * Reads the machine's clipboard, for a paste the drawing has nothing of its own for. Absent,
   * the page's `paste` event is read instead, which a webview sends only while something
   * editable has the focus: an app that can read its own clipboard answers here.
   */
  readClipboard?: () => Promise<Arrival | null>;
  /** Whether what is dropped on the drawing lands on it; true by default. */
  drop?: boolean;
}

/** The attribute the container wears while something droppable is held over the drawing,
 *  for the page's stylesheet to show where it would land. */
export const DROP_ATTR = 'data-drawzee-drop';

/** The pictures and words a paste or a drop carries. */
export function arrivalOf(data: DataTransfer): Arrival {
  return {
    images: [...data.files].filter((file) => file.type.startsWith('image/')),
    text: data.getData('text/plain'),
  };
}

/** Whether a drag holds something that could land. */
export function droppable(data: DataTransfer | null): boolean {
  return !!data && (data.types.includes('Files') || data.types.includes('text/plain'));
}

/** Whether a paste is the page's own: going into a field rather than onto the drawing. */
export function editable(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
}

/**
 * Put what arrived down at `at`, selected with the selection tool in hand: a paste's first
 * question is "not there, here". Pictures win over words when both came, one over the other.
 * An SVG, as a file or as the words of one, is a drawing where it keeps one, whose marks are
 * added to this one, and a picture otherwise. False when nothing landed.
 */
export async function land(controller: Controller, arrival: Arrival, at: Point, place: PlaceImage): Promise<boolean> {
  const files = arrival.images.length > 0 ? arrival.images : svgWords(arrival.text);
  if (files.length > 0) {
    // What landed last is what is held: a picture's id, or a drawing's marks, which
    // `insertDocument` holds itself.
    let held: string | true | null = null;
    for (const file of files) {
      const kept = file.type === SVG_TYPE ? keptDrawing(await file.text()) : null;
      if (kept && controller.insertDocument(kept, at).length > 0) held = true;
      else held = (await place(file, at, null)) ?? held;
    }
    if (held === null) return false;
    if (held !== true) controller.select(held);
    controller.setTool('select');
    return true;
  }
  if (arrival.text.trim() === '') return false;
  const id = controller.addText(at.x, at.y);
  controller.setText(id, arrival.text);
  controller.select(id);
  controller.setTool('select');
  return true;
}

/** Words that are an SVG document, as the file they would be: what an editor's "copy as
 *  SVG" puts on the clipboard. */
function svgWords(text: string): Blob[] {
  const t = text.trim();
  if (!/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(t)) return [];
  return [new Blob([t], { type: SVG_TYPE })];
}

/** The drawing an SVG keeps, or `null` for one that keeps none. */
function keptDrawing(svg: string): SceneDocument | null {
  try {
    return parseDocument(svg);
  } catch {
    return null;
  }
}
