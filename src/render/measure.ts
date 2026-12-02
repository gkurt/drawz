/**
 * What a `text` shape occupies, and where its lines sit. One module because three things
 * must agree to the pixel: the geometry the shape is stored with, the baselines the
 * renderer paints on, and the textarea a surface puts over the node to type into.
 */
import { decompose, scaleOf } from '#src/model/matrix.ts';
import {
  HAND_FACE,
  isConstrainedText,
  type Shape,
  type TextAlign,
  textAlignOf,
  type TextFace,
  textFaceOf,
  type TextGeometry,
  type Transform,
} from '#src/model/shapes.ts';
import { scratchCanvas } from './canvas.ts';
import { loadTextFont } from './fonts.ts';
import { look } from './look.ts';

/** Line advance as a multiple of the font size, shared with every editor's `line-height`. */
export const TEXT_LINE_HEIGHT = 1.2;

/** The narrowest a text node's box gets, as a fraction of the font size: an empty node
 *  still has to be visible to the hit test while it is being typed into. */
const MIN_WIDTH_EM = 0.6;

/** The narrowest an empty box placed by a pen gets, as a fraction of the font size. Wide
 *  enough to write a word into: a caret's worth of box is somewhere to type, not somewhere
 *  to write by hand, and the box grows with the writing from there. */
export const PEN_MIN_WIDTH_EM = 6;

/** The size a text node with no `fontSize` is set at, from before the field existed. */
export const TEXT_DEFAULT_SIZE = 24;

/** The smallest a constrained node's text is ever set at: a box dragged smaller than one
 *  glyph still shows what is written in it, overflowing rather than vanishing. */
const MIN_FIT_SIZE = 2;

/** Average advance per character where nothing can measure (no DOM: tests), by face, and how much wider bold sets. Only ever sizes a box; nothing is
 *  painted from it. */
const ESTIMATED_ADVANCE: Record<TextFace['font'], number> = { hand: 0.5, sans: 0.55, mono: 0.6 };
const ESTIMATED_BOLD = 1.05;

function estimatedAdvance(face: TextFace): number {
  return ESTIMATED_ADVANCE[face.font] * (face.bold ? ESTIMATED_BOLD : 1);
}

/** The canvas font shorthand for a size and face, the one string both the renderer and an
 *  editor set. */
export function textFont(fontSize: number, face: TextFace = HAND_FACE): string {
  return `${face.bold ? 'bold ' : ''}${fontSize}px ${look().fonts[face.font]}`;
}

let measurer: CanvasRenderingContext2D | null | undefined;

/** A context kept only to measure. `null` where the runtime has no canvas. */
function measuringContext(): CanvasRenderingContext2D | null {
  if (measurer !== undefined) return measurer;
  measurer = null;
  try {
    measurer = scratchCanvas(1, 1)?.getContext('2d') ?? null;
    if (!measurer && typeof OffscreenCanvas !== 'undefined')
      measurer = new OffscreenCanvas(1, 1).getContext('2d') as CanvasRenderingContext2D | null;
  } catch {
    measurer = null;
  }
  return measurer;
}

/** How many spaces apart tab stops are: the editor's `tab-size`, so the caret after a tab
 *  stands where the canvas paints the next glyph. */
export const TEXT_TAB_SIZE = 4;

/** A stretch of one line with no tab in it, and where it starts on the line. */
export interface LineRun {
  text: string;
  x: number;
}

/**
 * Where a tab starting at `x` ends: the next stop, every {@link TEXT_TAB_SIZE} spaces from
 * the line's start, or the one after it when the next is under half a space away. That is
 * how a browser sets a tab in the textarea typed into, so the caret agrees with the paint.
 */
export function tabStop(x: number, space: number): number {
  const stride = TEXT_TAB_SIZE * space;
  if (!(stride > 0)) return x;
  let reach = stride - (x % stride);
  if (reach < space / 2) reach += stride;
  return x + reach;
}

/** `line` laid out round its tabs: the runs between them and where the line ends. */
function layTabs(line: string, measure: (s: string) => number): { runs: LineRun[]; width: number } {
  const space = measure(' ');
  const runs: LineRun[] = [];
  let x = 0;
  line.split('\t').forEach((text, i) => {
    if (i > 0) x = tabStop(x, space);
    if (text.length === 0) return;
    runs.push({ text, x });
    x += measure(text);
  });
  return { runs, width: x };
}

/**
 * The pieces a line is handed to a canvas in. A canvas sets a tab as one space, so a line
 * with tabs is cut at them and each run placed at its stop ({@link tabStop}); `measure` is
 * the advance of a string in the font being painted, asked only when there is a tab.
 */
