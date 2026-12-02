/**
 * The Eraser's gesture: a disc dragged over the ink, taking away what it passes over
 * (`render/erase.ts` for the geometry). Nothing is written while the hand is down. The
 * gesture keeps what each touched shape has become and the renderer shows that in the
 * shape's place; the release commits it all as one batch and one undo entry, and Escape
 * drops it with nothing written. Committing per move, as the Deleter does, would re-send a
 * long stroke's remaining points at pointer rate and mint a fresh id each time, and the
 * log that replays to every joiner would carry all of it.
 */
import { cutsCoverAll, mergeCuts, type OutlineCut } from '#src/model/cuts.ts';
import { discMeetsBox, erasedCoversAll, erasedOf, type ErasedTrail } from '#src/model/erased.ts';
import { apply, invert } from '#src/model/matrix.ts';
import type { CounterGeometry, ImageGeometry, MosaicGeometry, Point, Shape } from '#src/model/shapes.ts';
import { asImageSource } from '#src/render/canvas.ts';
import {
  bandPieces,
  carvePolyline,
  coveredSpans,
  eraserRadius,
  hitGlyphs,
  nearShape,
  paramOutline,
  piecePoints,
  shapeCuts,
  strokePiece,
  sweep,
  textPieces,
} from '#src/render/erase.ts';
import { hitTest } from '#src/render/geometry.ts';
import { EMBEDDED_PX, openRaster, pixelDiscs, pngBytes, pngDataUrl, PREVIEW_PX, punch, type Raster } from '#src/render/raster.ts';
import type { OpBatch } from '#src/sync/ops.ts';
import { commit, deletePut, nextId, putOf } from './commit.ts';
import { record, renumberCounters } from './history.ts';
import { setSelection } from './select.ts';
import type { ControllerState, FieldPatch } from './state.ts';

/** What the gesture has made of one shape so far. */
export type Carved =
  /** Pieces standing in for it, in page space with placeholder ids: a split stroke, a cut word. */
  | { kind: 'pieces'; pieces: Shape[] }
  /** The shape itself, wearing these cuts. */
  | { kind: 'cuts'; cuts: OutlineCut[] }
  /** A picture with the pixels under the sweep gone, on a canvas its size (`render/raster.ts`). */
  | { kind: 'raster'; raster: Raster }
  /** A mosaic with these paths taken out of it, its own and the gesture's (`model/erased.ts`). */
  | { kind: 'erased'; trails: ErasedTrail[] }
  /** Nothing left of it. */
  | { kind: 'gone' };

export interface CarveGesture {
  /** The disc's radius, fixed at the press. */
  r: number;
  /** The last sample, which the next sweep runs from. */
  last: Point;
  touched: Map<string, Carved>;
  /** The glyphs erased from each text node so far, since a word is re-split from the original. */
  textHits: Map<string, Set<string>>;
  /** Counter numbers taken away, to renumber the survivors on release. */
  counterNs: number[];
  /** How many samples the gesture has had, the press the first. */
  step: number;
  /** The sample each mosaic's newest trail last ran to: a mosaic the last sample reached
   *  extends that trail, one it left and came back to starts another. */
  reached: Map<string, number>;
}

export function beginCarve(ctl: ControllerState, pt: Point): void {
  ctl.carve = {
    r: eraserRadius(ctl.palette.size),
    last: pt,
    touched: new Map(),
    textHits: new Map(),
    counterNs: [],
    step: 0,
    reached: new Map(),
  };
  carveDiscs(ctl, [pt], null);
}

/** The hand moved: erase along the way from the last sample. */
export function carveTo(ctl: ControllerState, pt: Point): void {
  const g = ctl.carve;
  if (!g) return;
  const discs = sweep(g.last, pt, g.r);
  const from = g.last;
  g.last = pt;
  carveDiscs(ctl, discs, from);
}

