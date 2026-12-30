// What a palette's colour and size controls show and change, for the tool in hand and what
// is selected: one answer for every palette, the keyboard's size step among them.
import { alphaOf, opaqueOf, withOpacity } from '#src/model/color.ts';
import { BONE, markerPresets, type Palette } from '#src/model/palette.ts';
import {
  backgroundOf,
  DEFAULT_MOSAIC,
  DEFAULT_STYLE,
  HIGHLIGHT_ALPHA,
  highlightOf,
  MOSAIC_STRENGTH_MAX,
  MOSAIC_STRENGTH_MIN,
  mosaicOf,
  mosaicScrim,
  type MosaicStyle,
  SIZE_MAX,
  SIZE_MIN,
  type Style,
} from '#src/model/shapes.ts';
import type { ToolId } from '#src/tools/tools.ts';
import { fontSizeFor } from './place.ts';
import { selectionStyle, styleSelection } from './select.ts';
import type { ControllerState } from './state.ts';
import type { SelectionStyle } from './types.ts';

/** Which of the style's colours the colour control edits: a mark's ink, a marker's, or the
 *  ground a mosaic is washed in. */
export type ColorRole = 'color' | 'highlight' | 'background';

/** What the size control stands for: a stroke's width, a glyph's size (Text, Callout and
 *  Counter), an eraser's reach, or how hard a mosaic bites. */
export type SizeMeaning = 'size' | 'font' | 'eraser' | 'strength';

/** A change to the selection's style, as `Controller.styleSelection` takes it. */
export interface SelectionStylePatch {
  color?: string;
  background?: string;
  size?: number;
  mosaic?: Partial<MosaicStyle>;
}

/** What a pick changes: the selection's style while something is held, the next mark's
 *  otherwise. One write, so a selection takes one undo. */
export type BrushChange = { selection: SelectionStylePatch } | { style: Partial<Style> };

/** The colour and size controls, as shown. */
export interface BrushControls {
  held: boolean;
  colorRole: ColorRole;
  /** Opacity included: a wash's scrim is the opacity of its ground. */
  color: string;
  /** The selection disagrees about it; {@link color} is one of what it holds. */
  colorMixed: boolean;
  sizeMeaning: SizeMeaning;
  /** On {@link sizeRange}'s scale. */
  size: number;
  /** The number to print beside it: a glyph's size where the control sizes text. */
  sizeShown: number;
  sizeMixed: boolean;
  sizeRange: { min: number; max: number };
}

/**
 * The colour and size controls for `tool` over the next mark's `style`, or over `selection`
 * while one is held. Both become a mosaic's own scales (its ground, the scrim as opacity,
 * and its strength) while a mosaic is in hand or nothing else is held: one control cannot be
 * a pen's width and a redaction's coarseness at once. A held marker band is ink like any mark.
 */
export function brushControls(tool: ToolId, style: Style, selection: SelectionStyle | null): BrushControls {
  const sel = selection;
  const held = sel !== null;
  const redacting = sel ? sel.mosaicOnly && sel.mosaic !== null : tool === 'mosaic';
  let colorRole: ColorRole = 'color';
  if (redacting) colorRole = 'background';
  else if (!sel && tool === 'highlighter') colorRole = 'highlight';
  let color: string;
  let colorMixed = false;
  if (colorRole === 'background') {
    const scrim = sel?.mosaic ? sel.mosaic.scrim.value : mosaicScrim(style);
    color = withOpacity(sel ? sel.background.value : backgroundOf(style), scrim);
    colorMixed = sel ? sel.background.mixed || (sel.mosaic?.scrim.mixed ?? false) : false;
  } else if (colorRole === 'highlight') {
    color = highlightOf(style);
  } else {
    color = sel ? sel.color.value : style.color;
    colorMixed = sel?.color.mixed ?? false;
  }
  if (redacting) {
    const strength = sel?.mosaic ? sel.mosaic.strength : { value: mosaicOf(style).strength, mixed: false };
    return {
      held,
      colorRole,
      color,
      colorMixed,
      sizeMeaning: 'strength',
      size: strength.value,
      sizeShown: strength.value,
      sizeMixed: strength.mixed,
      sizeRange: { min: MOSAIC_STRENGTH_MIN, max: MOSAIC_STRENGTH_MAX },
    };
  }
  const size = sel ? sel.size.value : style.size;
  // A selection of more than text has no one honest unit, so it is sized as widths.
  const glyph = sel ? (sel.fontSize?.value ?? null) : fontSizeFor(tool, size);
  let sizeMeaning: SizeMeaning = 'size';
  if (glyph !== null) sizeMeaning = 'font';
  else if (!sel && tool === 'eraser') sizeMeaning = 'eraser';
  return {
    held,
    colorRole,
    color,
    colorMixed,
    sizeMeaning,
    size,
    sizeShown: glyph ?? Math.round(size),
    sizeMixed: (sel?.fontSize ?? sel?.size)?.mixed ?? false,
    sizeRange: { min: SIZE_MIN, max: SIZE_MAX },
  };
}