export function lineRuns(line: string, measure: (s: string) => number): LineRun[] {
  return line.includes('\t') ? layTabs(line, measure).runs : [{ text: line, x: 0 }];
}

/** How far one line reaches, tabs included ({@link lineRuns}). */
export function lineWidth(line: string, measure: (s: string) => number): number {
  return line.includes('\t') ? layTabs(line, measure).width : measure(line);
}

/** The widest line of `text` set at `fontSize`, in logical units. */
export function textWidth(text: string, fontSize: number, face: TextFace = HAND_FACE): number {
  const lines = text.split('\n');
  const ctx = measuringContext();
  if (ctx) ctx.font = textFont(fontSize, face);
  const measure = ctx ? (s: string) => ctx.measureText(s).width : (s: string) => s.length * fontSize * estimatedAdvance(face);
  let widest = 0;
  for (const line of lines) widest = Math.max(widest, lineWidth(line, measure));
  return widest;
}

/** One glyph of a laid-out line and where it sits, in the units its font size is given in. */
export interface GlyphSpan {
  text: string;
  x0: number;
  x1: number;
}

/**
 * Where each glyph of one line sits, measured in the font the renderer paints with, so a
 * cut through the writing lands between the glyphs the user sees. Cut on grapheme
 * clusters: an emoji or a letter with a mark on it is one glyph, never half of one. Without
 * a canvas (tests) the average advance stands in.
 */
export function glyphSpans(line: string, fontSize: number, face: TextFace = HAND_FACE): GlyphSpan[] {
  const ctx = measuringContext();
  if (ctx) ctx.font = textFont(fontSize, face);
  const measure = ctx ? (s: string) => ctx.measureText(s).width : (s: string) => graphemes(s).length * fontSize * estimatedAdvance(face);
  const out: GlyphSpan[] = [];
  // Where the run being measured starts: a tab restarts it at its stop ({@link lineRuns}).
  let start = 0;
  let prefix = '';
  let x0 = 0;
  for (const glyph of graphemes(line)) {
    if (glyph === '\t') {
      const x1 = tabStop(x0, measure(' '));
      out.push({ text: glyph, x0, x1 });
      start = x1;
      prefix = '';
      x0 = x1;
      continue;
    }
    prefix += glyph;
    // The prefix's advance rather than the glyph's own, so kerning across the run is kept.
    const x1 = start + measure(prefix);
    out.push({ text: glyph, x0, x1 });
    x0 = x1;
  }
  return out;
}

/** How far a line is set in from its box's left edge: none left-set, half its spare room
 *  centred, all of it right-set. `free` is the box's width less the line's. */
export function alignIndent(free: number, align: TextAlign): number {
  return align === 'left' ? 0 : free * (align === 'center' ? 0.5 : 1);
}

/**
 * Each line of a text node's writing glyph by glyph, where the renderer sets it: in the
 * node's face, at `fontSize`, and in from the box's left edge by its alignment. In the
 * units of its layout frame ({@link textLayout}), where `w` is the box's width.
 */
export function lineGlyphs(shape: Shape, fontSize: number, w: number): GlyphSpan[][] {
  const face = textFaceOf(shape.style);
  const align = textAlignOf(shape.style);
  return (shape.geometry as TextGeometry).text.split('\n').map((line) => {
    const spans = glyphSpans(line, fontSize, face);
    if (align === 'left') return spans;
    const at = alignIndent(w - textWidth(line, fontSize, face), align);
    return spans.map((s) => ({ ...s, x0: s.x0 + at, x1: s.x1 + at }));
  });
}

function graphemes(s: string): string[] {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    return Array.from(seg.segment(s), (part) => part.segment);
  }
  return Array.from(s);
}

/** The box a text node wears: as wide as its widest line and as tall as its lines, so a
 *  text shape is never bigger than the text in it. `minEm` is the floor an empty one is
 *  held to, which is a hand's business rather than the text's ({@link PEN_MIN_WIDTH_EM}). */
export function textBox(
  text: string,
  fontSize: number,
  minEm: number = MIN_WIDTH_EM,
  face: TextFace = HAND_FACE,
): { w: number; h: number } {
  const lines = text.split('\n').length;
  return {
    w: Math.max(textWidth(text, fontSize, face), fontSize * minEm),
    h: lines * fontSize * TEXT_LINE_HEIGHT,
  };
}

/**
 * The size a text node's own font size names: for an unconstrained node what its glyphs
 * are set at, for a constrained one the largest they may ever be set at.
 */
export function fontSizeOf(shape: Shape): number {
  return shape.style.fontSize ?? TEXT_DEFAULT_SIZE;
}

