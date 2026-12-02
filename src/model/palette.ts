/** The shared annotation palette and its tone helpers, so every surface's palette and the
 *  keyboard shortcuts agree on the slots. */
import { alphaOf, opaqueOf, withOpacity } from './color.ts';
export const COLORS = ['#C8102E', '#F6F2EC', '#111111', '#FFD400', '#2E7DEE', '#22B573', '#EC008C'] as const;

/** The palette as marker ink: the same slots, see-through, so picking one arms a
 *  highlighter rather than an opaque bar. Opacity is still the user's — the wheel's
 *  own slider takes any of these to full, which is what makes a band a redaction. */
export function markerPresets(alpha: number, colors: readonly string[] = COLORS): string[] {
  return colors.map((c) => withOpacity(c, alpha));
}

/** Bone, the brand's off-white (DESIGN.md) and the default background. Also {@link COLORS}'
 *  second ink slot: a light mark over a screenshot, paper under one. */
export const BONE = '#F6F2EC';

/**
 * The background palette: a page you put something on. Every {@link COLORS} slot is
 * saturated and fights whatever is over it, so a ground offers these neutrals plus the two
 * ends of the range. Holding a swatch opens its shades, so each is a family.
 */
export const BACKGROUNDS = [
  '#ffffff', // paper
  BONE, // bone
  '#e5e7eb', // light grey
  '#1f2937', // slate
  '#0b1220', // near-black
  '#fef3c7', // legal pad
  '#e0f2fe', // graph-paper blue
] as const;

/** The colours a drawing offers: the ink slots, in the order a toolbar shows them and the
 *  number keys pick them, and the backgrounds. Every chrome reads the drawing's one, so its
 *  swatches, keys and selection bar never disagree. */
export interface Palette {
  colors: readonly string[];
  backgrounds: readonly string[];
}

export const DEFAULT_PALETTE: Palette = { colors: COLORS, backgrounds: BACKGROUNDS };

/** `partial` over the defaults; an empty list is no list. */
export function paletteOf(partial: Partial<Palette> | undefined): Palette {
  return {
    colors: partial?.colors && partial.colors.length > 0 ? partial.colors : COLORS,
    backgrounds: partial?.backgrounds && partial.backgrounds.length > 0 ? partial.backgrounds : BACKGROUNDS,
  };
}

/** Five shades of a base color (darkest to lightest). */
export function tonesOf(base: string): string[] {
  return [-0.5, -0.25, 0, 0.35, 0.6].map((amt) => shade(base, amt));
}

/** Mix a hex color toward black (`amt<0`) or white (`amt>0`) by `|amt|`, keeping however
 *  see-through it was: a tone of a marker is another marker, not a solid bar. */
export function shade(hex: string, amt: number): string {
  const rgb = hexToRgb(opaqueOf(hex));
  if (!rgb || amt === 0) return hex;
  const target = amt < 0 ? 0 : 255;
  const k = Math.abs(amt);
  const mix = (c: number) => Math.round(c + (target - c) * k);
  const mixed = `#${[mix(rgb[0]), mix(rgb[1]), mix(rgb[2])].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
  return withOpacity(mixed, alphaOf(hex));
}

export function hexToRgb(color: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return null;
  const h = m[1]!;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/**
 * The "hold a color to cycle its tones" gesture from discrete down/up calls, shared by the
 * in-window key handler and an app's global hotkeys. The caller supplies how the
 * color is applied.
 */
export class ToneCycler {
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private stepTimer: ReturnType<typeof setInterval> | null = null;
  private readonly onColor: (color: string) => void;
  private readonly holdMs: number;
  private readonly stepMs: number;

  constructor(onColor: (color: string) => void, holdMs = 250, stepMs = 250) {
    this.onColor = onColor;
    this.holdMs = holdMs;
    this.stepMs = stepMs;
  }

  /** Pick `base` now; begin cycling its tones if still held past `holdMs`. */
  start(base: string): void {
    this.stop();
    this.onColor(base);
    const tones = tonesOf(base);
    let i = 0;
    this.holdTimer = setTimeout(() => {
      this.stepTimer = setInterval(() => {
        i = (i + 1) % tones.length;
        this.onColor(tones[i]!);
      }, this.stepMs);
    }, this.holdMs);
  }

  /** Stop cycling, settling on the current tone. */
  stop(): void {
    if (this.holdTimer !== null) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
    if (this.stepTimer !== null) {
      clearInterval(this.stepTimer);
      this.stepTimer = null;
    }
  }
}
