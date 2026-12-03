// A ramp of colours, as a fill or a ground may be painted with one, and the edits a stop editor
// makes to it.
import { hexDigits } from './color.ts';

/**
 * One colour along a ramp, between its two ends. The angle and the positions use the numbers CSS
 * does, so a preview drawn by the browser and a picture painted on a canvas cannot drift apart.
 */
export interface GradientStop {
  color: string;
  /** Where it sits between the two ends, `0..1`. */
  at: number;
}

/** Where in the box a ramp with a centre starts, as a fraction of it. */
export interface GradientOrigin {
  x: number;
  y: number;
}

/**
 * `linear` runs across the box at its angle; `radial` outward from its origin to the farthest
 * corner; `conic` around its origin starting at its angle, the one shape using both. A word
 * rather than flags, so another shape has somewhere to go; a ramp stored with an older `radial`
 * flag reads through {@link normalizeGradient}.
 */
export type GradientShape = 'linear' | 'radial' | 'conic';

/**
 * A ramp of colours: two pinned ends and any number of stops between. The ends are always
 * there, since a ramp whose ends could wander inward would have flat regions nobody asked for.
 * The angle is degrees clockwise, the direction the ramp travels: 0 runs upward, 90 to the right.
 */
export interface Gradient {
  from: string;
  to: string;
  /** The stops between the ends, in the order they were made. Not sorted: a handle dragged past
   *  its neighbour must not change which handle the pointer holds. Readers sort
   *  ({@link gradientStops}). */
  mid: readonly GradientStop[];
  angle: number;
  shape: GradientShape;
  /** Where a ramp with a middle starts, `0..1` of the box; absent is the middle. Kept by a
   *  linear ramp, which ignores it, so changing shape and back loses nothing. */
  origin?: GradientOrigin;
}

/** Whether a shape turns: what an angle is for, and what a wheel over a ramp steps. */
export function turns(shape: GradientShape): boolean {
  return shape !== 'radial';
}

/** Whether a shape has a middle: what an origin is for. */
export function centred(shape: GradientShape): boolean {
  return shape !== 'linear';
}

/** The origin a ramp that never said one means. */
export const GRADIENT_CENTRE: GradientOrigin = { x: 0.5, y: 0.5 };

export function originOf(g: Gradient): GradientOrigin {
  return g.origin ?? GRADIENT_CENTRE;
}

/** The ramp a picker starts on with nothing to start from. */
export const GRADIENT_DEFAULT: Gradient = { from: '#a78bfa', to: '#38bdf8', mid: [], angle: 160, shape: 'linear' };

/**
 * The ramps on offer before the user makes any: dark enough to sit a picture on, one family, no
 * two-colour clashes. All linear, because the angle is the first thing anybody changes.
 */
export const GRADIENT_PRESETS: readonly Gradient[] = [
  { from: '#1c1c1e', to: '#3a3a3c', mid: [], angle: 160, shape: 'linear' },
  { from: '#312e81', to: '#0ea5e9', mid: [], angle: 160, shape: 'linear' },
  { from: '#7c3aed', to: '#db2777', mid: [], angle: 160, shape: 'linear' },
  { from: '#0f766e', to: '#a3e635', mid: [], angle: 160, shape: 'linear' },
  { from: '#b45309', to: '#f59e0b', mid: [], angle: 160, shape: 'linear' },
  { from: '#be123c', to: '#f97316', mid: [{ color: '#a21caf', at: 0.5 }], angle: 160, shape: 'linear' },
  { from: '#f8fafc', to: '#cbd5e1', mid: [], angle: 160, shape: 'linear' },
];

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Every stop, ends included, in position order. */
export function gradientStops(g: Gradient): GradientStop[] {
  return [{ color: g.from, at: 0 }, ...[...g.mid].sort((a, b) => a.at - b.at), { color: g.to, at: 1 }];
}

/**
 * A ramp as CSS, for a preview or a swatch. A radial ramp is a circle reaching the farthest
 * corner, as a canvas painter measuring the corners draws it; a conic ramp's stops are degrees.
 */
