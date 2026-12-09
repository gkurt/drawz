import {
  comparePaint,
  type Geometry,
  type ImageGeometry,
  paintBand,
  type Shape,
  strokeLength,
  type StrokePoints,
  type TextGeometry,
  type Transform,
} from '#src/model/shapes.ts';
// Peers' live state and what the renderer reads each frame.
import { PointerHistory } from '#src/pointer/history.ts';
import { REMOTE_BEHIND_SECS } from '#src/pointer/style.ts';
import { eraserRadius } from '#src/render/erase.ts';
import type { LiveLayer, LivePointer } from '#src/render/live.ts';
import type { OpBatch, Provisional, TransformPreview } from '#src/sync/ops.ts';
import { ATTACH_HOVER_MS, ATTACH_LINGER_MS, runOpen } from './attach.ts';
import { absorbedByBand, laidBandShapes, nodeAim, reofferBand } from './band.ts';
import { withCarve } from './carve.ts';
import { adoptId, closeEditorOverNothing } from './commit.ts';
import { cropGhost } from './crop.ts';
import { ERASE_TOL } from './history.ts';
import { placeSlop } from './place.ts';
import { cancelStroke, readHeld } from './pointer.ts';
import { fadesRunning, hoverForRender, marqueeRect, selectionForRender, setSelection, syncFades } from './select.ts';
import { controlGrowth, type ControllerState, pointerStyleOf, type PreviewPlacement } from './state.ts';
import { heldFor, snap, SNAP_HOLD_MS } from './stroke.ts';
import { markedOut } from './threads.ts';

/** How long a remote cursor stays lit after its last sample (ms). */
const CURSOR_TTL_MS = 900;

/**
 * Drop the whole scene without authoring anything: the sync protocol's epoch reset. No
 * ops, no tombstones; the replacement arrives as remote ops. The id counters and clock
 * survive: old ids may exist in other sources' logs, and a stamp never moves backwards.
 */
export function resetScene(ctl: ControllerState): void {
  cancelStroke(ctl);
  setSelection(ctl, []);
  ctl.groupFrame = null;
  // A run holding these ids would try to re-home them on the next stroke.
  ctl.run = null;
  ctl.scene.reset();
  ctl.undoStack = [];
  ctl.redoStack = [];
  ctl.remoteTransforms.clear();
  ctl.remoteDrafts.clear();
  ctl.remoteProvisional.clear();
  ctl.hooks.onChange();
}

export function applyRemoteOps(ctl: ControllerState, batch: OpBatch): void {
  for (const op of batch) {
    ctl.clock.observe(op.stamp);
    // A "remote" batch can carry this author's own earlier ops (a backlog replay), and
    // the id counters must survive that like the clock does.
    adoptId(ctl, op.id);
  }
  const changed = ctl.scene.applyBatch(batch);
  closeEditorOverNothing(ctl);
  // A committed op supersedes any live preview for the same shape (covers a lost `done`).
  if (ctl.remoteTransforms.size > 0) for (const op of batch) for (const m of ctl.remoteTransforms.values()) m.delete(op.id);
  // Likewise for a live drag-shape draft.
  if (ctl.remoteDrafts.size > 0) for (const op of batch) ctl.remoteDrafts.delete(op.id);

  if (changed) ctl.hooks.onChange();
}

export function applyRemoteProvisional(ctl: ControllerState, p: Provisional): void {
  if (p.author === ctl.hooks.author) return;
  if (p.kind === 'shape') {
    if (p.done) ctl.remoteDrafts.delete(p.shape.id);
    else ctl.remoteDrafts.set(p.shape.id, p.shape);
  } else if (p.done || (p.from === undefined && p.points.xy.length === 0)) {
    ctl.remoteProvisional.delete(p.id);
  } else if (p.from !== undefined) {
    // What the trail gained. One whose start never arrived (this peer joined mid-stroke)
    // has nothing to add to, and shows when the stroke lands.
    const held = ctl.remoteProvisional.get(p.id);
    if (!held || strokeLength(held.points) < p.from) return;
    ctl.remoteProvisional.set(p.id, { ...p, from: undefined, points: gained(held.points, p.from, p.points) });
  } else {
    ctl.remoteProvisional.set(p.id, p);
  }
  ctl.hooks.onChange();
}

/** `held`'s first `from` samples followed by `more`. A channel either side lacks is dropped,
 *  since a column stands for every sample or none. */
function gained(held: StrokePoints, from: number, more: StrokePoints): StrokePoints {
  const out: StrokePoints = { xy: [...held.xy.slice(0, 2 * from), ...more.xy] };
  if (held.p && more.p) out.p = [...held.p.slice(0, from), ...more.p];
  if (held.t && more.t) out.t = [...held.t.slice(0, from), ...more.t];
  return out;
}

