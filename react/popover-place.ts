/**
 * Where a hold popover goes: which side of its trigger, and where on that side. Pure, against
 * the viewport it is given; `hold-popover.tsx` hands it the window's.
 */
import type { CSSProperties } from 'react';
import type { Box, PopoverSide } from '#toolbar/index.ts';

/** Room between the trigger and the popover. */
const GAP = 8;
/** Room a measured popover keeps from the window's edges. */
const MARGIN = 8;

/** The viewport's size. */
export interface Viewport {
  w: number;
  h: number;
}

const OPPOSITE: Record<PopoverSide, PopoverSide> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };

/** Keeps `preferred` unless it has less than `need` px of room and its opposite has more. */
export function resolveSide(rect: Box, preferred: PopoverSide, need: number, view: Viewport): PopoverSide {
  const room: Record<PopoverSide, number> = {
    top: rect.top,
    bottom: view.h - rect.bottom,
    left: rect.left,
    right: view.w - rect.right,
  };
  const opposite = OPPOSITE[preferred];
  return room[preferred] < need && room[opposite] > room[preferred] ? opposite : preferred;
}

export function isVerticalSide(side: PopoverSide): boolean {
  return side === 'top' || side === 'bottom';
}

/**
 * Fixed coordinates for a popover on `side` of `rect`. It pins the far edge on the main axis
 * rather than translating by its own size: a transform moves what is painted, not what is laid
 * out, so a popover opening leftward and pinned by `left` would wrap in the room to its right.
 * Once measured it is kept on screen along the other axis. Unmeasured it is centred by
 * `translate`, not `transform`: a popup that transitions its transform would slide from there.
 */
export function placementStyle(rect: Box, side: PopoverSide, panel: PanelBox | null, view: Viewport): CSSProperties {
  const vw = view.w;
  const vh = view.h;
  const fit = (want: number, extent: number, limit: number) =>
    extent + MARGIN * 2 >= limit ? want : Math.min(Math.max(want, MARGIN), limit - MARGIN - extent);
  const cx = (rect.left + rect.right) / 2;
  const cy = (rect.top + rect.bottom) / 2;
  const left = panel ? fit(cx - panel.w / 2, panel.w, vw) : null;
  // The spine lines up with the trigger's top; without one the whole popover is centred on it.
  const top = panel ? fit(panel.spineTop === undefined ? cy - panel.h / 2 : rect.top - panel.spineTop, panel.h, vh) : null;
  switch (side) {
    case 'top':
      return {
        position: 'fixed',
        left: left ?? cx,
        bottom: vh - (rect.top - GAP),
        translate: left === null ? '-50% 0' : undefined,
      };
    case 'bottom':
      return { position: 'fixed', left: left ?? cx, top: rect.bottom + GAP, translate: left === null ? '-50% 0' : undefined };
    case 'left':
      return { position: 'fixed', right: vw - (rect.left - GAP), top: top ?? cy, translate: top === null ? '0 -50%' : undefined };
    case 'right':
      break;
  }
  return { position: 'fixed', left: rect.right + GAP, top: top ?? cy, translate: top === null ? '0 -50%' : undefined };
}

/** A popover's measured box, and how far down its spine ({@link POPOVER_SPINE_ATTR}) starts. */
export interface PanelBox {
  w: number;
  h: number;
  spineTop?: number;
}

/** A popover laid inside the trigger's wrapper, on `side` of the trigger. */
export function inlineStyle(side: PopoverSide): CSSProperties {
  switch (side) {
    case 'top':
      return { position: 'absolute', bottom: '100%', left: '50%', marginBottom: GAP, transform: 'translateX(-50%)' };
    case 'bottom':
      return { position: 'absolute', top: '100%', left: '50%', marginTop: GAP, transform: 'translateX(-50%)' };
    case 'left':
      return { position: 'absolute', right: '100%', top: '50%', marginRight: GAP, transform: 'translateY(-50%)' };
    case 'right':
      break;
  }
  return { position: 'absolute', left: '100%', top: '50%', marginLeft: GAP, transform: 'translateY(-50%)' };
}

export function sameBox(a: Box, b: Box): boolean {
  return (
    Math.abs(a.top - b.top) < 0.5 &&
    Math.abs(a.bottom - b.bottom) < 0.5 &&
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.right - b.right) < 0.5
  );
}