export function gradientCss(g: Gradient): string {
  const pct = (v: number) => Math.round(v * 1000) / 10;
  const stops = gradientStops(g)
    .map((s) => `${s.color} ${pct(s.at)}%`)
    .join(', ');
  if (g.shape === 'linear') return `linear-gradient(${g.angle}deg, ${stops})`;
  const { x, y } = originOf(g);
  const at = `${pct(x)}% ${pct(y)}%`;
  if (g.shape === 'radial') return `radial-gradient(circle at ${at}, ${stops})`;
  const turn = gradientStops(g)
    .map((s) => `${s.color} ${Math.round(s.at * 3600) / 10}deg`)
    .join(', ');
  return `conic-gradient(from ${g.angle}deg at ${at}, ${turn})`;
}

/** The ramp laid out left to right whatever its direction: the strip a stop editor shows. */
export function gradientRampCss(g: Gradient): string {
  const stops = gradientStops(g)
    .map((s) => `${s.color} ${Math.round(s.at * 1000) / 10}%`)
    .join(', ');
  return `linear-gradient(90deg, ${stops})`;
}

/** The colours change ends and the angle stays: turning the ramp is what the angle is for. */
export function reverseGradient(g: Gradient): Gradient {
  return { ...g, from: g.to, to: g.from, mid: g.mid.map((s) => ({ ...s, at: 1 - s.at })) };
}

