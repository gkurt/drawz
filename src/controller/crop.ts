// Crop mode: one image held with its whole picture in view, the frame on the part it keeps.
import { apply, invert, multiply, scaleOf, translation } from "../model/matrix.ts";
import {
  type ImageCrop,
  type ImageGeometry,
  type Point,
  type Shape,
  type ShapeFields,
  type Transform,
  cornerRadius,
  isWholePicture,
} from "../model/shapes.ts";
import { type PictureRect, pictureFrame, pointInQuad, scaleFree } from "../render/geometry.ts";
import type { CropGhost, ResizeGrip, Selection, SelectionControl } from "../render/live.ts";
import { sourceSize } from "../render/raster.ts";
import { commit } from "./commit.ts";
import { type RoundBox, roundKnobs, roundLine } from "./corners.ts";
import { record } from "./history.ts";
import { controlAt, grownNow, handleTol, near, setSelection, wearsSides } from "./select.ts";
import { type ControllerState, type CropDrag, type CropPlacement, controlGrowth } from "./state.ts";

/** How far a grab may travel and still count as a tap (logical). */
const TAP_SLOP = 3;

/** The least a crop keeps on either side (logical): a frame narrower than its own handles
 *  could not be taken hold of again. */
const MIN_KEPT = 8;

/** Whether `shape` is a picture crop mode can hold: one with pixels, and not locked. */
export function canCrop(shape: Shape | null | undefined): shape is Shape {
  if (!shape || shape.type !== "image" || shape.locked) return false;
  return (shape.geometry as ImageGeometry).src !== "";
}

/** Hold `id` in crop mode, selected alone. Returns whether it is now being cropped. */
export function beginCrop(ctl: ControllerState, id: string): boolean {
  const shape = ctl.scene.resolvedShape(id);
  if (!canCrop(shape)) return false;
  if (ctl.cropId === id) return true;
  setSelection(ctl, [id]);
  ctl.cropId = id;
  ctl.hotControl = null;
  ctl.hoverIds = [];
  ctl.hooks.onChange();
  return true;
}

/** Leave crop mode, putting back a handle still in hand. Returns whether it was on. */
export function endCrop(ctl: ControllerState): boolean {
  if (ctl.cropId === null) return false;
  cancelCropDrag(ctl);
  ctl.cropId = null;
  ctl.hotControl = null;
  ctl.hooks.onChange();
  return true;
}

/** The image being cropped, page-space; crop mode ends quietly once it is gone or locked. */
function cropped(ctl: ControllerState): Shape | null {
  if (ctl.cropId === null) return null;
  const shape = ctl.scene.resolvedShape(ctl.cropId);
  if (canCrop(shape)) return shape;
  ctl.cropId = null;
  ctl.cropDrag = null;
  return null;
}

/** The picture's own size, which a box the user drew fits it by; not needed otherwise. */
function naturalOf(ctl: ControllerState, g: ImageGeometry): { w: number; h: number } | null {
  if (!g.constrained) return null;
  const source = ctl.hooks.pictures?.images()?.image(g);
  const size = source ? sourceSize(source) : null;
  return size ?? (g.blob ? { w: g.blob.w, h: g.blob.h } : null);
}

/** A rectangle of the picture's frame as page-space corners (TL, TR, BR, BL). */
function cornersOf(pose: Transform, r: PictureRect): [Point, Point, Point, Point] {
  return [
    apply(pose, r.x, r.y),
    apply(pose, r.x + r.w, r.y),
    apply(pose, r.x + r.w, r.y + r.h),
    apply(pose, r.x, r.y + r.h),
  ];
}

/** The frame crop mode wears: the kept part's box with a handle on each corner and side. */
export function cropFrame(ctl: ControllerState): Selection | null {
  const shape = cropped(ctl);
  if (!shape) return null;
  const { pose, kept } = pictureFrame(shape, naturalOf(ctl, shape.geometry as ImageGeometry));
  const corners = cornersOf(pose, kept);
  const round = keptRound(shape, pose, kept);
  const grip = ctl.cropDrag && ctl.cropDrag.grip !== "pan" ? ctl.cropDrag.grip : null;
  return {
    corners,
    handles: true,
    sides: wearsSides(corners),
    del: null,
    outlines: [],
    ends: null,
    hot: grip ?? ctl.hotControl,
    held: grip !== null,
    grown: grownNow(ctl, performance.now()),
    pivot: null,
    pivotGrab: false,
    tail: null,
    line: round ? roundLine(round) : null,
    knobs: round ? roundKnobs(round) : null,
    inner: null,
    round: null,
    spin: null,
    pinned: null,
  };
}

