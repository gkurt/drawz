import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ANCHOR_INHERITANCE,
  GROUP_INHERITANCE,
  effectiveFrameTransform,
  reposeUnder,
  toFrameLocal,
  type FramePose,
  type ReferenceFrame,
} from "./frames.ts";
import { apply, decompose, fromTRS, invert, multiply, translation } from "./matrix.ts";
import type { Transform } from "./shapes.ts";

function frame(pose: Partial<FramePose> = {}, pivot = { x: 0.5, y: 0.5 }): ReferenceFrame {
  return {
    id: "f",
    size: { w: 200, h: 100 },
    pivot,
    pose: { x: 500, y: 300, scaleX: 1, scaleY: 1, rotation: 0, ...pose },
    target: null,
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
}

const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
const nearPoint = (p: { x: number; y: number }, x: number, y: number, eps = 1e-9) =>
  near(p.x, x, eps) && near(p.y, y, eps);
const nearTransform = (a: Transform, b: Transform, eps = 1e-9) =>
  a.every((v, i) => near(v, b[i]!, eps));

describe("reference frame transforms", () => {
  it("places a center-pivot frame's base box around the pose position", () => {
    const t = effectiveFrameTransform(frame(), GROUP_INHERITANCE);
    // The pivot (the base box's center) lands on pose.x/y.
    assert.ok(nearPoint(apply(t, 100, 50), 500, 300), "pivot sits at the pose");
    assert.ok(nearPoint(apply(t, 0, 0), 400, 250), "base top-left");
    assert.ok(nearPoint(apply(t, 200, 100), 600, 350), "base bottom-right");
  });

  it("GROUP_INHERITANCE applies translation, rotation, and non-uniform scale", () => {
    const f = frame({ x: 100, y: 50, scaleX: 2, scaleY: 3, rotation: Math.PI / 2 }, { x: 0, y: 0 });
    const t = effectiveFrameTransform(f, GROUP_INHERITANCE);
    // (10,0) scales to (20,0), rotates 90° to (0,20), then translates by the pose.
    assert.ok(nearPoint(apply(t, 10, 0), 100, 70), "x axis rotated and scaled");
    // (0,10) scales to (0,30), rotates 90° to (-30,0).
    assert.ok(nearPoint(apply(t, 0, 10), 70, 50), "y axis scaled independently");
    const d = decompose(t);
    assert.ok(near(d.scaleX, 2) && near(d.scaleY, 3), "non-uniform scale survives");
    assert.ok(near(d.rotation, Math.PI / 2), "rotation survives");
  });

  it("ANCHOR_INHERITANCE reduces to pivot translation, whatever the pose", () => {
    const f = frame({ x: 500, y: 300, scaleX: 4, scaleY: 7, rotation: 1.1 });
    const t = effectiveFrameTransform(f, ANCHOR_INHERITANCE);
    // Pivot (100,50) of the unscaled base box, pinned at (500,300).
    assert.ok(nearTransform(t, translation(400, 250)), "pure translation");
  });

  it("round-trips a world transform through the same effective frame", () => {
    const f = frame({ x: 320, y: 90, scaleX: 1.75, scaleY: 0.4, rotation: -0.6 });
    const world = fromTRS(37, -12, 1.4, 0.6, 0.9);
    for (const inheritance of [GROUP_INHERITANCE, ANCHOR_INHERITANCE]) {
      const local = toFrameLocal(f, inheritance, world);
      const back = multiply(effectiveFrameTransform(f, inheritance), local);
      assert.ok(nearTransform(back, world, 1e-9), "local composes back to the world transform");
    }
  });

  it("an anchored child ignores frame scale/rotation but follows its position", () => {
    const local = fromTRS(12, 8, 1, 1, 0.3);
    const before = multiply(effectiveFrameTransform(frame(), ANCHOR_INHERITANCE), local);

    const spun = frame({ scaleX: 3, scaleY: 0.5, rotation: 1.2 });
    const unchanged = multiply(effectiveFrameTransform(spun, ANCHOR_INHERITANCE), local);
    assert.ok(nearTransform(unchanged, before), "scale/rotation changes are not inherited");

    const moved = frame({ x: 560, y: 280 });
    const after = multiply(effectiveFrameTransform(moved, ANCHOR_INHERITANCE), local);
    assert.ok(
      nearTransform(after, [before[0], before[1], before[2], before[3], before[4] + 60, before[5] - 20]),
      "a pose move translates the child by the same delta",
    );
  });

  it("a group child inherits frame scale and rotation about the pivot", () => {
    const local = translation(20, 0);
    const grown = multiply(effectiveFrameTransform(frame({ scaleX: 2, scaleY: 2 }), GROUP_INHERITANCE), local);
    // Local (20,0) is (-80,-50) from the pivot; ×2 is (-160,-100).
    assert.ok(nearPoint(apply(grown, 0, 0), 340, 200), "scaled away from the pivot");
    const d = decompose(grown);
    assert.ok(near(d.scaleX, 2) && near(d.scaleY, 2), "the child is scaled, not just moved");
  });

  it("re-poses a frame into a new space without moving it, exactly when the change keeps shape", () => {
    const f = frame({ x: 320, y: 90, scaleX: 1.5, scaleY: 0.5, rotation: 0.7 });
    const from = fromTRS(40, -10, 2, 2, 0.3);
    const to = fromTRS(-25, 60, 0.5, 0.5, -1.1);
    const placed = (pose: FramePose, space: Transform) =>
      multiply(space, effectiveFrameTransform({ ...f, pose }, GROUP_INHERITANCE));
    const moved = reposeUnder(f.pose, multiply(invert(to), from));
    assert.ok(nearTransform(placed(moved, to), placed(f.pose, from), 1e-9));
    const still = reposeUnder(f.pose, translation(0, 0));
    assert.deepEqual(still, f.pose, "no change of space, no change of pose");
  });
});