/** Erase `discs`, which run from `from` (null at the press) to the newest sample. */
function carveDiscs(ctl: ControllerState, discs: Point[], from: Point | null): void {
  const g = ctl.carve;
  if (!g || discs.length === 0) return;
  g.step += 1;
  for (const shape of ctl.scene.resolvedShapes()) {
    const state = g.touched.get(shape.id);
    if (state?.kind === 'gone') continue;
    if (shape.locked) continue;
    if (!nearShape(shape, discs, g.r)) continue;
    switch (shape.type) {
      case 'stroke': {
        // Carved incrementally: taking the new discs out of the current pieces is the same
        // set as taking every disc out of the original, and a piece already trimmed at a
        // cut is left with that end where it is.
        const current = state?.kind === 'pieces' ? state.pieces : [shape];
        const next: Shape[] = [];
        let changed = false;
        for (const piece of current) {
          const runs = carvePolyline(piecePoints(piece), discs, g.r, piece.style.size / 2);
          if (runs === null) {
            next.push(piece);
            continue;
          }
          changed = true;
          for (const run of runs) next.push(strokePiece(piece, run));
        }
        if (changed) g.touched.set(shape.id, withPreviewIds(shape.id, next));
        break;
      }
      case 'highlight': {
        // Carved incrementally, like a stroke: each sweep takes its discs out of the bands
        // left standing, so an earlier cut is not undone by a later one.
        const current = state?.kind === 'pieces' ? state.pieces : [shape];
        const next: Shape[] = [];
        let changed = false;
        for (const piece of current) {
          const pieces = bandPieces(piece, discs, g.r);
          if (pieces === null) {
            next.push(piece);
            continue;
          }
          changed = true;
          next.push(...pieces);
        }
        if (changed) g.touched.set(shape.id, withPreviewIds(shape.id, next));
        break;
      }
      case 'rect':
      case 'ellipse':
      case 'arrow': {
        const outline = paramOutline(shape);
        if (!outline) break;
        const spans = coveredSpans(outline.pts, outline.u, discs, g.r);
        if (spans.length === 0) break;
        const prior = state?.kind === 'cuts' ? state.cuts : shapeCuts(shape);
        const cuts = mergeCuts([...prior, ...spans]);
        // An outline wholly erased leaves nothing to see, unless a fill is still there.
        const filled = shape.type !== 'arrow' && !!shape.style.fill;
        g.touched.set(shape.id, cutsCoverAll(cuts) && !filled ? { kind: 'gone' } : { kind: 'cuts', cuts });
        break;
      }
      case 'text': {
        const hits = g.textHits.get(shape.id) ?? new Set<string>();
        const before = hits.size;
        for (const key of hitGlyphs(shape, discs, g.r)) hits.add(key);
        if (hits.size === before) break;
        g.textHits.set(shape.id, hits);
        g.touched.set(shape.id, withPreviewIds(shape.id, textPieces(shape, hits)));
        break;
      }
      case 'image': {
        // The pixels under the disc go, on a canvas that stands in for the picture until
        // the release bakes it. Only from the full picture: a peer still waiting for the
        // bytes has the preview alone, and baking that would throw the resolution away.
        const keeper = ctl.hooks.pictures;
        const images = keeper?.images();
        if (!keeper || !images) break;
        let raster = state?.kind === 'raster' ? state.raster : null;
        if (!raster) {
          const full = images.full(shape.geometry as ImageGeometry);
          raster = full ? openRaster(full) : null;
          if (!raster) break;
          g.touched.set(shape.id, { kind: 'raster', raster });
          images.hold(previewKey(shape.id), asImageSource(raster.canvas));
        }
        punch(raster, pixelDiscs(shape, raster, discs, g.r));
        break;
      }
      case 'mosaic': {
        // What the disc runs over is taken out of the redaction, and the picture shows there:
        // whatever redacts the picture leaves those pixels when it destroys the rest
        // (`model/erased.ts`).
        const box = boxFractions(shape, g.r);
        if (!box) break;
        if (!discs.some((d) => discMeetsBox(...box.at(d), box.rx, box.ry))) break;
        const trails = state?.kind === 'erased' ? state.trails : [...erasedOf(shape.geometry as MosaicGeometry)];
        const to = box.at(discs[discs.length - 1]!);
        const newest = trails[trails.length - 1];
        if (from && newest && g.reached.get(shape.id) === g.step - 1)
          trails[trails.length - 1] = { ...newest, points: [...newest.points, to] };
        else trails.push({ rx: box.rx, ry: box.ry, points: from ? [box.at(from), to] : [to] });

        g.reached.set(shape.id, g.step);
        g.touched.set(shape.id, { kind: 'erased', trails });
        break;
      }
      // A badge is a few units across, and a stamp, a lens or a spotlight is a rule with
      // nothing to split: any touch is the whole touch.
      case 'counter':
      case 'stamp':
      case 'magnifier':
      case 'spotlight': {
        if (discs.some((d) => hitTest(shape, d.x, d.y, g.r))) {
          g.touched.set(shape.id, { kind: 'gone' });
          if (shape.type === 'counter') g.counterNs.push((shape.geometry as CounterGeometry).n);
        }
        break;
      }
      // Notes and rulers stand in lists of their own, never among the ink walked here.
      case 'note':
      case 'ruler':
        break;
    }
  }
}