/** The colours the colour control offers for what it edits: the palette's grounds for a
 *  mosaic's wash, since every ink is saturated and would fight it; its inks worn as thin as a
 *  marker's for a marker, since an opaque swatch would arm a redaction without saying so; its
 *  inks otherwise. */
export function brushPresets(controls: BrushControls, palette: Palette): readonly string[] {
  if (controls.colorRole === 'background') return palette.backgrounds;
  if (controls.colorRole === 'highlight') return markerPresets(HIGHLIGHT_ALPHA, palette.colors);
  return palette.colors;
}

/** What the colour and size controls revert to: the default style's, in what each stands for
 *  now. */
export function brushDefaults(controls: BrushControls): { color: string; size: number } {
  let color = DEFAULT_STYLE.color;
  if (controls.colorRole === 'background') color = withOpacity(BONE, DEFAULT_MOSAIC.scrim ?? 0);
  else if (controls.colorRole === 'highlight') color = withOpacity(DEFAULT_STYLE.color, HIGHLIGHT_ALPHA);
  return { color, size: controls.sizeMeaning === 'strength' ? DEFAULT_MOSAIC.strength : DEFAULT_STYLE.size };
}

/** What picking `color`, opacity included, in the colour control changes. A wash's
 *  opacity is its scrim. */
export function colorChange(controls: BrushControls, style: Style, color: string): BrushChange {
  if (controls.colorRole === 'background') {
    const background = opaqueOf(color);
    const scrim = alphaOf(color);
    if (controls.held) return { selection: { background, mosaic: { scrim } } };
    return { style: { background, mosaic: { ...mosaicOf(style), scrim } } };
  }
  if (controls.held) return { selection: { color } };
  return { style: controls.colorRole === 'highlight' ? { highlight: color } : { color } };
}

/**
 * What picking a swatch changes: a swatch has no opacity of its own, so a marker, a wash and
 * see-through ink held keep theirs. Laid on opaque, a marker over writing would hide it.
 */
export function swatchChange(controls: BrushControls, style: Style, swatch: string): BrushChange {
  const worn = controls.held && !controls.colorMixed && alphaOf(controls.color) < 1 && alphaOf(swatch) === 1;
  const keeps = controls.colorRole !== 'color' || worn;
  return colorChange(controls, style, keeps ? withOpacity(opaqueOf(swatch), alphaOf(controls.color)) : swatch);
}

/** What setting the size control to `value` changes, held to its range. */
export function sizeChange(controls: BrushControls, style: Style, value: number): BrushChange {
  const { min, max } = controls.sizeRange;
  const v = Math.min(max, Math.max(min, value));
  if (controls.sizeMeaning === 'strength') {
    if (controls.held) return { selection: { mosaic: { strength: v } } };
    return { style: { mosaic: { ...mosaicOf(style), strength: v } } };
  }
  return controls.held ? { selection: { size: v } } : { style: { size: v } };
}

/** Make a {@link BrushChange} on the drawing. */
export function applyBrushChange(ctl: ControllerState, change: BrushChange): void {
  if ('selection' in change) {
    styleSelection(ctl, change.selection);
    return;
  }
  ctl.palette = { ...ctl.palette, ...change.style };
  ctl.hooks.onChange();
}

/** The controls over the drawing as it stands. */
export function brushOf(ctl: ControllerState): BrushControls {
  return brushControls(ctl.tool, ctl.palette, selectionStyle(ctl));
}

/**
 * Step the size by `delta`, on the same thing the size control is pointed at
 * ({@link brushControls}), so the key and the control can't mean different things.
 */
export function stepSize(ctl: ControllerState, delta: number): boolean {
  const controls = brushOf(ctl);
  const { min, max } = controls.sizeRange;
  const next = Math.min(max, Math.max(min, controls.size + delta));
  if (next === controls.size) return false;
  applyBrushChange(ctl, sizeChange(controls, ctl.palette, next));
  return true;
}
