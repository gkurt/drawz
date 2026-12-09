/**
 * What the Eraser takes away, as geometry. The eraser is a disc dragged over the page; its
 * footprint is a chain of discs close enough together to stand in for the swept capsule.
 * Each kind of shape loses ink in its own way, and every way keeps the model closed: a
 * stroke is split into strokes, an outline records the spans cut out of it
 * ({@link OutlineCut}), writing is split into words. Nothing here touches the scene; the
 * gesture that does lives in `controller/carve.ts`.
 *
 * Erasing is judged against the ink's centerline: a segment is gone where the disc reaches
 * its middle. A graze that only clips the edge of the ribbon leaves it whole, since a
 * polyline cannot say "nicked".
 */
import { cutsOf, mergeCuts, type OutlineCut } from '#src/model/cuts.ts';
import { multiply, translation } from '#src/model/matrix.ts';
import type { BoxGeometry, Point, SegmentGeometry, Shape, StrokeGeometry, TextGeometry } from '#src/model/shapes.ts';
import { cornerRadius, fromStrokePoints, textFaceOf, toStrokePoints } from '#src/model/shapes.ts';
import { applyTransform, bounds, pageSegment, scaleFree, segmentPolyline, toLocal } from './geometry.ts';
import { lineGlyphs, TEXT_LINE_HEIGHT, textBox, textLayout, textLayoutScale } from './measure.ts';

/** The eraser's radius (logical) for a brush size: wider than the pen at the same setting,
 *  since a hand erases in sweeps and draws in lines. */
export function eraserRadius(size: number): number {
  return Math.max(2, size * 2);
}

/** The discs standing in for the sweep from `from` to `to`: at most `r / 2` apart, so the
 *  chain differs from the capsule by under a thirtieth of the radius. `to` is included,
 *  `from` is not, since it was the previous sweep's end. */
export function sweep(from: Point, to: Point, r: number): Point[] {
  const len = Math.hypot(to.x - from.x, to.y - from.y);
  const steps = Math.max(1, Math.ceil(len / (r / 2)));
  const out: Point[] = [];
  for (let i = 1; i <= steps; i++) {
    const s = i / steps;
    out.push({ x: from.x + (to.x - from.x) * s, y: from.y + (to.y - from.y) * s });
  }
  return out;
}

/** Whether any disc comes near the shape at all: the coarse test before the exact one. */
export function nearShape(shape: Shape, discs: readonly Point[], r: number): boolean {
  const b = bounds(shape);
  const reach = r + shape.style.size / 2 + 1;
  return discs.some((d) => d.x >= b.minX - reach && d.x <= b.maxX + reach && d.y >= b.minY - reach && d.y <= b.maxY + reach);
}

/** The span of `a→b` (as fractions of the way) inside the disc at `c`, or null. */
function segmentInDisc(a: Point, b: Point, c: Point, r: number): [number, number] | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const fx = a.x - c.x;
  const fy = a.y - c.y;
  const qa = dx * dx + dy * dy;
  if (qa === 0) return fx * fx + fy * fy <= r * r ? [0, 1] : null;
  const qb = 2 * (fx * dx + fy * dy);
  const qc = fx * fx + fy * fy - r * r;
  const disc = qb * qb - 4 * qa * qc;
  if (disc < 0) return null;
  const root = Math.sqrt(disc);
  const s0 = (-qb - root) / (2 * qa);
  const s1 = (-qb + root) / (2 * qa);
  if (s1 < 0 || s0 > 1) return null;
  return [Math.max(0, s0), Math.min(1, s1)];
}

/** The spans of each segment of `pts` covered by the discs, merged, indexed by segment. */
function coveredPerSegment(pts: readonly Point[], discs: readonly Point[], r: number): OutlineCut[][] {
  const out: OutlineCut[][] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const spans: OutlineCut[] = [];
    for (const d of discs) {
      const span = segmentInDisc(a, b, d, r);
      if (span) spans.push(span);
    }
    out.push(mergeCuts(spans));
  }
  return out;
}

/**
 * The spans of a parameterised outline the discs cover, in the outline's parameter: `u[i]`
 * is the parameter at `pts[i]`. The eraser's cuts for a rule-drawn shape.
 */
