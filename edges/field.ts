/**
 * Axis-aligned edge detection over a luma raster, the primitive under both "where are the
 * lines on this screen" features (see `index.ts`).
 *
 * A column or row is scored by its longest run of sign-consistent gradient pixels, not by
 * mean magnitude: window borders and panels are long faint lines, text is short
 * sign-alternating runs.
 *
 * A step is relative to its neighbours. An absolute floor either misses a light-grey
 * divider (2 to 4 luma after downscale) or admits a wallpaper sky that ramps a couple of
 * luma per pixel indefinitely. So a pixel participates when it clears a low floor and
 * stands out from the median gradient beside it ({@link PROMINENCE}).
 *
 * Each edge carries prefix counts of participating pixels, so any segment's support is
 * O(1); a column strong at the top may be blank further down, which {@link findRegions} cares
 * about.
 *
 * Positions are sub-pixel. The raster is a 9 to 16x downscale, but a boundary partway
 * through a block leaves proportional gradient in the neighbouring columns, and the
 * magnitude-weighted centroid recovers it ({@link centroidOffset}). {@link EdgeMark.pos} is a
 * fractional pixel-boundary position: 0 the first pixel's outer boundary, 1 the last's,
 * and a hard step between raster pixels 39 and 40 reads 40/n from either column of its
 * plateau.
 */
import type { EdgeMark } from '#src/index.ts';

/** Gradient a pixel needs to participate. Low on purpose; {@link PROMINENCE} is the
 *  discriminator, this only keeps quantisation noise out. */
const PIXEL_GRAD_FLOOR = 1.5;
/** How many times the local median gradient a pixel must reach. The ramp rejector: a
 *  smooth wallpaper sits at 1, a real divider measured 2.6 to 6x its neighbourhood. */
const PROMINENCE = 2;
/** Half-width of the local median window. Wide enough to be a divider's neighbourhood,
 *  narrow enough not to reach the other side of a slim panel. */
const BASELINE_SPAN = 6;
/** Excluded from the local median: an antialiased boundary is 2 to 3 pixels wide, and its
 *  own skirt as neighbourhood would suppress every edge. */
const BASELINE_SKIRT = 1;
/** {@link PIXEL_GRAD_FLOOR} for measuring where a known edge continues, a weaker question
 *  than finding one. */
const SUPPORT_GRAD_FLOOR = 1;
/** {@link PROMINENCE} for measuring a known edge, relaxed for the same reason. */
const SUPPORT_PROMINENCE = 1.4;
/** Longest run as a fraction of the axis for a column/row to be an edge. The text rejector. */
const MIN_RUN_FRACTION = 0.18;
/** Bridge runs across this many non-participating pixels (antialiasing, occlusion). */
const MAX_RUN_GAP = 3;
/** Per-axis cap, strongest first. */
const MAX_EDGES = 32;
/** Columns/rows this close to a stronger edge stepping the same way are that edge (an
 *  antialiased boundary is 2 to 3 pixels wide). Opposite directions are not merged: they
 *  are the two sides of a thin line, and a rect or snap may want either. */
const PLATEAU = 2;
/** How far either side of an edge to look for support along its length. After a 8 to 10x
 *  downscale a straight border lands a pixel off the peak column depending on the row;
 *  probing only the peak scored real windows around 0.6. Cannot invent support. */
const SUPPORT_DILATION = 1;
/** Mean step at which an edge is fully convincing for {@link Edge.confidence}. A 3-luma
 *  hairline still scores, it just does not outrank a drawn frame. */
const STRONG_STEP = 8;
/** Share of {@link Edge.confidence} that is coverage; it has the fewest ways to be
 *  accidentally true. */
const COVERAGE_SHARE = 0.65;

export interface EdgeOptions {
  gradFloor?: number;
  supportFloor?: number;
  minRunFraction?: number;
  maxRunGap?: number;
  maxEdges?: number;
  /** See {@link PROMINENCE}; 0 disables the test. */
  prominence?: number;
}

export interface Edge extends EdgeMark {
  /** Column (vertical) or row (horizontal) in the analyzed raster. */
  index: number;
  /** Longest run as a fraction of the axis; the ranking energy. */
  energy: number;
  /** How much this looks like a drawn line, 0..1: coverage and local distinctness. See
   *  {@link Region.confidence}. */
  confidence: number;
  /** Prefix counts of participating pixels, per direction; element `k` covers steps
   *  `[0, k)`. See {@link segmentSupport}. */
  support: EdgeSupport;
}