/**
 * The largest size `text` can be set at and still sit inside a `w`x`h` box, never above
 * `max`. Advance is linear in the size, so the width bound comes from one measurement
 * rather than a search. Lines break only where the text does, here as everywhere else.
 */
export function fitFontSize(text: string, w: number, h: number, max: number, face: TextFace = HAND_FACE): number {
  const lines = text.split('\n').length;
  const byHeight = h / (lines * TEXT_LINE_HEIGHT);
  const widest = textWidth(text, max, face);
  const byWidth = widest > 0 ? (max * w) / widest : max;
  return Math.max(MIN_FIT_SIZE, Math.min(max, byHeight, byWidth));
}

/**
 * How a text node's writing is laid out: the frame to draw it in, the box it fills in that
 * frame, and the size it is set at there. One answer, so the renderer, an editor and a
 * measurement cannot disagree about which space the writing lives in.
 *
 * A constrained node's box is the user's to reshape, so the writing is laid out in page
 * space and its frame carries the node's place and turn but not its scale — a box dragged
 * wider than tall changes what fits in it, never the shape of the letters. An unconstrained
 * node's box is measured from its writing, so it stays in the node's own space and scales
 * with it whole.
 */
export function textLayout(shape: Shape): {
  pose: Transform;
  w: number;
  h: number;
  fontSize: number;
} {
  const g = shape.geometry as TextGeometry;
  const max = fontSizeOf(shape);
  const t = shape.transform;
  if (!isConstrainedText(shape)) return { pose: t, w: g.w, h: g.h, fontSize: max };
  const { sx, sy } = scaleOf(t);
  const fx = Number.isFinite(sx) && sx > 0 ? sx : 1;
  const fy = Number.isFinite(sy) && sy > 0 ? sy : 1;
  const w = g.w * fx;
  const h = g.h * fy;
  return {
    pose: [t[0] / fx, t[1] / fx, t[2] / fy, t[3] / fy, t[4], t[5]],
    w,
    h,
    fontSize: fitFontSize(g.text, w, h, max, textFaceOf(shape.style)),
  };
}

/** How many page units one unit of a text node's layout frame is: its own scale, or 1 for
 *  a constrained node, whose writing is already laid out in the page's space. */
export function textLayoutScale(pose: Transform): number {
  const { sx } = scaleOf(pose);
  return Number.isFinite(sx) && sx > 0 ? sx : 1;
}

/** The size a text node's glyphs are painted at in page space: what an editor laid over
 *  the node sets, since it sits in the page's space and not the node's. Never above the
 *  node's own font size, whatever a constrained box has been resized to. */
export function textPageSize(shape: Shape): number {
  const { pose, fontSize } = textLayout(shape);
  return fontSize * textLayoutScale(pose);
}

/** The narrowest an editor gets, as a fraction of the font size: an empty box is still
 *  something to aim at, and the first character does not land in a sliver. */
const EDITOR_MIN_EM = 2;

/** Room past the last glyph for the caret to stand in, as a fraction of the font size. A
 *  box exactly as wide as its text scrolls sideways to reveal the caret at the end of a
 *  line, which takes every glyph off the ones the canvas is painting. */
const EDITOR_CARET_EM = 0.2;

/**
 * The page-space box an editor covers a text node with: a constrained node's is the box
 * itself, since the writing is fitted into it and can never leave it; an unconstrained
 * one's is what is written, so the dashed edge says how wide the node really is. `angle`
 * is the node's own turn, in radians about that box's top-left, which is where the editor
 * is placed — a box typed into at a slant has to sit at the slant its glyphs are painted at.
 */
export function textEditorBox(shape: Shape): {
  fontSize: number;
  w: number;
  h: number;
  angle: number;
  face: TextFace;
  align: TextAlign;
  /** How much of `w` is room past the writing rather than the writing's box: what a centred
   *  or right-set editor keeps out of its lines, so they sit where the canvas sets them. */
  spare: number;
} {
  const layout = textLayout(shape);
  const s = textLayoutScale(layout.pose);
  const fontSize = layout.fontSize * s;
  const angle = decompose(layout.pose).rotation;
  const face = textFaceOf(shape.style);
  const align = textAlignOf(shape.style);
  if (isConstrainedText(shape)) return { fontSize, w: layout.w * s, h: layout.h * s, angle, face, align, spare: 0 };

  const lines = (shape.geometry as TextGeometry).text.split('\n').length;
  const w = Math.max(layout.w * s, fontSize * EDITOR_MIN_EM) + fontSize * EDITOR_CARET_EM;
  return {
    fontSize,
    w,
    h: lines * fontSize * TEXT_LINE_HEIGHT,
    angle,
    face,
    align,
    spare: w - layout.w * s,
  };
}