export function coveredSpans(pts: readonly Point[], u: readonly number[], discs: readonly Point[], r: number): OutlineCut[] {
  const per = coveredPerSegment(pts, discs, r);
  const out: OutlineCut[] = [];
  per.forEach((spans, i) => {
    const u0 = u[i]!;
    const u1 = u[i + 1]!;
    for (const [s0, s1] of spans) out.push([u0 + (u1 - u0) * s0, u0 + (u1 - u0) * s1]);
  });
  return mergeCuts(out);
}

/** A point `s` of the way from `a` to `b`, pressure and time interpolated where both ends have them. */
function lerp(a: Point, b: Point, s: number): Point {
  const p: Point = { x: a.x + (b.x - a.x) * s, y: a.y + (b.y - a.y) * s };
  if (a.p !== undefined && b.p !== undefined) p.p = a.p + (b.p - a.p) * s;
  if (a.t !== undefined && b.t !== undefined) p.t = a.t + (b.t - a.t) * s;
  return p;
}

function length(pts: readonly Point[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  return len;
}

/** `pts` less its first `amount` of length, or empty when it is shorter than that. */
function trimFront(pts: Point[], amount: number): Point[] {
  if (amount <= 0) return pts;
  let left = amount;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    if (seg > left) return [lerp(a, b, left / seg), ...pts.slice(i)];
    left -= seg;
  }
  return [];
}

/** Ink shorter than this is dust, not a piece. */
const DUST = 0.5;

/**
 * Split a polyline where the discs cross it. Each surviving run is returned as its own
 * point list; `null` when nothing was touched, so a caller can tell "untouched" from "one
 * piece". A run's cut ends are pulled back by `trim`, the ink's half width: the renderer
 * caps a stroke with a half-disc, and without the pullback the cap would poke past the
 * eraser's edge, and two translucent caps meeting at a cut would darken. Original ends are
 * left where they were. A lone point is a dot, gone if a disc reaches it.
 */
export function carvePolyline(pts: readonly Point[], discs: readonly Point[], r: number, trim: number): Point[][] | null {
  if (pts.length === 0) return null;
  if (pts.length === 1) {
    const p = pts[0]!;
    return discs.some((d) => Math.hypot(d.x - p.x, d.y - p.y) <= r) ? [] : null;
  }
  const per = coveredPerSegment(pts, discs, r);
  if (per.every((spans) => spans.length === 0)) return null;
  const runs: { pts: Point[]; startCut: boolean; endCut: boolean }[] = [];
  let cur: Point[] = [pts[0]!];
  let startCut = false;
  const close = (endCut: boolean) => {
    runs.push({ pts: cur, startCut, endCut });
  };
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const spans = per[i]!;
    if (spans.length === 0) {
      cur.push(b);
      continue;
    }
    for (const [s0, s1] of spans) {
      if (s0 > 0) cur.push(lerp(a, b, s0));
      close(true);
      cur = [lerp(a, b, s1)];
      startCut = true;
    }
    const last = spans[spans.length - 1]![1];
    if (last < 1) cur.push(b);
  }
  close(false);
  const out: Point[][] = [];
  for (const run of runs) {
    let kept = run.pts;
    if (run.startCut) kept = trimFront(kept, trim);
    if (run.endCut) kept = trimFront(kept.slice().reverse(), trim).reverse();
    if (kept.length < 2 || length(kept) < DUST) continue;
    out.push(kept);
  }
  return out;
}

/** An outline as a polyline with the outline's parameter at each vertex. */
export interface ParamOutline {
  pts: Point[];
  u: number[];
}

/** How finely an ellipse is walked for erasing. Coverage is exact per segment, so this only
 *  bounds how far the walk strays from the curve. */
const ELLIPSE_WALK = 128;

/** How many steps a rounded corner is walked in. */
const CORNER_WALK = 8;

/**
 * A `w`×`h` rectangle's outline in local space, each side a quarter of the way round. With
 * a corner radius each quarter is a side and the corner after it, the walk starting where
 * the top-left corner's curve ends; the radius is held to half the shorter side.
 */
export function rectOutline(w: number, h: number, radius = 0): ParamOutline {
  const r = Math.min(radius, Math.abs(w) / 2, Math.abs(h) / 2);
  if (r > 0) return roundedOutline(w, h, r);
  return {
    pts: [
      { x: 0, y: 0 },
      { x: w, y: 0 },
      { x: w, y: h },
      { x: 0, y: h },
      { x: 0, y: 0 },
    ],
    u: [0, 0.25, 0.5, 0.75, 1],
  };
}

