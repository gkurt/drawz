/**
 * The grid reveal: a graph-paper grid uncovered by the cursor, like wiping
 * fog off glass. Each frame the cursor stamps a soft blob into a persistent screen-space
 * mask that decays with a fixed half-life. Screen-space on purpose: the fog lives on the
 * glass while the grid, pinned to logical space, slides underneath. For a surface laid
 * over a live screen: it owns a {@link GridReveal} and paints via {@link GridReveal.paint}
 * below the ink while {@link GridReveal.advance} reports animation.
 *
 * The grid also says what is armed: while an attachment is in effect the reveal is
 * confined to the target's box ({@link GridReveal.setScope}), fine and faint where small.
 */
import { asImageSource, scratchCanvas, type ScratchCanvas } from "./canvas.ts";
import { toScreen, viewportScale, type Viewport } from "./viewport.ts";

/** The one accent everything drawn over the screen wears, Heather: the grid, the edge
 *  frame, the attachment outline, any outline the app draws round a region it is working on,
 *  and (as `SELECT_ACCENT`) the selection frame and caret. One colour, since a second accent
 *  reads as a second thing happening; armed and selected are told apart by stroke (dashed or
 *  faint against solid with handles), not hue. Its own hue, not the destructive colour: "the
 *  surface is armed" is not "this will delete something". Deep enough to hold 3:1 over a
 *  white window and a dark one alike, since it cannot know which it is drawn over. */
export const GRID_ACCENT = "#8369B8";
/** Ink on a fill of {@link GRID_ACCENT}: the lit rung, the armed chip, the scroll arrow. */
export const GRID_ACCENT_INK = "#FFFFFF";
/** The same as `r,g,b`, for rgba() strings. */
const GRID_ACCENT_RGB = "131,105,184";

/** Screen-px radius of the reveal blob, before per-stamp size jitter. */
const REVEAL_RADIUS = 120;
/** Minor grid spacing in logical units; scales with zoom. */
const GRID_LOGICAL = 32;
/** Every Nth line is a brighter major line, for the graph-paper hierarchy. */
const MAJOR_EVERY = 4;
/** Fraction of the blob radius fully lit before the falloff. Small: a hard plateau reads
 *  as a stencil glued to the cursor. */
const SOLID_FRACTION = 0.25;
/** Half-life of the revealed trail, ms. */
const TRAIL_HALF_LIFE = 420;
/** Gap between stamps along the cursor's path, so fast flicks leave a continuous wake. */
const STAMP_SPACING = REVEAL_RADIUS / 3;
/** Cap on stamps per frame, so a huge flick smears rather than stalls. */
const MAX_STAMPS = 32;
/** Distinct ragged-blob sprites to stamp with. */
const STAMP_VARIANTS = 4;
/** How long after the last move the trail keeps animating: ~6 half-lives, under 2% residue. */
const SETTLE_MS = 2400;
/** Slices the wake's box is kept in, so it can shrink as the trail decays: a stamp joins the
 *  newest, and a slice older than {@link SETTLE_MS} holds nothing the mask can still show and
 *  is dropped. Four is enough that the box is never more than {@link SETTLE_MS}/4 stale, and
 *  few enough that the union is trivial. Without this the box only ever grew, and a cursor
 *  swept across a display made every later frame decay, stroke and composite the whole screen
 *  (measured: `lab/gpuilab/README.md`). */
const WAKE_SLICES = 4;
/** Below this many cells across its shorter side a scoped grid switches to the fine mode:
 *  one or two lines inside a button read as a stray mark. */
const DENSE_UNDER_CELLS = 6;
/** Floor on the fine mode's spacing (screen px), so it stops at a texture and never a wash. */
const MIN_DENSE_STEP = 6;
/** Line strengths, coarse and fine. The fine mode is fainter: four times the lines would
 *  be four times the wash over something small. */
const COARSE_INK = { minor: 0.35, major: 0.75, under: 0.1 };
const FINE_INK = { minor: 0.16, major: 0.42, under: 0.06 };