/** First baselines already measured, by the CSS pixel size they were measured at. Dropped
 *  once the look's faces land, since what was measured before them was the fallback's. */
const baselines = new Map<string, number | null>();
/** The faces whose landing is awaited. */
let awaitingFont = '';

/**
 * Where the DOM actually puts the first baseline of a line box set at `cssSize`, or `null`
 * with no DOM to ask. A zero-sized inline-block sits on the baseline, so its top edge is
 * the baseline. Only cached once the face it measured is the one that will be painted; a
 * fallback face's metrics cached before the webfont lands would never be corrected.
 */
function domBaseline(cssSize: number, face: TextFace): number | null {
  const faces = Object.values(look().fonts).join('|');
  if (awaitingFont !== faces) {
    awaitingFont = faces;
    void loadTextFont().then(() => baselines.clear());
  }
  const size = Math.round(cssSize * 100) / 100;
  const key = textFont(size, face);
  const seen = baselines.get(key);
  if (seen !== undefined) return seen;
  let found: number | null = null;
  try {
    if (typeof document !== 'undefined' && document.body != null) {
      const box = document.createElement('div');
      box.style.cssText =
        `position:absolute;left:-9999px;top:0;visibility:hidden;white-space:pre;margin:0;` +
        `padding:0;border:0;font:${key};line-height:${size * TEXT_LINE_HEIGHT}px;`;
      const probe = document.createElement('span');
      probe.style.cssText = 'display:inline-block;width:0;height:0;';
      box.append(document.createTextNode('Mg'), probe);
      document.body.append(box);
      const at = probe.getBoundingClientRect().top - box.getBoundingClientRect().top;
      box.remove();
      if (Number.isFinite(at)) found = at;
    }
  } catch {
    found = null;
  }
  baselines.set(key, found);
  return found;
}

/**
 * How far below a line box's top its baseline sits, in the units `fontSize` is given in.
 * `px` is how many CSS pixels one of those units is: a font's metrics are quantised to
 * whole pixels at the size they are taken at, so metrics read at a small logical size and
 * then scaled up land the glyphs well off the caret — the error grows with the scale, and
 * that is what put small text above its own line. Asked of the DOM at the size the editor
 * will lay out at, which is the only answer that agrees with the caret by construction;
 * the canvas's own metrics answer where there is no DOM (tests, `golden.gen.ts`).
 */
export function baselineOffset(ctx: CanvasRenderingContext2D, fontSize: number, px = 1, face: TextFace = HAND_FACE): number {
  const measured = px > 0 ? domBaseline(fontSize * px, face) : null;
  if (measured !== null) return measured / px;
  const m = ctx.measureText('Mg');
  const ascent = Number.isFinite(m.fontBoundingBoxAscent) ? m.fontBoundingBoxAscent : fontSize * 0.8;
  const descent = Number.isFinite(m.fontBoundingBoxDescent) ? m.fontBoundingBoxDescent : fontSize * 0.2;
  return (fontSize * TEXT_LINE_HEIGHT - (ascent + descent)) / 2 + ascent;
}

/**
 * The style a surface must give the textarea it types a text node into: the canvas's own
 * font and line box, no padding or border to shift the first glyph off the origin, and no
 * wrapping, since the renderer breaks lines only where the text does. Tab stops are the
 * renderer's ({@link TEXT_TAB_SIZE}). `fontSize` is in CSS px (the node's font size through
 * the viewport), and the caller places and colours it.
 */
export function textEntryStyle(
  fontSize: number,
  face: TextFace = HAND_FACE,
  align: TextAlign = 'left',
  spare = 0,
): {
  font: string;
  lineHeight: string;
  padding: string;
  border: string;
  whiteSpace: 'pre';
  overflow: 'hidden';
  boxSizing: 'border-box';
  resize: 'none';
  tabSize: string;
  textAlign: TextAlign;
} {
  return {
    font: textFont(fontSize, face),
    lineHeight: `${fontSize * TEXT_LINE_HEIGHT}px`,
    // The room past the writing kept out of the lines, so a centred or right-set line sits
    // in the box the canvas sets it in rather than the wider one typed into.
    padding: align === 'left' ? '0' : `0 ${spare}px 0 0`,
    border: 'none',
    whiteSpace: 'pre',
    overflow: 'hidden',
    boxSizing: 'border-box',
    resize: 'none',
    tabSize: String(TEXT_TAB_SIZE),
    textAlign: align,
  };
}
