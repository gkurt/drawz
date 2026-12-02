/**
 * The selection's parameters ({@link ParamDecl}): what it can change together, and setting
 * one of them on everything that has it.
 */
import type { Geometry, Shape, Style, TextGeometry } from "../model/shapes.ts";
import {
  type ParamDecl,
  type ParamState,
  type ParamValue,
  paramValue,
  paramWrite,
  paramsOf,
  sharedParams,
} from "../model/params.ts";
import type { PutOp } from "../sync/ops.ts";
import { commit } from "./commit.ts";
import { cropFullCorners } from "./crop.ts";
import { heldUnits } from "./frames.ts";
import { record, recordOrFold } from "./history.ts";
import { TEXT_SIZE_FACTOR, refitText } from "./place.ts";
import { getSelectedIds, heldPins, selectionForRender, styleSizeOf } from "./select.ts";
import { grabsSelection } from "../tools/tools.ts";
import { type Viewport, toScreen } from "../render/viewport.ts";
import type { ControllerState, FieldPatch } from "./state.ts";

function selected(ctl: ControllerState): Shape[] {
  return getSelectedIds(ctl)
    .map((id) => ctl.scene.get(id))
    .filter((s): s is Shape => !!s);
}

/** A text node's size is its font size, read the way the palette's slider reads it. */
function read(shape: Shape, decl: ParamDecl): ParamValue {
  return decl.path === "size" && !decl.access ? styleSizeOf(shape) : paramValue(shape, decl);
}

/** What the selection can change together, each with its value across the selection. */
export function selectionParams(ctl: ControllerState): ParamState[] {
  return sharedParams(selected(ctl), read);
}

/** One parameter of a copied look, matched on a target by {@link lookKey}. */
export interface CopiedParam {
  key: string;
  kind: ParamDecl["control"]["kind"];
  value: ParamValue;
}

/** What a parameter is matched by across types: its key, but a stroke's width and a text's
 *  size are one size, the palette's slider. */
function lookKey(decl: ParamDecl): string {
  return decl.path === "size" && !decl.access ? "size" : decl.key;
}

/** Every parameter of `shape`'s look ({@link ParamDecl.look}), as Copy style takes it. */
export function lookOf(shape: Shape): CopiedParam[] {
  return paramsOf(shape)
    .filter((decl) => decl.look !== false && decl.applies?.(shape) !== false)
    .map((decl) => ({ key: lookKey(decl), kind: decl.control.kind, value: read(shape, decl) }));
}

/**
 * Wear `look` on every selected shape, each taking the parameters it declares too, in the
 * order it declares them, as one undoable action. Returns whether anything changed.
 */
export function wearLook(ctl: ControllerState, look: readonly CopiedParam[]): boolean {
  const ops: PutOp[] = [];
  const undo: FieldPatch[] = [];
  for (const shape of selected(ctl)) {
    let worn = shape;
    for (const decl of paramsOf(shape)) {
      if (decl.look === false) continue;
      const copied = look.find((p) => p.key === lookKey(decl) && p.kind === decl.control.kind);
      // Read off the shape as worn so far: a finish's colour applies once the finish does.
      if (!copied || decl.applies?.(worn) === false || read(worn, decl) === copied.value) continue;
      const written = paramWrite(worn, decl, copied.value);
      const style = { ...(written.style ?? worn.style) };
      if (lookKey(decl) === "size" && worn.type === "text" && typeof copied.value === "number") {
        style.fontSize = copied.value * TEXT_SIZE_FACTOR;
      }
      worn = { ...worn, style, ...(written.geometry ? { geometry: written.geometry } : {}) };
    }
    if (worn === shape) continue;
    if (worn.type === "text") worn = { ...worn, geometry: refitText(worn) };
    const fields = { style: worn.style, ...(worn.geometry !== shape.geometry ? { geometry: worn.geometry } : {}) };
    ops.push({ id: shape.id, stamp: ctl.clock.tick(), fields });
    undo.push({
      id: shape.id,
      prev: { style: shape.style, ...(fields.geometry ? { geometry: shape.geometry } : {}) },
      next: fields,
    });
  }
  if (ops.length === 0) return false;
  ctl.redoStack = [];
  commit(ctl, ops);
  record(ctl, undo);
  ctl.hooks.onChange();
  return true;
}