/** A box the grid is confined to, in the paint canvas's own CSS pixels. */
export interface GridScope {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** How faint the two line weights and their under-stroke are drawn. */
export interface GridInk {
  minor: number;
  major: number;
  under: number;
}

/** Everything a frame needs to rasterize the grid. */
export interface GridPlan {
  step: number;
  ink: GridInk;
  /** The point line 0 passes through: the viewport's logical origin, or the scope's corner. */
  ox: number;
  oy: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A screen-px box: a slice of the wake, or the whole of it. */
type Wake = { x0: number; y0: number; x1: number; y1: number };

function union(a: Wake, b: Wake): Wake {
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  };
}

/** The parts of `outer` that `inner` does not cover, as up to four rectangles: what to wipe
 *  from the mask when the wake's box shrinks. Exported for the cross-language fixture only
 *  ({@link ./parity.fixtures.json}); nothing outside this file calls it. */
export function minus(outer: Wake, inner: Wake): Wake[] {
  const out: Wake[] = [];
  const push = (x0: number, y0: number, x1: number, y1: number) => {
    if (x1 > x0 && y1 > y0) out.push({ x0, y0, x1, y1 });
  };
  const clampY = (y: number) => Math.min(Math.max(y, outer.y0), outer.y1);
  const clampX = (x: number) => Math.min(Math.max(x, outer.x0), outer.x1);
  // Above, below, then the two sides of the band `inner` sits in.
  push(outer.x0, outer.y0, outer.x1, clampY(inner.y0));
  push(outer.x0, clampY(inner.y1), outer.x1, outer.y1);
  push(outer.x0, clampY(inner.y0), clampX(inner.x0), clampY(inner.y1));
  push(clampX(inner.x1), clampY(inner.y0), outer.x1, clampY(inner.y1));
  return out;
}

/** Decide what this frame draws, in CSS pixels. Pure, so the two rules are testable: a
 *  scoped grid never paints outside its box, and a box too small for
 *  {@link DENSE_UNDER_CELLS} cells is subdivided and faded. Null when nothing to draw. */
export function gridPlan(args: {
  /** Coarse spacing, screen px: {@link GRID_LOGICAL} through the viewport's scale. */
  step: number;
  /** The viewport's logical origin in screen px, used when nothing is scoped. */
  origin: { x: number; y: number };
  scope: GridScope | null;
  /** The box the reveal mask can currently show, screen px. */
  bounds: Wake;
  /** The canvas, CSS px: the outer clamp when nothing is scoped. */
  canvas: { w: number; h: number };
}): GridPlan | null {
  const { scope, bounds: b } = args;
  let step = args.step;
  if (!(step > 0)) return null;
  let ink = COARSE_INK;
  if (scope && Math.min(scope.w, scope.h) < step * DENSE_UNDER_CELLS) {
    step = Math.max(step / MAJOR_EVERY, MIN_DENSE_STEP);
    ink = FINE_INK;
  }
  const x0 = Math.max(scope ? scope.x : 0, b.x0);
  const y0 = Math.max(scope ? scope.y : 0, b.y0);
  const x1 = Math.min(scope ? scope.x + scope.w : args.canvas.w, b.x1);
  const y1 = Math.min(scope ? scope.y + scope.h : args.canvas.h, b.y1);
  if (x1 <= x0 || y1 <= y0) return null;
  // Scoped, the grid counts from the box's corner, so its first line is the target's edge
  // and the grid travels with the target.
  const origin = scope ? { x: scope.x, y: scope.y } : args.origin;
  return { step, ink, ox: origin.x, oy: origin.y, x0, y0, x1, y1 };
}

/** The numbers the Rust twin (`crates/draw/src/render/grid.rs`) has to hold too. The pure
 *  functions here carry the rest of the parity fixture; these are the ones only the reveal's
 *  state machine reads, which a fixture cannot reach through a call. */
export const GRID_CONSTANTS = {
  REVEAL_RADIUS,
  GRID_LOGICAL,
  MAJOR_EVERY,
  SOLID_FRACTION,
  TRAIL_HALF_LIFE,
  STAMP_SPACING,
  MAX_STAMPS,
  STAMP_VARIANTS,
  SETTLE_MS,
  WAKE_SLICES,
  DENSE_UNDER_CELLS,
  MIN_DENSE_STEP,
} as const;

/** Position-seeded pseudo-random in [0,1): a resting cursor restamps identically every
 *  frame (no shimmer) while a moving one tears the fog open irregularly. */
function jitter(x: number, y: number, k: number): number {
  const s = Math.sin(x * 12.9898 + y * 78.233 + k * 37.719) * 43758.5453;
  return s - Math.floor(s);
}

/** Tiny deterministic PRNG for baking the sprite variants. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/** Tracks the cursor, owns the reveal mask, eases the enter/leave fade. Call {@link moveTo}
 *  on pointer move, {@link hide} on leave, and {@link paint} per frame while {@link advance}
 *  reports animation. */
export class GridReveal {
  private px = 0;
  private py = 0;
  private alpha = 0;
  private target = 0;
  private last = 0;
  /** Elapsed ms of the latest advance, consumed by the next paint's decay pass. */
  private dt = 0;
  private moved = false;
  /** When a motionless trail has fully dissolved and the frame loop may stop. */
  private settleAt = 0;

