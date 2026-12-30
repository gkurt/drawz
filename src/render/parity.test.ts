import { describe, it } from 'bun:test';
/**
 * Half of the cross-language guard: this package against
 * {@link ./parity.fixtures.json}. `crates/draw/src/render/parity.rs` holds the other half
 * against the same file, so a change made on one side and not the other fails a test rather
 * than shipping two renderers that disagree.
 *
 * This half failing means the fixture is stale: the change was deliberate, so run
 * `bun run src/render/parity.fixtures.gen.ts` and port the change to
 * `crates/draw`, which its half will now be failing for.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { GROUP_INHERITANCE } from '#src/model/frames.ts';
import { DEFAULT_STYLE, type InkBlend, multiplies, RULER_UNITS, type RulerUnit, type Shape, type Transform } from '#src/model/shapes.ts';
import { GRID_CONSTANTS, type GridPlan, gridPlan, type GridScope, minus } from './grid.ts';
import { type LineRun, lineRuns, lineWidth } from './measure.ts';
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
} from './ruler.ts';
import { toLogical, toScreen, type Viewport, viewportForRect, viewportScale } from './viewport.ts';

type Box = { x0: number; y0: number; x1: number; y1: number };

interface Fixtures {
  constants: Record<string, number>;
  gridPlan: {
    why: string;
    step: number;
    origin: { x: number; y: number };
    scope: GridScope | null;
    bounds: Box;
    canvas: { w: number; h: number };
    plan: GridPlan | null;
  }[];
  blends: { type: Shape['type']; marker: boolean; blend: InkBlend | null; multiplies: boolean }[];
  minus: { why: string; outer: Box; inner: Box; out: Box[] }[];
  viewports: {
    why: string;
    left: number;
    top: number;
    width: number;
    v: number[];
    scale: number;
    points: { x: number; y: number; screen: [number, number]; logical: [number, number] }[];
  }[];
  advance: { glyph: number; space: number };
  tabs: { why: string; line: string; runs: LineRun[]; width: number }[];
  ruler: {
    sources: {
      source: SourcePixels | null;
      per: Record<RulerUnit, number | null>;
      offered: RulerUnit[];
    }[];
    depths: { depth: number; sizing: number; metrics: unknown }[];
    steps: { raw: number; step: number }[];
    written: { value: number; decimals: number; text: string }[];
    rulers: {
      why: string;
      transform: Transform;
      w: number;
      h: number;
      unit: RulerUnit;
      source: SourcePixels | null;
      glyph: number;
      [answer: string]: unknown;
    }[];
  };
}

const fixtures: Fixtures = JSON.parse(readFileSync(fileURLToPath(new URL('./parity.fixtures.json', import.meta.url)), 'utf8'));

/** Tighter than any difference that would matter on a screen, looser than the last bit. */
const EPSILON = 1e-9;

function close(actual: number, expected: number, why: string) {
  assert.ok(Math.abs(actual - expected) < EPSILON, `${why}: ${actual} is not ${expected}`);
}