/** How finely a trail's points are kept, in steps per box: far below a pixel on any screen,
 *  and short enough that a long sweep does not bloat the op that carries it. */
const FRACTION_STEPS = 1e5;

/**
 * Page points as fractions of a mosaic's box (`[0, 0]` its top-left, `[1, 1]` its far
 * corner), and the eraser's disc of radius `r` in the same fractions: across and down its
 * own axes, as the box is scaled along them. Null for a box with no extent.
 */
function boxFractions(shape: Shape, r: number): { at: (p: Point) => [number, number]; rx: number; ry: number } | null {
  const { w, h } = shape.geometry as MosaicGeometry;
  const t = shape.transform;
  const sx = Math.hypot(t[0], t[1]) * Math.abs(w);
  const sy = Math.hypot(t[2], t[3]) * Math.abs(h);
  if (!(sx > 0 && sy > 0)) return null;
  const toLocal = invert(t);
  const keep = (v: number) => Math.round(v * FRACTION_STEPS) / FRACTION_STEPS;
  return {
    at: (p) => {
      const l = apply(toLocal, p.x, p.y);
      return [keep(l.x / w), keep(l.y / h)];
    },
    rx: r / sx,
    ry: r / sy,
  };
}

/** Pieces named for the renderer's benefit only; the release mints real ids. */
function withPreviewIds(id: string, pieces: Shape[]): Carved {
  if (pieces.length === 0) return { kind: 'gone' };
  return { kind: 'pieces', pieces: pieces.map((p, i) => ({ ...p, id: `${id}~${i}` })) };
}

/** The `src` a touched picture is shown under while the gesture runs. */
function previewKey(id: string): string {
  return `${PREVIEW_PREFIX}${id}`;
}

const PREVIEW_PREFIX = 'carve:';

/** Whether `shape` is a picture the eraser has in hand: its pixels are a canvas on this page
 *  alone, so a painter anywhere else would show it as it was before the gesture. */
export function isCarvePreview(shape: Shape): boolean {
  return shape.type === 'image' && (shape.geometry as ImageGeometry).src.startsWith(PREVIEW_PREFIX);
}

/** The canvases lent to the renderer are taken back. */
function releaseRasters(ctl: ControllerState, g: CarveGesture): void {
  const images = ctl.hooks.pictures?.images();
  if (!images) return;
  for (const [id, state] of g.touched) if (state.kind === 'raster') images.forget(previewKey(id));
}

/** Drop the gesture with nothing written. */
export function cancelCarve(ctl: ControllerState): void {
  const g = ctl.carve;
  ctl.carve = null;
  if (g) releaseRasters(ctl, g);
}

/**
 * Commit what the gesture did as one batch and one undo entry. A split shape is tombstoned
 * and its pieces created under fresh ids; a cut shape has its geometry patched under the
 * same id, so its anchors and attachment are untouched; a shape with nothing left is
 * tombstoned. Pieces go back into the original's own space and keep its frame.
 */
