/**
 * Colour maths for a picker: hex in, hex out. Hex is what a drawing stores; HSV is what the
 * wheel is, HSL is what CSS is, RGB is what people paste.
 */
import { alphaOf, hexDigits, withOpacity } from '#src/index.ts';

export interface Hsv {
  h: number;
  s: number;
  v: number;
}

export interface Hsl {
  h: number;
  s: number;
  l: number;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

/** A colour's `#rrggbb` alone, lower-cased: what two colours share to be the same colour at any
 *  opacity. `''` for anything unreadable. */
export function rgbOf(hex: string | null | undefined): string {
  const digits = hexDigits(hex ?? '');
  return digits ? `#${digits.slice(0, 6)}` : '';
}

/** Channels in `0..255`, opacity in `0..1`. Opaque black for anything unreadable. */
export function channelsOf(hex: string): { r: number; g: number; b: number; a: number } {
  const digits = hexDigits(hex);
  if (!digits) return { r: 0, g: 0, b: 0, a: 1 };
  const n = parseInt(digits.slice(0, 6), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: alphaOf(hex) };
}

export function rgbToHex(r: number, g: number, b: number, a = 1): string {
  const to2 = (x: number) =>
    Math.round(clamp(x, 0, 255))
      .toString(16)
      .padStart(2, '0');
  return withOpacity(`#${to2(r)}${to2(g)}${to2(b)}`, a);
}

/** HSV (h in `[0,360)`, s and v in `[0,1]`) to `#rrggbb`, or `#rrggbbaa` short of opaque. */
export function hsvToHex(h: number, s: number, v: number, a = 1): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
  };
  return rgbToHex(f(5), f(3), f(1), a);
}

export function hexToHsv(hex: string): Hsv & { a: number } {
  const { r: r8, g: g8, b: b8, a } = channelsOf(hex);
  const r = r8 / 255;
  const g = g8 / 255;
  const b = b8 / 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max, a };
}

export function hsvToHsl({ h, s, v }: Hsv): Hsl {
  const l = v * (1 - s / 2);
  const edge = Math.min(l, 1 - l);
  return { h, s: edge === 0 ? 0 : (v - l) / edge, l };
}

export function hslToHsv({ h, s, l }: Hsl): Hsv {
  const v = l + s * Math.min(l, 1 - l);
  return { h, s: v === 0 ? 0 : 2 * (1 - l / v), v };
}

/** Black or white, whichever stands out against this colour, from the colour rather than a
 *  theme, since a themed edge vanishes at one end of the scale. Opacity is ignored. */
export function contrastOn(hex: string | null | undefined): string {
  const { r, g, b } = channelsOf(hex ?? '#000000');
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.55 ? '#000000' : '#ffffff';
}

/** The models a colour can be typed, pasted or copied in. */
export type ColorFormat = 'hex' | 'rgb' | 'hsl' | 'hsb';

/** A colour written in `format`, so pasting it back into anything that reads that model gives
 *  the colour back. HSB has no CSS form, so it is written the way design tools do. */
export function formatColor(format: ColorFormat, hex: string): string {
  const a = alphaOf(hex);
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const slash = a >= 1 ? '' : ` / ${pct(a)}`;
  switch (format) {
    case 'hex':
      return withOpacity(hex, a);
    case 'rgb': {
      const { r, g, b } = channelsOf(hex);
      return `rgb(${r} ${g} ${b}${slash})`;
    }
    case 'hsl': {
      const { h, s, l } = hsvToHsl(hexToHsv(hex));
      return `hsl(${Math.round(h)} ${pct(s)} ${pct(l)}${slash})`;
    }
    case 'hsb':
      break;
  }
  const { h, s, v } = hexToHsv(hex);
  return `hsb(${Math.round(h)} ${pct(s)} ${pct(v)}${slash})`;
}

interface ColorArg {
  value: number;
  percent: boolean;
}

/** A functional colour's arguments: commas, slashes and spaces are all one separator. */
function args(text: string): ColorArg[] | null {
  const inner = /^[a-z]+\(([^)]*)\)$/i.exec(text.trim())?.[1];
  if (inner === undefined) return null;
  const parsed = inner
    .replace(/[/,]/g, ' ')
    .trim()
    .split(/\s+/)
    .map((p) => ({ value: p.endsWith('%') ? Number(p.slice(0, -1)) / 100 : Number(p), percent: p.endsWith('%') }));
  return parsed.every((a) => Number.isFinite(a.value)) ? parsed : null;
}

/**
 * A colour read out of pasted text as `#rrggbb[aa]`, or null. The model is detected, not
 * asked for: a colour copied from another tool is written in that tool's model. A bare hex
 * without its `#` is accepted; anything else unrecognised is refused rather than guessed at.
 */