function channels(color: string): [number, number, number] {
  const digits = hexDigits(color);
  if (!digits) return [0, 0, 0];
  const n = parseInt(digits.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** The colour the ramp already has at a position, in sRGB as canvas and CSS mix it: what a new
 *  stop starts as, so placing and colouring a stop are two decisions. */
export function colorAt(g: Gradient, at: number): string {
  const stops = gradientStops(g);
  const t = clamp(at, 0, 1);
  let lo = stops[0] ?? { color: g.from, at: 0 };
  let hi = stops.at(-1) ?? { color: g.to, at: 1 };
  for (let i = 0; i < stops.length - 1; i += 1) {
    const a = stops[i];
    const b = stops[i + 1];
    if (a && b && t >= a.at && t <= b.at) {
      lo = a;
      hi = b;
      break;
    }
  }
  const span = hi.at - lo.at;
  const f = span > 0 ? (t - lo.at) / span : 0;
  const a = channels(lo.color);
  const b = channels(hi.color);
  const hex = a.map((x, i) =>
    Math.round(x + ((b[i] ?? x) - x) * f)
      .toString(16)
      .padStart(2, '0'),
  );
  return `#${hex.join('')}`;
}

/** A stop added where the strip was pressed, in the colour already there, and its index. */
export function addStop(g: Gradient, at: number): { gradient: Gradient; index: number } {
  const stop = { color: colorAt(g, at), at: clamp(at, 0, 1) };
  return { gradient: { ...g, mid: [...g.mid, stop] }, index: g.mid.length };
}

export function moveStop(g: Gradient, index: number, at: number): Gradient {
  return { ...g, mid: g.mid.map((s, i) => (i === index ? { ...s, at: clamp(at, 0, 1) } : s)) };
}

/** A ramp's origin moved, clamped into the box. */
export function moveOrigin(g: Gradient, x: number, y: number): Gradient {
  return { ...g, origin: { x: clamp(x, 0, 1), y: clamp(y, 0, 1) } };
}

/** A copy of a stop at the same place, and its index: the copy keeps the colour already chosen. */
export function cloneStop(g: Gradient, index: number): { gradient: Gradient; index: number } {
  const stop = g.mid[index];
  if (!stop) return { gradient: g, index };
  return { gradient: { ...g, mid: [...g.mid, { ...stop }] }, index: g.mid.length };
}

/** An end copied into a stop of its own at the end's position, for a drag on a pinned end: the
 *  end stays, and what follows the pointer is a stop that started there. */
export function splitEnd(g: Gradient, end: 'from' | 'to'): { gradient: Gradient; index: number } {
  const stop = { color: end === 'from' ? g.from : g.to, at: end === 'from' ? 0 : 1 };
  return { gradient: { ...g, mid: [...g.mid, stop] }, index: g.mid.length };
}

/** Which of a ramp's stops is meant: an end by name, a middle by its index in `mid`. */
export type GradientChoice = { end: 'from' | 'to' } | { mid: number };

/**
 * A dropped stop settled so no two stops share a place: on an end it gives that end its colour
 * and is gone; on another middle stop, the one there gives way. Only on release, since settling
 * as the pointer passed would eat every stop a drag crossed. Says where the dropped stop is now.
 */
export function settleStop(g: Gradient, index: number, near: number): { gradient: Gradient; chosen: GradientChoice } {
  const stop = g.mid[index];
  if (!stop) return { gradient: g, chosen: { end: 'from' } };
  if (stop.at <= near) return { gradient: { ...removeStop(g, index), from: stop.color }, chosen: { end: 'from' } };
  if (stop.at >= 1 - near) return { gradient: { ...removeStop(g, index), to: stop.color }, chosen: { end: 'to' } };
  const mid: GradientStop[] = [];
  let at = index;
  g.mid.forEach((s, i) => {
    if (i !== index && Math.abs(s.at - stop.at) <= near) {
      if (i < index) at -= 1;
      return;
    }
    mid.push(s);
  });
  return { gradient: { ...g, mid }, chosen: { mid: at } };
}

export function colorStop(g: Gradient, index: number, color: string): Gradient {
  return { ...g, mid: g.mid.map((s, i) => (i === index ? { ...s, color } : s)) };
}

export function removeStop(g: Gradient, index: number): Gradient {
  return { ...g, mid: g.mid.filter((_, i) => i !== index) };
}

function colour(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const digits = hexDigits(raw);
  return digits ? `#${digits.length === 8 && digits.endsWith('ff') ? digits.slice(0, 6) : digits}` : null;
}

/** A stored shape; an older `radial` flag is read here and nowhere else. */
function normalizeShape(raw: { shape?: unknown; radial?: unknown }): GradientShape {
  if (raw.shape === 'radial' || raw.shape === 'conic' || raw.shape === 'linear') return raw.shape;
  return raw.radial === true ? 'radial' : 'linear';
}

/** An origin worth storing: null for absent, unreadable, or the middle. */
function normalizeOrigin(raw: unknown): GradientOrigin | null {
  if (!raw || typeof raw !== 'object') return null;
  const { x, y } = raw as { x?: unknown; y?: unknown };
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) return null;
  const o = { x: clamp(x, 0, 1), y: clamp(y, 0, 1) };
  return o.x === GRADIENT_CENTRE.x && o.y === GRADIENT_CENTRE.y ? null : o;
}

/**
 * A stored or offered value as a ramp, null for anything that is not one. `mid` absent is a
 * two-stop ramp; a stop with an unreadable colour is dropped, not painted black.
 */
export function normalizeGradient(raw: unknown): Gradient | null {
  if (!raw || typeof raw !== 'object') return null;
  const g = raw as { from?: unknown; to?: unknown; mid?: unknown; angle?: unknown; origin?: unknown; shape?: unknown; radial?: unknown };
  const from = colour(g.from);
  const to = colour(g.to);
  if (!from || !to) return null;
  const angle = typeof g.angle === 'number' && Number.isFinite(g.angle) ? ((Math.round(g.angle) % 360) + 360) % 360 : 0;
  const mid: GradientStop[] = [];
  for (const entry of Array.isArray(g.mid) ? (g.mid as unknown[]) : []) {
    const stop = entry && typeof entry === 'object' ? (entry as { color?: unknown; at?: unknown }) : null;
    const color = colour(stop?.color);
    const at = typeof stop?.at === 'number' && Number.isFinite(stop.at) ? clamp(stop.at, 0, 1) : null;
    if (color && at !== null) mid.push({ color, at });
  }
  const origin = normalizeOrigin(g.origin);
  return { from, to, mid, angle, shape: normalizeShape(g), ...(origin ? { origin } : {}) };
}

/** Whether two ramps paint the same: the number a shape ignores does not count. */
export function sameGradient(a: Gradient, b: Gradient): boolean {
  const x = normalizeGradient(a);
  const y = normalizeGradient(b);
  if (!x || !y) return false;
  const stops = (g: Gradient) =>
    gradientStops(g)
      .map((s) => `${s.color}@${s.at.toFixed(3)}`)
      .join(',');
  const at = (g: Gradient) => `${originOf(g).x.toFixed(3)},${originOf(g).y.toFixed(3)}`;
  return (
    x.shape === y.shape &&
    (turns(x.shape) ? x.angle === y.angle : true) &&
    (centred(x.shape) ? at(x) === at(y) : true) &&
    stops(x) === stops(y)
  );
}