describe('parity fixtures', () => {
  it('holds every constant the Rust twin also holds', () => {
    assert.deepEqual(GRID_CONSTANTS, fixtures.constants);
  });

  it('plans every case the way the fixture records', () => {
    for (const c of fixtures.gridPlan) {
      const plan = gridPlan({
        step: c.step,
        origin: c.origin,
        scope: c.scope,
        bounds: c.bounds,
        canvas: c.canvas,
      });
      if (c.plan === null) {
        assert.equal(plan, null, c.why);
        continue;
      }
      assert.ok(plan, c.why);
      close(plan.step, c.plan.step, `${c.why}: step`);
      close(plan.ox, c.plan.ox, `${c.why}: ox`);
      close(plan.oy, c.plan.oy, `${c.why}: oy`);
      close(plan.x0, c.plan.x0, `${c.why}: x0`);
      close(plan.y0, c.plan.y0, `${c.why}: y0`);
      close(plan.x1, c.plan.x1, `${c.why}: x1`);
      close(plan.y1, c.plan.y1, `${c.why}: y1`);
      close(plan.ink.minor, c.plan.ink.minor, `${c.why}: minor`);
      close(plan.ink.major, c.plan.ink.major, `${c.why}: major`);
      close(plan.ink.under, c.plan.ink.under, `${c.why}: under`);
    }
  });

  it('wipes the same rectangles when the wake shrinks', () => {
    for (const c of fixtures.minus) assert.deepEqual(minus(c.outer, c.inner), c.out, c.why);
  });

  it('multiplies the marks the fixture says are multiplied', () => {
    for (const { type, marker, blend, multiplies: theirs } of fixtures.blends) {
      const style = { ...DEFAULT_STYLE, marker, ...(blend ? { blend } : {}) };
      assert.equal(multiplies({ type, style }), theirs, `${type} ${marker} ${blend}`);
    }
  });

  it('maps every point through every viewport the same way', () => {
    for (const c of fixtures.viewports) {
      const v: Viewport = viewportForRect({ left: c.left, top: c.top, width: c.width });
      assert.deepEqual([...v], c.v, c.why);
      close(viewportScale(v), c.scale, `${c.why}: scale`);
      for (const p of c.points) {
        const screen = toScreen(v, p.x, p.y);
        close(screen.x, p.screen[0], `${c.why}: screen x`);
        close(screen.y, p.screen[1], `${c.why}: screen y`);
        const logical = toLogical(v, p.x, p.y);
        close(logical.x, p.logical[0], `${c.why}: logical x`);
        close(logical.y, p.logical[1], `${c.why}: logical y`);
      }
    }
  });

  it('lays every line out round its tabs the way the fixture records', () => {
    const { glyph, space } = fixtures.advance;
    const advance = (s: string) => Array.from(s).reduce((sum, c) => sum + (c === ' ' ? space : glyph), 0);
    for (const c of fixtures.tabs) {
      assert.deepEqual(lineRuns(c.line, advance), c.runs, c.why);
      close(lineWidth(c.line, advance), c.width, `${c.why}: width`);
    }
  });

  it('marks every ruler the way the fixture records', () => {
    const { sources, depths, steps, written, rulers } = fixtures.ruler;
    for (const c of sources) {
      const per = Object.fromEntries(RULER_UNITS.map((u) => [u, logicalPer(u, c.source)]));
      assert.deepEqual(per, c.per, JSON.stringify(c.source));
      assert.deepEqual(offeredUnits(c.source), c.offered, JSON.stringify(c.source));
    }
    for (const c of depths) {
      assert.equal(sizingDepth(c.depth), c.sizing, `${c.depth}`);
      assert.deepEqual(rulerMetrics(c.depth), c.metrics, `${c.depth}`);
    }
    for (const c of steps) assert.equal(niceStep(c.raw), c.step, `${c.raw}`);
    for (const c of written) assert.equal(rulerLabel(c.value, c.decimals), c.text, `${c.value}`);
    for (const { why, transform, w, h, unit, source, glyph, ...theirs } of rulers) {
      const shape: Shape = {
        id: 'r',
        type: 'ruler',
        transform,
        geometry: { w, h },
        style: { color: '#000', size: 2, fill: null },
        z: 'a0',
        parentId: null,
        transformInheritance: GROUP_INHERITANCE,
        deleted: false,
      };
      const f = rulerFrame(shape);
      const per = logicalPer(unit, source);
      const m = f && rulerMetrics(f.depth);
      const scale = f && per !== null ? rulerScale(f.len, unit, per) : null;
      const ours = {
        unitLabel: rulerUnitLabel(unit),
        frame: f,
        flipped: f && rulerFlipped(f),
        metrics: m,
        tag: f && m && rulerUnitTag(f, m),
        per,
        scale: scale && { ...scale, ticks: scale.ticks.map((t) => [t.at, t.value, t.rank]) },
        labels: f && m && scale ? rulerLabels(f, scale, m, (text) => text.length * glyph) : null,
      };
      assert.deepEqual(ours, theirs, why);
    }
  });
});