function roundedOutline(w: number, h: number, r: number): ParamOutline {
  const dx = r * (w < 0 ? -1 : 1);
  const dy = r * (h < 0 ? -1 : 1);
  // Each side's straight run and the centre of the corner that follows it, clockwise.
  const sides: [Point, Point, Point][] = [
    [
      { x: dx, y: 0 },
      { x: w - dx, y: 0 },
      { x: w - dx, y: dy },
    ],
    [
      { x: w, y: dy },
      { x: w, y: h - dy },
      { x: w - dx, y: h - dy },
    ],
    [
      { x: w - dx, y: h },
      { x: dx, y: h },
      { x: dx, y: h - dy },
    ],
    [
      { x: 0, y: h - dy },
      { x: 0, y: dy },
      { x: dx, y: dy },
    ],
  ];
  const arc = (Math.PI / 2) * r;
  const pts: Point[] = [sides[0]![0]];
  const u: number[] = [0];
  for (let k = 0; k < 4; k++) {
    const [s, e, c] = sides[k]!;
    const next = sides[(k + 1) % 4]![0];
    const straight = Math.hypot(e.x - s.x, e.y - s.y);
    const span = straight + arc;
    const at = (d: number) => k / 4 + (span > 0 ? d / span : 0) / 4;
    pts.push(e);
    u.push(at(straight));
    for (let i = 1; i <= CORNER_WALK; i++) {
      const th = (i / CORNER_WALK) * (Math.PI / 2);
      const cos = Math.cos(th);
      const sin = Math.sin(th);
      pts.push({ x: c.x + (e.x - c.x) * cos + (next.x - c.x) * sin, y: c.y + (e.y - c.y) * cos + (next.y - c.y) * sin });
      u.push(at(straight + (arc * i) / CORNER_WALK));
    }
  }
  pts[pts.length - 1] = sides[0]![0];
  u[u.length - 1] = 1;
  return { pts, u };
}

/** A segment's flattened path with the fraction of its length at each vertex. */
export function segmentOutline(a: Point, b: Point, curve?: SegmentGeometry['curve'], bends?: readonly Point[] | null): ParamOutline {
  const pts = segmentPolyline(a, b, curve, bends);
  const total = length(pts);
  const u: number[] = [0];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    acc += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
    u.push(total > 0 ? acc / total : i / (pts.length - 1));
  }
  u[u.length - 1] = 1;
  return { pts, u };
}

/**
 * Where a rule-drawn shape's outline runs on the page, with its parameter: a rectangle
 * clockwise from its top-left corner, an ellipse by angle from three o'clock (the parameter
 * `ellipse()` takes), a segment by the fraction of its length from `a`. `null` for a kind
 * that has no outline to cut.
 */
export function paramOutline(shape: Shape): ParamOutline | null {
  switch (shape.type) {
    case 'rect': {
      // Walked at its page size, so its corners are round however it was stretched.
      const g = shape.geometry as BoxGeometry;
      const { pose, sx, sy } = scaleFree(shape.transform);
      const local = rectOutline(g.w * sx, g.h * sy, cornerRadius(shape.style));
      return { pts: local.pts.map((p) => applyTransform(pose, p.x, p.y)), u: local.u };
    }
    case 'ellipse': {
      const g = shape.geometry as BoxGeometry;
      const cx = g.w / 2;
      const cy = g.h / 2;
      const rx = Math.abs(g.w) / 2;
      const ry = Math.abs(g.h) / 2;
      const pts: Point[] = [];
      const u: number[] = [];
      for (let i = 0; i <= ELLIPSE_WALK; i++) {
        const t = i / ELLIPSE_WALK;
        const a = t * Math.PI * 2;
        pts.push(applyTransform(shape.transform, cx + rx * Math.cos(a), cy + ry * Math.sin(a)));
        u.push(t);
      }
      return { pts, u };
    }
    case 'arrow': {
      const seg = pageSegment(shape);
      return seg ? segmentOutline(seg.a, seg.b, seg.curve, seg.bends) : null;
    }
    case 'stroke':
    case 'text':
    case 'highlight':
    case 'image':
    case 'counter':
    case 'mosaic':
    case 'ruler':
    case 'spotlight':
    case 'magnifier':
    case 'note':
    case 'stamp':
    default:
      return null;
  }
}