/** The kept part as the picture's rounded corners will draw it, laid out at its page size
 *  as the renderer does, or null for square corners. */
function keptRound(shape: Shape, pose: Transform, kept: PictureRect): RoundBox | null {
  const { pose: t, sx, sy } = scaleFree(pose);
  const w = kept.w * sx;
  const h = kept.h * sy;
  const r = Math.min(cornerRadius(shape.style), Math.abs(w) / 2, Math.abs(h) / 2);
  return r > 0 ? { x: kept.x * sx, y: kept.y * sy, w, h, r, oval: false, t } : null;
}

/** What the live layer shows of the whole picture while it is being cropped. */
export function cropGhost(ctl: ControllerState): CropGhost | null {
  const shape = cropped(ctl);
  if (!shape) return null;
  const g = shape.geometry as ImageGeometry;
  const { pose, kept, full } = pictureFrame(shape, naturalOf(ctl, g));
  const { crop: _crop, constrained: _constrained, ...whole } = g;
  return {
    picture: {
      ...shape,
      transform: multiply(pose, translation(full.x, full.y)),
      geometry: { ...whole, w: full.w, h: full.h },
    },
    kept: cornersOf(pose, kept),
  };
}

/** The whole picture's corners on the page, for a surface placing chrome clear of it. */
export function cropFullCorners(ctl: ControllerState): [Point, Point, Point, Point] | null {
  const shape = cropped(ctl);
  if (!shape) return null;
  const { pose, full } = pictureFrame(shape, naturalOf(ctl, shape.geometry as ImageGeometry));
  return cornersOf(pose, full);
}

/** The crop handle under `pt`, or null: what lights before a press takes it. */
export function cropControlAt(ctl: ControllerState, pt: Point): SelectionControl | null {
  const frame = cropFrame(ctl);
  return frame ? controlAt(pt, frame, handleTol(ctl), controlGrowth(ctl)) : null;
}

/** A press in crop mode: a handle moves an edge, the picture slides under the kept part, and a
 *  press off the picture ends the mode and is left to the tool. Returns whether it was taken. */
export function cropDown(ctl: ControllerState, pt: Point): boolean {
  const shape = cropped(ctl);
  if (!shape) return false;
  const stored = ctl.scene.get(shape.id);
  if (!stored) return false;
  const g = shape.geometry as ImageGeometry;
  const { pose, kept, full } = pictureFrame(shape, naturalOf(ctl, g));
  const control = cropControlAt(ctl, pt);
  const grip = control && isResizeGrip(control) ? control : null;
  if (!grip && !pointInQuad(pt, cornersOf(pose, full))) {
    endCrop(ctl);
    return false;
  }
  const orig: CropPlacement = {
    transform: [...stored.transform],
    geometry: { ...(stored.geometry as ImageGeometry) },
    pivot: stored.pivot ? { ...stored.pivot } : null,
  };
  ctl.cropDrag = {
    id: shape.id,
    grip: grip ?? "pan",
    grab: pt,
    moved: false,
    pose,
    kept,
    full,
    world: [...shape.transform],
    orig,
    last: orig,
  };
  ctl.hooks.onChange();
  return true;
}

function isResizeGrip(control: SelectionControl): control is ResizeGrip {
  return control.startsWith("corner") || control.startsWith("side");
}

/** Which edges of the kept part a grip pulls, as the frame counts corners and sides. */
function pulls(grip: ResizeGrip): { left: boolean; right: boolean; top: boolean; bottom: boolean } {
  return {
    left: grip === "corner0" || grip === "corner3" || grip === "side3",
    right: grip === "corner1" || grip === "corner2" || grip === "side1",
    top: grip === "corner0" || grip === "corner1" || grip === "side0",
    bottom: grip === "corner2" || grip === "corner3" || grip === "side2",
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), Math.max(lo, hi));
}

/** The kept part and the whole picture for the pointer at `pt`, in the grab's frame: a grip
 *  moves edges over a picture that stays put, a pan the picture under them, never past it. */
export function cropTo(drag: CropDrag, pt: Point): { kept: PictureRect; full: PictureRect } {
  const to = invert(drag.pose);
  const now = apply(to, pt.x, pt.y);
  const from = apply(to, drag.grab.x, drag.grab.y);
  const dx = now.x - from.x;
  const dy = now.y - from.y;
  const { kept, full } = drag;
  if (drag.grip === "pan") {
    return {
      kept,
      full: {
        ...full,
        x: clamp(full.x + dx, kept.x + kept.w - full.w, kept.x),
        y: clamp(full.y + dy, kept.y + kept.h - full.h, kept.y),
      },
    };
  }
  const { sx, sy } = scaleOf(drag.pose);
  const minX = MIN_KEPT / (sx || 1);
  const minY = MIN_KEPT / (sy || 1);
  const edge = pulls(drag.grip);
  let x0 = kept.x;
  let y0 = kept.y;
  let x1 = kept.x + kept.w;
  let y1 = kept.y + kept.h;
  if (edge.left) x0 = clamp(x0 + dx, full.x, x1 - minX);
  if (edge.right) x1 = clamp(x1 + dx, x0 + minX, full.x + full.w);
  if (edge.top) y0 = clamp(y0 + dy, full.y, y1 - minY);
  if (edge.bottom) y1 = clamp(y1 + dy, y0 + minY, full.y + full.h);
  return { kept: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, full };
}

