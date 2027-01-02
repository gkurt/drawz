import type { Point } from '#src/model/shapes.ts';
import type { Selection, SelectionControl } from '#src/render/live.ts';
/**
 * What the pointer should look like over a drawing surface, said as an intent rather than a
 * CSS value: this package draws no DOM, and a surface that has no CSS cursor (a native
 * one) still wants to know. A surface turns one into its own cursor.
 *
 * The frame's controls win over the tool: a handle under the hand takes the press whatever
 * is in hand, so it is what the pointer says.
 */
import { grabsSelection, styleFor, type ToolId } from '#src/tools/tools.ts';
import { nodeAt } from './band.ts';
import { draggedControl, selectionForRender, sideMids } from './select.ts';
import type { ControllerState } from './state.ts';

export type CursorIntent =
  /** The platform's own arrow: the Select tool at rest, nothing on offer. */
  | { kind: 'arrow' }
  /** The hand that pans or does nothing; `held` while it is dragging. */
  | { kind: 'hand'; held: boolean }
  /** A precise tool that places something: a crosshair carrying the tool's mark. */
  | { kind: 'place'; tool: ToolId }
  /** A brush: its tip at the size and colour it will lay, `diameter` in screen px. */
  | { kind: 'brush'; diameter: number; color: string; marker: boolean; overText?: true }
  /** A tool that takes ink away: a small target, its reach drawn on the canvas. */
  | { kind: 'erase' }
  | { kind: 'text' }
  /** A grip that resizes, `angle` (radians, screen space) being the way it pulls. */
  | { kind: 'resize'; angle: number }
  /** The rotation crescent, `angle` being where it sits about the pivot. */
  | { kind: 'rotate'; angle: number }
  /** Something that moves whole: the selection in a drag, the pivot, an arrow's end. */
  | { kind: 'move' }
  /** A control that acts on a press: the delete handle. */
  | { kind: 'press' };

/** The cursor for the surface as it stands, drawn at `scale` screen px per logical unit.
 *  Screen space is page space under a uniform scale on every surface, so angles carry over. */
export function cursorIntent(ctl: ControllerState, scale: number, at?: Point): CursorIntent {
  const held = draggedControl(ctl);
  const frame = selectionForRender(ctl);
  const control = held ?? (grabsSelection(ctl.tool) ? ctl.hotControl : null);
  if (control && frame) return controlCursor(control, frame);
  if (ctl.xform?.mode === 'move' || ctl.pivotDrag || ctl.cropDrag?.grip === 'pan') return { kind: 'move' };

  const intent = toolCursor(ctl, scale);
  if (intent.kind === 'brush' && intent.marker && (ctl.band || ctl.bandAim || (at && (ctl.hooks.isTextAt?.(at) || nodeAt(ctl, at)))))
    intent.overText = true;

  return intent;
}

function controlCursor(control: SelectionControl, frame: Selection): CursorIntent {
  if (control === 'delete') return { kind: 'press' };
  if (control === 'rotate') return { kind: 'rotate', angle: frame.spin?.at ?? 0 };
  if (control === 'pivot' || control === 'a' || control === 'b' || control === 'bend' || control === 'tail') return { kind: 'move' };

  // A rounding knob pulls along the line, away from its corner's knob.
  if (control === 'round-a' || control === 'round-b') {
    const round = frame.round;
    if (!round) return { kind: 'move' };
    const tip = round.tips[control === 'round-a' ? 0 : 1];
    return { kind: 'resize', angle: Math.atan2(tip.y - round.knob.y, tip.x - round.knob.x) };
  }
  const i = Number(control.slice(-1));
  // A magnifier's detail sizes out from its own middle.
  const box = control.startsWith('detail') && frame.inner ? frame.inner.corners : frame.corners;
  const grip = control.startsWith('side') ? sideMids(box)[i]! : box[i]!;
  const middle = centre(box);
  return { kind: 'resize', angle: Math.atan2(grip.y - middle.y, grip.x - middle.x) };
}

function centre(corners: readonly Point[]): Point {
  let x = 0;
  let y = 0;
  for (const c of corners) {
    x += c.x / corners.length;
    y += c.y / corners.length;
  }
  return { x, y };
}

function toolCursor(ctl: ControllerState, scale: number): CursorIntent {
  const tool = ctl.tool;
  switch (tool) {
    case 'select':
      return { kind: 'arrow' };
    case 'none':
      return { kind: 'hand', held: false };
    case 'pen':
    case 'brush':
    case 'highlighter': {
      const style = styleFor(tool, ctl.palette);
      return {
        kind: 'brush',
        diameter: style.size * scale,
        color: style.color,
        marker: tool === 'highlighter',
      };
    }
    case 'eraser':
    case 'deleter':
      return { kind: 'erase' };
    case 'text':
    case 'callout':
      return { kind: 'text' };
    case 'line':
    case 'arrow':
    case 'rect':
    case 'ellipse':
    case 'image':
    case 'counter':
    case 'mosaic':
    case 'ruler':
    case 'spotlight':
    case 'magnifier':
    case 'stamp':
    case 'comment':
    default:
      return { kind: 'place', tool };
  }
}