export interface EdgeSupport {
  pos: Int32Array;
  neg: Int32Array;
}

/** Segment queries are in raster steps, not fractions. */
export interface EdgeField {
  width: number;
  height: number;
  verticals: Edge[];
  horizontals: Edge[];
}

/** Nothing detected; safe to snap against or search. */
export function emptyField(): EdgeField {
  return { width: 0, height: 0, verticals: [], horizontals: [] };
}

/**
 * Axis-aligned edges in a `width x height` luma plane (0..255, row-major). Two gradient
 * passes, a local-median pass each, and a support pass per edge, so hand in a downscaled
 * raster (`sampleLuma`).
 */
export function analyze(luma: Float32Array, width: number, height: number, options: EdgeOptions = {}): EdgeField {
  const floor = options.gradFloor ?? PIXEL_GRAD_FLOOR;
  const supportFloor = options.supportFloor ?? SUPPORT_GRAD_FLOOR;
  const minRun = options.minRunFraction ?? MIN_RUN_FRACTION;
  const maxGap = options.maxRunGap ?? MAX_RUN_GAP;
  const maxEdges = options.maxEdges ?? MAX_EDGES;
  const prominence = options.prominence ?? PROMINENCE;
  if (width < 3 || height < 3) return emptyField();

  // Per column, the longest same-direction run of horizontal-gradient pixels down the rows.
  const gradX = (x: number, y: number) => luma[y * width + x + 1]! - luma[y * width + x - 1]!;
  const gradY = (x: number, y: number) => luma[(y + 1) * width + x]! - luma[(y - 1) * width + x]!;

  // Each gradient against the median beside it along the same line, so a divider is
  // compared with its margin and a ramp with more ramp. Precomputed per axis.
  const baselineX = localMedians(width, height, gradX, true);
  const baselineY = localMedians(width, height, gradY, false);
  const stepX = (x: number, y: number) => step(gradX(x, y), baselineX[y * width + x]!, floor, prominence);
  const stepY = (x: number, y: number) => step(gradY(x, y), baselineY[y * width + x]!, floor, prominence);

  const cols = axisScan(width, height, stepX, maxGap);
  const rows = axisScan(height, width, (y, x) => stepY(x, y), maxGap);

  // Support probes one pixel either side ([`SUPPORT_DILATION`]), clamped to the raster.
  const near = (i: number, limit: number) => Math.max(1, Math.min(i, limit - 2));
  const supportAt = (raw: number, base: number) => step(raw, base, supportFloor, prominence > 0 ? SUPPORT_PROMINENCE : 0);
  const spreadX = (x: number, y: number) =>
    strongest(SUPPORT_DILATION, (d) => {
      const at = near(x + d, width);
      return supportAt(gradX(at, y), baselineX[y * width + at]!);
    });
  const spreadY = (x: number, y: number) =>
    strongest(SUPPORT_DILATION, (d) => {
      const at = near(y + d, height);
      return supportAt(gradY(x, at), baselineY[at * width + x]!);
    });

  // The sub-pixel half of {@link EdgeMark.pos}. The centroid reads raw gradients beside the
  // peak, since the skirt's outer samples are exactly what gating rejects. Rows are admitted
  // by the peak's relaxed gate in the edge's direction, so the opposite-sign side of a thin
  // line never pulls the centroid.
  const offsetV = (x: number, sign: number) =>
    x < 2 || x > width - 3
      ? 0
      : centroidOffset(
          height,
          sign,
          (y, d) => gradX(x + d, y),
          (y) => supportAt(gradX(x, y), baselineX[y * width + x]!),
        );
  const offsetH = (y: number, sign: number) =>
    y < 2 || y > height - 3
      ? 0
      : centroidOffset(
          width,
          sign,
          (x, d) => gradY(x, y + d),
          (x) => supportAt(gradY(x, y), baselineY[y * width + x]!),
        );

  return {
    width,
    height,
    verticals: peaks(cols, width, minRun, maxEdges, (x) => buildSupport(height, (y) => spreadX(x, y)), offsetV),
    horizontals: peaks(rows, height, minRun, maxEdges, (y) => buildSupport(width, (x) => spreadY(x, y)), offsetH),
  };
}

/** Fraction of steps in `[from, to)` whose gradient participates, in whichever direction
 *  dominates. */