/**
 * Set one parameter on every selected shape it means something on, as one undoable action;
 * a run of sets of the same parameter (a slider dragged) folds into one. Returns whether
 * anything changed.
 */
export function setParam(ctl: ControllerState, key: string, value: ParamValue): boolean {
  const ops: PutOp[] = [];
  const undo: FieldPatch[] = [];
  const shapes = selected(ctl);
  let kind: ParamDecl["control"]["kind"] | null = null;
  for (const shape of shapes) {
    const decl = paramsOf(shape).find((d) => d.key === key);
    if (!decl || decl.applies?.(shape) === false || read(shape, decl) === value) continue;
    kind = decl.control.kind;
    const written = paramWrite(shape, decl, value);
    const next: Style = { ...(written.style ?? shape.style) };
    let geometry: Geometry | undefined = written.geometry;
    if (decl.path === "size" && shape.type === "text" && typeof value === "number") {
      next.fontSize = value * TEXT_SIZE_FACTOR;
    }
    if (shape.type === "text" && !geometry) {
      // The box is the text's, so a size or a face that moves it takes the box with it.
      const fitted = refitText({ ...shape, style: next });
      const was = shape.geometry as TextGeometry;
      if (fitted.w !== was.w || fitted.h !== was.h) geometry = fitted;
    }
    const transform = written.transform;
    const fields = { style: next, ...(geometry ? { geometry } : {}), ...(transform ? { transform } : {}) };
    ops.push({ id: shape.id, stamp: ctl.clock.tick(), fields });
    undo.push({
      id: shape.id,
      prev: {
        style: shape.style,
        ...(geometry ? { geometry: shape.geometry } : {}),
        ...(transform ? { transform: shape.transform } : {}),
      },
      next: fields,
    });
  }
  if (ops.length === 0) return false;
  ctl.redoStack = [];
  commit(ctl, ops);
  // A slider dragged or a colour scrolled is one change made in many steps; a pick from a
  // few options is a change of its own each time.
  if (kind === "number" || kind === "color") recordOrFold(ctl, undo, `param:${key}:${shapes.map((s) => s.id).join(",")}`);
  else record(ctl, undo);
  ctl.hooks.onChange();
  return true;
}

/** Where a surface stands the selection's bar: the frame's box on screen through `v`, and
 *  the side of it away from the rotation arc. Null while there is nothing to stand beside
 *  — no selection, a frame that is an outline only — or while a gesture is in flight, when
 *  a bar would sit over the very thing being moved. */
export function selectionBarPlace(
  ctl: ControllerState,
  v: Viewport,
): { left: number; top: number; right: number; bottom: number; prefer: "above" | "below" } | null {
  if (ctl.xform || ctl.spanDrag || ctl.pivotDrag || ctl.marquee || ctl.cropDrag) return null;
  if (!grabsSelection(ctl.tool)) return null;
  const frame = selectionForRender(ctl);
  // Pins held alone wear no frame, and the bar stands beside the pins themselves.
  const pins = frame ? null : heldPins(ctl)?.flat();
  if (!frame && !pins) return null;
  const ends = frame?.ends;
  const span = ends && [...ends.span, ...(ends.bend ? [ends.bend] : []), ...(ends.bends ?? [])];
  // Clear of the whole picture while it is being cropped: that is what a handle reaches for.
  const points = cropFullCorners(ctl) ?? span ?? frame?.corners ?? pins!;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const p of points) {
    const s = toScreen(v, p.x, p.y);
    left = Math.min(left, s.x);
    top = Math.min(top, s.y);
    right = Math.max(right, s.x);
    bottom = Math.max(bottom, s.y);
  }
  const arcAbove = !!frame?.spin && Math.sin(frame.spin.at) < -0.5;
  return { left, top, right, bottom, prefer: arcAbove ? "below" : "above" };
}

/** Which of the grouping verbs the selection answers to: two or more things held can be
 *  grouped, and anything held that sits in a group, or is one, can be ungrouped. */
export function groupingOf(ctl: ControllerState): { group: boolean; ungroup: boolean } {
  const units = heldUnits(ctl, ctl.selectedIds);
  const ungroup = units.some((unit) => {
    const group = unit.kind === "frame" ? unit.id : unit.parent?.id;
    return !!group && !ctl.scene.getFrame(group)?.target;
  });
  return { group: units.length >= 2, ungroup };
}
