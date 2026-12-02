/**
 * Where a range of a text node's characters sits: what a Highlighter laid on the drawing's
 * own writing covers. Everything is measured in the frame the writing is laid out in
 * ({@link textLayout}), where each line is an upright row and each glyph an upright box, so
 * a node turned or scaled on the page is its pose's business and nothing here changes.
 *
 * The glyphs are the ones the renderer paints ({@link glyphSpans}): tabs reach to their
 * stops, and a grapheme is never split.
 */
import type { FrameRect } from "../model/frames.ts";
import type { Scene } from "../model/scene.ts";
import type { Point, Shape, Transform } from "../model/shapes.ts";
import { obbCorners, toLocal } from "./geometry.ts";
import { type GlyphSpan, TEXT_LINE_HEIGHT, lineGlyphs, textLayout, textLayoutScale } from "./measure.ts";

/** A text node's writing as laid out, line by line. */
export interface TextRows {
  /** The frame the writing is laid out in, in page space. */
  pose: Transform;
  /** How many page units one unit of {@link pose} is. */
  scale: number;
  /** Each line's glyphs, in layout units. */
  glyphs: GlyphSpan[][];
  /** Each line's row: from the line's start to the end of its last glyph, one line advance
   *  deep. Rows tile down the node, so a band on one never reaches into the next. */
  rows: FrameRect[];
}

/** `shape`'s writing as it is painted. `shape` is resolved, its transform in page space. */
export function textRows(shape: Shape): TextRows {
  const { pose, fontSize, w } = textLayout(shape);
  const advance = fontSize * TEXT_LINE_HEIGHT;
  const glyphs = lineGlyphs(shape, fontSize, w);
  return {
    pose,
    scale: textLayoutScale(pose),
    glyphs,
    rows: glyphs.map((spans, i) => {
      const x = spans[0]?.x0 ?? 0;
      return { x, y: i * advance, w: (spans.at(-1)?.x1 ?? x) - x, h: advance };
    }),
  };
}

/** Whether `at` (layout units) is on the writing, or within `reach` of it. A node with
 *  nothing written in it has no writing to be on. */
export function onRows(text: TextRows, at: Point, reach: number): boolean {
  const written = text.rows.filter((row) => row.w > 0);
  if (written.length === 0) return false;
  const left = Math.min(...written.map((row) => row.x));
  const right = Math.max(...written.map((row) => row.x + row.w));
  const last = text.rows.at(-1)!;
  return at.x >= left - reach && at.x <= right + reach && at.y >= -reach && at.y <= last.y + last.h + reach;
}

/**
 * The caret a point `x` along a line (layout units) stands at: before the first glyph whose
 * middle is still ahead of it. What a text selection does, so a sweep takes a glyph once it
 * has crossed more than half of it.
 */
export function caretAt(spans: readonly GlyphSpan[], x: number): number {
  let i = 0;
  while (i < spans.length && x >= (spans[i]!.x0 + spans[i]!.x1) / 2) i++;
  return i;
}

/** The box glyphs `from` up to `to` of `line` fill, in layout units, or `null` for no glyph. */
export function rangeBox(text: TextRows, line: number, from: number, to: number): FrameRect | null {
  const spans = text.glyphs[line];
  const row = text.rows[line];
  if (!spans || !row) return null;
  const a = Math.max(0, Math.min(from, to));
  const b = Math.min(spans.length, Math.max(from, to));
  if (b <= a) return null;
  const x0 = spans[a]!.x0;
  const x1 = spans[b - 1]!.x1;
  return { x: x0, y: row.y, w: x1 - x0, h: row.h };
}

/** What `box` (layout units) covers of `line`: every glyph whose middle is inside it. */
export function textIn(text: TextRows, line: number, box: FrameRect): string {
  const spans = text.glyphs[line] ?? [];
  return spans
    .filter((span) => {
      const mid = (span.x0 + span.x1) / 2;
      return mid >= box.x && mid <= box.x + box.w;
    })
    .map((span) => span.text)
    .join("");
}

/** How far a band's corners may sit off a node's rows and still be upright on them, in the
 *  node's layout units: rounding through two poses, not a band at a slant. */
const UPRIGHT_SLACK = 0.5;

/** `shape`'s box in the layout frame `pose`, or `null` where it does not sit upright there. */
export function boxOn(pose: Transform, shape: Shape): FrameRect | null {
  const [a, b, c, d] = obbCorners(shape).map((p) => toLocal(pose, p.x, p.y)) as [
    Point,
    Point,
    Point,
    Point,
  ];
  const upright =
    Math.abs(a.y - b.y) <= UPRIGHT_SLACK &&
    Math.abs(b.x - c.x) <= UPRIGHT_SLACK &&
    Math.abs(c.y - d.y) <= UPRIGHT_SLACK &&
    Math.abs(d.x - a.x) <= UPRIGHT_SLACK;
  if (!upright) return null;
  const x = Math.min(a.x, c.x);
  const y = Math.min(a.y, c.y);
  return { x, y, w: Math.max(a.x, c.x) - x, h: Math.max(a.y, c.y) - y };
}

/**
 * The highlights laid on text node `id`'s writing: on the same frame as the node, upright
 * on its rows and inside them. What goes when the node does, since a band over writing
 * that is gone marks nothing.
 */
export function bandsOnText(scene: Scene, id: string): string[] {
  const node = scene.resolvedShape(id);
  if (!node || node.deleted || node.type !== "text") return [];
  const text = textRows(node);
  const widest = Math.max(0, ...text.rows.map((row) => row.w));
  const last = text.rows.at(-1);
  if (!last || widest <= 0) return [];
  const bottom = last.y + last.h;
  return scene
    .resolvedShapes()
    .filter((shape) => shape.type === "highlight" && shape.parentId === node.parentId)
    .filter((shape) => {
      const box = boxOn(text.pose, shape);
      if (!box) return false;
      const midY = box.y + box.h / 2;
      return midY >= 0 && midY <= bottom && box.x >= -UPRIGHT_SLACK && box.x + box.w <= widest + UPRIGHT_SLACK;
    })
    .map((shape) => shape.id);
}