  private mask: ScratchCanvas | null = null;
  private maskCtx: CanvasRenderingContext2D | null = null;
  private stampSprites: ScratchCanvas[] = [];
  private stampSize = 0;
  /** Screen position (CSS px) of the last stamp, to interpolate the wake. */
  private lastX = 0;
  private lastY = 0;
  private hasLast = false;
  /** The wake's box in {@link WAKE_SLICES} slices, newest first, bounding everything the mask
   *  may still reveal, so a frame decays, strokes and composites only where it can show.
   *  Sliced so it shrinks again as the trail dies; see {@link WAKE_SLICES}. */
  private slices: (Wake | null)[] = new Array(WAKE_SLICES).fill(null);
  /** When the newest slice began, ms. */
  private sliceAt = 0;
  /** The density the mask was made at, so a wipe in screen px can reach its pixels. */
  private maskDpr = 1;
  /** The box the grid is confined to, or null for the whole canvas. */
  private scope: GridScope | null = null;

  /** Confine the grid to the box the ink will belong to, or null for the whole surface:
   *  graph paper filling a button is the same sentence as the attachment outline, where
   *  the user is already looking. Lines anchor to the box while it holds. A box too
   *  small for a few cells switches to a finer, fainter grid ({@link DENSE_UNDER_CELLS}). */
  setScope(scope: GridScope | null): void {
    this.scope = scope && scope.w > 0 && scope.h > 0 ? { ...scope } : null;
  }

  /** Reveal (or move) the pool to a logical point. */
  moveTo(x: number, y: number): void {
    this.px = x;
    this.py = y;
    this.target = 1;
    this.moved = true;
  }

  /** Fade the pool out. The next reveal starts a fresh blob rather than a wake from the exit. */
  hide(): void {
    this.target = 0;
    this.hasLast = false;
  }

  /** Step the fades; true while anything is still animating. */
  advance(now: number): boolean {
    if (!this.last) this.last = now;
    this.dt = Math.min(64, now - this.last);
    this.last = now;
    const k = 1 - Math.pow(0.0001, this.dt / 1000);
    this.alpha += (this.target - this.alpha) * k;
    if (Math.abs(this.target - this.alpha) < 0.005) this.alpha = this.target;
    if (this.moved) {
      this.moved = false;
      this.settleAt = now + SETTLE_MS;
    }
    if (this.alpha <= 0.001 && this.target === 0) this.reset();
    this.roll(now);
    return this.alpha !== this.target || (this.alpha > 0.001 && now < this.settleAt);
  }

