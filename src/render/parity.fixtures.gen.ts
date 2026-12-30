/**
 * Writes {@link ./parity.fixtures.json} from this package's implementation, so the inputs are
 * authored once and the answers are never typed by hand.
 *
 * ```bash
 * bun run src/render/parity.fixtures.gen.ts
 * ```
 *
 * Regenerating is a deliberate act: it declares that the TypeScript side changed on purpose,
 * and the Rust test then fails until `crates/draw` is brought along. Running it to make a red
 * test green is the one thing this file is not for.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { GROUP_INHERITANCE } from "#src/model/frames.ts";
import { fromTRS } from "#src/model/matrix.ts";
import { DEFAULT_STYLE, multiplies,  RULER_DEPTH, RULER_UNITS, type RulerUnit, type Shape } from "#src/model/shapes.ts";
import { GRID_CONSTANTS, gridPlan, minus, type GridPlan, type GridScope } from "./grid.ts";
import { lineRuns, lineWidth } from "./measure.ts";
import {
  logicalPer,
  niceStep,
  offeredUnits,
  rulerFlipped,
  rulerFrame,
  rulerLabel,
  rulerLabels,
  rulerMetrics,
  rulerScale,
  rulerUnitLabel,
  rulerUnitTag,
  sizingDepth,
  type SourcePixels,
} from "./ruler.ts";
import { toLogical, toScreen, viewportForRect, viewportScale, type Viewport } from "./viewport.ts";

type Box = { x0: number; y0: number; x1: number; y1: number };

/** The grid-plan cases: one per decision the function makes, named by the decision. */
const PLANS: {
  why: string;
  step: number;
  origin: { x: number; y: number };
  scope: GridScope | null;
  bounds: Box;
  canvas: { w: number; h: number };
}[] = [
  {
    why: "unscoped, the wake inside the canvas",
    step: 48,
    origin: { x: 0, y: 0 },
    scope: null,
    bounds: { x0: 300, y0: 200, x1: 700, y1: 500 },
    canvas: { w: 1512, h: 982 },
  },
  {
    why: "unscoped, the wake past every edge, so the canvas clamps it",
    step: 48,
    origin: { x: 12, y: -30 },
    scope: null,
    bounds: { x0: -500, y0: -500, x1: 5000, y1: 5000 },
    canvas: { w: 1512, h: 982 },
  },
  {
    why: "scoped, the grid counts from the box's corner",
    step: 48,
    origin: { x: 0, y: 0 },
    scope: { x: 240, y: 160, w: 600, h: 400 },
    bounds: { x0: 0, y0: 0, x1: 1512, y1: 982 },
    canvas: { w: 1512, h: 982 },
  },
  {
    why: "scoped, the wake half off the box",
    step: 48,
    origin: { x: 0, y: 0 },
    scope: { x: 240, y: 160, w: 600, h: 400 },
    bounds: { x0: 600, y0: 300, x1: 2000, y1: 2000 },
    canvas: { w: 1512, h: 982 },
  },
  {
    why: "a box too small for a few coarse cells subdivides and fades",
    step: 48,
    origin: { x: 0, y: 0 },
    scope: { x: 100, y: 100, w: 220, h: 180 },
    bounds: { x0: 0, y0: 0, x1: 1512, y1: 982 },
    canvas: { w: 1512, h: 982 },
  },
  {
    why: "the subdivision stops at the floor rather than becoming a wash",
    step: 20,
    origin: { x: 0, y: 0 },
    scope: { x: 100, y: 100, w: 30, h: 24 },
    bounds: { x0: 0, y0: 0, x1: 1512, y1: 982 },
    canvas: { w: 1512, h: 982 },
  },
  {
    why: "the wake and the scope do not meet",
    step: 48,
    origin: { x: 0, y: 0 },
    scope: { x: 100, y: 100, w: 200, h: 200 },
    bounds: { x0: 900, y0: 900, x1: 1000, y1: 1000 },
    canvas: { w: 1512, h: 982 },
  },
  {
    why: "a degenerate spacing draws nothing rather than looping",
    step: 0,
    origin: { x: 0, y: 0 },
    scope: null,
    bounds: { x0: 0, y0: 0, x1: 100, y1: 100 },
    canvas: { w: 1512, h: 982 },
  },
];