/** The point at parameter `u` of an outline, by linear interpolation along its walk. */
export function outlinePoint(o: ParamOutline, u: number): Point {
  const n = o.pts.length;
  if (n === 0) return { x: 0, y: 0 };
  if (u <= o.u[0]!) return o.pts[0]!;
  for (let i = 1; i < n; i++) {
    if (u <= o.u[i]!) {
      const span = o.u[i]! - o.u[i - 1]!;
      return lerp(o.pts[i - 1]!, o.pts[i]!, span > 0 ? (u - o.u[i - 1]!) / span : 0);
    }
  }
  return o.pts[n - 1]!;
}

/** The part of an outline between parameters `u0` and `u1`, as a polyline. */
export function outlineSlice(o: ParamOutline, u0: number, u1: number): Point[] {
  const out: Point[] = [outlinePoint(o, u0)];
  for (let i = 0; i < o.pts.length; i++) {
    const at = o.u[i]!;
    if (at > u0 && at < u1) out.push(o.pts[i]!);
  }
  out.push(outlinePoint(o, u1));
  return out;
}

/** The cuts a shape already wears, whichever kind it is. */
export function shapeCuts(shape: Shape): OutlineCut[] {
  return cutsOf(shape.geometry as BoxGeometry | SegmentGeometry);
}

/** The key naming one glyph of a text node: its line and its place on it. */
function glyphKey(line: number, index: number): string {
  return `${line}:${index}`;
}

/** The glyphs of a text node the discs reach, as {@link glyphKey}s. Measured in the frame
 *  the writing is laid out in, where a glyph is an upright box. */
export function hitGlyphs(shape: Shape, discs: readonly Point[], r: number): string[] {
  const g = shape.geometry as TextGeometry;
  const { pose, fontSize, w } = textLayout(shape);
  const scale = textLayoutScale(pose);
  const localR = r / scale;
  const glyphs = lineGlyphs(shape, fontSize, w);
  const lh = fontSize * TEXT_LINE_HEIGHT;
  const local = discs.map((d) => toLocal(pose, d.x, d.y));
  const hits: string[] = [];
  g.text.split('\n').forEach((_, li) => {
    const y0 = li * lh;
    const y1 = y0 + lh;
    // A line the discs stay clear of is skipped before its glyphs are measured.
    if (!local.some((d) => d.y >= y0 - localR && d.y <= y1 + localR)) return;
    glyphs[li]!.forEach((span, gi) => {
      const hit = local.some((d) => {
        const nx = Math.max(span.x0, Math.min(d.x, span.x1));
        const ny = Math.max(y0, Math.min(d.y, y1));
        return Math.hypot(d.x - nx, d.y - ny) <= localR;
      });
      if (hit) hits.push(glyphKey(li, gi));
    });
  });
  return hits;
}

/**
 * The text nodes that stand in for `shape` once the glyphs in `hits` are gone: one node per
 * run of surviving glyphs on a cut line, set on the same baseline at the same size, and one
 * node for each block of lines the eraser never reached. Every piece is an ordinary
 * unconstrained node in page space, ids left for the caller to mint. Whitespace at a
 * run's ends is dropped with the cut; a run of nothing but space is no piece at all.
 */
