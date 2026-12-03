/** Where a selection stands on the stage, as `Controller.selectionBarPlace` answers. */
export interface SelectionPlace {
  left: number;
  top: number;
  right: number;
  bottom: number;
  prefer: 'above' | 'below';
}

export interface BarPlacement {
  /** The bar's top-left corner on the stage. */
  left: number;
  top: number;
  side: 'above' | 'below';
}

export interface PlaceOptions {
  /** Room between the selection and the bar. */
  gap?: number;
  /** Bands of the stage the bar keeps out of: the page's own bars along its edges. */
  inset?: { top?: number; bottom?: number; left?: number; right?: number };
  /** Room the bar keeps from the stage's edges, inside any inset. */
  margin?: number;
}

/**
 * Where a bar of `bar`'s size stands beside the selection: centred on it, on the side the
 * selection prefers unless only the other side has room, and held on the stage, so a bar
 * for a selection off an edge still shows.
 */
export function placeSelectionBar(
  place: SelectionPlace,
  bar: { width: number; height: number },
  stage: { width: number; height: number },
  { gap = 10, inset = {}, margin = 0 }: PlaceOptions = {},
): BarPlacement {
  const minX = (inset.left ?? 0) + margin;
  const maxX = stage.width - (inset.right ?? 0) - margin - bar.width;
  const minY = (inset.top ?? 0) + margin;
  const maxY = stage.height - (inset.bottom ?? 0) - margin - bar.height;
  const aboveY = place.top - gap - bar.height;
  const belowY = place.bottom + gap;
  const aboveFits = aboveY >= minY;
  const belowFits = belowY <= maxY;
  const above = place.prefer === 'above' ? aboveFits || !belowFits : aboveFits && !belowFits;
  const x = (place.left + place.right) / 2 - bar.width / 2;
  return {
    left: Math.max(minX, Math.min(maxX, x)),
    top: Math.max(minY, Math.min(maxY, above ? aboveY : belowY)),
    side: above ? 'above' : 'below',
  };
}

/** A box in viewport px. */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type PopoverSide = 'top' | 'bottom' | 'left' | 'right';

/** A selection's bar fixed in the viewport: where it stands, which side of the selection it
 *  took, and both boxes, for a popover to keep clear of them. */
export interface BarAt {
  side: 'above' | 'below';
  bar: Box;
  selection: Box;
}

/**
 * {@link placeSelectionBar} in the viewport: `selection` and `area`, the part of the viewport
 * the bar keeps inside (the stage, or a whole window over it), both in viewport px. For a bar
 * fixed in the viewport through a portal, or drawn by another window laid over the drawing.
 */
export function selectionBarAt(
  selection: Box & { prefer: 'above' | 'below' },
  area: Box,
  bar: { width: number; height: number },
  options: PlaceOptions = {},
): BarAt {
  const placed = placeSelectionBar(
    {
      left: selection.left - area.left,
      top: selection.top - area.top,
      right: selection.right - area.left,
      bottom: selection.bottom - area.top,
      prefer: selection.prefer,
    },
    bar,
    { width: area.right - area.left, height: area.bottom - area.top },
    options,
  );
  const left = area.left + placed.left;
  const top = area.top + placed.top;
  return {
    side: placed.side,
    bar: { left, top, right: left + bar.width, bottom: top + bar.height },
    selection: { left: selection.left, top: selection.top, right: selection.right, bottom: selection.bottom },
  };
}

/** Clear of the selection's frame and its handles. */
const POPOVER_GAP = 14;
/** Kept off the window's edges. */
const POPOVER_MARGIN = 8;

/**
 * Which side of a bar a popover of `size` opens on: `away` from the selection if it fits
 * there, else beside the bar, and over the selection only when nothing else fits, the side
 * covering least of it: what is being changed has to stay in view while it changes.
 */
export function popoverSide(
  bar: Box,
  selection: Box,
  size: { w: number; h: number },
  away: PopoverSide,
  viewport: { w: number; h: number },
): PopoverSide {
  const toward: PopoverSide = away === 'top' ? 'bottom' : 'top';
  const cx = (bar.left + bar.right) / 2;
  const cy = (bar.top + bar.bottom) / 2;
  const clampX = (x: number) => Math.min(Math.max(x, POPOVER_MARGIN), Math.max(POPOVER_MARGIN, viewport.w - size.w - POPOVER_MARGIN));
  const clampY = (y: number) => Math.min(Math.max(y, POPOVER_MARGIN), Math.max(POPOVER_MARGIN, viewport.h - size.h - POPOVER_MARGIN));
  const rectFor = (side: PopoverSide): Box | null => {
    if (side === 'top' || side === 'bottom') {
      const x = clampX(cx - size.w / 2);
      const y = side === 'top' ? bar.top - POPOVER_GAP - size.h : bar.bottom + POPOVER_GAP;
      if (y < POPOVER_MARGIN || y + size.h > viewport.h - POPOVER_MARGIN) return null;
      return { left: x, top: y, right: x + size.w, bottom: y + size.h };
    }
    const y = clampY(cy - size.h / 2);
    const x = side === 'left' ? bar.left - POPOVER_GAP - size.w : bar.right + POPOVER_GAP;
    if (x < POPOVER_MARGIN || x + size.w > viewport.w - POPOVER_MARGIN) return null;
    return { left: x, top: y, right: x + size.w, bottom: y + size.h };
  };
  let best: PopoverSide | null = null;
  let least = Infinity;
  for (const side of [away, 'left', 'right', toward] as const) {
    const r = rectFor(side);
    if (!r) continue;
    const w = Math.max(0, Math.min(r.right, selection.right) - Math.max(r.left, selection.left));
    const h = Math.max(0, Math.min(r.bottom, selection.bottom) - Math.max(r.top, selection.top));
    if (w * h === 0) return side;
    if (w * h < least) {
      least = w * h;
      best = side;
    }
  }
  return best ?? away;
}

/** Where a hint on one of a popover's cells goes: across the run of cells, never along it,
 *  where it would cover the next one. */
export function cellHintSide(side: PopoverSide): PopoverSide {
  return side === 'top' || side === 'bottom' ? 'right' : 'top';
}