/** The image as `kept` of `full`, page-space: the box is the kept part and the picture fills
 *  it, so a box the user drew becomes the picture's own; a pivot stays where it was. */
export function cropPlacement(drag: CropDrag, kept: PictureRect, full: PictureRect): CropPlacement {
  const transform = multiply(drag.pose, translation(kept.x, kept.y));
  const crop: ImageCrop = {
    x: (kept.x - full.x) / full.w,
    y: (kept.y - full.y) / full.h,
    w: kept.w / full.w,
    h: kept.h / full.h,
  };
  const { constrained: _constrained, crop: _crop, ...rest } = drag.orig.geometry;
  const geometry: ImageGeometry = { ...rest, w: kept.w, h: kept.h };
  if (!isWholePicture(crop)) geometry.crop = crop;
  const was = drag.orig.pivot;
  const at = was ? apply(drag.world, was.x, was.y) : null;
  return { transform, geometry, pivot: at ? apply(invert(transform), at.x, at.y) : null };
}

/** Follow the pointer with the handle in hand, previewing here and to peers. */
export function updateCropDrag(ctl: ControllerState, pt: Point): void {
  const drag = ctl.cropDrag;
  if (!drag) return;
  if (!drag.moved && near(pt, drag.grab, TAP_SLOP)) return;
  drag.moved = true;
  const { kept, full } = cropTo(drag, pt);
  const page = cropPlacement(drag, kept, full);
  drag.last = { ...page, transform: ctl.scene.toLocalTransform(drag.id, page.transform) };
  ctl.scene.applyPut({ id: drag.id, stamp: ctl.clock.tick(), fields: fieldsOf(drag, drag.last) });
  emitCropPreview(ctl, drag, page.transform, false);
  ctl.hooks.onChange();
}

/** Commit the drag as one op and one undo entry; a tap, or a handle put back, writes nothing. */
export function finishCropDrag(ctl: ControllerState): void {
  const drag = ctl.cropDrag;
  ctl.cropDrag = null;
  if (!drag) return;
  if (!drag.moved) {
    ctl.hooks.onChange();
    return;
  }
  // A handle put back commits nothing, so this `done` is what drops peers' preview.
  emitCropPreview(ctl, drag, drag.world, true);
  const prev = fieldsOf(drag, drag.orig);
  const next = fieldsOf(drag, drag.last);
  if (JSON.stringify(prev) === JSON.stringify(next)) {
    ctl.scene.applyPut({ id: drag.id, stamp: ctl.clock.tick(), fields: prev });
    ctl.hooks.onChange();
    return;
  }
  commit(ctl, [{ id: drag.id, stamp: ctl.clock.tick(), fields: next }]);
  record(ctl, [{ id: drag.id, prev, next }]);
}

/** Put the image back as the drag found it, telling peers the preview is over. */
export function cancelCropDrag(ctl: ControllerState): void {
  const drag = ctl.cropDrag;
  ctl.cropDrag = null;
  if (!drag) return;
  if (drag.moved) {
    emitCropPreview(ctl, drag, drag.world, true);
    ctl.scene.applyPut({ id: drag.id, stamp: ctl.clock.tick(), fields: fieldsOf(drag, drag.orig) });
  }
  ctl.hooks.onChange();
}

/** The field groups a crop writes. The pivot only where the image has one of its own: absent
 *  is the box's middle, which moves with the box. */
function fieldsOf(drag: CropDrag, p: CropPlacement): ShapeFields {
  const fields: ShapeFields = { transform: p.transform, geometry: p.geometry };
  if (drag.orig.pivot) fields.pivot = p.pivot;
  return fields;
}

/** Stream the image as the drag has it to peers, or `done`; the committed put supersedes it. */
function emitCropPreview(
  ctl: ControllerState,
  drag: CropDrag,
  transform: Transform,
  done: boolean,
): void {
  ctl.hooks.emitTransform?.({
    author: ctl.hooks.author,
    entries: [{ id: drag.id, transform, geometry: drag.last.geometry }],
    done,
  });
}