/**
 * A peer's pointer moved or changed kind. The press edge is derived from a stream that
 * only states the level, so a dropped sample costs one frame rather than a trail that
 * never starts or ends. `opts.color` absent takes the kind's.
 */
export function applyRemoteCursor(
  ctl: ControllerState,
  author: string,
  x: number,
  y: number,
  opts?: { kind?: string | null; down?: boolean; color?: string | null; pressure?: number },
): void {
  if (author === ctl.hooks.author) return;
  const now = performance.now();
  const style = pointerStyleOf(ctl, opts?.kind ?? null);
  const down = opts?.down ?? false;
  const pressure = opts?.pressure;
  const held = ctl.remoteCursors.get(author) ?? {
    x,
    y,
    color: '',
    kind: style.id,
    down: false,
    at: now,
    history: new PointerHistory(),
  };
  const secs = now / 1000;
  if (down !== held.down) held.history.push({ at: secs, kind: down ? 'down' : 'up', x, y, button: 'primary', mods: [] });
  else held.history.push({ at: secs, kind: 'move', x, y, pressure });

  held.x = x;
  held.y = y;
  held.kind = style.id;
  held.color = opts?.color || '';
  held.down = down;
  held.at = now;
  ctl.remoteCursors.set(author, held);
  ctl.hooks.onChange();
}

/** A peer's live placement preview. Each frame replaces that author's whole set; `done`
 *  drops it. Substituted by {@link shapesForRender} so the drag animates. */
export function applyRemoteTransform(ctl: ControllerState, frame: TransformPreview): void {
  if (frame.author === ctl.hooks.author) return;
  if (frame.done) {
    ctl.remoteTransforms.delete(frame.author);
  } else {
    const m = new Map<string, PreviewPlacement>();
    for (const e of frame.entries) m.set(e.id, { transform: e.transform, geometry: e.geometry });
    ctl.remoteTransforms.set(frame.author, m);
  }
  ctl.hooks.onChange();
}

/** The committed shapes to paint on the base layer, in page space, with any peer's
 *  in-flight preview substituted for the resolved transform (and span). A preview is
 *  already page-space, so it replaces rather than composes through the frame.
 *
 *  In-flight drafts that paint with the scene come along in paint position ({@link paintsWithScene}). */
export function shapesForRender(ctl: ControllerState): Shape[] {
  if (ctl.remoteTransforms.size === 0) {
    return withBandDrafts(
      ctl,
      withSceneDrafts(ctl, withCarve(ctl, withoutAbsorbed(ctl, withoutHeldWord(ctl, ctl.scene.resolvedShapes())))),
    );
  }
  const override = new Map<string, Transform>();
  const spans = new Map<string, Geometry>();
  for (const m of ctl.remoteTransforms.values()) {
    for (const [id, placement] of m) {
      override.set(id, placement.transform);
      if (placement.geometry) spans.set(id, placement.geometry);
    }
  }
  const shapes = withoutAbsorbed(ctl, withoutHeldWord(ctl, ctl.scene.resolvedShapes(override.size > 0 ? override : undefined)));
  if (spans.size === 0) return withBandDrafts(ctl, withSceneDrafts(ctl, withCarve(ctl, shapes)));
  return withBandDrafts(
    ctl,
    withSceneDrafts(
      ctl,
      withCarve(
        ctl,
        shapes.map((s) => {
          const geometry = spans.get(s.id);
          return geometry ? { ...s, geometry } : s;
        }),
      ),
    ),
  );
}

/**
 * `shapes` less the bands the highlighter in hand has grown over. They are still in the
 * scene — nothing is written until the lift — but the band being drawn already covers
 * them, and two translucent marks stacked read darker than one. Pulling the pen back off
 * a neighbour drops it from the list and it reappears where it was.
 */
export function withoutAbsorbed(ctl: ControllerState, shapes: Shape[]): Shape[] {
  const absorbed = absorbedByBand(ctl);
  if (absorbed.length === 0) return shapes;
  return shapes.filter((shape) => !absorbed.includes(shape.id));
}

/** `shapes` with the lines the highlighter gesture in hand covers other than the one under
 *  the pen ({@link laidBandShapes}) in paint position. They are not in the scene until the
 *  lift, and a sweep back up takes them away again, so they are drawn from the gesture each
 *  frame. */
export function withBandDrafts(ctl: ControllerState, shapes: Shape[]): Shape[] {
  const laid = laidBandShapes(ctl);
  if (laid.length === 0) return shapes;
  return [...shapes, ...laid].sort(comparePaint);
}

