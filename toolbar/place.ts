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
  { gap = 10, inset = {} }: PlaceOptions = {},
): BarPlacement {
  const minX = inset.left ?? 0;
  const maxX = stage.width - (inset.right ?? 0) - bar.width;
  const minY = inset.top ?? 0;
  const maxY = stage.height - (inset.bottom ?? 0) - bar.height;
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