  /** Paint onto its own DPR-scaled canvas: decay the mask, stamp the path since the last
   *  frame, draw the grid across the revealed box, shape it through the mask. Always clears first. */
  paint(ctx: CanvasRenderingContext2D, v: Viewport): void {
    const { canvas } = ctx;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (this.alpha <= 0.001) return;
    if (!(viewportScale(v) > 0)) return;

    const t = ctx.getTransform();
    const dpr = t.a || 1;
    const mask = this.ensureMask(canvas, dpr);
    const m = this.maskCtx;
    if (!mask || !m) return;
    this.ensureStamps(dpr);

    // Half-life decay over the frame's dt.
    m.setTransform(1, 0, 0, 1, 0, 0);
    if (this.dt > 0) {
      m.globalCompositeOperation = "destination-out";
      m.fillStyle = `rgba(0,0,0,${1 - Math.pow(0.5, this.dt / TRAIL_HALF_LIFE)})`;
      m.fillRect(0, 0, mask.width, mask.height);
      this.dt = 0;
    }

    // Re-stamp along the cursor's path. A resting cursor restamps in place (see `jitter`),
    // holding its pool against the decay.
    m.globalCompositeOperation = "source-over";
    const c = toScreen(v, this.px, this.py);
    const dist = this.hasLast ? Math.hypot(c.x - this.lastX, c.y - this.lastY) : 0;
    if (dist > STAMP_SPACING) {
      const steps = Math.min(MAX_STAMPS, Math.ceil(dist / STAMP_SPACING));
      for (let i = 1; i <= steps; i++) {
        this.stamp(m, t, this.lastX + ((c.x - this.lastX) * i) / steps, this.lastY + ((c.y - this.lastY) * i) / steps);
      }
    } else {
      this.stamp(m, t, c.x, c.y);
    }
    m.globalAlpha = 1;
    this.lastX = c.x;
    this.lastY = c.y;
    this.hasLast = true;

    // Only across the box the mask can reveal, and the target's box while scoped: a wake
    // wandering off a scoped target paints nothing.
    const wake = this.wake();
    if (!wake) return;
    const plan = gridPlan({
      step: GRID_LOGICAL * viewportScale(v),
      // The viewport's logical-origin offset is `(v[4], v[5])`.
      origin: { x: v[4], y: v[5] },
      scope: this.scope,
      bounds: wake,
      canvas: { w: canvas.width / dpr, h: canvas.height / dpr },
    });
    if (!plan) return;
    const { step, ink, ox: vtx, oy: vty, x0, y0, x1, y1 } = plan;

    ctx.save();

    // Lines counted from the plan's anchor, minors and majors (every {@link MAJOR_EVERY}th).
    // The half-pixel offset keeps hairlines crisp; n = 0 is a major, so a scoped grid puts
    // one on the target's edge.
    const minor = new Path2D();
    const major = new Path2D();
    for (let n = Math.ceil((x0 - vtx) / step); vtx + n * step <= x1; n++) {
      const x = Math.round(vtx + n * step) + 0.5;
      const path = ((n % MAJOR_EVERY) + MAJOR_EVERY) % MAJOR_EVERY === 0 ? major : minor;
      path.moveTo(x, y0);
      path.lineTo(x, y1);
    }
    for (let n = Math.ceil((y0 - vty) / step); vty + n * step <= y1; n++) {
      const y = Math.round(vty + n * step) + 0.5;
      const path = ((n % MAJOR_EVERY) + MAJOR_EVERY) % MAJOR_EVERY === 0 ? major : minor;
      path.moveTo(x0, y);
      path.lineTo(x1, y);
    }
    // A dark under-stroke so the grid reads over bright content. An extra stroke, not
    // shadowBlur: this restrokes every frame across most of the screen.
    ctx.lineWidth = 2;
    ctx.strokeStyle = `rgba(0,0,0,${ink.under})`;
    ctx.stroke(minor);
    ctx.stroke(major);
    ctx.lineWidth = 1;
    ctx.strokeStyle = `rgba(${GRID_ACCENT_RGB},${ink.minor})`;
    ctx.stroke(minor);
    ctx.strokeStyle = `rgba(${GRID_ACCENT_RGB},${ink.major})`;
    ctx.stroke(major);

    // destination-in multiplies alpha by mask x fade in one pass.
    ctx.globalCompositeOperation = "destination-in";
    ctx.globalAlpha = this.alpha;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(asImageSource(mask), 0, 0);

    ctx.restore();
  }

  /** Stamp one ragged blob into the mask, with variant, size, spin and strength seeded from the point. */
  private stamp(m: CanvasRenderingContext2D, t: DOMMatrix, x: number, y: number): void {
    const sprite = this.stampSprites[Math.floor(jitter(x, y, 1) * this.stampSprites.length)];
    if (!sprite) return;
    const r = REVEAL_RADIUS * (0.8 + jitter(x, y, 2) * 0.35);
    m.globalAlpha = 0.8 + jitter(x, y, 3) * 0.2;
    m.setTransform(t);
    m.translate(x, y);
    m.rotate(jitter(x, y, 4) * Math.PI * 2);
    m.drawImage(asImageSource(sprite), -r, -r, r * 2, r * 2);

    const pad = REVEAL_RADIUS * 1.15 + 4;
    const box = { x0: x - pad, y0: y - pad, x1: x + pad, y1: y + pad };
    const newest = this.slices[0];
    this.slices[0] = newest ? union(newest, box) : box;
  }

  /** The box the mask may still reveal: the union of the slices that have not aged out. */
  private wake(): Wake | null {
    let out: Wake | null = null;
    for (const s of this.slices) if (s) out = out ? union(out, s) : s;
    return out;
  }