/**
 * The box this surface is marking out and has yet to fill: one the Text tool drew before
 * anything was written in it, one the Image tool is dragging out. An empty
 * box is an area the user is working in, not ink: it belongs to whoever is doing the
 * work, so it rides on the live layer and never reaches a peer. A tapped box has no area to
 * show and shows nothing, which is the behaviour this matches.
 */
function markedArea(ctl: ControllerState): Shape | null {
  const drafting = ctl.draft?.type === 'text' || ctl.draft?.type === 'image' ? ctl.draft : null;
  const writing = ctl.textEditing ? ctl.scene.resolvedShape(ctl.textEditing) : null;
  const shape = drafting ?? (writing?.type === 'text' ? writing : null);
  if (!shape) return null;
  if (shape.type === 'image') {
    const g = shape.geometry as ImageGeometry;
    return g.constrained && g.src.length === 0 ? shape : null;
  }
  const g = shape.geometry as TextGeometry;
  return g.constrained && g.text.length === 0 ? shape : null;
}

/** `shapes` less the ink a word shown under the held pen stands for: the word is the draft,
 *  and the ink comes back the moment the pen moves on ({@link readRun}). */
function withoutHeldWord(ctl: ControllerState, shapes: Shape[]): Shape[] {
  const word = ctl.heldWord;
  if (!word) return shapes;
  return shapes.filter((shape) => !word.ids.includes(shape.id));
}

/** `shapes` with any in-flight draft that paints under the ink merged at its paint position.
 *  Returned as-is when there is none, which is nearly every frame. */
export function withSceneDrafts(ctl: ControllerState, shapes: Shape[]): Shape[] {
  const drafts = sceneDrafts(ctl);
  if (drafts.length === 0) return shapes;
  return [...shapes, ...drafts].sort(comparePaint);
}

/**
 * Whether a draft paints with the scene rather than on the live layer over it: a spotlight
 * belongs under the ink ({@link paintBand}), and a mosaic hides the ink under it and a lens
 * enlarges it, which only the scene's canvas holds. On the live layer a spotlight's dim lay over every mark, and over
 * the dim the scene's spotlights already paint.
 */
export function paintsWithScene(draft: Shape): boolean {
  return draft.type === 'mosaic' || draft.type === 'magnifier' || paintBand(draft) < 2;
}

/** In-flight drafts that paint with the scene, local first; see {@link shapesForRender}. */
export function sceneDrafts(ctl: ControllerState): Shape[] {
  const out: Shape[] = [];
  if (ctl.draft && paintsWithScene(ctl.draft)) out.push(ctl.draft);
  for (const draft of ctl.remoteDrafts.values()) if (paintsWithScene(draft)) out.push(draft);

  return out;
}

/** The transient layer for this frame: local draft, peers' drafts and provisional
 *  strokes, pointers, and unexpired remote cursors. */
export function liveLayer(ctl: ControllerState): LiveLayer {
  const now = performance.now();
  const secs = now / 1000;
  const pointers: LivePointer[] = [];
  for (const [author, c] of ctl.remoteCursors) {
    if (now - c.at > CURSOR_TTL_MS) {
      ctl.remoteCursors.delete(author);
    } else {
      const style = pointerStyleOf(ctl, c.kind);
      c.history.trim(secs, style.keepSecs);
      // Drawn a little behind its latest sample, interpolated: a hand over a network
      // arrives in lurches.
      const at = c.history.smoothed(secs, REMOTE_BEHIND_SECS);
      pointers.push({
        kind: c.kind,
        history: c.history,
        keepSecs: style.keepSecs,
        atSecs: secs,
        x: at?.x ?? c.x,
        y: at?.y ?? c.y,
        color: c.color,
        marks: style.marks === true,
        articulated: style.articulated,
        clearance: style.clearance,
      });
    }
  }
  // The user's own chosen pointer, drawn as everyone watching sees it, over their
  // real OS pointer.
  const own = ctl.hooks.drawsOwnPointer === false ? null : ctl.pointer;
  if (own) {
    const style = pointerStyleOf(ctl, own);
    ctl.localHistory.trim(secs, style.keepSecs);
    const head = ctl.lastPoint;
    if (head) {
      pointers.push({
        kind: own,
        history: ctl.localHistory,
        keepSecs: style.keepSecs,
        atSecs: secs,
        x: head.x,
        y: head.y,
        color: ctl.localPointerColor,
        marks: style.marks === true,
        articulated: style.articulated,
        clearance: style.clearance,
      });
    }
  }
  // The aids this device placed, the one in hand on top: never with the scene, which is
  // what a still export and a video export bake ({@link isTransientType}).
  const rulers = ctl.scene.resolvedTransients();
  if (ctl.draft?.type === 'ruler') rulers.push(ctl.draft);
  return {
    // Mosaic and spotlight drafts paint with the scene; a ruler draft with the rulers.
    draft: !ctl.draft || paintsWithScene(ctl.draft) || ctl.draft.type === 'ruler' ? null : ctl.draft,
    drafts: [...ctl.remoteDrafts.values()].filter((s) => !paintsWithScene(s)),
    provisional: [...ctl.remoteProvisional.values()],
    // The Deleter's reach is fixed; the Eraser's is the size slider's.
    eraser: ctl.eraserAt
      ? {
          x: ctl.eraserAt.x,
          y: ctl.eraserAt.y,
          r: ctl.tool === 'deleter' ? ERASE_TOL * controlGrowth(ctl) : (ctl.carve?.r ?? eraserRadius(ctl.palette.size)),
        }
      : null,
    pointers,
    selection: selectionForRender(ctl),
    hover: hoverForRender(ctl),
    bandAim: nodeAim(ctl),
    // The Comment tool's area is marked out the way a selection is.
    marquee: ctl.marquee
      ? marqueeRect(ctl.marquee)
      : ctl.commentDrag
        ? markedOut(ctl.commentDrag.start, ctl.commentDrag.cur, placeSlop(ctl))
        : null,
    // Only while the gesture that snapped is still in hand.
    guides: ctl.xform || ctl.dragStart ? ctl.snapGuides : null,
    marked: markedArea(ctl),
    rulers,
    rulerSource: ctl.hooks.sourcePixels?.() ?? null,
    crop: cropGhost(ctl),
  };
}