/** The wake-shrink cases: what is wiped when the box gives ground on each side at a time. */
const MINUS: { why: string; outer: Box; inner: Box }[] = [
  {
    why: "the inner box sits inside, so all four sides are left",
    outer: { x0: 0, y0: 0, x1: 100, y1: 100 },
    inner: { x0: 20, y0: 30, x1: 60, y1: 70 },
  },
  {
    why: "the inner box shares the left edge",
    outer: { x0: 0, y0: 0, x1: 100, y1: 100 },
    inner: { x0: 0, y0: 0, x1: 40, y1: 100 },
  },
  {
    why: "the inner box covers everything, so nothing is wiped",
    outer: { x0: 10, y0: 10, x1: 50, y1: 50 },
    inner: { x0: 0, y0: 0, x1: 100, y1: 100 },
  },
  {
    why: "the boxes do not overlap, so the whole outer box goes",
    outer: { x0: 0, y0: 0, x1: 40, y1: 40 },
    inner: { x0: 200, y0: 200, x1: 300, y1: 300 },
  },
  {
    why: "the inner box overhangs one corner",
    outer: { x0: 0, y0: 0, x1: 100, y1: 100 },
    inner: { x0: 60, y0: -50, x1: 500, y1: 40 },
  },
];

const VIEWPORTS: { why: string; left: number; top: number; width: number }[] = [
  { why: "a window at the origin, unscaled", left: 0, top: 0, width: 1280 },
  { why: "a window offset and zoomed in", left: 120, top: 64, width: 640 },
  { why: "a window zoomed out", left: -40, top: 12, width: 2560 },
];

/** Points sampled through each viewport, both ways. */
const POINTS: [number, number][] = [
  [0, 0],
  [10.5, -20.25],
  [640, 400],
  [1279, 719],
];

/** What the tab cases measure with, so neither side needs a font: every character `glyph`
 *  wide but a space, which is `space`. */
const ADVANCE = { glyph: 10, space: 6 };

/** Lines laid out round their tabs ({@link lineRuns}). */
const TABS: { why: string; line: string }[] = [
  { why: "no tab: the line whole", line: "a b" },
  { why: "a tab to the first stop", line: "ab\tc" },
  { why: "a stop under half a space away is skipped", line: "abcd \tf" },
  { why: "two tabs in a row, and one at each end", line: "\tab\t\tc\t" },
];

/** Surfaces a ruler may find itself on, from one that can say nothing about its pixels to an
 *  odd one. */
const SOURCES: (SourcePixels | null)[] = [
  null,
  { perUnit: 1, scale: 1 },
  { perUnit: 2, scale: 2 },
  { perUnit: 2, scale: 1 },
  { perUnit: 0.37, scale: 3 },
  { perUnit: 0, scale: 1 },
  { perUnit: 1, scale: 0 },
];

/** Rulers, each a box `w` long and {@link RULER_DEPTH} deep under `trs` (x, y, scaleX,
 *  scaleY, rotation), read in `unit` on `source`, its numbers `glyph` wide a character
 *  ({@link RULER_GLYPH} unless said). Lengths off round numbers where the edge is turned, so
 *  neither side's `hypot` lands a tick count on a boundary. */