export function segmentSupport(edge: Edge, from: number, to: number): number {
  const last = edge.support.pos.length - 1;
  const a = Math.max(0, Math.min(Math.min(from, to), last));
  const b = Math.max(0, Math.min(Math.max(from, to), last));
  const len = b - a;
  if (len <= 0) return 0;
  const positive = edge.support.pos[b]! - edge.support.pos[a]!;
  const negative = edge.support.neg[b]! - edge.support.neg[a]!;
  return Math.max(positive, negative) / len;
}

/** The signed gradient if it is a step (clears the floor and `prominence`x the baseline),
 *  else 0. Signed so callers can still ask which way. */
function step(grad: number, baseline: number, floor: number, prominence: number): number {
  const magnitude = Math.abs(grad);
  if (magnitude < floor) return 0;
  // The floor doubles as the baseline's floor: on a flat surface the median is 0.
  if (prominence > 0 && magnitude < prominence * Math.max(baseline, floor / prominence)) return 0;
  return grad;
}

/** Per-pixel local median of |grad| along the line the gradient is measured across,
 *  excluding the pixel's own skirt ({@link BASELINE_SKIRT}). */
function localMedians(width: number, height: number, grad: (x: number, y: number) => number, alongRow: boolean): Float32Array {
  const out = new Float32Array(width * height);
  const limit = alongRow ? width : height;
  const lines = alongRow ? height : width;
  // The hot loop of the package, one median per pixel per axis: the window is
  // insertion-sorted into a fixed array, since `Array#sort`'s callback dominated at 320x180.
  const magnitude = new Float32Array(limit);
  const window = new Float32Array(2 * (BASELINE_SPAN - BASELINE_SKIRT));
  for (let a = 0; a < lines; a++) {
    for (let b = 1; b < limit - 1; b++) magnitude[b] = Math.abs(alongRow ? grad(b, a) : grad(a, b));

    for (let b = 1; b < limit - 1; b++) {
      let count = 0;
      for (let d = -BASELINE_SPAN; d <= BASELINE_SPAN; d++) {
        if (d >= -BASELINE_SKIRT && d <= BASELINE_SKIRT) continue;
        const at = b + d;
        if (at < 1 || at >= limit - 1) continue;
        const value = magnitude[at]!;
        let i = count++;
        while (i > 0 && window[i - 1]! > value) {
          window[i] = window[i - 1]!;
          i--;
        }
        window[i] = value;
      }
      out[alongRow ? a * width + b : b * width + a] = count > 0 ? window[count >> 1]! : 0;
    }
  }
  return out;
}

/** One axis scanned: per index, the longest sign-consistent run, its sign, and its strength. */
interface AxisScan {
  energy: Float32Array;
  sign: Float32Array;
  strength: Float32Array;
}

/** Scan `n` lines of `m` pixels, where `at(i, j)` is the signed gradient or 0 for a non-step. */
function axisScan(n: number, m: number, at: (i: number, j: number) => number, maxGap: number): AxisScan {
  const energy = new Float32Array(n);
  const sign = new Float32Array(n);
  const strength = new Float32Array(n);
  for (let i = 1; i < n - 1; i++) {
    const run = longestRun(m, (j) => at(i, j), maxGap);
    energy[i] = run.run / m;
    sign[i] = run.sign;
    strength[i] = run.strength;
  }
  return { energy, sign, strength };
}

/**
 * Longest same-sign run along `len`, bridging up to `maxGap` non-steps. The + and -
 * directions are tracked independently and the winner returned, which is what rejects
 * text, along with the winning direction's mean magnitude for confidence.
 */
function longestRun(len: number, step: (i: number) => number, maxGap: number): { run: number; sign: number; strength: number } {
  let posBest = 0;
  let posCur = 0;
  let posGap = 0;
  let posSum = 0;
  let posCount = 0;
  let negBest = 0;
  let negCur = 0;
  let negGap = 0;
  let negSum = 0;
  let negCount = 0;
  for (let i = 0; i < len; i++) {
    const d = step(i);
    if (d > 0) {
      posCur += 1 + posGap;
      posGap = 0;
      posSum += d;
      posCount++;
      if (posCur > posBest) posBest = posCur;
    } else if (++posGap > maxGap) {
      posCur = 0;
      posGap = 0;
    }
    if (d < 0) {
      negCur += 1 + negGap;
      negGap = 0;
      negSum -= d;
      negCount++;
      if (negCur > negBest) negBest = negCur;
    } else if (++negGap > maxGap) {
      negCur = 0;
      negGap = 0;
    }
  }
  return posBest >= negBest
    ? { run: posBest, sign: 1, strength: posCount > 0 ? posSum / posCount : 0 }
    : { run: negBest, sign: -1, strength: negCount > 0 ? negSum / negCount : 0 };
}