export function finishCarve(ctl: ControllerState): void {
  const g = ctl.carve;
  ctl.carve = null;
  if (!g) return;
  releaseRasters(ctl, g);
  if (g.touched.size === 0) return;
  const batch: OpBatch = [];
  const patches: FieldPatch[] = [];
  for (const [id, touched] of g.touched) {
    const stored = ctl.scene.get(id);
    if (!stored || stored.deleted) continue;
    // Asked once, at the release: a mosaic with nothing left standing goes the way a cut-through
    // outline does.
    const result: Carved = touched.kind === 'erased' && erasedCoversAll(touched.trails) ? { kind: 'gone' } : touched;
    if (result.kind === 'cuts' || result.kind === 'raster' || result.kind === 'erased') {
      const geometry =
        result.kind === 'cuts'
          ? { ...stored.geometry, cuts: result.cuts }
          : result.kind === 'erased'
            ? { ...stored.geometry, erased: result.trails }
            : bakedGeometry(ctl, stored.geometry as ImageGeometry, result.raster);
      // A picture that would not bake stays as it was; the rest of the sweep still lands.
      if (!geometry) continue;
      batch.push({ id, stamp: ctl.clock.tick(), fields: { geometry } });
      patches.push({ id, prev: { geometry: stored.geometry }, next: { geometry } });
      continue;
    }
    batch.push(deletePut(ctl, id, true));
    patches.push({ id, prev: { deleted: false }, next: { deleted: true } });
    if (result.kind === 'gone') continue;
    for (const piece of result.pieces) {
      const placed: Shape = {
        ...piece,
        id: nextId(ctl),
        transform: ctl.scene.toLocalTransform(id, piece.transform),
        parentId: stored.parentId,
        transformInheritance: stored.transformInheritance,
        anchors: null,
        pivot: null,
        deleted: false,
      };
      batch.push(putOf(ctl, placed, false));
      patches.push({ id: placed.id, prev: { deleted: true }, next: { deleted: false } });
    }
  }
  if (batch.length === 0) return;
  setSelection(
    ctl,
    ctl.selectedIds.filter((id) => !g.touched.has(id)),
  );
  // A run whose ink was cut is over; the next stroke starts its own.
  if (ctl.run?.ids.some((id) => g.touched.has(id))) ctl.run = null;
  commit(ctl, batch);
  record(ctl, [...patches, ...renumberCounters(ctl, g.counterNs)]);
}

/**
 * The picture as the eraser left it, named the way a placed picture is: a keeper stores the
 * PNG and the op carries a preview under the new hash; with no keeper the op carries the
 * picture itself. The canvas stands in for the hash until the keeper's copy resolves, so the
 * shape never drops to its preview on release. The old picture stays in the store: undo
 * names it again. Null where the canvas cannot be read back, and the picture is left as it was.
 */
function bakedGeometry(ctl: ControllerState, g: ImageGeometry, raster: Raster): ImageGeometry | null {
  const { blob: _old, ...rest } = g;
  const keeper = ctl.hooks.pictures;
  const type = 'image/png';
  let bytes: Uint8Array;
  try {
    bytes = pngBytes(raster);
  } catch {
    // A tainted canvas: the picture came from an origin the page may not read back. Nothing to name.
    return null;
  }
  const hash = keeper?.keep(bytes, type) ?? null;
  if (!hash) return { ...rest, src: pngDataUrl(raster, EMBEDDED_PX) };
  keeper?.images()?.holdBlob(hash, asImageSource(raster.canvas));
  return { ...rest, src: pngDataUrl(raster, PREVIEW_PX), blob: { hash, w: raster.w, h: raster.h, type } };
}

/** `shapes` (page space) with each touched shape shown as the gesture has left it. */
export function withCarve(ctl: ControllerState, shapes: Shape[]): Shape[] {
  const g = ctl.carve;
  if (!g || g.touched.size === 0) return shapes;
  return shapes.flatMap((shape) => {
    const state = g.touched.get(shape.id);
    if (!state) return [shape];
    switch (state.kind) {
      case 'gone':
        return [];
      case 'cuts':
        return [{ ...shape, geometry: { ...shape.geometry, cuts: state.cuts } }];
      case 'erased':
        return [{ ...shape, geometry: { ...shape.geometry, erased: state.trails } }];
      case 'raster': {
        // Drawn from the canvas the gesture lent the cache, under a `src` only it knows.
        const { blob: _blob, ...g } = shape.geometry as ImageGeometry;
        return [{ ...shape, geometry: { ...g, src: previewKey(shape.id) } }];
      }
      case 'pieces':
        return state.pieces;
    }
  });
}