const RULERS: {
  why: string;
  trs: [number, number, number, number, number];
  w: number;
  unit: RulerUnit;
  source: SourcePixels | null;
  glyph?: number;
}[] = [
  {
    why: "a plain ruler in pixels on a plain display",
    trs: [0, 0, 1, 1, 0],
    w: 500,
    unit: "px",
    source: { perUnit: 1, scale: 1 },
  },
  {
    why: "numbers so wide that only the gap between them decides which are dropped",
    trs: [0, 0, 1, 1, 0],
    w: 500,
    unit: "px",
    source: { perUnit: 1, scale: 1 },
    glyph: 14.5,
  },
  {
    why: "numbers too wide for most of their ticks",
    trs: [0, 0, 1, 1, 0],
    w: 500,
    unit: "px",
    source: { perUnit: 1, scale: 1 },
    glyph: 26,
  },
  {
    why: "scaled along its length, so it measures its page length",
    trs: [10, 20, 3, 1, 0],
    w: 200,
    unit: "px",
    source: { perUnit: 1, scale: 1 },
  },
  {
    why: "turned a quarter, in points on a Retina source",
    trs: [100, 50, 1, 1, Math.PI / 2],
    w: 303.7,
    unit: "pt",
    source: { perUnit: 2, scale: 2 },
  },
  {
    why: "heading left in percent, so its numbers turn",
    trs: [800, 400, 1, 1, Math.PI],
    w: 451.3,
    unit: "pct",
    source: null,
  },
  {
    why: "heading down and left, stretched both ways",
    trs: [300, 300, 1.3, 0.8, 2.5],
    w: 261.3,
    unit: "px",
    source: { perUnit: 2, scale: 2 },
  },
  {
    why: "mirrored, so its body lies the other side of the edge",
    trs: [0, 0, 1, -1, 0],
    w: 400,
    unit: "px",
    source: { perUnit: 1, scale: 1 },
  },
  {
    why: "mirrored and heading left",
    trs: [500, 100, -1, 1, 0.3],
    w: 352.9,
    unit: "pt",
    source: { perUnit: 2, scale: 2 },
  },
  {
    why: "shorter than its own unit tag",
    trs: [0, 0, 1, 1, 0],
    w: 12,
    unit: "px",
    source: { perUnit: 1, scale: 1 },
  },
  {
    why: "three units long",
    trs: [0, 0, 1, 1, 0],
    w: 3,
    unit: "px",
    source: { perUnit: 1, scale: 1 },
  },
  {
    why: "too short for two numbered ticks, so it reads its own length",
    trs: [0, 0, 1, 22 / RULER_DEPTH, 0],
    w: 45,
    unit: "px",
    source: { perUnit: 1, scale: 1 },
  },
  {
    why: "too thin to number, so bare ticks and no tag",
    trs: [0, 0, 1, 8 / RULER_DEPTH, 0],
    w: 300,
    unit: "px",
    source: { perUnit: 1, scale: 1 },
  },
  {
    why: "between two depth steps",
    trs: [40, 40, 1, 30 / RULER_DEPTH, 0],
    w: 333.3,
    unit: "px",
    source: { perUnit: 1.5, scale: 1.5 },
  },
  {
    why: "twice as thick, so every marking is twice the size",
    trs: [0, 0, 1, 2, 0],
    w: 700,
    unit: "pct",
    source: { perUnit: 2, scale: 2 },
  },
  {
    why: "a source fine enough that the numbers need a decimal",
    trs: [0, 0, 1, 1, 0],
    w: 500,
    unit: "px",
    source: { perUnit: 0.005, scale: 1 },
  },
  {
    why: "a source fine enough that the numbers need two decimals",
    trs: [0, 0, 1, 1, 0],
    w: 500,
    unit: "px",
    source: { perUnit: 0.0005, scale: 1 },
  },
  {
    why: "a huge ruler, capped in ticks",
    trs: [0, 0, 1, 1, 0],
    w: 20000,
    unit: "px",
    source: { perUnit: 50, scale: 1 },
  },
  {
    why: "an odd source in points, turned back a little",
    trs: [120, 640, 1, 1, -0.7],
    w: 481.3,
    unit: "pt",
    source: { perUnit: 0.37, scale: 3 },
  },
  {
    why: "a unit this surface cannot put a number to",
    trs: [0, 0, 1, 1, 0],
    w: 400,
    unit: "pt",
    source: null,
  },
];

/** What the ruler cases measure their numbers with, so neither side needs a font: every
 *  character this wide. */
const RULER_GLYPH = 7;

/** Depths a ruler's markings are sized for, either side of every decision. */
const DEPTHS = [0, 1, 5, 10, 11, 12, 16.5, 20, 22, 27.5, 30, 33, 38.5, 44, 49.5, 56, 60, 88, 120];

/** Raw steps, including the ones that cannot have one. */
const RAW_STEPS = [-3, 0, 1e-7, 0.003, 0.03, 0.25, 1, 1.2, 3, 6, 77, 2500, 1e9];

/** Numbers as a ruler writes them, ties and negative zeros included: `[value, decimals]`. */
const WRITTEN: [number, number][] = [
  [0, 0],
  [0.5, 0],
  [2.5, 0],
  [-2.5, 0],
  [0.125, 2],
  [0.375, 2],
  [1.005, 2],
  [10.235, 2],
  [0.15000000000000002, 2],
  [0.30000000000000004, 1],
  [-0.001, 2],
  [-1e-7, 0],
  [123456.785, 2],
  [99.995, 2],
  [1e20, 2],
  [1e21, 2],
];

