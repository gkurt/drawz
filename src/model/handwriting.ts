/**
 * Reading a written word back as text: the other half of {@link ./recognize.ts}, which
 * gives up on handwriting because no geometry turns a wobble into a letter. Nothing here
 * reads anything; a recognizer does, reached through the app's
 * {@link ControllerHooks.readHandwriting}. This is the arithmetic on either side of that
 * call, which must be identical wherever it runs.
 *
 * The unit is the run: the strokes the engine already groups as one mark, a word and its
 * crossings and dots (`RUN_GAP_MS`, `RUN_REACH`). Replacing one word at a time is a gesture the user can aim.
 */
import { textBox } from '#src/render/measure.ts';
import type { Bounds } from './shapes.ts';

/** Where the text that replaces a run of ink goes, and how big it is set. */
export interface Written {
  /** One line. A recognizer that saw two gets them joined: a run is one mark. */
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fontSize: number;
}

/** The smallest text worth putting on a screen, in logical page units. Under this the recognizer was reading noise. */
const MIN_SIZE = 8;
/**
 * A reading has to contain a letter or a digit, or the ink stays ink. Handed a mark it
 * cannot read, a recognizer answers with the punctuation the strokes resemble, as sure as
 * of a real word (a hand-drawn `G` comes back as `(,)`). Landing that costs the user their mark; leaving it costs nothing.
 */
const WRITING = /\p{L}|\p{N}/u;
/** The largest, so a stray recognition of a box's edge cannot produce a word across the whole screen. */
const MAX_SIZE = 240;

/**
 * How the recognized `text` should be set to stand where `box` of ink stood, or `null` when
 * it should not be set. The size comes from the ink, not the text: a word written large is
 * meant large, and a written lowercase word spans ascenders and descenders, which is what a
 * font's em is. Newlines and runs of spaces collapse (a run is one mark); a reading with no letter or digit is refused (see {@link WRITING}).
 */
export function written(text: string, box: Bounds): Written | null {
  const one = text.replace(/\s+/g, ' ').trim();
  if (one.length === 0) return null;
  if (!WRITING.test(one)) return null;
  const w = box.maxX - box.minX;
  const h = box.maxY - box.minY;
  if (!(w > 0) || !(h > 0)) return null;
  if (h < MIN_SIZE || h > MAX_SIZE) return null;
  const fontSize = h;
  // The box is the text's, not the ink's, so a written word and a typed one are the same
  // shape ({@link textBox}). Only where it starts comes from the ink.
  return { text: one, x: box.minX, y: box.minY, ...textBox(one, fontSize), fontSize };
}
