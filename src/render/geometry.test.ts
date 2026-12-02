import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  applyTransform,
  bounds,
  curveOf,
  curveVia,
  hitTest,
  obbCorners,
  segmentHeading,
  segmentMidHeading,
  segmentMidpoint,
  segmentOutward,
  segmentPolyline,
  toLocal,
} from "./geometry.ts";
import { fromTRS } from "#src/model/matrix.ts";
import { GROUP_INHERITANCE } from "#src/model/frames.ts";
import type { Shape } from "#src/model/shapes.ts";

function rect(rotation: number): Shape {
  return {
    id: "r",
    type: "rect",
    transform: fromTRS(0, 0, 1, 1, rotation),
    geometry: { w: 100, h: 20 },
    style: { color: "#000", size: 2 },
    z: "a0",
    parentId: null,
    transformInheritance: GROUP_INHERITANCE,
    deleted: false,
  };
}

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

describe("geometry: rotation-correct hit-testing", () => {
  it("hitTest follows the rotated box, not its unrotated footprint", () => {
    const r = rect(Math.PI / 2);
    // Center of the rotated rect.
    const c = applyTransform(r.transform, 50, 10);
    assert.ok(hitTest(r, c.x, c.y, 1), "the rotated box center hits");
    // (50,10) sits inside the unrotated footprint but outside the rotated one.
    assert.ok(!hitTest(r, 50, 10, 1), "a point outside the rotated box misses");
  });

  it("toLocal inverts applyTransform", () => {
    const t = fromTRS(12, -7, 2, 3, 0.7);
    const p = applyTransform(t, 40, 25);
    const l = toLocal(t, p.x, p.y);
    assert.ok(near(l.x, 40) && near(l.y, 25), "round-trips to the local point");
  });

  it("obbCorners + bounds cover all four rotated corners", () => {
    const r = rect(Math.PI / 2);
    const [tl, tr, br, bl] = obbCorners(r);
    const round = (p: { x: number; y: number }) => [Math.round(p.x), Math.round(p.y)];
    assert.deepEqual(round(tl), [0, 0]);
    assert.deepEqual(round(tr), [0, 100]);
    assert.deepEqual(round(br), [-20, 100]);
    assert.deepEqual(round(bl), [-20, 0]);
    const b = bounds(r);
    assert.deepEqual(
      [Math.round(b.minX), Math.round(b.minY), Math.round(b.maxX), Math.round(b.maxY)],
      [-20, 0, 0, 100],
    );
  });
});

describe("geometry: curved segments", () => {
  const A = { x: 0, y: 0 };
  const B = { x: 100, y: 0 };

  it("puts the bow where (t, u) says, in multiples of the chord", () => {
    // Half along, a quarter of the chord across: 25 units off, on the -y side.
    assert.deepEqual(curveVia(A, B, { t: 0.5, u: -0.25 }), { x: 50, y: -25 });
    // Rotating the chord rotates the bow with it, which is the point of storing it relative
    // to the ends.
    assert.deepEqual(curveVia(A, { x: 0, y: 100 }, { t: 0.5, u: -0.25 }), { x: 25, y: 50 });
  });

  it("curveOf inverts curveVia, and reports nothing for a zero-length segment", () => {
    const curve = curveOf(A, B, { x: 70, y: 30 })!;
    assert.deepEqual(curveVia(A, B, curve), { x: 70, y: 30 });
    assert.equal(curveOf(A, A, { x: 5, y: 5 }), null);
  });

  it("passes through the bow point at its middle", () => {
    const via = curveVia(A, B, { t: 0.5, u: -0.3 });
    const pts = segmentPolyline(A, B, { t: 0.5, u: -0.3 });
    const mid = pts[(pts.length - 1) / 2]!;
    assert.ok(near(mid.x, via.x, 1e-9) && near(mid.y, via.y, 1e-9), "the middle sample is the bow");
    assert.deepEqual([pts[0], pts.at(-1)], [A, B], "and it still starts and ends at the ends");
  });

  it("aims each end's marker out of the segment, mirroring the other", () => {
    // Straight: the two ends point opposite ways along the chord.
    assert.deepEqual(segmentOutward(A, B, null, "b"), { x: 1, y: 0 });
    assert.deepEqual(segmentOutward(A, B, null, "a"), { x: -1, y: 0 });
    // Bowed: each end follows the curve's own tangent, so they are mirror images about the
    // chord's perpendicular.
    const curve = { t: 0.5, u: -0.25 };
    const out = segmentOutward(A, B, curve, "b");
    const back = segmentOutward(A, B, curve, "a");
    assert.ok(near(back.x, -out.x) && near(back.y, out.y), "mirrored, not negated");
  });

  it("puts the middle where the ink is and aims it along the chord", () => {
    assert.deepEqual(segmentMidpoint(A, B), { x: 50, y: 0 });
    // A bow moves the middle onto the curve...
    assert.deepEqual(segmentMidpoint(A, B, { t: 0.5, u: -0.3 }), { x: 50, y: -30 });
    // ...but a quadratic's tangent at its midpoint is always parallel to the chord.
    assert.deepEqual(segmentMidHeading(A, B), { x: 1, y: 0 });
  });

  it("aims the head along the curve's own end, not the chord", () => {
    // Straight: dead along +x.
    assert.deepEqual(segmentHeading(A, B), { x: 1, y: 0 });
    assert.deepEqual(segmentHeading(A, B, { t: 0.5, u: 0 }), { x: 1, y: 0 });
    // Bowed up (-y): the arrow arrives at B heading down-and-right, so the head tilts.
    const h = segmentHeading(A, B, { t: 0.5, u: -0.25 });
    assert.ok(h.x > 0 && h.y > 0, `arrives descending (${h.x}, ${h.y})`);
    assert.ok(near(Math.hypot(h.x, h.y), 1), "unit length");
    // Mirror the bow and the head mirrors with it.
    const up = segmentHeading(A, B, { t: 0.5, u: 0.25 });
    assert.ok(near(up.x, h.x) && near(up.y, -h.y), "symmetric about the chord");
    // A zero-length segment has no direction to report.
    assert.deepEqual(segmentHeading(A, A, null), { x: 0, y: 0 });
  });
});