/** Whether more frames are needed for time-based transient animation (a trail draining,
 *  a ladder's linger). The app keeps its redraw loop alive while this returns true. */
export function advanceTransient(ctl: ControllerState): boolean {
  const now = performance.now();
  // Before anything reads the fade: the loop has to be told it started to keep running.
  syncFades(ctl);
  // A still pen sends nothing, so only the frame loop can notice a pause. Asked once per
  // stroke-as-it-stands; the next move makes it a new question.
  // A band is not ink: holding still over a highlighted line must not read it as a
  // rectangle, or ask what the user's own highlight spells.
  const holding = ctl.strokePoints !== null && !ctl.snapTried && ctl.band === null;
  if (holding && heldFor(ctl, now) >= SNAP_HOLD_MS) {
    snap(ctl);
    // No shape: the hold asks what the writing says, without waiting for the lift.
    if (!ctl.snapped) readHeld(ctl);
  }
  // The ladder's linger only hides chrome, so it asks for one more frame rather than
  // reporting a change.
  if (ctl.attachStepAt !== null && now - ctl.attachStepAt > ATTACH_LINGER_MS) {
    ctl.attachStepAt = null;
    ctl.hooks.onChange();
  }
  // A pen's offer, the same way ({@link ATTACH_HOVER_MS}).
  if (ctl.penAt !== null && now - ctl.penAt > ATTACH_HOVER_MS) {
    ctl.penAt = null;
    ctl.hooks.onChange();
  }
  // And the border round the writing a Highlighter is over, for the same reason: a stylus
  // out of range stops reporting, so there is no "left the canvas" to listen for. A sweep
  // in hand keeps it — that band really does belong to that element, however long the
  // stroke lasts.
  if (ctl.bandAim !== null && ctl.band === null && now - ctl.bandAim.asked > ATTACH_HOVER_MS) {
    ctl.bandAim = null;
    // The rung was the paragraph because writing was under the pointer; with the offer gone
    // the ladder answers the ordinary way again.
    reofferBand(ctl);
  }
  // Keep repainting while a remote cursor is within its TTL, so once stale `liveLayer()`
  // prunes it and the next frame erases it.
  const secs = now / 1000;
  let cursorLive = false;
  for (const c of ctl.remoteCursors.values()) {
    if (now - c.at <= CURSOR_TTL_MS || pointerStyleOf(ctl, c.kind).animating(c.history, secs)) {
      cursorLive = true;
      break;
    }
  }
  // Only clock-driven parts ask for frames: a just-moved rung, a pen's offer, and a
  // stroke still waiting on its hold. Everything else schedules a frame from its event,
  // and asking while a session merely exists would spin an idle surface at frame rate.
  const waitingOnAHold = ctl.strokePoints !== null && !ctl.snapTried;
  // An open run's outline lapses on the clock too, and a hover offers no event to hide it on.
  const offeringRun = ctl.attach?.hovering === true && runOpen(ctl);
  const lingering = ctl.attachStepAt !== null || ctl.penAt !== null || waitingOnAHold || offeringRun;
  const own = ctl.pointer;
  const ownAnimating = own !== null && pointerStyleOf(ctl, own).animating(ctl.localHistory, secs);
  // The frame's controls grow and the ring comes up on the clock, so they ask for frames too.
  return ownAnimating || cursorLive || lingering || fadesRunning(ctl, now);
}
