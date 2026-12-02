import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { gridPlan } from "./grid.ts";

/** A revealed box wide enough to cover anything these cases scope to. */
const WIDE = { x0: -1000, y0: -1000, x1: 4000, y1: 4000 };
const CANVAS = { w: 1440, h: 900 };
const base = { step: 24, origin: { x: 0, y: 0 }, canvas: CANVAS };

describe("gridPlan", () => {
  it("fills the canvas, anchored to the viewport, when nothing is scoped", () => {
    const plan = gridPlan({ ...base, scope: null, bounds: WIDE });
    assert.ok(plan);
    assert.deepEqual(
      { x0: plan.x0, y0: plan.y0, x1: plan.x1, y1: plan.y1 },
      { x0: 0, y0: 0, x1: CANVAS.w, y1: CANVAS.h },
    );
    assert.equal(plan.step, 24);
    assert.deepEqual([plan.ox, plan.oy], [0, 0]);
  });

  it("keeps the wake inside the canvas", () => {
    const plan = gridPlan({ ...base, scope: null, bounds: { x0: 100, y0: 100, x1: 200, y1: 250 } });
    assert.ok(plan);
    assert.deepEqual([plan.x0, plan.y0, plan.x1, plan.y1], [100, 100, 200, 250]);
  });

  it("clips to the scope and counts lines from its corner", () => {
    const scope = { x: 300, y: 220, w: 480, h: 360 };
    const plan = gridPlan({ ...base, origin: { x: 7, y: 9 }, scope, bounds: WIDE });
    assert.ok(plan);
    assert.deepEqual([plan.x0, plan.y0, plan.x1, plan.y1], [300, 220, 780, 580]);
    assert.deepEqual([plan.ox, plan.oy], [300, 220]);
    // Comfortably more than a few cells across: the coarse grid stands.
    assert.equal(plan.step, 24);
  });

  it("never paints outside the scope, however far the wake ran", () => {
    const scope = { x: 300, y: 220, w: 480, h: 360 };
    const plan = gridPlan({ ...base, scope, bounds: { x0: 0, y0: 0, x1: 1440, y1: 900 } });
    assert.ok(plan);
    assert.deepEqual([plan.x0, plan.y0, plan.x1, plan.y1], [300, 220, 780, 580]);
  });

  it("draws nothing when the wake and the scope don't meet", () => {
    const scope = { x: 900, y: 700, w: 120, h: 40 };
    assert.equal(gridPlan({ ...base, scope, bounds: { x0: 0, y0: 0, x1: 200, y1: 200 } }), null);
  });

  it("subdivides and fades a target too small for a few coarse cells", () => {
    // 120×32 at a 24px spacing is one line down the middle of a button.
    const small = { x: 40, y: 40, w: 120, h: 32 };
    const fine = gridPlan({ ...base, scope: small, bounds: WIDE });
    const coarse = gridPlan({ ...base, scope: null, bounds: WIDE });
    assert.ok(fine && coarse);
    assert.ok(fine.step < coarse.step, "fine mode is denser");
    assert.ok(fine.ink.minor < coarse.ink.minor, "and fainter");
    assert.ok(fine.ink.major < coarse.ink.major);
    assert.ok(fine.ink.under < coarse.ink.under);
  });

  it("stops subdividing before the lines become a wash", () => {
    // Quartering 24px for a 12px-tall control would leave 6px lines; below that it floors.
    const sliver = { x: 0, y: 0, w: 300, h: 12 };
    const plan = gridPlan({ step: 8, origin: { x: 0, y: 0 }, canvas: CANVAS, scope: sliver, bounds: WIDE });
    assert.ok(plan);
    assert.equal(plan.step, 6);
  });

  it("refuses a degenerate spacing rather than looping forever", () => {
    assert.equal(gridPlan({ ...base, step: 0, scope: null, bounds: WIDE }), null);
  });
});
