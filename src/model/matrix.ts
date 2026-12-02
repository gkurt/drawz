/**
 * 2×3 affine matrix math for {@link Transform}: a flat `[a, b, c, d, e, f]` in Canvas /
 * `DOMMatrix` order, mapping local `(x, y)` to page `(a·x + c·y + e, b·x + d·y + f)`.
 * Every operation returns a fresh array; transforms are immutable values, safe to share and store in undo patches.
 */
import type { Point, Transform } from "./shapes.ts";

/** Map a point through the transform: `(a·x + c·y + e, b·x + d·y + f)`. */
export function apply(m: Transform, x: number, y: number): Point {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

/** Map a point through only the linear part, for turning a page-space displacement into the transform's local axes. */
export function applyLinear(m: Transform, x: number, y: number): Point {
  return { x: m[0] * x + m[2] * y, y: m[1] * x + m[3] * y };
}

/** The inverse of the linear part applied to `(x, y)`; identity when singular. */
export function applyLinearInverse(m: Transform, x: number, y: number): Point {
  const det = m[0] * m[3] - m[1] * m[2];
  if (det === 0) return { x, y };
  const id = 1 / det;
  return { x: (m[3] * x - m[2] * y) * id, y: (-m[1] * x + m[0] * y) * id };
}

/** Compose: `multiply(a, b)` maps a point as `a(b(p))`. Left-multiply transforms in world space; right-multiply in the shape's own space. */
export function multiply(a: Transform, b: Transform): Transform {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

/** The inverse transform; identity linear part when singular (degenerate scale). */
export function invert(m: Transform): Transform {
  const det = m[0] * m[3] - m[1] * m[2];
  const id = det !== 0 ? 1 / det : 0;
  const a = m[3] * id;
  const b = -m[1] * id;
  const c = -m[2] * id;
  const d = m[0] * id;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

/** A pure translation. */
export function translation(x: number, y: number): Transform {
  return [1, 0, 0, 1, x, y];
}

/** A uniform scale by `s` followed by a translation: the shape of a {@link Viewport}. */
export function scaleTranslate(s: number, tx: number, ty: number): Transform {
  return [s, 0, 0, s, tx, ty];
}

/** `m` shifted by a page-space delta (adds to the translation column). */
export function translated(m: Transform, dx: number, dy: number): Transform {
  return [m[0], m[1], m[2], m[3], m[4] + dx, m[5] + dy];
}

/** A transform from the translate ∘ rotate ∘ scale decomposition, for construction sites and tests. */
export function fromTRS(
  x: number,
  y: number,
  scaleX: number,
  scaleY: number,
  rotation: number,
): Transform {
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  return [scaleX * cos, scaleX * sin, -scaleY * sin, scaleY * cos, x, y];
}

/**
 * The angles this engine rounds a turn to: every multiple of 15°. One grid for both
 * places a turn is decided for the user — a figure read from ink, and a rotate
 * gesture under Shift — since a shape drawn upright and one turned upright should sit at
 * the same angles.
 */
export const ANGLE_GRID = (15 * Math.PI) / 180;

/** `angle` rounded to the nearest {@link ANGLE_GRID} multiple. */
export function snapAngle(angle: number): number {
  return Math.round(angle / ANGLE_GRID) * ANGLE_GRID;
}

/** A rotation by `angle` (radians) about a page-space pivot: `T(c)·R·T(−c)`. */
export function rotateAbout(cx: number, cy: number, angle: number): Transform {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // Rotate then re-pin the pivot: translation = c − R·c.
  return [cos, sin, -sin, cos, cx - (cos * cx - sin * cy), cy - (sin * cx + cos * cy)];
}

/** A non-uniform scaling about a local pivot `p`, applied in a shape's own space (right-multiply). */
export function scaleAboutLocal(p: Point, fx: number, fy: number): Transform {
  return [fx, 0, 0, fy, p.x - fx * p.x, p.y - fy * p.y];
}

/** A translate/rotate/scale reading of the matrix, assuming no shear (true for everything the engine produces). `scaleX`/`scaleY` are the basis-vector lengths, `rotation` the first basis vector's angle. */
export function decompose(m: Transform): {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
} {
  return {
    x: m[4],
    y: m[5],
    scaleX: Math.hypot(m[0], m[1]),
    scaleY: Math.hypot(m[2], m[3]),
    rotation: Math.atan2(m[1], m[0]),
  };
}

/** Per-axis scale magnitudes, to keep hit tolerances constant on screen regardless of a shape's scale. */
export function scaleOf(m: Transform): { sx: number; sy: number } {
  return { sx: Math.hypot(m[0], m[1]), sy: Math.hypot(m[2], m[3]) };
}

/** Whether two transforms are componentwise equal (skip a no-op commit). */
export function equals(a: Transform, b: Transform): boolean {
  return (
    a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3] && a[4] === b[4] && a[5] === b[5]
  );
}