function rulerShape(trs: [number, number, number, number, number], w: number): Shape {
  return {
    id: "r",
    type: "ruler",
    transform: fromTRS(...trs),
    geometry: { w, h: RULER_DEPTH },
    style: { color: "#000", size: 2, fill: null },
    z: "a0",
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
}

const ruler = {
  sources: SOURCES.map((source) => ({
    source,
    per: Object.fromEntries(RULER_UNITS.map((unit) => [unit, logicalPer(unit, source)])),
    offered: offeredUnits(source),
  })),
  depths: DEPTHS.map((depth) => ({
    depth,
    sizing: sizingDepth(depth),
    metrics: rulerMetrics(depth),
  })),
  steps: RAW_STEPS.map((raw) => ({ raw, step: niceStep(raw) })),
  written: WRITTEN.map(([value, decimals]) => ({
    value,
    decimals,
    text: rulerLabel(value, decimals),
  })),
  rulers: RULERS.map((c) => {
    const shape = rulerShape(c.trs, c.w);
    const f = rulerFrame(shape);
    const per = logicalPer(c.unit, c.source);
    const m = f && rulerMetrics(f.depth);
    const scale = f && per !== null ? rulerScale(f.len, c.unit, per) : null;
    const glyph = c.glyph ?? RULER_GLYPH;
    return {
      why: c.why,
      transform: shape.transform,
      w: c.w,
      h: RULER_DEPTH,
      unit: c.unit,
      source: c.source,
      glyph,
      unitLabel: rulerUnitLabel(c.unit),
      frame: f,
      flipped: f && rulerFlipped(f),
      metrics: m,
      tag: f && m && rulerUnitTag(f, m),
      per,
      scale: scale && {
        ...scale,
        ticks: scale.ticks.map((t) => [t.at, t.value, t.rank]),
      },
      labels:
        f && m && scale ? rulerLabels(f, scale, m, (text) => text.length * glyph) : null,
    };
  }),
};

const plans = PLANS.map((c) => ({
  ...c,
  plan: gridPlan({
    step: c.step,
    origin: c.origin,
    scope: c.scope,
    bounds: c.bounds,
    canvas: c.canvas,
  }) as GridPlan | null,
}));

const wipes = MINUS.map((c) => ({ ...c, out: minus(c.outer, c.inner) }));

const viewports = VIEWPORTS.map((c) => {
  const v: Viewport = viewportForRect({ left: c.left, top: c.top, width: c.width });
  return {
    ...c,
    v: [...v],
    scale: viewportScale(v),
    points: POINTS.map(([x, y]) => {
      const screen = toScreen(v, x, y);
      const logical = toLogical(v, x, y);
      return { x, y, screen: [screen.x, screen.y], logical: [logical.x, logical.y] };
    }),
  };
});

const advance = (s: string) =>
  [...s].reduce((sum, c) => sum + (c === " " ? ADVANCE.space : ADVANCE.glyph), 0);
const tabs = TABS.map((c) => ({
  ...c,
  runs: lineRuns(c.line, advance),
  width: lineWidth(c.line, advance),
}));

/** Marks by kind, some a highlighter's, each asked to multiply and not. */
const blends = (["stroke", "highlight", "rect", "text", "image"] as const).flatMap((type) =>
  [true, false].flatMap((marker) =>
    (["multiply", "over", "screen", undefined] as (string | undefined)[]).map((blend) => {
      const style = { ...DEFAULT_STYLE, marker, ...(blend ? { blend } : {}) } as typeof DEFAULT_STYLE;
      return { type, marker, blend: blend ?? null, multiplies: multiplies({ type, style }) };
    }),
  ),
);

const out = {
  comment: [
    "Cross-language parity for the drawing renderer, shared by",
    "src/render/parity.test.ts and crates/draw/src/render/parity.rs.",
    "Written by parity.fixtures.gen.ts from the TypeScript side; the Rust side only ever",
    "asserts. A failure on one side means the two have drifted, which is the whole point:",
    "port the change, do not regenerate to make it pass.",
  ].join(" "),
  constants: GRID_CONSTANTS,
  gridPlan: plans,
  minus: wipes,
  blends,
  viewports,
  advance: ADVANCE,
  tabs,
};

/** The ruler section, spliced in after the rest with every all-number array on one line: its
 *  ticks are hundreds of `[at, value, rank]` triples, five lines each otherwise. */
function withRuler(json: string): string {
  const section = JSON.stringify(ruler, null, 2)
    .replace(/\[\s*(-?\d[-+.\de]*(?:,\s*-?\d[-+.\de]*)*)\s*\]/g, (_, body: string) =>
      `[${body.split(/,\s*/).join(", ")}]`,
    )
    .replaceAll("\n", "\n  ");
  return `${json.slice(0, -2)},\n  "ruler": ${section}\n}`;
}

const path = fileURLToPath(new URL("./parity.fixtures.json", import.meta.url));
writeFileSync(path, `${withRuler(JSON.stringify(out, null, 2))}\n`);
console.log(`wrote ${path}`);