export function parseColor(text: string): string | null {
  const one = text.trim();
  if (!one || one.length > 64) return null;
  const digits = hexDigits(one);
  if (digits) return `#${digits}`;
  const nums = args(one);
  const kind = /^([a-z]+)\(/i.exec(one)?.[1]?.toLowerCase();
  const [x, y, z, w] = nums ?? [];
  if (!kind || !x || !y || !z) return null;
  const a = w ? clamp01(w.percent || w.value <= 1 ? w.value : w.value / 100) : 1;
  if (kind === 'rgb' || kind === 'rgba') {
    const chan = (c: ColorArg) => (c.percent ? c.value * 255 : c.value);
    return rgbToHex(chan(x), chan(y), chan(z), a);
  }
  const frac = (c: ColorArg) => clamp01(c.percent || c.value <= 1 ? c.value : c.value / 100);
  if (kind === 'hsl' || kind === 'hsla') {
    const hsv = hslToHsv({ h: x.value, s: frac(y), l: frac(z) });
    return hsvToHex(hsv.h, hsv.s, hsv.v, a);
  }
  if (kind === 'hsb' || kind === 'hsv') return hsvToHex(x.value, frac(y), frac(z), a);
  return null;
}

/** How far one notch of the wheel moves brightness, saturation or opacity. */
const NUDGE = 0.05;
/** Degrees per notch of hue, so a notch is a visible step of the ring. */
export const HUE_NUDGE = 6;

export function nudgeBrightness(value: string | null, dir: 1 | -1): string {
  const cur = hexToHsv(value ?? '#ffffff');
  return hsvToHex(cur.h, cur.s, clamp01(cur.v + dir * NUDGE), cur.a);
}

export function nudgeOpacity(value: string | null, dir: 1 | -1): string {
  const cur = hexToHsv(value ?? '#ffffff');
  return hsvToHex(cur.h, cur.s, cur.v, clamp01(cur.a + dir * NUDGE));
}

export function nudgeSaturation(value: string | null, dir: 1 | -1, hue: number): string {
  const cur = hexToHsv(value ?? '#ffffff');
  return hsvToHex(hue, clamp01(cur.s + dir * NUDGE), cur.v, cur.a);
}

/**
 * How precisely a colour of this saturation and brightness can say its hue, in degrees.
 * Eight-bit channels put a nearly grey colour's hues tens of degrees apart, so a hue read back
 * from one as "the user turned the ring" would spin the triangle.
 */
function hueGrain(s: number, v: number): number {
  const chroma = 255 * s * v;
  return chroma < 1 ? 360 : Math.min(360, 120 / chroma);
}

function hueApart(a: number, b: number): number {
  return Math.abs(((a - b + 540) % 360) - 180);
}

/**
 * The hue a wheel shows and picks with: the one it was turned to, unless the colour has moved
 * somewhere the wheel is not (a typed hex, a preset). Held by the picker because a near-grey
 * colour has no hue to recover it from.
 */
export function workingHue(held: number | null | undefined, colour: Hsv): number {
  if (held == null || !Number.isFinite(held)) return colour.h;
  return hueApart(colour.h, held) > hueGrain(colour.s, colour.v) ? colour.h : held;
}

export interface Point {
  x: number;
  y: number;
}

/** The shade triangle's corners in its `0..1` box, the pure hue at its tip, then white and
 *  black: the same points cut its edge, read a pointer and place its thumb. */
export function shadeCorners(hue: number): [Point, Point, Point] {
  const at = (turn: number): Point => {
    const a = ((hue + turn) * Math.PI) / 180;
    return { x: 0.5 + Math.sin(a) / 2, y: 0.5 - Math.cos(a) / 2 };
  };
  return [at(0), at(120), at(240)];
}

/** Saturation and brightness at a point of the triangle, barycentric against pure hue, white
 *  and black. A point outside clamps corner-wise, so a drag off an edge keeps picking along it. */
export function shadeAt(hue: number, fx: number, fy: number): { s: number; v: number } {
  const [a, b, c] = shadeCorners(hue);
  const d = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
  const wa = Math.max(0, d === 0 ? 1 : ((b.y - c.y) * (fx - c.x) + (c.x - b.x) * (fy - c.y)) / d);
  const wb = Math.max(0, d === 0 ? 0 : ((c.y - a.y) * (fx - c.x) + (a.x - c.x) * (fy - c.y)) / d);
  const wc = Math.max(0, 1 - wa - wb);
  const sum = wa + wb + wc > 0 ? wa + wb + wc : 1;
  const v = (wa + wb) / sum;
  return { s: v > 0 ? wa / sum / v : 0, v };
}

/** {@link shadeAt} the other way about, for the thumb. */
export function shadePoint(hue: number, s: number, v: number): Point {
  const [a, b, c] = shadeCorners(hue);
  const wa = s * v;
  const wb = (1 - s) * v;
  const wc = 1 - v;
  return { x: a.x * wa + b.x * wb + c.x * wc, y: a.y * wa + b.y * wb + c.y * wc };
}

/** The clear swatch a colour that may be taken away offers first. */
export const CLEAR_COLOR = '#00000000';

/** The swatches a colour's button offers: `presets`, after the clear one where the colour may
 *  be taken away. */
export function colorSwatches(control: { none?: boolean }, presets: readonly string[]): readonly string[] {
  return control.none === true ? [CLEAR_COLOR, ...presets] : presets;
}

/**
 * What a colour's button shows for `value`. A colour picked clear is stored as none, which
 * has no colour of its own: shown as a clear black, the next pick on the ring or the triangle
 * would start from black and stay there. So it shows `picked`, the colour last picked on it,
 * while that is the clear one none stands for, and the clear swatch otherwise.
 */
export function shownColor(control: { none?: boolean }, value: unknown, picked: string | null): string | null {
  if (typeof value === 'string') return value;
  if (control.none !== true) return null;
  return picked !== null && alphaOf(picked) === 0 ? picked : CLEAR_COLOR;
}

/** What a colour pick writes: a clear pick on a colour that may be taken away is none, except
 *  where none reads back as a contrasting colour, which would turn a fade to clear into a jump
 *  to opaque. */
export function storedPick(control: { none?: boolean; keepsClear?: boolean }, color: string): string | null {
  return control.none === true && control.keepsClear !== true && alphaOf(color) === 0 ? null : color;
}