export function textPieces(shape: Shape, hits: ReadonlySet<string>): Shape[] {
  const g = shape.geometry as TextGeometry;
  const { pose, fontSize, w } = textLayout(shape);
  const lh = fontSize * TEXT_LINE_HEIGHT;
  const lines = g.text.split('\n');
  const glyphs = lineGlyphs(shape, fontSize, w);
  const face = textFaceOf(shape.style);
  const pieces: Shape[] = [];
  const piece = (text: string, x: number, y: number): Shape => ({
    id: '',
    type: 'text',
    transform: multiply(pose, translation(x, y)),
    geometry: { text, ...textBox(text, fontSize, undefined, face) },
    style: { ...shape.style, fontSize },
    z: shape.z,
    parentId: shape.parentId,
    transformInheritance: shape.transformInheritance,
    deleted: false,
  });
  // Lines the eraser never reached stay together, so a paragraph cut at one word does not
  // fall apart into a node per line.
  let block: string[] = [];
  let blockAt = 0;
  const flushBlock = () => {
    if (block.some((line) => line.trim().length > 0)) pieces.push(piece(block.join('\n'), 0, blockAt * lh));

    block = [];
  };
  lines.forEach((line, li) => {
    const spans = glyphs[li]!;
    const cut = spans.some((_, gi) => hits.has(glyphKey(li, gi)));
    if (!cut) {
      if (block.length === 0) blockAt = li;
      block.push(line);
      return;
    }
    flushBlock();
    let run: typeof spans = [];
    const flushRun = () => {
      // Whitespace at either end goes with the cut.
      let from = 0;
      let to = run.length;
      while (from < to && run[from]!.text.trim().length === 0) from++;
      while (to > from && run[to - 1]!.text.trim().length === 0) to--;
      if (to > from) {
        const kept = run.slice(from, to);
        pieces.push(piece(kept.map((s) => s.text).join(''), kept[0]!.x0, li * lh));
      }
      run = [];
    };
    spans.forEach((span, gi) => {
      // A tab ends a piece too: its stop is measured from the line's start, which a piece
      // placed further along would move.
      if (hits.has(glyphKey(li, gi)) || span.text === '\t') flushRun();
      else run.push(span);
    });
    flushRun();
  });
  flushBlock();
  return pieces;
}

/**
 * A highlight band cut into the bands that survive, or `null` where the discs missed it.
 * Judged along the band's centreline like any other ink, so erasing the middle of a
 * highlight leaves the two ends rather than trimming from wherever the box happens to
 * start.
 *
 * Every piece loses {@link HighlightGeometry.marked}: a shortened band no longer covers
 * the words it recorded, and half a sentence presented as the whole is worse than none.
 */
export function bandPieces(shape: Shape, discs: readonly Point[], r: number): Shape[] | null {
  const g = shape.geometry as BoxGeometry;
  // The long side is the one the writing ran along; the short one is the band's thickness.
  const longX = Math.abs(g.w) >= Math.abs(g.h);
  const length = longX ? g.w : g.h;
  const thick = longX ? g.h : g.w;
  if (length === 0 || thick === 0) return null;
  const at = (t: number): Point => (longX ? applyTransform(shape.transform, t, g.h / 2) : applyTransform(shape.transform, g.w / 2, t));
  const runs = carvePolyline([at(0), at(length)], discs, r, Math.abs(thick) / 2);
  if (runs === null) return null;
  const pieces: Shape[] = [];
  for (const run of runs) {
    const head = run[0];
    const tail = run[run.length - 1];
    if (!head || !tail) continue;
    const a = toLocal(shape.transform, head.x, head.y);
    const b = toLocal(shape.transform, tail.x, tail.y);
    const from = longX ? Math.min(a.x, b.x) : Math.min(a.y, b.y);
    const to = longX ? Math.max(a.x, b.x) : Math.max(a.y, b.y);
    if (to - from <= 0) continue;
    const geometry: BoxGeometry = longX ? { w: to - from, h: g.h } : { w: g.w, h: to - from };
    pieces.push({
      ...shape,
      transform: multiply(shape.transform, longX ? translation(from, 0) : translation(0, from)),
      geometry,
      pivot: null,
    });
  }
  return pieces;
}

/** A stroke piece: `shape` with `run` (page space) as its points, back in the stroke's own space. */
export function strokePiece(shape: Shape, run: readonly Point[]): Shape {
  return {
    ...shape,
    geometry: {
      points: toStrokePoints(
        run.map((p) => {
          const l = toLocal(shape.transform, p.x, p.y);
          const out: Point = { x: l.x, y: l.y };
          if (p.p !== undefined) out.p = p.p;
          if (p.t !== undefined) out.t = p.t;
          return out;
        }),
      ),
    },
    pivot: null,
  };
}

/** The page-space points of a stroke-shaped piece, pressure and timing kept, for carving it again. */
export function piecePoints(shape: Shape): Point[] {
  return fromStrokePoints((shape.geometry as StrokeGeometry).points).map((pt) => {
    const p = applyTransform(shape.transform, pt.x, pt.y);
    const out: Point = { x: p.x, y: p.y };
    if (pt.p !== undefined) out.p = pt.p;
    if (pt.t !== undefined) out.t = pt.t;
    return out;
  });
}