  /** Age the wake's slices. When the oldest is dropped the box can shrink, and whatever the
   *  mask still held out there is wiped: a multiplicative decay never reaches zero in eight
   *  bits, so a region that stopped being decayed would keep a faint permanent residue. */
  private roll(now: number): void {
    if (this.sliceAt === 0) {
      this.sliceAt = now;
      return;
    }
    if (now - this.sliceAt < SETTLE_MS / WAKE_SLICES) return;
    this.sliceAt = now;
    const before = this.wake();
    this.slices.pop();
    this.slices.unshift(null);
    const after = this.wake();
    const m = this.maskCtx;
    if (!before || !m) return;
    const gone = after ? minus(before, after) : [before];
    if (!gone.length) return;
    m.save();
    m.setTransform(1, 0, 0, 1, 0, 0);
    m.globalCompositeOperation = "destination-out";
    m.fillStyle = "rgba(0,0,0,1)";
    const d = this.maskDpr;
    for (const b of gone) {
      m.fillRect(
        Math.floor(b.x0 * d),
        Math.floor(b.y0 * d),
        Math.ceil((b.x1 - b.x0) * d) + 1,
        Math.ceil((b.y1 - b.y0) * d) + 1,
      );
    }
    m.restore();
  }

  /** The reveal mask at the target's device pixels. Resizing clears it.  */
  private ensureMask(canvas: HTMLCanvasElement, dpr: number): ScratchCanvas | null {
    this.maskDpr = dpr;
    if (!this.mask) {
      this.mask = scratchCanvas(canvas.width, canvas.height);
      if (!this.mask) return null;
      this.maskCtx = this.mask.getContext("2d");
    }
    if (this.mask.width !== canvas.width || this.mask.height !== canvas.height) {
      this.mask.width = canvas.width;
      this.mask.height = canvas.height;
      this.hasLast = false;
      this.slices.fill(null);
    }
    return this.mask;
  }

  /** The pre-rendered blobs at device resolution, rebuilt when the DPR changes: a soft
   *  falloff with bites out of the rim and dimples inside, so accumulated stamps read as
   *  unevenly wiped fog. Repeated stamping fills the dimples in. */
  private ensureStamps(dpr: number): void {
    const size = Math.max(2, Math.round(REVEAL_RADIUS * 2 * dpr));
    if (this.stampSize === size && this.stampSprites.length > 0) return;
    this.stampSize = size;
    this.stampSprites = [];
    for (let i = 0; i < STAMP_VARIANTS; i++) {
      const sprite = scratchCanvas(size, size);
      const g = sprite?.getContext("2d");
      if (!sprite || !g) continue;
      const rnd = lcg(0x9e3779b9 + i * 0x85ebca6b);
      const r = size / 2;
      const grad = g.createRadialGradient(r, r, 0, r, r, r);
      grad.addColorStop(0, "rgba(255,255,255,1)");
      grad.addColorStop(SOLID_FRACTION, "rgba(255,255,255,1)");
      grad.addColorStop(0.65, "rgba(255,255,255,0.55)");
      grad.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = grad;
      g.fillRect(0, 0, size, size);
      g.globalCompositeOperation = "destination-out";
      const bite = (dist: number, radius: number, strength: number) => {
        const a = rnd() * Math.PI * 2;
        const bx = r + Math.cos(a) * dist;
        const by = r + Math.sin(a) * dist;
        const cut = g.createRadialGradient(bx, by, 0, bx, by, radius);
        cut.addColorStop(0, `rgba(0,0,0,${strength})`);
        cut.addColorStop(1, "rgba(0,0,0,0)");
        g.fillStyle = cut;
        g.fillRect(bx - radius, by - radius, radius * 2, radius * 2);
      };
      // Ragged rim…
      const rimBites = 5 + Math.floor(rnd() * 3);
      for (let bi = 0; bi < rimBites; bi++) {
        bite(r * (0.62 + rnd() * 0.42), r * (0.16 + rnd() * 0.22), 0.9);
      }
      // …and a mottled interior.
      for (let bi = 0; bi < 3; bi++) {
        bite(r * (0.15 + rnd() * 0.4), r * (0.18 + rnd() * 0.2), 0.35);
      }
      this.stampSprites.push(sprite);
    }
  }

  /** Wipe the mask once the leave fade completes. */
  private reset(): void {
    this.hasLast = false;
    this.slices.fill(null);
    this.sliceAt = 0;
    if (this.mask && this.maskCtx) {
      this.maskCtx.setTransform(1, 0, 0, 1, 0, 0);
      this.maskCtx.globalCompositeOperation = "source-over";
      this.maskCtx.clearRect(0, 0, this.mask.width, this.mask.height);
    }
  }
}