/**
 * Boundary offset from the peak column in fractional columns (-0.5..0.5): the
 * magnitude-weighted centroid of raw gradients across the one-pixel skirt. Exact for an
 * ideal downscaled step (gradients `t*D, D, (1-t)*D` give centroid `0.5 - t`), and it
 * dissolves the two-column plateau of a step between blocks to their shared boundary.
 *
 * `grad(j, d)` is the raw gradient `d` columns off position `j`; `gate(j)` admits a row,
 * and only rows stepping the edge's own way count.
 */
function centroidOffset(len: number, sign: number, grad: (j: number, d: number) => number, gate: (j: number) => number): number {
  let low = 0;
  let mid = 0;
  let high = 0;
  for (let j = 1; j < len - 1; j++) {
    const center = gate(j);
    if (center === 0 || Math.sign(center) !== sign) continue;
    low += Math.max(0, sign * grad(j, -1));
    mid += sign * center;
    high += Math.max(0, sign * grad(j, 1));
  }
  const total = low + mid + high;
  if (total <= 0) return 0;
  return Math.max(-0.5, Math.min(0.5, (high - low) / total));
}

/** Largest-magnitude `at(d)` over `[-spread, spread]`, sign kept. */
function strongest(spread: number, at: (d: number) => number): number {
  let best = 0;
  for (let d = -spread; d <= spread; d++) {
    const value = at(d);
    if (Math.abs(value) > Math.abs(best)) best = value;
  }
  return best;
}

/** Running counts of participating steps along one edge, per direction. */
function buildSupport(len: number, step: (i: number) => number): EdgeSupport {
  const pos = new Int32Array(len + 1);
  const neg = new Int32Array(len + 1);
  for (let i = 0; i < len; i++) {
    const d = step(i);
    pos[i + 1] = pos[i]! + (d > 0 ? 1 : 0);
    neg[i + 1] = neg[i]! + (d < 0 ? 1 : 0);
  }
  return { pos, neg };
}

/** Local-maxima edges clearing `minRun`, longest first, plateau-collapsed and capped.
 *  Support and sub-pixel offset are computed only for survivors, since each is a raster pass. */
function peaks(
  scan: AxisScan,
  n: number,
  minRun: number,
  maxEdges: number,
  support: (index: number) => EdgeSupport,
  offset: (index: number, sign: number) => number,
): Edge[] {
  const { energy, sign, strength } = scan;
  const found: Array<Omit<Edge, 'support'>> = [];
  for (let i = 1; i < n - 1; i++) {
    const e = energy[i]!;
    if (e < minRun) continue;
    if (e < energy[i - 1]! || e < energy[i + 1]!) continue; // non-max suppression
    found.push({
      pos: i,
      index: i,
      sign: sign[i]!,
      energy: e,
      confidence: confidenceOf(e, strength[i]!),
    });
  }
  // Equal runs are broken by step strength: an antialiased skirt column has the same run as
  // its peak, and keeping it would put the centroid's reach short of the boundary.
  found.sort((a, b) => (b.energy !== a.energy ? b.energy - a.energy : strength[b.index]! - strength[a.index]!));
  const kept: Array<Omit<Edge, 'support'>> = [];
  for (const edge of found) {
    if (kept.length >= maxEdges) break;
    const duplicate = kept.some((prev) => prev.sign === edge.sign && Math.abs(prev.index - edge.index) <= PLATEAU);
    if (!duplicate) kept.push(edge);
  }
  return kept.map((e) => ({
    ...e,
    pos: (e.index + offset(e.index, e.sign) + 0.5) / n,
    support: support(e.index),
  }));
}

/** See {@link Edge.confidence}. */
function confidenceOf(coverage: number, strength: number): number {
  const contrast = Math.min(1, strength / STRONG_STEP);
  return Math.min(1, COVERAGE_SHARE * coverage + (1 - COVERAGE_SHARE) * contrast);
}
